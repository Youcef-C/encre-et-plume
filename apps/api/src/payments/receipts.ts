import type { PrismaClient } from '@prisma/client';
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

type Line = { text: string; size: number; bold?: boolean; gap?: number };

/** VAT is printed only when it was computed: no « TTC » claim without it (finance to confirm the treatment). */
const amountLines = (amountCents: number, vatCents: number | null): Line[] =>
  vatCents === null
    ? [{ text: `Montant payé : ${eurosLabel(amountCents)}`, size: 12, bold: true, gap: 24 }]
    : [
        { text: `Montant TTC : ${eurosLabel(amountCents)}`, size: 12, bold: true, gap: 24 },
        { text: `dont TVA : ${eurosLabel(vatCents)}`, size: 11 },
      ];

const footer = (issuer: string, legalUrl: string | null): Line[] => [
  ...issuer.split('\n').map((text, i) => ({ text, size: 9, ...(i === 0 && { gap: 44 }) })),
  ...(legalUrl ? [{ text: `Mentions légales : ${legalUrl}`, size: 9 }] : []),
];

/**
 * MR-7: the receipt, a one-page PDF rendered ONLY from what was frozen when it was issued; a refund never edits it (it has
 * its credit note). ponytail: a hand-written PDF 1.4 (two standard fonts, WinAnsi text) instead of a PDF library: a
 * receipt is a dozen lines of text. Characters outside WinAnsi (a Japanese title) print as « ? » until a Unicode font is
 * embedded (fix round 1: held, see the report).
 */
export function receiptPdf(r: ReceiptData): Buffer {
  return pdfDocument(`Reçu ${receiptNumberLabel(r.receiptNumber)}`, [
    { text: 'ENCRE & PLUME', size: 20, bold: true },
    { text: 'Reçu de paiement', size: 14, bold: true, gap: 30 },
    { text: `Reçu n° ${receiptNumberLabel(r.receiptNumber)}`, size: 11, bold: true, gap: 30 },
    { text: `Date du paiement : ${frenchDate(r.paidAt)}`, size: 11 },
    ...wrap(`Description : ${r.description}`, 80).map((text) => ({ text, size: 11 })),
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

export function creditNotePdf(c: CreditNoteData): Buffer {
  return pdfDocument(`Avoir ${creditNoteNumberLabel(c.creditNoteNumber)}`, [
    { text: 'ENCRE & PLUME', size: 20, bold: true },
    { text: 'Avoir', size: 14, bold: true, gap: 30 },
    { text: `Avoir n° ${creditNoteNumberLabel(c.creditNoteNumber)}`, size: 11, bold: true, gap: 30 },
    { text: `Date : ${frenchDate(c.settledAt)}`, size: 11 },
    { text: `Se rapporte au reçu n° ${receiptNumberLabel(c.receipt.receiptNumber)} du ${frenchDate(c.receipt.paidAt)}`, size: 11 },
    ...wrap(`Objet : remboursement, ${c.receipt.description}`, 80).map((text) => ({ text, size: 11 })),
    { text: `Montant remboursé : ${eurosLabel(c.amountCents)}`, size: 12, bold: true, gap: 24 },
    ...footer(c.receipt.issuer, c.receipt.legalUrl),
  ]);
}

function pdfDocument(title: string, lines: Line[]): Buffer {
  let y = 790;
  const ops = lines.map((l) => {
    y -= l.gap ?? l.size + 7;
    return Buffer.concat([Buffer.from(`BT /${l.bold ? 'F2' : 'F1'} ${l.size} Tf 56 ${y} Td (`), pdfText(l.text), Buffer.from(') Tj ET\n')]);
  });
  const content = Buffer.concat(ops);
  const objects: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
    Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`), content, Buffer.from('endstream')]),
    Buffer.concat([Buffer.from('<< /Title ('), pdfText(title), Buffer.from(') /Producer (Encre & Plume) >>')]),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    const obj = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    offsets.push(at);
    parts.push(obj);
    at += obj.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** The few characters of French text outside Latin-1 that WinAnsi (cp1252) holds; anything else becomes « ? ». */
const CP1252: Record<string, number> = { '€': 0x80, '‚': 0x82, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, 'Œ': 0x8c, 'œ': 0x9c };

/** A PDF literal string's bytes: WinAnsi, with « ( ) \ » escaped (French spaces from toLocaleString are plain spaces). */
function pdfText(s: string): Buffer {
  const out: number[] = [];
  for (const ch of s.replace(/[  ]/g, ' ')) {
    const code = CP1252[ch] ?? (ch.codePointAt(0)! < 256 ? ch.codePointAt(0)! : 0x3f);
    if (code === 0x28 || code === 0x29 || code === 0x5c) out.push(0x5c);
    out.push(code);
  }
  return Buffer.from(out);
}

/** Word wrap at `width` characters (Helvetica 11 pt fits about 85 on the page). */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + word.length + 1 > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...out, line] : out;
}
