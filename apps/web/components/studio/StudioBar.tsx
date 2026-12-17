'use client';

// The Studio bar — redesign « Studio - Directions », the 52px dark bar on top of every Studio screen.
// Two shapes: `projects` (« STUDIO · Tous les projets ▾ … Nouveau projet ») on /projets, and `project`
// (« ‹ Projets · TITRE · Ch. 2 · La rencontre ▾ · Tout le tome … Publier ») inside a project.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { MyProjectItem } from '@encre-et-plume/shared';
import { getMyProjects } from '../../lib/api';
import { useMessaging } from '../../lib/messaging';
import AccountMenu from '../AccountMenu';
import { MenuItem } from '../OverflowMenu';
import Parts from '../Parts';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { CaretDownIcon, MailIcon } from '../icons';
import './studio.css';

/** A bar control that opens an anchored menu (floating-layer rule: never absolute in the flow). */
function BarMenu({
  label,
  children,
  width = 260,
  quiet,
  menuLabel,
}: {
  label: React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  width?: number;
  quiet?: boolean;
  menuLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width },
  );
  const close = () => setOpen(false);
  return (
    <div ref={rootRef} style={{ flex: '0 0 auto' }}>
      <button
        ref={triggerRef}
        type="button"
        className={`ep-studio-ctl${quiet ? ' ep-studio-ctl--quiet' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {label} <CaretDownIcon size={9} />
      </button>
      {open && (
        <div
          ref={panelRef}
          role="menu"
          aria-label={menuLabel}
          // Hang under the trigger's left edge (the hook right-aligns by default).
          style={{
            ...anchoredPanelStyle(
              { top: pos.top, left: Math.max(8, pos.left + width - (triggerRef.current?.offsetWidth ?? 0)) },
              width,
            ),
            zIndex: 60,
            maxHeight: 360,
            overflowY: 'auto',
          }}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

function ProjectsSwitcher() {
  const router = useRouter();
  const [items, setItems] = useState<MyProjectItem[] | null>(null);
  useEffect(() => {
    getMyProjects()
      .then((res) => setItems(res.items.filter((p) => p.kind === 'project' && !!p.slug)))
      .catch(() => setItems([]));
  }, []);
  return (
    <BarMenu label="Tous les projets" quiet menuLabel="Aller à un projet">
      {(close) =>
        items === null ? (
          <div style={{ padding: '8px 13px', fontSize: 13, color: 'var(--muted2)' }}>Chargement…</div>
        ) : items.length === 0 ? (
          <div style={{ padding: '8px 13px', fontSize: 13, color: 'var(--muted2)' }}>Aucun projet</div>
        ) : (
          items.map((p) => (
            <MenuItem
              key={p.id}
              onClick={() => {
                close();
                router.push(`/projet/${p.slug}`);
              }}
            >
              {p.title}
            </MenuItem>
          ))
        )
      }
    </BarMenu>
  );
}

export interface StudioBarChapter {
  id: string;
  number: number;
  title: string | null;
}

export interface StudioBarMember {
  accountId: string;
  displayName: string;
  avatar: string | null;
}

// Ring colour per member — the same identities the editor uses for live cursors (red, blue, green…).
const MEMBER_RINGS = ['var(--red)', '#3d7ea6', 'var(--green)', '#b58a1b', '#7a4fa0'];

/** « Ch. 2 » + « La rencontre » as two parts (no « · », owner 2026-12-13). */
export function chapterLabel(c: StudioBarChapter): React.ReactNode {
  return <Parts items={[`Ch. ${c.number}`, c.title]} />;
}

type StudioBarProps =
  | { kind: 'projects' }
  | { kind: 'create' }
  | {
      kind: 'project';
      slug: string;
      title: string;
      chapters: StudioBarChapter[];
      chapterId: string | null;
      onChapterChange: (id: string) => void;
      members: StudioBarMember[];
      /** « Tout le tome » is the current view (table de montage). */
      tomeActive?: boolean;
      /** Novels: « Tout le manuscrit » → the Chapitres tab's table view instead of /arrangement. */
      tome?: { label: string; href: string };
      /** Extra controls after « Tout le tome » (e.g. the Atelier's planche + file picker). */
      extra?: React.ReactNode;
      /** CS-9 « Exporter », drawn right before « Publier » (the ExportMenu needs the project context). */
      exporter?: React.ReactNode;
    };

/** The Studio has no floating Messages launcher (its corners are taken): this bar control toggles it. */
function MessagesControl() {
  const { toggleWidget, panelState, totalUnread } = useMessaging();
  return (
    <button
      type="button"
      className="ep-studio-ctl ep-studio-ctl--tall"
      onClick={toggleWidget}
      aria-expanded={panelState === 'open'}
      aria-label={totalUnread > 0 ? `Messages, ${totalUnread} non lus` : 'Messages'}
    >
      <MailIcon size={14} />
      <span className="ep-studio-hide-sm">Messages</span>
      {totalUnread > 0 && (
        <span aria-hidden="true" style={{ background: 'var(--red)', color: '#fff', fontSize: 10, fontWeight: 700, borderRadius: 4, padding: '1px 5px' }}>
          {totalUnread}
        </span>
      )}
    </button>
  );
}

export default function StudioBar(props: StudioBarProps) {
  return (
    <div className="ep-studio-bar" role="banner">
      <span className="ep-studio-drop" aria-hidden="true" />
      {props.kind === 'create' ? (
        <>
          {/* P16/P18 « Créer un projet » — the wizard's own title says where you are. */}
          <Link href="/projets" className="ep-studio-back">
            ‹ Projets
          </Link>
          <div style={{ flex: '1 1 auto', minWidth: 12 }} />
        </>
      ) : props.kind === 'projects' ? (
        <>
          <span className="ep-studio-title" style={{ flexShrink: 0 }}>Studio</span>
          <ProjectsSwitcher />
          <div style={{ flex: '1 1 auto', minWidth: 12 }} />
          <Link href="/creer" className="ep-btn-primary" style={{ flex: '0 0 auto', whiteSpace: 'nowrap', textDecoration: 'none', padding: '8px 15px' }}>
            Nouveau projet
          </Link>
        </>
      ) : (
        <>
          <Link href="/projets" className="ep-studio-back">
            ‹ Projets
          </Link>
          <Link href={`/projet/${props.slug}`} className="ep-studio-title" style={{ color: 'inherit', textDecoration: 'none' }}>
            {props.title}
          </Link>
          {props.chapters.length > 0 && (
            <BarMenu
              quiet
              menuLabel="Changer de chapitre"
              label={chapterLabel(props.chapters.find((c) => c.id === props.chapterId) ?? props.chapters[0]!)}
            >
              {(close) =>
                props.chapters.map((c) => (
                  <MenuItem
                    key={c.id}
                    accent={c.id === props.chapterId}
                    onClick={() => {
                      close();
                      props.onChapterChange(c.id);
                    }}
                  >
                    {chapterLabel(c)}
                  </MenuItem>
                ))
              }
            </BarMenu>
          )}
          <Link
            href={props.tome?.href ?? `/projet/${props.slug}/arrangement`}
            className="ep-studio-ctl"
            aria-current={props.tomeActive ? 'page' : undefined}
          >
            {props.tome?.label ?? 'Tout le tome'}
          </Link>
          {props.extra}
          <div style={{ flex: '1 1 auto', minWidth: 12 }} />
          <span className="ep-studio-members" aria-label={`${props.members.length} membres`}>
            {props.members.slice(0, 5).map((m, i) =>
              m.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={m.accountId}
                  src={m.avatar}
                  alt={m.displayName}
                  title={m.displayName}
                  className="ep-studio-member"
                  style={{ borderColor: MEMBER_RINGS[i % MEMBER_RINGS.length] }}
                />
              ) : (
                <span
                  key={m.accountId}
                  title={m.displayName}
                  className="ep-studio-member"
                  style={{ borderColor: MEMBER_RINGS[i % MEMBER_RINGS.length] }}
                />
              ),
            )}
          </span>
          {props.exporter}
          <Link
            href={`/projet/${props.slug}/publier${(() => {
              const c = props.chapters.find((x) => x.id === props.chapterId);
              return c ? `?ch=${c.number}` : '';
            })()}`}
            className="ep-btn-primary ep-studio-hide-sm"
            style={{ flex: '0 0 auto', whiteSpace: 'nowrap', textDecoration: 'none', padding: '8px 15px' }}
          >
            Publier
          </Link>
        </>
      )}
      <MessagesControl />
      <span className="ep-studio-sep" aria-hidden="true" />
      {/* Owner 2026-12-17: right left of the account menu. */}
      <Link href="/" className="ep-studio-ctl ep-studio-ctl--quiet ep-studio-ctl--tall ep-studio-hide-sm" style={{ fontWeight: 700 }}>
        ‹ Retour au site
      </Link>
      <AccountMenu variant="studio" />
    </div>
  );
}
