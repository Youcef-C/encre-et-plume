import { describe, it, expect } from 'vitest';
import { useRef, useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useModalDialog } from '../lib/useModalDialog';

function Modal({ label, busy, children }: { label: string; busy?: boolean; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalDialog(ref, () => {}, !!busy);
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label={label}>
      <button type="button">{`${label} premier`}</button>
      <button type="button">{`${label} dernier`}</button>
      {children}
    </div>
  );
}

function Stack() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Modal label="Tiroir" busy={open}>
        <button type="button" onClick={() => setOpen(true)}>
          Ouvrir
        </button>
      </Modal>
      {open && <Modal label="Confirmation" />}
    </>
  );
}

describe('useModalDialog', () => {
  it('AD-12: a modal opened over another (a confirmation over a drawer) keeps the focus; Tab never jumps back under it', async () => {
    render(<Stack />);
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
    expect(screen.getByRole('button', { name: 'Confirmation premier' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Confirmation dernier' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Confirmation premier' })).toHaveFocus();
  });
});
