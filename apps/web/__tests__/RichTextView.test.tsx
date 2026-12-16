// AD-8 — the reader of rich text (articles, contest description and rules): the server's sanitized HTML, with
// each video block as a click-to-load placeholder (nothing from the provider before the click) and each
// attachment as a file block.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RichTextView, { richTextPlain } from '../components/richtext/RichTextView';

const YT = '<p>Avant</p><div data-video-provider="youtube" data-video-id="dQw4w9WgXcQ"></div><p>Après</p>';

describe('RichTextView', () => {
  it('shows a YouTube block as a placeholder: no iframe, nothing provider-hosted in the page', () => {
    const { container } = render(<RichTextView html={YT} />);
    expect(screen.getByRole('button', { name: 'Lire la vidéo sur YouTube' })).toBeInTheDocument();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('[src]')).toBeNull();
    expect(screen.getByText('Avant')).toBeInTheDocument();
    expect(screen.getByText('Après')).toBeInTheDocument();
  });

  it('the click loads the privacy-friendly YouTube player, already playing (no second click)', async () => {
    const { container } = render(<RichTextView html={YT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Lire la vidéo sur YouTube' }));
    const frame = container.querySelector('iframe');
    expect(frame).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1');
    expect(frame).toHaveAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
    expect(frame).toHaveAttribute('title', 'Vidéo YouTube');
    expect(frame).toHaveAttribute('allowfullscreen');
    expect(screen.queryByRole('button', { name: 'Lire la vidéo sur YouTube' })).toBeNull();
  });

  it('a Vimeo player asks not to track (?dnt=1)', async () => {
    const { container } = render(<RichTextView html={'<div data-video-provider="vimeo" data-video-id="123456789"></div>'} />);
    await userEvent.click(screen.getByRole('button', { name: 'Lire la vidéo sur Vimeo' }));
    expect(container.querySelector('iframe')).toHaveAttribute('src', 'https://player.vimeo.com/video/123456789?dnt=1&autoplay=1');
    expect(container.querySelector('iframe')).toHaveAttribute('title', 'Vidéo Vimeo');
  });

  it('a video block with an unknown provider or a malformed id stays an empty block', () => {
    const { container } = render(
      <RichTextView html={'<div data-video-provider="evil" data-video-id="dQw4w9WgXcQ"></div><div data-video-provider="youtube" data-video-id="x&quot;onload"></div>'} />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('an attachment shows its file name, its size and « Télécharger », and links to the file', () => {
    render(
      <RichTextView html={'<a data-attachment="" data-name="reglement.pdf" data-size="1258291" href="https://cdn.test/reglement.pdf" rel="noopener noreferrer">reglement.pdf</a>'} />,
    );
    const link = screen.getByRole('link', { name: /reglement\.pdf/ });
    expect(link).toHaveAttribute('href', 'https://cdn.test/reglement.pdf');
    expect(link).toHaveTextContent('1,2 Mo');
    expect(link).toHaveTextContent('Télécharger');
  });

  it('keeps headings, lists and alignment, and shows no raw tags', () => {
    const { container } = render(<RichTextView html={'<h2 class="ep-align-center">Le thème</h2><ul><li>Un</li><li>Deux</li></ul>'} />);
    expect(container.querySelector('.ep-news-body')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Le thème' })).toHaveClass('ep-align-center');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(container.textContent).not.toContain('<');
  });
});

describe('richTextPlain', () => {
  it('flattens the sanitized HTML to its visible text, blocks spaced, entities decoded', () => {
    expect(richTextPlain('<h2>Le thème</h2><p>Ombre &amp; lumière, 3 &lt; 4</p><ul><li>Un</li></ul>')).toBe('Le thème Ombre & lumière, 3 < 4 Un');
    expect(richTextPlain('')).toBe('');
  });
});
