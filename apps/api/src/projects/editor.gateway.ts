import { Injectable, Logger } from '@nestjs/common';
import {
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { EDITOR_WS_EVENTS } from '@encre-et-plume/shared';
import type { CaseCommentDto, WsEditorJoin, WsEditorUpdate, WsEditorAwareness, WsEditorStateResponse } from '@encre-et-plume/shared';
import { RedisService } from '../redis/redis.service';
import { PrismaService } from '../prisma/prisma.service';
import { addScenarioContributor } from './scenario-compaction';
import { verifySessionToken, viewAsActive } from '../auth/session-token';
import { suspendedKey } from '../accounts/sanction';
import { isMemberOf } from './projects.service';
import { GROUP_GATE_CREATORS, hasGroupPermission } from './members.service';

/** Parse a single cookie value from a raw Cookie header (mirrors MessagingGateway — no dep). */
function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return undefined;
}

function webOrigins(): string[] {
  return (process.env['WEB_ORIGIN'] ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

const pageRoom = (pageId: string) => `editor:page:${pageId}`;
/**
 * CS-10 / AD-13: only a socket that joined with « Écriture » (and is not suspended) is a source of document
 * content: its updates AND its full-state answers. Fails closed: a socket whose flag was never set writes nothing.
 * Awareness (presence, cursors, selections) is not document state and stays open to read-only members.
 */
const mayWrite = (socket: Socket) => socket.data['canWrite'] === true;
const assetRoom = (assetId: string) => `editor:asset:${assetId}`;

/**
 * CS-4 collaborative editor gateway. A SEPARATE namespace ('/editor') on the SAME socket.io server as
 * MessagingGateway — same HTTP port, same Redis adapter (wired in main.ts) so editor events fan out
 * across N stateless instances. Same `ep_session` cookie handshake + fail-closed auth.
 *
 * The server holds NO Yjs document: Postgres is the shared memory. CRDT/awareness payloads are opaque
 * base64 relayed verbatim (never decoded). A joiner reads persisted `ydocState` + pending `ScenarioUpdate`
 * rows AFTER joining (so nothing is missed) and also broadcasts a state-request to any live peer.
 */
@Injectable()
@WebSocketGateway({ namespace: 'editor', cors: { origin: webOrigins(), credentials: true } })
export class EditorGateway implements OnGatewayInit {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(EditorGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  // Regression fix (2026-07-15): auth used to run in `handleConnection` (an `OnGatewayConnection`
  // lifecycle hook), which Socket.IO does NOT await before dispatching that SAME socket's first
  // message — the client emits `editor:join` immediately on 'connect' (editor-collab.ts), which could
  // reach `handleJoin` before this async check finished setting `socket.data.accountId`, silently
  // dropping the join forever (no client-side retry/timeout) — reproduced live as a two-context test
  // stuck at "1 en ligne" for 60s+ straight. Socket.IO connection MIDDLEWARE (`server.use`) IS awaited
  // before 'connection'/any message fires for that socket, closing the race at its source.
  afterInit(server: Server): void {
    server.use((socket, next) => void this.authenticate(socket as Socket, next));
  }

  async authenticate(socket: Socket, next: (err?: Error) => void): Promise<void> {
    const token = readCookie(socket.handshake.headers.cookie, 'ep_session');
    if (!token) return next(new Error('unauthorized'));
    let verified;
    try {
      verified = await verifySessionToken(this.jwt, this.redis, token);
      // Task 25: a session viewing the site as someone gets no socket (no update or awareness as the person).
      if (verified && (await viewAsActive(this.redis, verified.jti))) verified = null;
    } catch {
      return next(new Error('unauthorized')); // Redis outage → fail closed
    }
    if (!verified) return next(new Error('unauthorized'));
    socket.data['accountId'] = verified.accountId;
    await socket.join(`user:${verified.accountId}`); // AD-6: a ban disconnects every socket of the person
    next();
  }

  @SubscribeMessage(EDITOR_WS_EVENTS.join)
  async handleJoin(@ConnectedSocket() socket: Socket, @MessageBody() body: WsEditorJoin): Promise<void> {
    const accountId = socket.data['accountId'] as string | undefined;
    if (!accountId || (!body?.pageId && !body?.chapterId)) return;

    // The project gates come from the planche — or, Studio 2B, from the chapter (via its work).
    const scope = body.pageId ? await this.pageScope(body.pageId) : await this.chapterScope(body.chapterId!);
    // Membership gate — a non-member never joins the room (silent, no existence probe).
    if (!scope || !isMemberOf(scope.project as never, accountId)) return;
    // CS-10 write gate — a member without « Écriture » joins read-only (presence still works).
    // AD-13: a suspended account is read-only here too (strict read: a Redis outage fails closed).
    let canWrite = hasGroupPermission(scope.project as never, accountId, 'ecriture');
    canWrite &&= (await this.redis.getOrThrow(suspendedKey(accountId))) === null;
    socket.data['canWrite'] = canWrite;

    // D9 — explicit assetId opens a CHOSEN scenario/texte asset room. Invalid (foreign project / wrong
    // type) → silently drop the join (same no-leak rule as the REST resolver).
    let asset: { id: string } | null;
    if (body.assetId) {
      asset = await this.prisma.asset.findFirst({
        where: { id: body.assetId, projectId: scope.projectId, type: { in: ['scenario', 'texte'] } },
        select: { id: true },
      });
      if (!asset) return;
    } else if (body.pageId) {
      asset = await this.findLinkedScenarioAsset(body.pageId);
    } else {
      // The chapter scenario is created by its first GET; until then there is nothing to join.
      asset = await this.prisma.asset.findFirst({ where: { chapterId: body.chapterId!, kind: 'scenario' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
      if (!asset) return;
    }
    const room = asset ? assetRoom(asset.id) : pageRoom(body.pageId!);
    socket.data['editorRoom'] = room;
    await socket.join(room);

    // Read persisted state AFTER joining so no concurrent live update is missed.
    let ydocState: string | null = null;
    let updates: string[] = [];
    if (asset) {
      const doc = await this.prisma.scenarioDocument.findUnique({
        where: { assetId: asset.id },
        select: { id: true, ydocState: true, updates: { select: { update: true }, orderBy: { createdAt: 'asc' } } },
      });
      if (doc) {
        ydocState = Buffer.from(doc.ydocState).toString('base64');
        updates = doc.updates.map((u) => Buffer.from(u.update).toString('base64'));
      }
    }
    const peers = (await this.server.in(room).fetchSockets()).length;
    socket.emit(EDITOR_WS_EVENTS.sync, { ydocState, updates, initialHtml: null, peers, canWrite });
    // Ask any live peer for its full encoded state (covers the DB-read → live-edit window).
    socket.to(room).emit(EDITOR_WS_EVENTS.stateRequest, {});
  }

  @SubscribeMessage(EDITOR_WS_EVENTS.update)
  async handleUpdate(@ConnectedSocket() socket: Socket, @MessageBody() body: WsEditorUpdate): Promise<void> {
    const room = socket.data['editorRoom'] as string | undefined;
    if (!room || !body?.u) return;
    // CS-10: a read-only member's edits are dropped server-side (never trust the client's editable flag).
    if (!mayWrite(socket)) return;
    socket.to(room).emit(EDITOR_WS_EVENTS.update, { u: body.u }); // relay to peers (not sender)
    // Append to the pending log when materialized (room is editor:asset:<id>). Fire-and-forget: a lost
    // row is recovered by peer sync / the next autosave.
    if (room.startsWith('editor:asset:')) {
      const assetId = room.slice('editor:asset:'.length);
      this.appendUpdate(assetId, body.u, socket).catch((e) => this.logger.debug(`update append skipped: ${(e as Error).message}`));
    }
  }

  @SubscribeMessage(EDITOR_WS_EVENTS.awareness)
  handleAwareness(@ConnectedSocket() socket: Socket, @MessageBody() body: WsEditorAwareness): void {
    const room = socket.data['editorRoom'] as string | undefined;
    if (!room || !body?.a) return;
    socket.to(room).emit(EDITOR_WS_EVENTS.awareness, { a: body.a }); // presence/cursors/selections/typing all ride awareness
  }

  @SubscribeMessage(EDITOR_WS_EVENTS.stateResponse)
  handleStateResponse(@ConnectedSocket() socket: Socket, @MessageBody() body: WsEditorStateResponse): void {
    const room = socket.data['editorRoom'] as string | undefined;
    if (!room || !body?.s || !mayWrite(socket)) return; // a full Y state is document content: writers only
    socket.to(room).emit(EDITOR_WS_EVENTS.stateResponse, { s: body.s }); // peer seeding/freshness
  }

  /** Called by the service after first save: tell pre-materialization clients to rejoin the asset room. */
  emitMaterialized(pageId: string, assetId: string): void {
    if (!this.server) return; // worker context — best-effort
    this.server.to(pageRoom(pageId)).emit(EDITOR_WS_EVENTS.materialized, { assetId });
  }

  /** Called by the service after a comment commits: broadcast it to the document room. */
  emitComment(assetId: string, comment: CaseCommentDto): void {
    if (!this.server) return;
    this.server.to(assetRoom(assetId)).emit(EDITOR_WS_EVENTS.comment, { comment });
  }

  /** CS-15 — called by the service after a comment delete commits: peers drop it live. */
  emitCommentDeleted(assetId: string, id: string): void {
    if (!this.server) return;
    this.server.to(assetRoom(assetId)).emit(EDITOR_WS_EVENTS.commentDeleted, { id });
  }

  private async appendUpdate(assetId: string, u: string, socket: Socket): Promise<void> {
    // CS-16: nothing persists into a soft-deleted project, even from a socket that joined before the delete.
    const doc = await this.prisma.scenarioDocument.findUnique({ where: { assetId, asset: { project: { deletedAt: null } } }, select: { id: true } });
    if (!doc) return;
    // CS-12: who wrote in the draft, once per socket and document, remembered only once the write succeeded. A
    // failure is logged and retried on the next update, and never costs the update its row: a collaborator's writing
    // is kept whatever happens. (« Dupliquer » does not rely on this record alone: see project-duplicate.ts.)
    const recorded = ((socket.data['contributedTo'] as Set<string> | undefined) ??= new Set<string>());
    const accountId = socket.data['accountId'] as string | undefined;
    if (accountId && !recorded.has(doc.id)) {
      try {
        await addScenarioContributor(this.prisma, doc.id, accountId);
        recorded.add(doc.id);
      } catch (e) {
        this.logger.warn(`contributor not recorded for document ${doc.id}, retried on the next update: ${(e as Error).message}`);
      }
    }
    await this.prisma.scenarioUpdate.create({ data: { documentId: doc.id, update: Buffer.from(u, 'base64') } });
  }

  private static readonly GATE = {
    ownerId: true,
    deletedAt: true,
    work: { select: { creators: GROUP_GATE_CREATORS } },
  } as const;

  private async pageScope(pageId: string) {
    const page = await this.prisma.page.findUnique({ where: { id: pageId, project: { deletedAt: null } }, select: { projectId: true, project: { select: EditorGateway.GATE } } });
    return page ? { projectId: page.projectId, project: page.project } : null;
  }

  private async chapterScope(chapterId: string) {
    const chapter = await this.prisma.chapter.findUnique({ where: { id: chapterId }, select: { workId: true } });
    const project = chapter ? await this.prisma.project.findFirst({ where: { workId: chapter.workId, deletedAt: null }, select: { id: true, ...EditorGateway.GATE } }) : null;
    return project ? { projectId: project.id, project } : null;
  }

  /** First scenario link (createdAt asc); falls back to a texte link — mirrors the modal's Scénario section. */
  private async findLinkedScenarioAsset(pageId: string): Promise<{ id: string } | null> {
    for (const type of ['scenario', 'texte'] as const) {
      const link = await this.prisma.assetPageLink.findFirst({
        where: { pageId, asset: { type } },
        orderBy: { createdAt: 'asc' },
        select: { asset: { select: { id: true } } },
      });
      if (link) return link.asset;
    }
    return null;
  }
}
