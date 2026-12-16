import { parseVideoUrl, videoEmbedUrl } from '@encre-et-plume/shared';
import { richTextExcerpt, richTextLength, richTextReadMinutes, sanitizeRichText } from './richtext';

const CDN = 'https://cdn.example.fr/';
const clean = (html: string) => sanitizeRichText(html, { mediaBase: CDN });

describe('parseVideoUrl (Review Focus 5)', () => {
  const yt = { provider: 'youtube', id: 'dQw4w9WgXcQ' };
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL1',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'youtube.com/shorts/dQw4w9WgXcQ',
  ])('reads the YouTube id from %s', (url) => {
    expect(parseVideoUrl(url)).toEqual(yt);
  });

  it('reads Vimeo and Dailymotion ids', () => {
    expect(parseVideoUrl('https://vimeo.com/123456789')).toEqual({ provider: 'vimeo', id: '123456789' });
    expect(parseVideoUrl('https://www.dailymotion.com/video/x8abc12')).toEqual({ provider: 'dailymotion', id: 'x8abc12' });
    expect(parseVideoUrl('https://dai.ly/x8abc12')).toEqual({ provider: 'dailymotion', id: 'x8abc12' });
  });

  it.each(['https://example.com/v/1', 'javascript:alert(1)', 'https://www.youtube.com/watch?v=dQw4w9WgXc', 'pas une url'])('refuses %s', (url) => {
    expect(parseVideoUrl(url)).toBeNull();
  });

  it('builds the privacy-friendly players', () => {
    expect(videoEmbedUrl('youtube', 'dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(videoEmbedUrl('vimeo', '123456789')).toBe('https://player.vimeo.com/video/123456789?dnt=1');
    expect(videoEmbedUrl('dailymotion', 'x8abc12')).toBe('https://www.dailymotion.com/embed/video/x8abc12');
  });

  it('asks the player to start at once after the reader has clicked (autoplay)', () => {
    expect(videoEmbedUrl('youtube', 'dQw4w9WgXcQ', { autoplay: true })).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1');
    expect(videoEmbedUrl('vimeo', '123456789', { autoplay: true })).toBe('https://player.vimeo.com/video/123456789?dnt=1&autoplay=1');
    expect(videoEmbedUrl('dailymotion', 'x8abc12', { autoplay: true })).toBe('https://www.dailymotion.com/embed/video/x8abc12?autoplay=1');
    expect(videoEmbedUrl('youtube', 'dQw4w9WgXcQ', { autoplay: false })).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });
});

