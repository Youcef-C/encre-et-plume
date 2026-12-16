'use strict';
/**
 * AD-8 one-off: article bodies were Markdown and contest description/rules plain text; both are now stored as
 * sanitized HTML. Idempotent: a value that already starts with `<` is left alone, so a re-run converts nothing.
 *
 * - Article body: Markdown → HTML (the former renderer: an image with a title becomes a captioned figure), then the
 *   API's own sanitizer (required straight from the TypeScript source: Node 24 strips the types).
 * - Contest text: HTML-escaped, blank-line-separated paragraphs become `<p>`, single newlines `<br>`.
 *
 * Usage (env loaded, CDN_BASE_URL required so images on the CDN are kept): node prisma/convert-richtext.js
 */
const { Marked } = require('marked');
const { e2ePrisma } = require('./_e2e-prisma');
const { sanitizeRichText } = require('../src/richtext/richtext.ts');

const cdn = (process.env.CDN_BASE_URL || '').replace(/\/$/, '');
if (!cdn) {
  console.error('CDN_BASE_URL is not set: every image would be dropped. Load the env first.');
  process.exit(1);
}
const mediaBase = `${cdn}/`;

const md = new Marked({
  renderer: {
    image({ href, title, text }) {
      const img = `<img src="${href}" alt="${text}">`;
      return title ? `<figure>${img}<figcaption>${title}</figcaption></figure>` : img;
    },
  },
});

const markdownToHtml = (body) => sanitizeRichText(md.parse(body, { async: false }), { mediaBase });
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const textToHtml = (text) =>
  text.replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((p) => `<p>${escape(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');

const prisma = e2ePrisma(2);

/** Converts every row of `model` whose `fields` are not HTML yet, 500 rows at a time. Returns the rows changed. */
async function convert(model, fields, toHtml) {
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
      for (const f of fields) if (row[f] && !row[f].trimStart().startsWith('<')) data[f] = toHtml(row[f]);
      if (Object.keys(data).length) {
        await prisma[model].update({ where: { id: row.id }, data });
        changed++;
      }
    }
    cursor = rows[rows.length - 1].id;
  }
}

(async () => {
  const articles = await convert('article', ['body'], markdownToHtml);
  const contests = await convert('contest', ['description', 'rules'], textToHtml);
  console.log(`convert-richtext: ${articles} article(s) and ${contests} contest(s) converted to HTML.`);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
