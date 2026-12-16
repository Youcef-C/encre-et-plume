import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  getTalentWorks: vi.fn().mockResolvedValue({ items: [] }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import ContestFormModal from '../components/espace-editeur/ContestFormModal';
import ContractProposalModal from '../components/contrats/ContractProposalModal';

const noFlexBasis = (el: HTMLElement) => {
  expect(['', 'auto']).toContain(el.style.flexBasis);
  expect(el.style.flex).not.toMatch(/\d+px/);
};

describe('modal field layout', () => {
  it('contest: a field has no flex basis so a vertical group does not stretch it', () => {
    render(<ContestFormModal onClose={vi.fn()} onSaved={vi.fn()} />);
    noFlexBasis(screen.getByText('Description').parentElement as HTMLElement);
  });

  it('contest: the dates sit in a wrapping grid', () => {
    render(<ContestFormModal onClose={vi.fn()} onSaved={vi.fn()} />);
    const fs = screen.getByText('Dates').closest('fieldset') as HTMLElement;
    expect(fs.style.display).toBe('grid');
    expect(fs.style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(160px, 1fr))');
  });

  it('contest: the date inputs of a row share one bottom line and follow the theme', () => {
    render(<ContestFormModal onClose={vi.fn()} onSaved={vi.fn()} />);
    for (const name of ['Début (facultatif)', 'Date limite', 'Annonce des résultats (facultatif)']) {
      const input = screen.getByLabelText(name) as HTMLInputElement;
      // The label takes the free space above, so a label on two lines does not push its input down.
      expect((input.parentElement as HTMLElement).style.justifyContent).toBe('flex-end');
      // No inline color-scheme: the native picker icon follows the root theme (globals.css).
      expect(input.style.colorScheme).toBe('');
    }
  });

  it('contract proposal: fields have no flex basis and the amounts sit in a wrapping grid', () => {
    render(<ContractProposalModal talent={{ creatorId: 't1', name: 'Yuki' }} onClose={vi.fn()} />);
    noFlexBasis(screen.getByText('Message').parentElement as HTMLElement);
    const row = screen.getByText('Montant garanti (€)').parentElement?.parentElement as HTMLElement;
    expect(row.style.display).toBe('grid');
    expect(row.style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(140px, 1fr))');
  });
});
