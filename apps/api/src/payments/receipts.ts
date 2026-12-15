import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { creditNoteNumberLabel, paymentLabel, receiptNumberLabel, type PaymentKind } from '@encre-et-plume/shared';
import { eurosLabel } from './refunds';

export const frenchDate = (d: Date) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });

/** Who each payment went to, as the payer saw it: the work's title, or the creator's name (MR-4 « Mes abonnements » alike). */
export async function recipientsOf(prisma: Pick<PrismaClient, 'work' | 'account'>, rows: { scope: string; scopeId: string }[]): Promise<Map<string, string>> {
  const ids = (scope: string) => [...new Set(rows.filter((r) => r.scope === scope).map((r) => r.scopeId))];
  const [workIds, accountIds] = [ids('project'), ids('profile')];
  const [works, accounts] = await Promise.all([
    workIds.length ? prisma.work.findMany({ where: { id: { in: workIds } }, select: { id: true, title: true } }) : [],
    accountIds.length ? prisma.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true } }) : [],
  ]);
  return new Map<string, string>([...works.map((w) => [w.id, w.title] as const), ...accounts.map((a) => [a.id, a.displayName] as const)]);
}

/** « Abonnement, palier Mécène : Lames de Brume » (frozen on the receipt when it is issued, and in its e-mail). */
export const paymentDescription = (p: { kind: PaymentKind; tierName: string | null; recipient: string | null }) =>
  p.recipient ? `${paymentLabel(p)} : ${p.recipient}` : paymentLabel(p);

/** A receipt as it was issued (Payment's frozen columns): no payer name (B2C: not required; erasure has nothing to scrub). */
export interface ReceiptData {
  receiptNumber: number;
  paidAt: Date;
  description: string;
  amountCents: number;
  vatCents: number | null;
  issuer: string;
  legalUrl: string | null;
}

export const receiptFileName = (n: number) => `recu-${receiptNumberLabel(n)}.pdf`;
export const creditNoteFileName = (n: number) => `avoir-${creditNoteNumberLabel(n)}.pdf`;

type Line = { text: string; size: number; gap?: number };

/**
 * Zen Kaku Gothic New (SIL OFL 1.1, assets/fonts/OFL.txt): the app's body face, which also covers Japanese. The build
 * copies assets/ into dist/assets (nest-cli.json), so dist ships it; from src/ (tests) it is the package's own assets/.
 */
const FONT_FILE = join('assets', 'fonts', 'ZenKakuGothicNew-Regular.ttf');
export const RECEIPT_FONT_PATH = [resolve(__dirname, '..', FONT_FILE), resolve(__dirname, '..', '..', FONT_FILE)].find((p) => existsSync(p)) ?? resolve(__dirname, '..', FONT_FILE);

/** Boot check (PaymentsModule): an API or worker without the receipt font fails to start, never at a payer's download. */
export function assertReceiptFont(path = RECEIPT_FONT_PATH): void {
  if (existsSync(path)) return;
  const message = `receipt font missing at ${path}: the build must copy apps/api/assets into dist/assets (nest-cli.json)`;
  new Logger('Receipts').error(message);
  throw new Error(message);
}
let fontBytes: Buffer | null = null;
const font = () => (fontBytes ??= readFileSync(RECEIPT_FONT_PATH));
/** The same face for the other generated PDFs (CS-9 exports), read once. */
export const bodyFontBytes = (): Buffer => font();

type GlyphSubset = { glyf: Uint8Array[]; offset: number; _addGlyph(gid: number): number };
const PADDED = Symbol('padded');
/**
 * ponytail: @pdf-lib/fontkit 1.1.1 (pinned exactly in package.json: this patches its internals) has a TrueType subsetter
 * that copies each glyph's bytes as they are, and writes the subset's
 * `loca` in its short form (offsets halved) when it is small: a glyph of an odd length (this font has many) shifts every
 * glyph after it by a byte, and most of the subset renders blank. Each glyph is padded to an even length here, the
 * TrueType rule for short offsets (trailing glyph bytes are ignored). Patched once, on the subsetter's prototype; drop it
 * when fontkit pads its glyphs itself.
 */
export function padSubsetGlyphs(): void {
  const proto = Object.getPrototypeOf(fontkit.create(new Uint8Array(font())).createSubset()) as GlyphSubset & { [PADDED]?: true };
  if (proto[PADDED]) return;
  const addGlyph = proto._addGlyph;
  proto._addGlyph = function (this: GlyphSubset, gid: number) {
    const index = addGlyph.call(this, gid);
    const bytes = this.glyf[index];
    if (bytes.length % 2) {
      // fontkit's own Buffer class (its encoder takes nothing else), one zero byte longer.
      const Bytes = bytes.constructor as typeof Buffer;
      this.glyf[index] = Bytes.concat([bytes, Bytes.alloc(1)]);
      this.offset += 1;
    }
    return index;
  };
  proto[PADDED] = true;
}
let padded = false;

