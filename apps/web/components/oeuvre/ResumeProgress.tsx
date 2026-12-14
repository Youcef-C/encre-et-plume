// DR-11 F-b — « Votre lecture » box at the right of the Œuvre hero band (redesign P2): eyebrow,
// « Ch. N · planche X / Y », a 3px red-on-bar-line progress rule (role="progressbar", F6) and
// « Reprise <relative time> ».
import { relativeTime } from '../../lib/notifications';
import Parts from '../Parts';

type Props = {
  chapterNumber: number;
  workTitle: string;
  page: number;
  totalPages: number;
  updatedAt?: string;
  /** « planche » for manga/one-shot, « page » for a roman. */
  unit?: string;
};

export default function ResumeProgress({ chapterNumber, workTitle, page, totalPages, updatedAt, unit = 'planche' }: Props) {
  const pct = totalPages > 0 ? Math.min(100, Math.max(0, Math.round((page / totalPages) * 100))) : 0;

  return (
    <div
      className="ep-oeuvre-progress"
      style={{ border: '1px solid var(--bar-line)', borderRadius: 4, padding: 14, display: 'flex', flexDirection: 'column', gap: 9 }}
    >
      <div style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--bar-muted)', fontWeight: 700 }}>
        Votre lecture
      </div>
      <div style={{ fontSize: 12, color: 'var(--bar-soft)' }}>
        <Parts lead items={[`Ch. ${chapterNumber}`, `${unit} ${page} / ${totalPages}`]} />
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={totalPages}
        aria-valuenow={page}
        aria-label={`Progression : Ch. ${chapterNumber}, ${workTitle}, page ${page} sur ${totalPages}`}
        style={{ height: 3, background: 'var(--bar-line)' }}
      >
        <div style={{ height: '100%', width: `${pct}%`, background: 'var(--red)' }} />
      </div>
      {updatedAt && <div style={{ fontSize: 11, color: 'var(--bar-muted)' }}>Reprise {relativeTime(updatedAt)}</div>}
    </div>
  );
}
