// ponytail: require() — convert-richtext.js is the CommonJS one-off `node` runs; the test exercises that exact file.
const { articleHtml, contestHtml } = require('../../prisma/convert-richtext') as {
  articleHtml: (body: string, mediaBase: string) => string;
  contestHtml: (text: string, mediaBase: string) => string;
};

const CDN = 'https://cdn.example.fr/';

describe('convert-richtext: every legacy value is stored sanitized', () => {
  it('sanitizes an article body that already starts with markup instead of trusting the `<`', () => {
    expect(articleHtml('<img src=x onerror=alert(1)><p>a</p>', CDN)).toBe('<p>a</p>');
    expect(articleHtml('<p onclick=x>a</p>', CDN)).toBe('<p>a</p>');
  });

  it('renders a Markdown body, then sanitizes it', () => {
    expect(articleHtml('## Titre\n\nUn **texte** <script>alert(1)</script>', CDN)).toBe('<h2>Titre</h2>\n<p>Un <strong>texte</strong> </p>\n');
    expect(articleHtml('![Planche](https://cdn.example.fr/a.webp "Légende")', CDN)).toBe(
      '<p></p><figure><img src="https://cdn.example.fr/a.webp" alt="Planche" /><figcaption>Légende</figcaption></figure><p></p>\n', // a figure closes the p (HTML parsing)
    );
  });

  it('reads a legacy contest text as plain text, even when it starts with `<`', () => {
    expect(contestHtml('<img src=x onerror=alert(1)>', CDN)).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    expect(contestHtml('<p onclick=x>a</p>', CDN)).toBe('<p>&lt;p onclick=x&gt;a&lt;/p&gt;</p>');
    expect(contestHtml('Une ligne\nune autre\n\n<3 & « fin »', CDN)).toBe('<p>Une ligne<br />une autre</p><p>&lt;3 &amp; « fin »</p>');
  });

  it('leaves an already sanitized value untouched, so a second run changes nothing', () => {
    const article = '<p class="ep-align-center"><strong>a</strong></p><div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>';
    expect(articleHtml(article, CDN)).toBe(article);
    const once = contestHtml('Une ligne\nune autre', CDN);
    expect(contestHtml(once, CDN)).toBe(once);
    expect(articleHtml(articleHtml('Un **texte**', CDN), CDN)).toBe(articleHtml('Un **texte**', CDN));
  });
});
