import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import Parts from '../components/Parts';

describe('Parts — separators without « · » (owner 2026-12-13)', () => {
  it('renders each part in its own span, spaced by a real space, never a dot', () => {
    const { container } = render(<Parts items={['Toi', 'scénario', null, false, '']} />);
    const root = container.firstElementChild!;
    expect(root).toHaveClass('ep-parts');
    expect(root.children).toHaveLength(2);
    expect(root.textContent).toBe('Toi scénario');
    expect(root.textContent).not.toContain('·');
  });
  it('flags peers and lead variants', () => {
    const { container } = render(<Parts peers lead items={[<><b>13</b> planches</>, <><b>5</b> validées</>]} />);
    expect(container.firstElementChild).toHaveClass('ep-parts', 'ep-parts--peers', 'ep-parts--lead');
    expect(container.firstElementChild!.textContent).toBe('13 planches 5 validées');
  });
});