describe('sanitizeRichText', () => {
  it('keeps the allowed blocks', () => {
    const html =
      '<h2>Titre</h2><h3>Sous-titre</h3><p><strong>g</strong> <em>i</em> <u>s</u> <s>b</s> <code>c</code></p>' +
      '<ul><li>a</li></ul><ol><li>b</li></ol><blockquote><p>cite</p></blockquote><hr><pre><code>x</code></pre>' +
      '<figure><img src="https://cdn.example.fr/article/a.webp" alt="Planche"><figcaption>Légende</figcaption></figure>';
    const out = clean(html);
    for (const tag of ['<h2>', '<h3>', '<strong>', '<em>', '<u>', '<s>', '<code>', '<ul>', '<ol>', '<li>', '<blockquote>', '<hr', '<pre>', '<figure>', '<figcaption>']) expect(out).toContain(tag);
    expect(out).toContain('<img src="https://cdn.example.fr/article/a.webp" alt="Planche" />');
  });

  it('strips inline style, event handlers, scripts and iframes', () => {
    expect(clean('<p style="color:red" onclick="x">a</p>')).toBe('<p>a</p>');
    expect(clean('<p>a</p><script>alert(1)</script><iframe src="https://evil.example"></iframe>')).toBe('<p>a</p>');
    expect(clean('<p><font color="red">a</font><span style="x">b</span></p>')).toBe('<p>ab</p>');
  });

  it('keeps only the alignment classes, on paragraphs and headings', () => {
    expect(clean('<p class="ep-align-center">a</p>')).toBe('<p class="ep-align-center">a</p>');
    expect(clean('<h2 class="ep-align-right">a</h2>')).toBe('<h2 class="ep-align-right">a</h2>');
    expect(clean('<p class="evil">a</p>')).toBe('<p>a</p>');
    expect(clean('<li class="ep-align-center">a</li>')).toBe('<li>a</li>');
  });

  it('forces rel on links and refuses javascript: urls', () => {
    expect(clean('<a href="https://e.fr" rel="opener">l</a>')).toBe('<a href="https://e.fr" rel="noopener noreferrer">l</a>');
    expect(clean('<a href="javascript:alert(1)">l</a>')).not.toContain('javascript:');
  });

  it('keeps a valid video block, always empty; a bad id or an unknown provider drops it', () => {
    expect(clean('<div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"><p>texte</p><iframe src="x"></iframe>reste</div>')).toBe(
      '<div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div>',
    );
    expect(clean('<div data-video-provider="youtube" data-video-id="court"></div><p>a</p>')).toBe('<p>a</p>');
    expect(clean('<div data-video-provider="twitch" data-video-id="dQw4w9WgXcQ"></div><p>a</p>')).toBe('<p>a</p>');
    expect(clean('<div data-video-provider="vimeo" data-video-id="123456789" class="x" style="y"></div>')).toBe('<div data-video-provider="vimeo" data-video-id="123456789"></div>');
    expect(clean('<div data-video-provider="vimeo" data-video-id="123456789"><div data-video-provider="vimeo" data-video-id="987654321"></div>x</div><p>après</p>')).toBe(
      '<div data-video-provider="vimeo" data-video-id="123456789"></div><p>après</p>',
    );
  });

  it('unwraps a plain div (pasted layout) and keeps its content', () => {
    expect(clean('<div class="WordSection1"><p>Bonjour</p></div>')).toBe('<p>Bonjour</p>');
  });

  it('an attachment off the media CDN loses its data attributes; an image off the CDN is removed', () => {
    const on = '<a href="https://cdn.example.fr/article_document/a/b.pdf" data-attachment="" data-name="Règlement.pdf" data-size="2048">Règlement.pdf</a>';
    expect(clean(on)).toBe('<a href="https://cdn.example.fr/article_document/a/b.pdf" data-attachment data-name="Règlement.pdf" data-size="2048" rel="noopener noreferrer">Règlement.pdf</a>');
    expect(clean('<a href="https://evil.example/b.pdf" data-attachment data-name="x.pdf" data-size="1">x</a>')).toBe('<a href="https://evil.example/b.pdf" rel="noopener noreferrer">x</a>');
    expect(clean('<a href="https://cdn.example.fr.evil.example/b.pdf" data-attachment>x</a>')).not.toContain('data-attachment');
    expect(clean('<p>a<img src="https://evil.example/x.png" alt="x"></p>')).toBe('<p>a</p>');
    expect(clean('<p>a<img src="/x.png"></p>')).toBe('<p>a</p>');
  });

  it('a dot segment cannot step out of the CDN path', () => {
    const base = { mediaBase: 'https://cdn.example.fr/media/' };
    expect(sanitizeRichText('<p>a<img src="https://cdn.example.fr/media/../autre/x.png"></p>', base)).toBe('<p>a</p>');
    expect(sanitizeRichText('<p>a<img src="https://cdn.example.fr/media/%2e%2e/autre/x.png"></p>', base)).toBe('<p>a</p>');
    expect(sanitizeRichText('<a href="https://cdn.example.fr/media/../x.pdf" data-attachment>x</a>', base)).not.toContain('data-attachment');
    expect(sanitizeRichText('<p>a<img src="https://cdn.example.fr/media/article/x.png" alt=""></p>', base)).toContain('<img');
  });

  it('keeps no image when no CDN is configured', () => {
    expect(sanitizeRichText('<p>a<img src="https://cdn.example.fr/x.png"></p>', { mediaBase: '' })).toBe('<p>a</p>');
  });

  it('reduces Word HTML to allowed formatting (Review Focus 4)', () => {
    const word = '<p class="MsoNormal" style="margin:0cm;font-size:11pt"><span style="font-family:Calibri">Bonjour</span><o:p></o:p></p>';
    expect(clean(word)).toBe('<p>Bonjour</p>');
  });
});

describe('rich text measures', () => {
  it('counts visible characters only', () => {
    expect(richTextLength('<p>ab</p><p>c</p>')).toBe(3);
    expect(richTextLength('<p>a &amp; b</p>')).toBe(5);
    expect(richTextLength('')).toBe(0);
  });

  it('excerpts the text, blocks separated, cut on a word boundary with « … »', () => {
    expect(richTextExcerpt('<h2>Titre</h2><p>Un texte.</p>')).toBe('Titre Un texte.');
    expect(richTextExcerpt(`<p>${'mot '.repeat(100)}</p>`, 18)).toBe('mot mot mot mot…');
    expect(richTextExcerpt('<p>L&#39;encre &amp; la plume</p>')).toBe("L'encre & la plume");
  });

  it('reads at 200 words per minute, at least 1', () => {
    expect(richTextReadMinutes('<p>un deux</p>')).toBe(1);
    expect(richTextReadMinutes(`<p>${'mot '.repeat(1000)}</p>`)).toBe(5);
    expect(richTextReadMinutes('<p>un</p><p>deux</p>'.repeat(500))).toBe(5);
  });
});
