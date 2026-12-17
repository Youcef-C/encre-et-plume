import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import sharp from 'sharp';
import mammoth from 'mammoth';
import sanitizeHtml from 'sanitize-html';
import { uuidv7 } from '../prisma/uuid.util';
import {
  MEDIA_KINDS,
  UPLOAD_ALLOWED_CONTENT_TYPES,
  DOCUMENT_ALLOWED_CONTENT_TYPES,
  DOCUMENT_MEDIA_KINDS,
  ASSET_ALLOWED_CONTENT_TYPES,
  DRAWING_SOURCE_CONTENT_TYPES,
  DOCX_CONTENT_TYPE,
  PSD_CONTENT_TYPE,
  MAX_UPLOAD_BYTES,
  MAX_ASSET_BYTES,
  MAX_IMAGE_DIMENSION,
} from '@encre-et-plume/shared';
import type {
  MediaKind,
  MediaVisibility,
  MediaResponse,
  RequestUploadResponse,
  SignedUrlResponse,
  RequestUploadRequest,
  MediaVariants,
} from '@encre-et-plume/shared';
import { PrismaService } from '../prisma/prisma.service';
import { S3StorageService } from './s3-storage.service';
import { RedisService } from '../redis/redis.service';
import { QueueService } from '../queue/queue.service';
import { SWEEP_PAGE, afterCursor, sweepPaged } from '../maintenance/sweep';
import { refuseInViewAs } from '../auth/guards/view-as.guard';

// ponytail: per-user upload rate-limit key, 30 req/hour is generous for real use.
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_S = 3600;

// Visibility defaults: attachment and chapter_page are private by default.
// MC-4X: document kinds stay PUBLIC (detail links are plain CDN URLs).
// CS-3: project asset WIP files are private by default (F-10 "private attachments").
const PRIVATE_KINDS = new Set<MediaKind>(['attachment', 'chapter_page', 'asset']);

// F-14 erasure (RGPD follow-up 2026-12-14): the kinds that are the person's alone and go with the account.
// Every other kind is WORK and stays, owned by the tombstone: chapter_page / asset (co-creators' published
// chapters and studio files, CS-10), cover (project / collection / chapter covers), illustration (kept
// published under the tombstone name: droit de paternité, CPI L121-1), contest, article (editorial),
// call_sample / call_document (the kept ProjectCall points at them). A profile cover has no upload path
// (Profile.coverImage has no writer), so `cover` is never personal; the Profile row goes with the account.
// Controller ruling (2026-12-14, fix round 1): an `attachment` a Message references follows the message and
// is KEPT, in project chats (CS-8) and DMs / groups alike; participants still read it through
// isConversationAttachmentReadable and Message.attachments is never stripped. A personal attachment is an
// UNREFERENCED file only (the export archive, an abandoned upload): see personalMediaWhere.
export const PERSONAL_MEDIA_KINDS: MediaKind[] = ['avatar', 'portfolio', 'attachment', 'application_sample', 'application_document', 'house_logo'];

// CS-3: magic-byte signatures for the asset-only formats (docx = zip container, psd = 8BPS).
const DOCX_ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // "PK\x03\x04"
const PSD_MAGIC = Buffer.from('8BPS');

// MC-4X: kinds that accept ONLY application/pdf and skip the image pipeline.
const DOCUMENT_KINDS = new Set<MediaKind>(DOCUMENT_MEDIA_KINDS as readonly MediaKind[]);

// CS-3 (2026-07-13): drawing-source content-types (octet-stream + format-specific) — asset-kind only.
// These are stored, never downloaded for magic verification, never processed. Extension is validated
// FE-side + at Asset registration; here they route straight to ready. PSD/DOCX are NOT in this set —
// they keep their dedicated magic-verify path above.
const DRAWING_SOURCE_SET = new Set<string>(DRAWING_SOURCE_CONTENT_TYPES);

/** The per-kind max upload size: the `asset` kind carries big multi-layer art files. */
function maxBytesForKind(kind: MediaKind): number {
  return kind === 'asset' ? MAX_ASSET_BYTES : MAX_UPLOAD_BYTES;
}

export const SIGNED_URL_TTL = () => Number(process.env['MEDIA_SIGNED_URL_TTL'] ?? 300);

// MC-4X §7: content-verify document bytes (the trust boundary — client headers are not trusted).
// PDF: must start with the "%PDF-" magic. Plain text: must NOT be disguised markup (HTML/SVG/XML/JS)
// or a NUL-heavy binary. Returns false to reject. Embedded PDF JS is neutralised at serving time by
// Content-Disposition: attachment, so PDFs only need the magic check here.
const PDF_MAGIC = Buffer.from('%PDF-');
const MARKUP_MARKERS = ['<!doctype', '<html', '<script', '<svg', '<?xml'];