/** VAT is printed only when it was computed: no « TTC » claim without it (finance to confirm the treatment). */
const amountLines = (amountCents: number, vatCents: number | null): Line[] =>
  vatCents === null
    ? [{ text: `Montant payé : ${eurosLabel(amountCents)}`, size: 12, gap: 24 }]
    : [
        { text: `Montant TTC : ${eurosLabel(amountCents)}`, size: 12, gap: 24 },
        { text: `dont TVA : ${eurosLabel(vatCents)}`, size: 11 },
      ];

const footer = (issuer: string, legalUrl: string | null): Line[] => [
  ...issuer.split('\n').map((text, i) => ({ text, size: 9, ...(i === 0 && { gap: 44 }) })),
  ...(legalUrl ? [{ text: `Mentions légales : ${legalUrl}`, size: 9 }] : []),
];

/**
 * MR-7: the receipt, a one-page PDF rendered ONLY from what was frozen when it was issued; a refund never edits it (it has
 * its credit note).
 */
export function receiptPdf(r: ReceiptData): Promise<Buffer> {
  return pdfDocument(`Reçu ${receiptNumberLabel(r.receiptNumber)}`, [
    { text: 'ENCRE & PLUME', size: 20 },
    { text: 'Reçu de paiement', size: 14, gap: 30 },
    { text: `Reçu n° ${receiptNumberLabel(r.receiptNumber)}`, size: 11, gap: 30 },
    { text: `Date du paiement : ${frenchDate(r.paidAt)}`, size: 11 },
    { text: `Description : ${r.description}`, size: 11 },
    ...amountLines(r.amountCents, r.vatCents),
    ...footer(r.issuer, r.legalUrl),
  ]);
}

/** A refund's own document (« avoir »): its number on its own sequence, its date, the receipt it relates to, the amount back. */
export interface CreditNoteData {
  creditNoteNumber: number;
  settledAt: Date;
  amountCents: number;
  receipt: Pick<ReceiptData, 'receiptNumber' | 'paidAt' | 'description' | 'issuer' | 'legalUrl'>;
}

export function creditNotePdf(c: CreditNoteData): Promise<Buffer> {
  return pdfDocument(`Avoir ${creditNoteNumberLabel(c.creditNoteNumber)}`, [
    { text: 'ENCRE & PLUME', size: 20 },
    { text: 'Avoir', size: 14, gap: 30 },
    { text: `Avoir n° ${creditNoteNumberLabel(c.creditNoteNumber)}`, size: 11, gap: 30 },
    { text: `Date : ${frenchDate(c.settledAt)}`, size: 11 },
    { text: `Se rapporte au reçu n° ${receiptNumberLabel(c.receipt.receiptNumber)} du ${frenchDate(c.receipt.paidAt)}`, size: 11 },
    { text: `Objet : remboursement, ${c.receipt.description}`, size: 11 },
    { text: `Montant remboursé : ${eurosLabel(c.amountCents)}`, size: 12, gap: 24 },
    ...footer(c.receipt.issuer, c.receipt.legalUrl),
  ]);
}

const PAGE = { width: 595, height: 842, margin: 56 };
const INK = rgb(0.086, 0.075, 0.059); // #16130f

/**
 * One A4 page of lines, in the embedded font SUBSET to the glyphs used (a receipt is a few dozen KB, not the 2.3 MB font).
 * Each line wraps to the page width as measured in that font. ponytail: one page; a receipt is a dozen lines.
 */
async function pdfDocument(title: string, lines: Line[]): Promise<Buffer> {
  if (!padded) {
    padSubsetGlyphs();
    padded = true;
  }
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const face = await doc.embedFont(font(), { subset: true });
  doc.setTitle(title);
  doc.setProducer('Encre & Plume');
  doc.setCreator('Encre & Plume');
  const page = doc.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - 52;
  for (const l of lines) {
    // French number formatting puts narrow no-break spaces in amounts (« 1 234,56 € »): the font has no glyph for them.
    const shown = l.text.replace(/[\u202f\u00a0]/g, ' ');
    wrap(face, shown, l.size, PAGE.width - 2 * PAGE.margin).forEach((text, i) => {
      y -= i === 0 ? (l.gap ?? l.size + 7) : l.size + 5;
      page.drawText(text, { x: PAGE.margin, y, size: l.size, font: face, color: INK });
    });
  }
  return Buffer.from(await doc.save());
}

/**
 * Breaks `text` into lines no wider than `width` at `size` in `face`: between words, and inside a run with no space (a
 * Japanese title, a long URL) between characters.
 */
function wrap(face: PDFFont, text: string, size: number, width: number): string[] {
  const fits = (t: string) => face.widthOfTextAtSize(t, size) <= width;
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) out.push(line);
    line = '';
    for (const ch of word) {
      if (fits(line + ch)) line += ch;
      else {
        out.push(line);
        line = ch;
      }
    }
  }
  return line ? [...out, line] : out;
}
