import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InfoTip from '../components/InfoTip';

const setup = () => {
  render(<InfoTip label="Motif : test">Détail <b>gras</b></InfoTip>);
  return { user: userEvent.setup(), btn: screen.getByRole('button', { name: 'Motif : test' }) };
};

describe('InfoTip', () => {
  it('opens on hover and closes on leave', async () => {
    const { user, btn } = setup();
    await user.hover(btn);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Détail gras');
    await user.unhover(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('opens on focus, closes on Escape and on blur', async () => {
    const { user, btn } = setup();
    await user.tab();
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    act(() => btn.blur());
    act(() => btn.focus());
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    act(() => btn.blur());
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('toggles on click and anchors with position fixed', async () => {
    const { btn } = setup();
    fireEvent.click(btn); // touch and keyboard activations carry no mouse pointer type
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveStyle({ position: 'fixed' });
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('a touch tap (focus then click) opens it, a second tap closes it', () => {
    const { btn } = setup();
    fireEvent.pointerDown(btn, { pointerType: 'touch' });
    act(() => btn.focus());
    fireEvent.click(btn);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.click(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('carries the class that enlarges its hit area on touch sizes', () => {
    const { btn } = setup();
    expect(btn).toHaveClass('ep-infotip');
    expect(btn).toHaveStyle({ position: 'relative' });
  });
});