function isVerifiedDocument(buffer: Buffer, contentType: string): boolean {
  if (contentType === 'application/pdf') {
    return buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);
  }
  // text/plain (and any future text document type): reject disguised markup + binary-posing-as-text.
  const head = buffer.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  if (MARKUP_MARKERS.some((m) => head.includes(m))) return false;
  if (buffer.subarray(0, 512).includes(0x00)) return false; // NUL-heavy → not real plain text
  return true;
}

const DOCX_PREVIEW_CAP = 500 * 1024; // 500 KB

// CS-5 security ("no code injection possible"): the SINGLE allowlist sanitizer for every scenario / docx
// HTML string that leaves the API — the review-payload version content (attacker-controlled: in-app
// scenario HTML is editor.getHTML(), a member can POST arbitrary HTML) AND the docx preview derivative.
// sanitize-html parses with a real HTML tokenizer (htmlparser2) and keeps ONLY allowlisted tags/attrs —
// immune to the mutation-XSS / malformed-tag / unquoted-attr bypasses a regex blocklist can never cover.
// (DOMPurify was the first choice but its jsdom dep chain is ESM-only and won't load under the repo's
// ts-jest CJS test runner — see backend-notes; sanitize-html is an equivalent parser-based allowlist,
// not a regex, and is pure CommonJS.)
const SCENARIO_SANITIZE_OPTS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
    'strong', 'em', 'b', 'i', 'u', 's', 'a', 'img', 'span', 'div', 'hr',
    'table', 'thead', 'tbody', 'tr', 'td', 'th', 'pre', 'code',
  ],
  // class carries the editor's ep-* A4 + prose styling; data-case-block is the A4 sheet marker. Inline
  // `style` is deliberately NOT allowed (the A4/prose look is CSS-class-driven — FR10) so no CSS-injection
  // surface (url(javascript:)/expression) exists at all. script/style-blocks/iframe/object/embed/form/svg/
  // math and every on* handler are dropped (not in the allowlist).
  allowedAttributes: {
    a: ['href', 'title'],
    img: ['src', 'alt', 'title'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
    '*': ['class', 'data-case-block'],
  },
  // Only http/https/mailto + relative on href; http/https on img src. Blocks javascript:/vbscript:/data:.
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
};

export function sanitizeScenarioHtml(html: string): string {
  return sanitizeHtml(html, SCENARIO_SANITIZE_OPTS);
}

// CS-3 (D5) docx-preview path — now DELEGATES to the allowlist sanitizer above (regex impl killed) so
// every scenario/docx HTML surface shares one robust sanitizer.
export function sanitizeDocxHtml(html: string): string {
  return sanitizeScenarioHtml(html);
}

function extFromContentType(ct: string): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'text/html': 'html',
    [DOCX_CONTENT_TYPE]: 'docx',
    [PSD_CONTENT_TYPE]: 'psd',
  };
  return map[ct] ?? 'bin';
}

