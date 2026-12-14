// Owner 2026-12-13 — no « · » separator anywhere in the UI. Parts are told apart by hierarchy instead
// (styles: .ep-parts in globals.css):
//   label + detail  <Parts items={['Toi', 'scénario']} />          lead keeps the line's colour, bold;
//                                                                   the rest drop to --muted2, regular
//   counts          <Parts peers items={[<><b>13</b> planches</>, <><b>5</b> validées</>]} />
//                                                                   numbers deep and bold, words light
// A real space separates the parts, so screen readers and copy/paste still read « Toi scénario ».
// Plain strings (aria-label, title, alt, document.title) join with « , » instead — no component.
import { Fragment, type CSSProperties, type ReactNode } from 'react';

export default function Parts({
  items,
  peers,
  lead,
  className,
  style,
}: {
  items: ReactNode[];
  /** Equal items (counts): no lead emphasis, a wider gap; put each number in <b>. */
  peers?: boolean;
  /** Deepen the lead to ink (for lines whose own colour is already muted). */
  lead?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const shown = items.filter((x) => x !== null && x !== undefined && x !== false && x !== '');
  const cls = ['ep-parts', peers && 'ep-parts--peers', lead && 'ep-parts--lead', className].filter(Boolean).join(' ');
  return (
    <span className={cls} style={style}>
      {shown.map((x, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span>{x}</span>
        </Fragment>
      ))}
    </span>
  );
}
