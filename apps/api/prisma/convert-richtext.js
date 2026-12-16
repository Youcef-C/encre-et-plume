'use strict';
/**
 * AD-8 one-off: article bodies were Markdown and contest description/rules plain text; both are now stored as
 * sanitized HTML, and the public read path serves them as stored. So EVERY value goes through the API's own sanitizer
 * (required straight from the TypeScript source: Node 24 strips the types); a leading `<` is never trusted alone.
 *
 * - Article body: one starting with `<` is sanitized as HTML; any other is Markdown, rendered (the former renderer: an
 *   image with a title becomes a captioned figure) then sanitized.
 * - Contest text: kept only when it already is sanitizer output (starts with `<` and sanitizing changes nothing);
 *   otherwise it is plain text: HTML-escaped, blank-line paragraphs as `<p>`, single newlines `<br>`, then sanitized.
 *
 * Idempotent: the sanitizer's output is a fixed point, so a second run changes no row.
 * Usage (env loaded, CDN_BASE_URL required so images on the CDN are kept): node prisma/convert-richtext.js
 */
const { Marked } = require('marked');
const { e2ePrisma } = require('./_e2e-prisma');
const { sanitizeRichText } = require('../src/richtext/richtext.ts');

const md = new Marked({
  renderer: {
    image({ href, title, text }) {
      const img = `<img src="${href}" alt="${text}">`;
      return title ? `<figure>${img}<figcaption>${title}</figcaption></figure>` : img;
    },
  },
});

const startsAsHtml = (v) => v.trimStart().startsWith('<');
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const paragraphs = (text) =>
  text.replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');

/** The stored form of one article body. */
function articleHtml(body, mediaBase) {
  return sanitizeRichText(startsAsHtml(body) ? body : md.parse(body, { async: false }), { mediaBase });
}

/** The stored form of one contest text. */
function contestHtml(text, mediaBase) {
  if (startsAsHtml(text) && sanitizeRichText(text, { mediaBase }) === text) return text;
  return sanitizeRichText(paragraphs(text), { mediaBase });
}

/** Rewrites every row of `model` whose `fields` differ from their stored form, 500 rows at a time. Returns the rows changed. */
async function convert(prisma, model, fields, toHtml) {
  let cursor;
  let changed = 0;
  for (;;) {
    const rows = await prisma[model].findMany({
      select: { id: true, ...Object.fromEntries(fields.map((f) => [f, true])) },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!rows.length) return changed;
    for (const row of rows) {
      const data = {};
      for (const f of fields) {
        const next = row[f] ? toHtml(row[f]) : row[f];
        if (next !== row[f]) data[f] = next;
      }
      if (Object.keys(data).length) {
        await prisma[model].update({ where: { id: row.id }, data });
        changed++;
      }
    }
    cursor = rows[rows.length - 1].id;
  }
}

async function main() {
  const cdn = (process.env.CDN_BASE_URL || '').replace(/\/$/, '');
  if (!cdn) throw new Error('CDN_BASE_URL is not set: every image would be dropped. Load the env first.');
  const mediaBase = `${cdn}/`;
  const prisma = e2ePrisma(2);
  try {
    const articles = await convert(prisma, 'article', ['body'], (v) => articleHtml(v, mediaBase));
    const contests = await convert(prisma, 'contest', ['description', 'rules'], (v) => contestHtml(v, mediaBase));
    console.log(`convert-richtext: ${articles} article(s) and ${contests} contest(s) rewritten as sanitized HTML.`);
  } finally {
    await prisma.$disconnect();
  }
}

module.exports = { articleHtml, contestHtml };

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
