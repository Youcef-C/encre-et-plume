/**
 * MR-7 font round: receipts and credit notes are drawn with the embedded, SUBSET Zen Kaku Gothic New (OFL), so any
 * French or Japanese title prints as written (no « ? »), and a document stays small.
 */
import { existsSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { RECEIPT_ISSUER } from '@encre-et-plume/shared';
import { RECEIPT_FONT_PATH, assertReceiptFont, creditNotePdf, receiptPdf } from './receipts';
import { embedded, textOf } from './pdf-text.testing';

const RECEIPT = {
  receiptNumber: 42,
  paidAt: new Date('2026-12-03T10:00:00Z'),
  description: 'Abonnement, palier Mécène : 刀の霧（かたなのきり）第一部',
  amountCents: 123456,
  vatCents: null,
  issuer: RECEIPT_ISSUER,
  legalUrl: 'https://encre.example/mentions-legales',
};

describe('receipt and credit note PDFs (MR-7 font round)', () => {
  it('the font ships with the API, found from the package root (src and dist alike)', () => {
    expect(RECEIPT_FONT_PATH).toMatch(/assets\/fonts\/ZenKakuGothicNew-Regular\.ttf$/);
    expect(existsSync(RECEIPT_FONT_PATH)).toBe(true);
  });

  it('the boot check passes with the font and fails fast, naming the file, without it', () => {
    expect(() => assertReceiptFont()).not.toThrow();
    expect(() => assertReceiptFont('/nowhere/ZenKakuGothicNew-Regular.ttf')).toThrow(/ZenKakuGothicNew-Regular\.ttf/);
  });

  it('a Japanese title prints as written: every glyph maps back to its character, none is « ? »', async () => {
    const lines = textOf(await receiptPdf(RECEIPT));
    const all = lines.join('\n');
    expect(all).toContain('刀の霧（かたなのきり）第一部');
    expect(all).toContain('Reçu n° EP-000042');
    expect(all).toContain('Montant payé : 1 234,56 €');
    expect(all).toContain('Dubaï, Émirats arabes unis');
    expect(all).not.toContain('?');
  });

  it('every glyph drawn has its outline in the embedded subset (none renders blank)', async () => {
    const { font, gids } = embedded(await receiptPdf(RECEIPT));
    const subset = fontkit.create(new Uint8Array(font));
    // A glyph whose bytes cannot be read (a misplaced offset) is as blank as an empty one.
    const outline = (g: number) => {
      try {
        return subset.getGlyph(g).path.toSVG();
      } catch {
        return '';
      }
    };
    const blank = [...gids].filter(([g, ch]) => ch !== ' ' && outline(g) === '').map(([, ch]) => ch);
    expect(gids.size).toBeGreaterThan(40);
    expect(blank).toEqual([]);
  });

  it('long lines wrap by measured width, inside the page margins', async () => {
    const long = { ...RECEIPT, description: `Don : ${'Les chroniques du très long titre '.repeat(6)}${'長い題名'.repeat(30)}` };
    const lines = textOf(await receiptPdf(long));
    const description = lines.filter((l) => l.startsWith('Description') || (!l.includes(':') && /chroniques|長い/.test(l)));
    expect(description.length).toBeGreaterThan(2);
    expect(description.join('').replace(/\s+/g, '')).toBe(`Description:${long.description}`.replace(/\s+/g, ''));
  });

  it('a document stays small: only the glyphs it uses are embedded (subset)', async () => {
    const receipt = await receiptPdf(RECEIPT);
    const note = await creditNotePdf({ creditNoteNumber: 7, settledAt: new Date('2026-12-05T10:00:00Z'), amountCents: 500, receipt: RECEIPT });
    // The whole font is 2.3 MB; a subset receipt with a Japanese title stays well under 100 KB.
    expect(receipt.length).toBeLessThan(100_000);
    expect(note.length).toBeLessThan(100_000);
    expect(textOf(note).join('\n')).toContain('Avoir n° AV-000007');
  });
});
