// Studio resizable panels — the handle is a keyboard-operable separator, the size is clamped, saved
// per screen, and double-click (or Enter) restores the default.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Splitter, usePanelSize } from '../components/studio/Resizable';

function Panel({ edge = 'end' as 'start' | 'end' }) {
  const p = usePanelSize('test-panel', 200, 150, 300);
  return (
    <div data-testid="panel" style={{ width: p.size }}>
      <Splitter {...p} edge={edge} label="Redimensionner le panneau" />
    </div>
  );
}

describe('Resizable', () => {
  beforeEach(() => localStorage.clear());

  it('is a labelled vertical separator carrying its value and bounds', () => {
    render(<Panel />);
    const sep = screen.getByRole('separator', { name: 'Redimensionner le panneau' });
    expect(sep).toHaveAttribute('aria-orientation', 'vertical');
    expect(sep).toHaveAttribute('aria-valuenow', '200');
    expect(sep).toHaveAttribute('aria-valuemin', '150');
    expect(sep).toHaveAttribute('aria-valuemax', '300');
  });

  it('arrow keys grow / shrink toward the panel edge, clamped, and the size is remembered', () => {
    render(<Panel />);
    const sep = screen.getByRole('separator');
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(sep).toHaveAttribute('aria-valuenow', '216');
    expect(localStorage.getItem('ep-studio-size:test-panel')).toBe('216');
    fireEvent.keyDown(sep, { key: 'End' });
    expect(sep).toHaveAttribute('aria-valuenow', '300');
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(sep).toHaveAttribute('aria-valuenow', '300'); // clamped
    fireEvent.keyDown(sep, { key: 'Home' });
    expect(sep).toHaveAttribute('aria-valuenow', '150');
  });

  it('on a start edge the arrows mirror (dragging left grows a right-hand panel)', () => {
    render(<Panel edge="start" />);
    const sep = screen.getByRole('separator');
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(sep).toHaveAttribute('aria-valuenow', '216');
  });

  it('double-click restores the default and forgets the saved size', () => {
    localStorage.setItem('ep-studio-size:test-panel', '280');
    render(<Panel />);
    const sep = screen.getByRole('separator');
    expect(sep).toHaveAttribute('aria-valuenow', '280'); // restored from storage after mount
    fireEvent.doubleClick(sep);
    expect(sep).toHaveAttribute('aria-valuenow', '200');
    expect(localStorage.getItem('ep-studio-size:test-panel')).toBeNull();
  });

  it('dragging moves the size by the pointer delta', () => {
    render(<Panel />);
    const sep = screen.getByRole('separator');
    sep.setPointerCapture = () => {};
    sep.releasePointerCapture = () => {};
    // jsdom has no PointerEvent: a MouseEvent named like the pointer event carries the coordinates.
    const fire = (type: string, clientX: number) => fireEvent(sep, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    fire('pointerdown', 100);
    fire('pointermove', 140);
    fire('pointerup', 140);
    expect(sep).toHaveAttribute('aria-valuenow', '240');
  });
});