function toMediaResponse(row: Record<string, unknown>): MediaResponse {
  return {
    id: row['id'] as string,
    kind: row['kind'] as MediaKind,
    status: row['status'] as MediaResponse['status'],
    visibility: row['visibility'] as MediaVisibility,
    width: (row['width'] as number | null) ?? null,
    height: (row['height'] as number | null) ?? null,
    variants: (row['variants'] as MediaVariants | Record<string, never>) ?? {},
    createdAt: (row['createdAt'] as Date).toISOString(),
  };
}

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3StorageService,
    private readonly redis: RedisService,
    private readonly queue: QueueService,
  ) {}

  async requestUpload(accountId: string, dto: RequestUploadRequest): Promise<RequestUploadResponse> {
    // Validate kind
    if (!(MEDIA_KINDS as readonly string[]).includes(dto.kind)) {
      throw new BadRequestException(`kind must be one of: ${MEDIA_KINDS.join(', ')}`);
    }
    // Validate contentType allowlist — kind-aware: document kinds accept ONLY application/pdf;
    // MC-9 message attachments accept BOTH images and documents (PDF/TXT); every other kind keeps the
    // raster allowlist (SVG excluded — XSS risk).
    const allowed = DOCUMENT_KINDS.has(dto.kind as MediaKind)
      ? (DOCUMENT_ALLOWED_CONTENT_TYPES as readonly string[])
      : dto.kind === 'asset'
        ? ([...ASSET_ALLOWED_CONTENT_TYPES, ...DRAWING_SOURCE_CONTENT_TYPES] as readonly string[])
        : dto.kind === 'attachment'
          ? ([...UPLOAD_ALLOWED_CONTENT_TYPES, ...DOCUMENT_ALLOWED_CONTENT_TYPES] as readonly string[])
          : (UPLOAD_ALLOWED_CONTENT_TYPES as readonly string[]);
    if (!allowed.includes(dto.contentType)) {
      throw new BadRequestException(`contentType not allowed: ${dto.contentType}`);
    }
    // Validate size — per-kind cap (asset uploads get the raised MAX_ASSET_BYTES; everything else 10 MB).
    const maxBytes = maxBytesForKind(dto.kind as MediaKind);
    if (dto.size <= 0 || dto.size > maxBytes) {
      throw new BadRequestException(`size must be between 1 and ${maxBytes} bytes`);
    }

    // Redis rate-limit: skip when DISABLE_RATE_LIMIT=true (CI / tests).
    // M4: NEVER honor this in production — a stray env var must not disable upload throttling.
    if (!(process.env['DISABLE_RATE_LIMIT'] === 'true' && process.env['NODE_ENV'] !== 'production')) {
      const key = `media:upload:rate:${accountId}`;
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, RATE_LIMIT_WINDOW_S);
      if (count > RATE_LIMIT_MAX) {
        throw new HttpException('Upload rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
      }
    }

    const ttl = SIGNED_URL_TTL();
    const mediaId = uuidv7(); // Media.id is a native uuid column — the storage key needs it before the row exists
    const ext = extFromContentType(dto.contentType);
    const bucketKey = `${dto.kind}/${accountId}/${mediaId}.${ext}`;

    // Determine visibility: caller can override, else default by kind
    const visibility: MediaVisibility = dto.visibility ?? (PRIVATE_KINDS.has(dto.kind as MediaKind) ? 'private' : 'public');

    const media = await this.prisma.media.create({
      data: {
        id: mediaId,
        ownerId: accountId,
        kind: dto.kind as never, // Prisma enum
        bucketKey,
        contentType: dto.contentType,
        size: dto.size,
        status: 'pending',
        visibility: visibility as never,
        variants: {},
      },
    });

    const uploadUrl = await this.s3.presignPut(bucketKey, dto.contentType, dto.size, ttl);

    return {
      mediaId: media['id'] as string,
      uploadUrl,
      bucketKey,
      expiresIn: ttl,
    };
  }

  async finalize(accountId: string, mediaId: string): Promise<MediaResponse> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException();
    if ((media as Record<string, unknown>)['ownerId'] !== accountId) throw new ForbiddenException();
    if ((media as Record<string, unknown>)['status'] !== 'pending') {
      throw new BadRequestException('Media is not in pending status');
    }

    const bucketKey = (media as Record<string, unknown>)['bucketKey'] as string;
    const declaredContentType = (media as Record<string, unknown>)['contentType'] as string;
    const declaredSize = (media as Record<string, unknown>)['size'] as number;
    const kind = (media as Record<string, unknown>)['kind'] as MediaKind;
    const isPrivate = (media as Record<string, unknown>)['visibility'] === 'private';

    // Verify object exists and matches declared metadata
    let head: { contentType: string; size: number };
    try {
      head = await this.s3.headObject(bucketKey);
    } catch {
      await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
      throw new BadRequestException('Object not found in storage: upload may have failed');
    }

    const headBaseType = head.contentType.split(';')[0]?.trim() ?? '';
    if (headBaseType && headBaseType !== declaredContentType) {
      await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
      throw new BadRequestException('Content-type mismatch between declared and uploaded object');
    }

    // Re-validate size (trusting headObject over client claim) — per-kind cap.
    const maxBytes = maxBytesForKind(kind);
    if (head.size > maxBytes) {
      await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
      throw new BadRequestException(`Object exceeds max size of ${maxBytes} bytes`);
    }

    // CS-3 (2026-07-13): drawing-source formats (asset kind, octet-stream / format-specific type) are
    // stored as-is and marked ready WITHOUT downloading the (potentially hundreds-of-MB) proprietary
    // bytes — no magic gate (zip-shared/opaque magic is unreliable), no derivative. They stay private,
    // are never previewed inline, and are only ever served as a signed download. Validation is by
    // extension (at Asset registration) + size (above).
    if (kind === 'asset' && DRAWING_SOURCE_SET.has(declaredContentType)) {
      const readyDraw = await this.prisma.media.update({
        where: { id: mediaId },
        data: {
          status: 'ready',
          size: head.size || declaredSize,
          variants: { orig: isPrivate ? bucketKey : this.s3.publicUrl(bucketKey) } as never,
        },
      });
      return toMediaResponse(readyDraw as unknown as Record<string, unknown>);
    }

    // CS-3: asset-only formats — .docx (verify ZIP magic, enqueue HTML derivative off the request path)
    // and .psd (verify 8BPS magic, no derivative — libvips can't read PSD). Private → variants store
    // bucket keys (resolved via signedUrl at read time), never a public URL.
    if (declaredContentType === DOCX_CONTENT_TYPE || declaredContentType === PSD_CONTENT_TYPE) {
      const buffer = await this.s3.getObjectBuffer(bucketKey);
      const isDocx = declaredContentType === DOCX_CONTENT_TYPE;
      const magic = isDocx ? DOCX_ZIP_MAGIC : PSD_MAGIC;
      if (!buffer.subarray(0, magic.length).equals(magic)) {
        await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
        await this.s3.deleteObject(bucketKey);
        throw new BadRequestException('Ce document est invalide ou potentiellement dangereux.');
      }
      const readyDoc = await this.prisma.media.update({
        where: { id: mediaId },
        data: {
          status: 'ready',
          size: head.size || declaredSize,
          variants: { orig: isPrivate ? bucketKey : this.s3.publicUrl(bucketKey) } as never,
        },
      });
      if (isDocx) {
        await this.queue.enqueue(
          'image-processing',
          'docx-preview',
          { mediaId },
          { idempotencyKey: `docx-preview-${mediaId}` },
        );
      }
      return toMediaResponse(readyDoc as unknown as Record<string, unknown>);
    }

    // MC-4X §7: documents (PDF/TXT) skip sharp, but the client's declared content-type is NOT trusted.
    // Download the (≤10 MB) bytes, VERIFY the real content (PDF magic / plain-text is not disguised
    // markup or a NUL-heavy binary), then re-store. CS-3 asset docs render inline in a sandboxed viewer
    // (different origin), so they use Content-Disposition: inline; every other kind forces download.
    if ((DOCUMENT_ALLOWED_CONTENT_TYPES as readonly string[]).includes(declaredContentType)) {
      const buffer = await this.s3.getObjectBuffer(bucketKey);
      if (!isVerifiedDocument(buffer, declaredContentType)) {
        await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
        await this.s3.deleteObject(bucketKey);
        throw new BadRequestException('Ce document est invalide ou potentiellement dangereux.');
      }
      const disposition = kind === 'asset' ? 'inline' : 'attachment';
      await this.s3.putObject(bucketKey, buffer, declaredContentType, disposition);
      const readyDoc = await this.prisma.media.update({
        where: { id: mediaId },
        data: {
          status: 'ready',
          size: head.size || declaredSize,
          variants: { orig: isPrivate ? bucketKey : this.s3.publicUrl(bucketKey) } as never,
        },
      });
      return toMediaResponse(readyDoc as unknown as Record<string, unknown>);
    }

    // Download for dimension check + EXIF strip
    const buffer = await this.s3.getObjectBuffer(bucketKey);
    const metadata = await sharp(buffer).metadata();

    if (
      (metadata.width && metadata.width > MAX_IMAGE_DIMENSION) ||
      (metadata.height && metadata.height > MAX_IMAGE_DIMENSION)
    ) {
      await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
      throw new BadRequestException(`Image dimensions exceed ${MAX_IMAGE_DIMENSION}px`);
    }

    // BE-11: Strip EXIF by re-encoding with sharp (auto-rotates for EXIF orientation, no withMetadata = no EXIF)
    const { data: stripped, info } = await sharp(buffer).rotate().toBuffer({ resolveWithObject: true });
    await this.s3.putObject(bucketKey, stripped, declaredContentType);

    // Persist what is STORED: the stripped bytes' size (the upload's head size is stale once re-encoded; the
    // sources archive and the storage quota read it) and the dimensions after the EXIF rotation.
    const updated = await this.prisma.media.update({
      where: { id: mediaId },
      data: {
        width: info.width ?? metadata.width ?? null,
        height: info.height ?? metadata.height ?? null,
        size: stripped.length,
      },
    });

    // Enqueue image-processing job
    await this.queue.enqueue(
      'image-processing',
      'process-variants',
      { mediaId },
      { idempotencyKey: `media-variants-${mediaId}` },
    );

    return toMediaResponse(updated as unknown as Record<string, unknown>);
  }

  async signedUrl(accountId: string, mediaId: string): Promise<SignedUrlResponse> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException();

    const row = media as unknown as Record<string, unknown>;
    const ttl = SIGNED_URL_TTL();

    if (row['visibility'] === 'public') {
      // Public media: return CDN URL directly
      return { url: this.s3.publicUrl(row['bucketKey'] as string), expiresIn: ttl };
    }

    // Task 25: in « Voir en tant que » the Studio's private files stay viewable (the Studio is in scope); every other
    // private file never is: a message attachment (AD-11) or the person's documents and exports.
    if (row['kind'] !== 'asset') refuseInViewAs(row['kind'] === 'attachment' ? 'messages' : 'file');

    // Private: owner-gated, plus MC-9's exception — a message attachment is readable by any account that
    // participates in a conversation whose message references this mediaId (one query, no leak: a
    // non-participant/non-owner still gets 403). AD-11 subscriber checks layer on later.
    if (row['ownerId'] !== accountId) {
      const allowed =
        (row['kind'] === 'attachment' && (await this.isConversationAttachmentReadable(accountId, mediaId))) ||
        (row['kind'] === 'asset' && (await this.isProjectAssetReadable(accountId, mediaId)));
      if (!allowed) throw new ForbiddenException();
    }

    const url = await this.s3.presignGet(row['bucketKey'] as string, ttl);
    return { url, expiresIn: ttl };
  }

  /** MC-9: does `accountId` participate in a conversation whose message references this attachment? */
  private async isConversationAttachmentReadable(accountId: string, mediaId: string): Promise<boolean> {
    const msg = await this.prisma.message.findFirst({
      where: {
        attachmentIds: { has: mediaId },
        removedAt: null, // MC-10 × AD-5: a removed message's files are no longer served to participants
        conversation: { participants: { some: { accountId } } },
      },
      select: { id: true },
    });
    return msg !== null;
  }

  /** CS-3 (D3): is `accountId` a member (owner or WorkCreator) of a project owning an AssetVersion
   *  that references this media? Same membership predicate as isMemberOf, expressed in one query. */
  private async isProjectAssetReadable(accountId: string, mediaId: string): Promise<boolean> {
    const av = await this.prisma.assetVersion.findFirst({
      where: {
        mediaId,
        asset: {
          project: {
            deletedAt: null,
            OR: [{ ownerId: accountId }, { work: { creators: { some: { accountId, retiredAt: null } } } }],
          },
        },
      },
      select: { id: true },
    });
    return av !== null;
  }

  async getForOwner(accountId: string, mediaId: string): Promise<MediaResponse> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException();
    const row = media as unknown as Record<string, unknown>;
    if (row['ownerId'] !== accountId) throw new ForbiddenException();
    return toMediaResponse(row);
  }

  /** Called by ImageProcessingProcessor — generate variants with sharp, then set status=ready. */
  async processVariants(mediaId: string): Promise<void> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) return; // orphaned record — nothing to do

    const row = media as unknown as Record<string, unknown>;
    const bucketKey = row['bucketKey'] as string;
    const kind = row['kind'] as string;
    const ownerId = row['ownerId'] as string;
    const isPublic = row['visibility'] === 'public';

    const buffer = await this.s3.getObjectBuffer(bucketKey);

    const base = sharp(buffer);

    let thumbBuffer: Buffer;
    let webBuffer: Buffer;
    let avifBuffer: Buffer;

    if (kind === 'avatar') {
      // ponytail: square cover crop for avatars — fit:cover fills the square, never squishes
      thumbBuffer = await base.clone().resize(200, 200, { fit: 'cover' }).webp({ quality: 80 }).toBuffer();
      webBuffer = await base.clone().resize(400, 400, { fit: 'cover' }).webp({ quality: 85 }).toBuffer();
      avifBuffer = await base.clone().resize(400, 400, { fit: 'cover' }).avif({ quality: 60 }).toBuffer();
    } else {
      // Non-avatar: preserve aspect ratio
      thumbBuffer = await base.clone().resize(320, undefined, { withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
      webBuffer = await base.clone().resize(1280, undefined, { withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
      avifBuffer = await base.clone().resize(1280, undefined, { withoutEnlargement: true }).avif({ quality: 60 }).toBuffer();
    }

    const thumbKey = `${kind}/${ownerId}/${mediaId}/thumb.webp`;
    const webKey = `${kind}/${ownerId}/${mediaId}/web.webp`;
    const avifKey = `${kind}/${ownerId}/${mediaId}/web.avif`;

    await this.s3.putObject(thumbKey, thumbBuffer, 'image/webp');
    await this.s3.putObject(webKey, webBuffer, 'image/webp');
    await this.s3.putObject(avifKey, avifBuffer, 'image/avif');

    // For public media: store CDN URLs; for private: store bucket keys (resolved via signedUrl)
    const resolve = (key: string) => (isPublic ? this.s3.publicUrl(key) : key);

    const variants: MediaVariants = {
      orig: resolve(bucketKey),
      web: resolve(webKey),
      thumb: resolve(thumbKey),
      webp: resolve(webKey),
      avif: resolve(avifKey),
    };

    await this.prisma.media.update({
      where: { id: mediaId },
      data: { status: 'ready', variants: variants as never },
    });
  }

  /** CS-3 (B8): docx → sanitized viewable HTML derivative. Enqueued from finalize/from-url on the
   *  `image-processing` queue (job 'docx-preview'). Reads the .docx, converts with mammoth, sanitizes,
   *  caps at 500 KB, stores at asset/{ownerId}/{mediaId}/preview.html, records variants.preview. */
  async processDocxPreview(mediaId: string): Promise<void> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) return; // orphaned — nothing to do

    const row = media as unknown as Record<string, unknown>;
    const bucketKey = row['bucketKey'] as string;
    const ownerId = row['ownerId'] as string;

    const buffer = await this.s3.getObjectBuffer(bucketKey);
    // mammoth's default style map already keeps bold (<strong>), italic (<em>), headings (<h1..h6>)
    // and lists (<ul>/<ol>/<li>); its gaps are underline and Word's quote paragraph styles (which
    // default to plain <p>, so citations never render as <blockquote>). Map them here so the preview
    // shows citations. The custom map merges on top of the defaults, preserving the other semantics.
    const result = await mammoth.convertToHtml(
      { buffer },
      {
        styleMap: [
          'u => u',
          "p[style-name='Quote'] => blockquote",
          "p[style-name='Intense Quote'] => blockquote",
          "p[style-name='Block Text'] => blockquote",
          "p[style-name='Citation'] => blockquote",
        ],
      },
    );
    let html = sanitizeDocxHtml(result.value ?? '');
    if (Buffer.byteLength(html) > DOCX_PREVIEW_CAP) {
      html = Buffer.from(html).subarray(0, DOCX_PREVIEW_CAP).toString('utf8');
    }

    const previewKey = `asset/${ownerId}/${mediaId}/preview.html`;
    // 'attachment' disposition: this HTML is only ever read back by the API (B7), never served to a browser origin.
    await this.s3.putObject(previewKey, Buffer.from(html), 'text/html', 'attachment');

    const variants = { ...((row['variants'] as Record<string, string>) ?? {}), preview: previewKey };
    await this.prisma.media.update({ where: { id: mediaId }, data: { variants: variants as never } });
  }

  // ── F-14: RGPD helpers ────────────────────────────────────────────────────

  /**
   * Create a private archive Media row + upload buffer to S3.
   * Used by DataExportProcessor to store the user's .zip.
   * Bypasses image pipeline — server-side write, UPLOAD_ALLOWED_CONTENT_TYPES does not apply.
   */
  async createPrivateArchive(
    ownerId: string,
    buffer: Buffer,
    filename: string,
  ): Promise<{ mediaId: string }> {
    const mediaId = uuidv7(); // Media.id is a native uuid column — the storage key needs it before the row exists
    const bucketKey = `attachment/${ownerId}/${mediaId}.zip`;

    await this.s3.putObject(bucketKey, buffer, 'application/zip');

    const media = await this.prisma.media.create({
      data: {
        id: mediaId,
        ownerId,
        kind: 'attachment' as never,
        bucketKey,
        contentType: 'application/zip',
        size: buffer.length,
        status: 'ready' as never,
        visibility: 'private' as never,
        variants: {},
      },
    });

    void filename; // ponytail: filename is in the zip itself; bucket key carries the id
    return { mediaId: (media as unknown as Record<string, unknown>)['id'] as string };
  }

  /**
   * CS-9 5F exports: a generated file stored as a private, ready attachment of `ownerId` (signed download,
   * owner-gated by `signedUrl`). A buffer, or a file on disk streamed at its stat size; served with
   * `Content-Disposition: attachment` under `downloadName` (header-safe ASCII, it is built from a slug).
   * `jobId` tags the media with the job that made it (the orphan sweep reads it).
   */
  async createPrivateFile(
    ownerId: string,
    body: Buffer | { path: string },
    file: { contentType: string; ext: string; downloadName: string },
    jobId?: string,
  ): Promise<{ mediaId: string }> {
    const mediaId = uuidv7();
    const bucketKey = `attachment/${ownerId}/${mediaId}.${file.ext}`;
    const disposition = `attachment; filename="${file.downloadName.replace(/[^A-Za-z0-9._-]+/g, '_')}"`;
    let size: number;
    if (Buffer.isBuffer(body)) {
      size = body.length;
      await this.s3.putObject(bucketKey, body, file.contentType, disposition);
    } else {
      size = (await stat(body.path)).size;
      await this.s3.putObjectStream(bucketKey, createReadStream(body.path), size, file.contentType, disposition);
    }
    await this.prisma.media.create({
      data: {
        id: mediaId,
        ownerId,
        kind: 'attachment' as never,
        bucketKey,
        contentType: file.contentType,
        size,
        status: 'ready' as never,
        visibility: 'private' as never,
        variants: jobId ? { projectJob: jobId } : {},
      },
    });
    return { mediaId };
  }

  /**
   * CS-3 (B3): ingest a server-fetched buffer as a private `asset` Media (the one sanctioned exception
   * to "never proxy bytes" — from-url has no browser to presign for). Same magic-byte verification and
   * routing as finalize: images strip EXIF + enqueue variants, docx enqueues its HTML derivative, pdf/txt
   * store inline, psd stores as-is. Returns the ready media reference for the Asset registration.
   */
  async ingestAsset(
    ownerId: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<{ id: string; size: number; contentType: string }> {
    if (!(ASSET_ALLOWED_CONTENT_TYPES as readonly string[]).includes(contentType)) {
      throw new BadRequestException('Format non pris en charge');
    }
    const mediaId = uuidv7(); // Media.id is a native uuid column — the storage key needs it before the row exists
    const ext = extFromContentType(contentType);
    const bucketKey = `asset/${ownerId}/${mediaId}.${ext}`;
    const isImage = contentType.startsWith('image/') && contentType !== PSD_CONTENT_TYPE;

    let stored = buffer;
    let width: number | null = null;
    let height: number | null = null;

    if (isImage) {
      const metadata = await sharp(buffer).metadata();
      if ((metadata.width ?? 0) > MAX_IMAGE_DIMENSION || (metadata.height ?? 0) > MAX_IMAGE_DIMENSION) {
        throw new BadRequestException(`Image dimensions exceed ${MAX_IMAGE_DIMENSION}px`);
      }
      const out = await sharp(buffer).rotate().toBuffer({ resolveWithObject: true }); // strip EXIF
      stored = out.data;
      width = out.info.width ?? metadata.width ?? null; // after the EXIF rotation, like finalize
      height = out.info.height ?? metadata.height ?? null;
      await this.s3.putObject(bucketKey, stored, contentType);
    } else {
      // Verify magic bytes (client-supplied URL is not trusted).
      const ok =
        contentType === DOCX_CONTENT_TYPE
          ? buffer.subarray(0, DOCX_ZIP_MAGIC.length).equals(DOCX_ZIP_MAGIC)
          : contentType === PSD_CONTENT_TYPE
            ? buffer.subarray(0, PSD_MAGIC.length).equals(PSD_MAGIC)
            : isVerifiedDocument(buffer, contentType);
      if (!ok) throw new BadRequestException('Ce document est invalide ou potentiellement dangereux.');
      const disposition =
        contentType === DOCX_CONTENT_TYPE || contentType === 'text/html'
          ? 'attachment' // CS-4: never render a stored scenario HTML inline on a direct signed-URL open
          : contentType === PSD_CONTENT_TYPE
            ? undefined
            : 'inline';
      await this.s3.putObject(bucketKey, buffer, contentType, disposition);
    }

    await this.prisma.media.create({
      data: {
        id: mediaId,
        ownerId,
        kind: 'asset' as never,
        bucketKey,
        contentType,
        size: stored.length,
        width,
        height,
        status: 'ready' as never,
        visibility: 'private' as never,
        variants: { orig: bucketKey } as never,
      },
    });

    if (isImage) {
      await this.queue.enqueue('image-processing', 'process-variants', { mediaId }, { idempotencyKey: `media-variants-${mediaId}` });
    } else if (contentType === DOCX_CONTENT_TYPE) {
      await this.queue.enqueue('image-processing', 'docx-preview', { mediaId }, { idempotencyKey: `docx-preview-${mediaId}` });
    }

    return { id: mediaId, size: stored.length, contentType };
  }

  /**
   * Delete a single Media row: best-effort S3 delete (main + variant keys) + DB row delete.
   * Used by export purge (PrivacyService.getExport lazy-expire + purgeExpiredExports).
   */
  async deleteMediaById(mediaId: string): Promise<void> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) return;

    const row = media as unknown as Record<string, unknown>;
    const bucketKey = row['bucketKey'] as string;
    const kind = row['kind'] as string;
    const ownerId = row['ownerId'] as string;

    // Best-effort: main key + image variant keys (may not exist for non-image kinds)
    await this.s3.deleteObject(bucketKey).catch(() => {});
    await this.s3.deleteObject(`${kind}/${ownerId}/${mediaId}/thumb.webp`).catch(() => {});
    await this.s3.deleteObject(`${kind}/${ownerId}/${mediaId}/web.webp`).catch(() => {});
    await this.s3.deleteObject(`${kind}/${ownerId}/${mediaId}/web.avif`).catch(() => {});

    await this.prisma.media.deleteMany({ where: { id: mediaId } });
  }

  /**
   * F-14 erasure: the owner's media that are its alone, as a `where` (PERSONAL_MEDIA_KINDS minus the
   * attachments a message still references). Only its own messages can carry its uploads (MC-9 send checks
   * the owner), so the scan is by sender, on the indexed senderId.
   */
  async personalMediaWhere(ownerId: string) {
    const sent = await this.prisma.message.findMany({ where: { senderId: ownerId, attachmentIds: { isEmpty: false } }, select: { attachmentIds: true } });
    return { ownerId, kind: { in: PERSONAL_MEDIA_KINDS }, id: { notIn: sent.flatMap((m) => m.attachmentIds) } };
  }

  /**
   * F-14 erasure: delete the owner's PERSONAL media (rows + S3 bytes, best-effort), never its work.
   * Used by AccountErasureProcessor as the S3 step before the DB transaction.
   */
  async deletePersonalMedia(ownerId: string): Promise<void> {
    const rows = await this.prisma.media.findMany({ where: await this.personalMediaWhere(ownerId) });
    if (rows.length === 0) return;

    for (const row of rows) {
      const r = row as unknown as Record<string, unknown>;
      const key = r['bucketKey'] as string;
      const id = r['id'] as string;
      const kind = r['kind'] as string;
      // main + known variant keys — best-effort
      await this.s3.deleteObject(key).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/thumb.webp`).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/web.webp`).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/web.avif`).catch(() => {});
    }

    await this.prisma.media.deleteMany({
      where: { id: { in: rows.map((r) => (r as unknown as Record<string, unknown>)['id'] as string) } },
    });
  }

  /**
   * Delete all avatar Media rows for an owner, plus their S3 objects (main + variant keys).
   * Pass exceptId to skip the newly-set media when called from setAvatar.
   * Best-effort S3 deletes — DB rows are always removed.
   * Task 35: `kind` 'house_logo' does the same for a publisher's replaced or removed house logo.
   */
  async deleteOwnerAvatarMedia(ownerId: string, exceptId?: string, kind: 'avatar' | 'house_logo' = 'avatar'): Promise<void> {
    const where = {
      ownerId,
      kind: kind as never,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    };

    const rows = await this.prisma.media.findMany({ where });
    if (rows.length === 0) return;

    for (const row of rows) {
      const r = row as unknown as Record<string, unknown>;
      const key = r['bucketKey'] as string;
      const id = r['id'] as string;
      // main + known variant keys — best-effort (keys may not exist if status=pending)
      await this.s3.deleteObject(key).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/thumb.webp`).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/web.webp`).catch(() => {});
      await this.s3.deleteObject(`${kind}/${ownerId}/${id}/web.avif`).catch(() => {});
    }

    await this.prisma.media.deleteMany({
      where: { id: { in: rows.map((r) => (r as unknown as Record<string, unknown>)['id'] as string) } },
    });
  }

  /**
   * Scheduled hourly (image-processing) and nightly (F-25 maintenance): delete un-finalized pending
   * media older than 1 hour + best-effort S3 cleanup. Bounded since F-25 — the unbounded findMany
   * loaded every orphan into memory and held the worker for as long as S3 took.
   * @returns how many rows were deleted this run.
   */
  async cleanupOrphans(): Promise<number> {
    const cutoff = new Date(Date.now() - 60 * 60 * 1000);
    return sweepPaged<{ id: string; bucketKey: string }>(
      (cursor) =>
        this.prisma.media.findMany({
          where: { status: 'pending', createdAt: { lt: cutoff }, ...afterCursor(cursor) },
          take: SWEEP_PAGE,
          orderBy: { id: 'asc' },
        }) as unknown as Promise<{ id: string; bucketKey: string }[]>,
      async (rows) => {
        // B12: object first, row second.
        for (const m of rows) {
          await this.s3.deleteObject(m.bucketKey).catch(() => {});
        }
        const { count } = await this.prisma.media.deleteMany({
          where: { id: { in: rows.map((m) => m.id) } },
        });
        return count;
      },
    );
  }
}
