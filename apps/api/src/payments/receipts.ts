import type { PrismaClient } from '@prisma/client';
import { paymentLabel, receiptNumberLabel, type PaymentKind } from '@encre-et-plume/shared';
import { webOrigin } from './payment-provider';
import { eurosLabel } from './refunds';

/**
 * The platform as the receipt names it (F-13 « Mentions légales », legal/mentions-legales.md, article 1: keep in step).
 * The receipt links the full notice.
 */
const ISSUER = ['Encre & Plume, service édité par CAPELLA SE - FZCO', 'IFZA Business Park, DDP, PO Box 342001, Dubaï, Émirats arabes unis'];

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

/** « Abonnement, palier Mécène : Lames de Brume » (the receipt's and the e-mail's description). */
export const paymentDescription = (p: { kind: PaymentKind; tierName: string | null; recipient: string | null }) =>
  p.recipient ? `${paymentLabel(p)} : ${p.recipient}` : paymentLabel(p);

export interface ReceiptData {
  receiptNumber: number;
  paidAt: Date;
  payerName: string;
  description: string;
  amountCents: number;
  vatCents: number | null;
  refundedCents: number;
}

export const receiptFileName = (n: number) => `recu-${receiptNumberLabel(n)}.pdf`;

/**
 * MR-7: the receipt, a one-page PDF rebuilt from the payment row on every download (the row never changes once paid,
 * but for its refunds, which the receipt states). ponytail: a hand-written PDF 1.4 (two standard fonts, WinAnsi text)
 * instead of a PDF library: a receipt is a dozen lines of text. Add a library when a receipt needs a logo or a table.
 */
export function receiptPdf(r: ReceiptData): Buffer {
  const lines: { text: string; size: number; bold?: boolean; gap?: number }[] = [
    { text: 'ENCRE & PLUME', size: 20, bold: true },
    { text: 'Reçu de paiement', size: 14, bold: true, gap: 30 },
    { text: `Reçu n° ${receiptNumberLabel(r.receiptNumber)}`, size: 11, bold: true, gap: 30 },
    { text: `Date du paiement : ${frenchDate(r.paidAt)}`, size: 11 },
    { text: `Payé par : ${r.payerName}`, size: 11 },
    ...wrap(`Description : ${r.description}`, 80).map((text) => ({ text, size: 11 })),
    { text: `Montant TTC : ${eurosLabel(r.amountCents)}`, size: 12, bold: true, gap: 24 },
    ...(r.vatCents !== null ? [{ text: `dont TVA : ${eurosLabel(r.vatCents)}`, size: 11 }] : []),
    ...(r.refundedCents > 0 ? [{ text: `Montant remboursé : ${eurosLabel(r.refundedCents)}`, size: 11 }] : []),
    { text: ISSUER[0], size: 9, gap: 44 },
    { text: ISSUER[1], size: 9 },
    { text: `Mentions légales : ${webOrigin()}/mentions-legales`, size: 9 },
  ];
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
    Buffer.concat([Buffer.from('<< /Title ('), pdfText(`Reçu ${receiptNumberLabel(r.receiptNumber)}`), Buffer.from(') /Producer (Encre & Plume) >>')]),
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
