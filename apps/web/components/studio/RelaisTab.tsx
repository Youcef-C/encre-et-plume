'use client';

// Studio · Relais — redesign 2C « Qui a la main »: the current chapter's planches grouped by who holds
// them (« la main » = first assignee, studio.md D3), with a DERIVED status (D4, relayStatus.ts), the load
// per member, the relay journal, and the four cell/button menus drawn under the screen. (The redesign's
// status legend table was a design note, not app UI — owner, 2026-12-13.)
import Parts from '../Parts';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  chapterPageNumbers,
  NOVEL_STAGE_LABELS,
  PAGE_STAGES,
  type ApiError,
  type RelayJournalResponse,
  type WorkspaceMember,
  type WorkspacePage,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { getRelay, nudgePage, updatePage, updatePageStage } from '../../lib/api';
import { CaretDownIcon } from '../icons';
import ContextMenu, { MenuHead, MenuNote, MenuRow, type MenuPoint } from './ContextMenu';
import { STAGE_META } from './PlanchesTab';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import { memberRoles, relayStatus, RELAY_STATUSES } from './relayStatus';
import './relais.css';

type Group = 'mine' | 'others' | 'none';
type Filter = Group | 'late';
type MenuKind = 'main' | 'stage' | 'open' | 'status' | 'due';

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
const firstName = (name: string) => name.split(' ')[0] ?? name;
const ROLE_WORD: Record<string, string> = { scenariste: 'scénario', dessinateur: 'dessin' };
const ROLE_GROUP: Record<string, string> = { scenariste: 'Scénaristes', dessinateur: 'Dessin' };
const ROLE_NOUN: Record<string, [string, string]> = {
  scenariste: ['scénariste', 'scénaristes'],
  dessinateur: ['artiste au dessin', 'artistes au dessin'],
};

/** Local calendar day as YYYY-MM-DD — the format of `WorkspacePage.dueDate`. */
function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** « DEPUIS » — 3 h, 2 j. */
function since(iso: string | undefined, now: number): string {
  if (!iso) return '–';
  const ms = Math.max(0, now - new Date(iso).getTime());
  return ms < DAY ? `${Math.max(1, Math.floor(ms / 3_600_000))} h` : `${Math.floor(ms / DAY)} j`;
}

/** Journal time: 09:14 today, « Hier », « Lun. » this week, else « 12 déc. ». */
function when(iso: string, now: number): string {
  const d = new Date(iso);
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const t = d.getTime();
  if (t >= today) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (t >= today - DAY) return 'Hier';
  if (t >= today - 6 * DAY) {
    const w = d.toLocaleDateString('fr-FR', { weekday: 'short' });
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

const dueLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

function Avatar({ src }: { src: string | null }) {
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img className="ep-relais-avatar" src={src} alt="" /> : <span className="ep-relais-avatar" aria-hidden="true" />;
}

export default function RelaisTab() {
  const aside = usePanelSize('relais-aside', 230, 200, 440); // the right column, resizable from 1180px
  const router = useRouter();
  const { account } = useSession();
  const { slug, workspace, reload, chapter, chapterPages } = useStudioProject();
  const me = account?.id ?? null;
  const canWrite = workspace.viewer.canWrite;

  const [filter, setFilter] = useState<Filter | null>(null);
  const [menu, setMenu] = useState<{ kind: MenuKind; at: MenuPoint; pageId: string } | null>(null);
  const [journal, setJournal] = useState<RelayJournalResponse>({ events: [], nextCursor: null, heldSince: {} });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The latest request wins: switching chapters mid-fetch must not paint the previous chapter's journal.
  const seq = useRef(0);
  const chapterId = chapter?.id;
  const loadJournal = useCallback(async () => {
    const n = ++seq.current;
    try {
      const res = await getRelay(slug, chapterId);
      if (n === seq.current) setJournal(res);
    } catch {
      // The journal is secondary — the table still works without it.
    }
  }, [slug, chapterId]);
  useEffect(() => {
    void loadJournal();
  }, [loadJournal]);

  async function loadMore() {
    if (!journal.nextCursor) return;
    const n = seq.current;
    const res = await getRelay(slug, chapterId, journal.nextCursor).catch(() => null);
    if (res && n === seq.current) setJournal((j) => ({ ...j, events: [...j.events, ...res.events], nextCursor: res.nextCursor }));
  }

  const members = useMemo(() => new Map(workspace.members.map((m) => [m.accountId, m])), [workspace.members]);
  const numbers = useMemo(() => chapterPageNumbers(chapterPages), [chapterPages]);
  const now = Date.now();
  const today = todayISO();

  const rows = chapterPages.map((p, i) => {
    const holder = p.assignees[0] ?? null;
    const group: Group = !holder ? 'none' : holder.accountId === me ? 'mine' : 'others';
    const n = numbers[i] ?? { from: i + 1, to: i + 1 };
    return {
      page: p,
      n,
      num: n.from === n.to ? pad(n.from) : `${pad(n.from)}–${pad(n.to)}`,
      holder,
      group,
      status: relayStatus(p, memberRoles(holder ? members.get(holder.accountId) : undefined)),
      late: !!p.dueDate && p.dueDate < today && p.stage !== 'valide',
    };
  });
  type Row = (typeof rows)[number];
  const count = (f: Filter) => rows.filter((r) => (f === 'late' ? r.late : r.group === f)).length;
  const visible = filter ? rows.filter((r) => (filter === 'late' ? r.late : r.group === filter)) : rows;
  const numOf = new Map(rows.map((r) => [r.page.id, r.num]));

  // « Charge par personne » — planches held, not yet validated, across the whole project.
  const load = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of workspace.pages) {
      const h = p.assignees[0]?.accountId;
      if (h && p.stage !== 'valide') m.set(h, (m.get(h) ?? 0) + 1);
    }
    return m;
  }, [workspace.pages]);
  const loadMembers = [...workspace.members].sort((a, b) => Number(b.accountId === me) - Number(a.accountId === me));
  const loadScale = Math.max(5, ...loadMembers.map((m) => load.get(m.accountId) ?? 0));

  const myRole = memberRoles(me ? members.get(me) : undefined)[0];
  const othersNote = (() => {
    const holders = new Set(visible.filter((r) => r.group === 'others').map((r) => r.holder!.accountId));
    const byRole = new Map<string, number>();
    for (const id of holders) {
      const role = memberRoles(members.get(id))[0];
      if (role && ROLE_NOUN[role]) byRole.set(role, (byRole.get(role) ?? 0) + 1);
    }
    return ['scenariste', 'dessinateur']
      .filter((r) => byRole.has(r))
      .map((r) => (
        <>
          <b>{byRole.get(r)}</b> {ROLE_NOUN[r]![byRole.get(r)! > 1 ? 1 : 0]}
        </>
      ));
  })();
  const GROUPS: { key: Group; title: string; note: React.ReactNode }[] = [
    { key: 'mine', title: 'Chez toi', note: myRole && ROLE_WORD[myRole] ? `Tu es au ${ROLE_WORD[myRole]} sur ce chapitre` : null },
    { key: 'others', title: 'Chez les autres', note: othersNote.length ? <Parts peers items={othersNote} /> : null },
    { key: 'none', title: 'Sans main', note: 'Statut « Sans main » : personne n’est attendu dessus' },
  ];

  const chQs = chapter ? `ch=${chapter.number}` : '';
  const atelierHref = (p: WorkspacePage) => `/projet/${slug}/revision/${p.id}`;

  async function run(fn: () => Promise<unknown>) {
    setMenu(null);
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      reload();
      void loadJournal();
    } catch (e) {
      const err = e as Partial<ApiError>;
      setError(
        err.statusCode === 409
          ? 'Des corrections ouvertes empêchent le passage en Validé.'
          : err.statusCode === 403
            ? "Vous n'avez pas le droit de faire cela sur ce projet."
            : "L'action n'a pas abouti. Réessayez.",
      );
    } finally {
      setBusy(false);
    }
  }

  const handTo = (p: WorkspacePage, accountId: string | null) => run(() => updatePage(p.id, { assigneeIds: accountId ? [accountId] : [] }));

  async function nudge(r: Row) {
    setMenu(null);
    setError(null);
    setNotice(null);
    try {
      await nudgePage(r.page.id);
      setNotice(`Relance envoyée à ${firstName(r.holder!.displayName)}.`);
      void loadJournal();
    } catch (e) {
      const err = e as Partial<ApiError>;
      setError(err.statusCode === 429 || err.statusCode === 409 ? String(err.message) : "La relance n'a pas abouti. Réessayez.");
    }
  }

  const openMenu = (kind: MenuKind, pageId: string) => (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind, pageId, at: { x: r.left, y: r.bottom + 4 } });
  };

  if (!chapter) {
    return (
      <div className="ep-relais" role="status">
        <p style={{ color: 'var(--muted)', fontSize: 13, margin: 0 }}>Créez un chapitre pour suivre le relais.</p>
      </div>
    );
  }

  return (
    <div className="ep-relais">
      <header className="ep-relais-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="ep-eyebrow"><Parts lead items={['Relais', `Chapitre ${chapter.number}`]} /></div>
          <h1 className="ep-relais-title">Qui a la main</h1>
        </div>
        <div className="ep-relais-chips" role="group" aria-label="Filtrer les planches">
          {(
            [
              ['mine', 'Chez moi'],
              ['others', 'Chez les autres'],
              ['none', 'Sans main'],
              ['late', 'En retard'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              className={`ep-relais-chip${key === 'late' ? ' ep-relais-chip--late' : ''}`}
              onClick={() => setFilter((f) => (f === key ? null : key))}
            >
              <Parts items={[label, count(key)]} />
            </button>
          ))}
        </div>
      </header>

      {error && (
        <div role="alert" className="ep-relais-error">
          {error}
        </div>
      )}
      <div aria-live="polite" className="ep-relais-notice">
        {notice}
      </div>

      <div className="ep-relais-body">
        <div className="ep-relais-table" role="table" aria-label={`Relais du chapitre ${chapter.number}`}>
          <div className="ep-relais-grid ep-relais-headrow" role="row">
            {['Pl.', 'Titre', 'Étape', 'À la main', 'Depuis', 'Statut'].map((h) => (
              <span key={h} role="columnheader">
                {h}
              </span>
            ))}
            <span role="columnheader" style={{ textAlign: 'right' }}>
              Action
            </span>
          </div>

          {chapterPages.length === 0 && <p className="ep-relais-empty">Ce chapitre n&apos;a pas encore de planche.</p>}
          {chapterPages.length > 0 && visible.length === 0 && <p className="ep-relais-empty">Aucune planche pour ce filtre.</p>}

          {GROUPS.map((g) => {
            const list = visible.filter((r) => r.group === g.key);
            if (!list.length) return null;
            return (
              <div key={g.key} role="rowgroup" aria-label={`${g.title}, ${list.length} planche${list.length > 1 ? 's' : ''}`}>
                <div role="row" className={`ep-relais-group ep-relais-group--${g.key}`}>
                  <span role="cell">
                    <Parts items={[g.title, `${list.length} planche${list.length > 1 ? 's' : ''}`]} />
                  </span>
                  {g.note && <span className="ep-relais-group-note">{g.note}</span>}
                </div>
                {list.map((r) => {
                  const p = r.page;
                  const meta = STAGE_META[p.stage];
                  const alert = r.status.alert || r.late;
                  const caretOpen = menu?.pageId === p.id && menu.kind === 'main';
                  return (
                    <div
                      key={p.id}
                      role="row"
                      aria-label={`Planche ${r.num}`}
                      className={`ep-relais-grid ep-relais-row${alert ? ' ep-relais-row--alert' : ''}${r.group === 'none' ? ' ep-relais-row--none' : ''}`}
                    >
                      <span role="cell" className="ep-relais-num">
                        {pad(r.n.from)}
                        {r.n.to !== r.n.from && <span className="ep-relais-num-to">–{pad(r.n.to)}</span>}
                      </span>
                      <span role="cell" className="ep-relais-cell-title">
                        {p.title}
                      </span>
                      <span role="cell" className="ep-relais-cell-stage">
                        {canWrite ? (
                          <button type="button" className="ep-relais-cellbtn ep-relais-stage" aria-haspopup="menu" onClick={openMenu('stage', p.id)}>
                            {meta.label}
                          </button>
                        ) : (
                          <span className="ep-relais-stage">{meta.label}</span>
                        )}
                      </span>
                      <span role="cell" className="ep-relais-cell-holder">
                        {(() => {
                          const inner = r.holder ? (
                            <>
                              <Avatar src={r.holder.avatar} />
                              <b className="ep-relais-holder-name">{r.group === 'mine' ? 'Toi' : firstName(r.holder.displayName)}</b>
                              {r.group === 'others' && canWrite && (
                                <CaretDownIcon size={11} style={{ color: caretOpen ? 'var(--red)' : 'var(--muted)', flex: '0 0 auto' }} />
                              )}
                            </>
                          ) : (
                            canWrite && <CaretDownIcon size={12} style={{ color: 'var(--red-text)', strokeWidth: 3 }} />
                          );
                          return canWrite ? (
                            <button
                              type="button"
                              className="ep-relais-cellbtn"
                              aria-haspopup="menu"
                              aria-label={`Passer la main, Pl. ${r.num}${r.holder ? ` (${r.holder.displayName})` : ''}`}
                              onClick={openMenu('main', p.id)}
                            >
                              {inner}
                            </button>
                          ) : (
                            <span className="ep-relais-cellbtn">{inner}</span>
                          );
                        })()}
                      </span>
                      <span
                        role="cell"
                        className="ep-relais-since"
                        title={r.late && p.dueDate ? `Échéance dépassée (${dueLabel(p.dueDate)})` : undefined}
                      >
                        {r.holder ? since(journal.heldSince[p.id], now) : '–'}
                      </span>
                      <span role="cell" className="ep-relais-cell-status">
                        <button type="button" className="ep-relais-cellbtn ep-relais-status" aria-haspopup="menu" onClick={openMenu('status', p.id)}>
                          {r.status.count ? <Parts items={[r.status.label, r.status.count]} /> : r.status.label}
                        </button>
                      </span>
                      <span role="cell" className="ep-relais-actions">
                        {r.group === 'mine' && (
                          <>
                            <Link href={atelierHref(p)} className="ep-btn-compact ep-btn-compact--primary ep-relais-act">
                              {r.status.key === 'corrections' ? 'Corriger' : 'Reprendre'}
                            </Link>
                            {canWrite && (
                              <button
                                type="button"
                                className="ep-btn-compact ep-btn-compact--secondary ep-relais-act"
                                aria-haspopup="menu"
                                disabled={busy}
                                onClick={openMenu('main', p.id)}
                              >
                                Passer <CaretDownIcon size={10} />
                              </button>
                            )}
                          </>
                        )}
                        {r.group === 'others' && (
                          <>
                            <button
                              type="button"
                              className="ep-btn-compact ep-btn-compact--secondary ep-relais-act"
                              aria-haspopup="menu"
                              onClick={openMenu('open', p.id)}
                            >
                              Ouvrir <CaretDownIcon size={10} />
                            </button>
                            <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-relais-act" onClick={() => nudge(r)}>
                              Relancer
                            </button>
                          </>
                        )}
                        {r.group === 'none' && canWrite && me && p.stage !== 'valide' && (
                          <button
                            type="button"
                            className="ep-btn-compact ep-btn-compact--dark ep-relais-act"
                            disabled={busy}
                            onClick={() => handTo(p, me)}
                          >
                            Prendre la main
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        <aside className="ep-relais-aside" style={{ '--relais-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1180} />
          <section className="ep-relais-load" aria-labelledby="relais-load-h">
            <h2 id="relais-load-h" className="ep-relais-load-head">
              Charge par personne
            </h2>
            <ul className="ep-relais-load-list">
              {loadMembers.map((m) => {
                const n = load.get(m.accountId) ?? 0;
                const isMe = m.accountId === me;
                const word = ROLE_WORD[memberRoles(m)[0] ?? ''];
                return (
                  <li key={m.accountId}>
                    <div className="ep-relais-load-row">
                      <span>
                        <Parts items={[isMe ? 'Toi' : firstName(m.displayName), word]} />
                      </span>
                      <b>{n}</b>
                    </div>
                    <div className={`ep-relais-bar${isMe ? ' ep-relais-bar--me' : ''}`} aria-hidden="true">
                      <span style={{ width: `${Math.round((n / loadScale) * 100)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
          <section className="ep-relais-journal" aria-labelledby="relais-journal-h">
            <h2 id="relais-journal-h" className="ep-relais-journal-head">
              Journal du relais
            </h2>
            {journal.events.length === 0 ? (
              <p className="ep-relais-journal-empty">Aucun passage de main pour l&apos;instant.</p>
            ) : (
              <ol className="ep-relais-journal-list">
                {journal.events.map((e) => {
                  const num = e.pageId ? numOf.get(e.pageId) : undefined;
                  const P = num ? <b>P.{num}</b> : 'une planche';
                  const who = e.actorName ? firstName(e.actorName) : 'Un compte supprimé';
                  const to = e.toName ? firstName(e.toName) : 'quelqu’un';
                  return (
                    <li key={e.id}>
                      <Parts
                        items={[
                          when(e.createdAt, now),
                          <>
                            {e.kind === 'handoff' && (
                              <>
                                {who} a passé {P} à {to}
                              </>
                            )}
                            {e.kind === 'take' && (
                              <>
                                {who} a pris {P}
                              </>
                            )}
                            {e.kind === 'release' && (
                              <>
                                {who} a laissé {P} sans main
                              </>
                            )}
                            {e.kind === 'stage' &&
                              (e.stage === 'corrections' ? (
                                <>
                                  {who} a renvoyé {P} <span style={{ color: 'var(--red-text)' }}>en corrections</span>
                                </>
                              ) : (
                                <>
                                  {who} a passé {P} en {e.stage ? (STAGE_META[e.stage]?.label ?? NOVEL_STAGE_LABELS[e.stage as keyof typeof NOVEL_STAGE_LABELS] ?? e.stage) : 'étape suivante'}
                                </>
                              ))}
                            {e.kind === 'freeze' && (
                              <>
                                {who} a figé {P}
                                {e.note && <span style={{ color: 'var(--muted)' }}> ({e.note})</span>}
                              </>
                            )}
                            {e.kind === 'return' && (
                              <>
                                {who} a renvoyé {P}
                                {e.note && <span style={{ color: 'var(--red-text)' }}> {e.note}</span>}
                              </>
                            )}
                            {e.kind === 'nudge' && (
                              <>
                                {who} a relancé {to} sur {P}
                              </>
                            )}
                          </>,
                        ]}
                      />
                    </li>
                  );
                })}
              </ol>
            )}
            {journal.nextCursor && (
              <button type="button" className="ep-relais-more" onClick={loadMore}>
                Voir les passages plus anciens
              </button>
            )}
          </section>
        </aside>
      </div>

      {/* ── Legend: « les mêmes dans tout le studio » ── */}

      {/* ── Menus (drawn under the table in the redesign) ── */}
      {menu &&
        (() => {
          const r = rows.find((x) => x.page.id === menu.pageId);
          if (!r) return null;
          const p = r.page;
          const close = () => setMenu(null);
          const go = (href: string) => {
            close();
            router.push(href);
          };

          if (menu.kind === 'main') {
            const label = ['Passer la main', `Pl. ${r.num}`];
            const groups = new Map<string, WorkspaceMember[]>();
            for (const m of workspace.members) {
              const g = ROLE_GROUP[memberRoles(m)[0] ?? ''] ?? 'Autres';
              groups.set(g, [...(groups.get(g) ?? []), m]);
            }
            const order = ['Scénaristes', 'Dessin', 'Autres'].filter((g) => groups.has(g));
            return (
              <ContextMenu at={menu.at} label={label.join(', ')} onClose={close} width={272}>
                <MenuHead title={<Parts items={label} />} />
                <div style={{ padding: '6px 0' }}>
                  {order.map((g, gi) => (
                    <Fragment key={g}>
                      <div className="ep-relais-menu-group" style={gi ? { marginTop: 4 } : undefined}>
                        {g}
                      </div>
                      {groups.get(g)!.map((m) => {
                        const isHolder = r.holder?.accountId === m.accountId;
                        const row = (
                          <MenuRow
                            key={m.accountId}
                            strong={isHolder}
                            hint={isHolder ? 'a la main' : (load.get(m.accountId) ?? 0)}
                            onClick={() => (isHolder ? close() : handTo(p, m.accountId))}
                          >
                            <Avatar src={m.avatar} />
                            {m.displayName}
                          </MenuRow>
                        );
                        return isHolder ? (
                          <div key={m.accountId} style={{ background: 'var(--paper)' }}>
                            {row}
                          </div>
                        ) : (
                          row
                        );
                      })}
                    </Fragment>
                  ))}
                  <MenuRow sep disabled={!r.holder} onClick={() => handTo(p, null)}>
                    <span style={{ color: r.holder ? 'var(--muted)' : undefined }}>Laisser sans main</span>
                  </MenuRow>
                </div>
              </ContextMenu>
            );
          }

          if (menu.kind === 'stage') {
            const label = ['Étape', `Pl. ${r.num}`];
            const cur = PAGE_STAGES.indexOf(p.stage);
            const n = p.openCorrectionCount;
            return (
              <ContextMenu at={menu.at} label={label.join(', ')} onClose={close} width={272}>
                <MenuHead title={<Parts items={label} />} />
                <div style={{ padding: '6px 0' }}>
                  {PAGE_STAGES.map((s, i) => {
                    const current = i === cur;
                    const blocked = s === 'valide' && n > 0 && !current;
                    const dot = current ? STAGE_META[s].color : blocked ? 'var(--chip)' : i < cur ? 'var(--stage-d)' : 'var(--stage-a)';
                    const row = (
                      <MenuRow
                        key={s}
                        strong={current}
                        disabled={blocked}
                        hint={current ? 'actuelle' : blocked ? 'bloqué' : i < cur ? 'fait' : undefined}
                        hintRed={current && s === 'corrections'}
                        onClick={() => (current ? close() : run(() => updatePageStage(p.id, s)))}
                      >
                        <span className="ep-relais-dot" aria-hidden="true" style={{ background: dot }} />
                        {STAGE_META[s].label}
                      </MenuRow>
                    );
                    return current ? (
                      <div key={s} style={{ background: s === 'corrections' ? 'var(--red-soft)' : 'var(--paper)' }}>
                        {row}
                      </div>
                    ) : (
                      row
                    );
                  })}
                </div>
                {n > 0 && (
                  <MenuNote>
                    <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                      {n} correction{n > 1 ? 's' : ''} ouverte{n > 1 ? 's' : ''} empêche{n > 1 ? 'nt' : ''} le passage en Validé.
                    </span>
                  </MenuNote>
                )}
              </ContextMenu>
            );
          }

          if (menu.kind === 'open') {
            const label = ['Ouvrir', `Pl. ${r.num}`];
            const aside = (t: string) => <span className="ep-relais-menu-aside">{t}</span>;
            return (
              <ContextMenu at={menu.at} label={label.join(', ')} onClose={close} width={272}>
                <MenuHead title={<Parts items={label} />} />
                <div style={{ padding: '6px 0' }}>
                  <MenuRow strong onClick={() => go(atelierHref(p))}>
                    Ouvrir la planche
                  </MenuRow>
                  <MenuRow onClick={() => go(`/projet/${slug}/editeur/${p.id}`)}>
                    <span>Scénario de la planche {aside('cases')}</span>
                  </MenuRow>
                  <MenuRow onClick={() => go(`/projet/${slug}?tab=scenario&${chQs}`)}>
                    <span>Scénario du chapitre {aside('texte continu')}</span>
                  </MenuRow>
                  <MenuRow onClick={() => go(`/projet/${slug}?tab=fichiers&${chQs}`)}>
                    <span>
                      Ouvrir les fichiers {p.linkedFiles.length > 0 && aside(String(p.linkedFiles.length))}
                    </span>
                  </MenuRow>
                  <MenuRow sep onClick={() => go(`/projet/${slug}?${chQs}`)}>
                    Voir dans le chemin de fer
                  </MenuRow>
                </div>
              </ContextMenu>
            );
          }

          if (menu.kind === 'status') {
            const label = ['Statut', `Pl. ${r.num}`];
            const n = p.openCorrectionCount;
            const meaning =
              r.status.key !== 'corrections'
                ? RELAY_STATUSES.find((s) => s.key === r.status.key)!.meaning
                : n === 0
                  ? 'Aucune correction ouverte.'
                  : n === 1
                    ? '1 correction ouverte ; elle bloque la validation.'
                    : `${n} corrections ouvertes ; elles bloquent la validation.`;
            const held = journal.heldSince[p.id];
            const others = r.group === 'others';
            return (
              <ContextMenu at={menu.at} label={label.join(', ')} onClose={close} width={272}>
                <MenuHead title={<Parts items={label} />} />
                <div className="ep-relais-menu-explain">
                  {meaning}
                  {r.holder && held && ` ${r.group === 'mine' ? 'Chez toi' : `À la main de ${firstName(r.holder.displayName)}`} depuis ${since(held, now)}.`}
                  {p.dueDate && (
                    <>
                      {' '}
                      <span style={r.late ? { color: 'var(--red-text)', fontWeight: 700 } : undefined}>
                        Échéance{r.late ? ' dépassée' : ''} : {dueLabel(p.dueDate)}.
                      </span>
                    </>
                  )}
                </div>
                <div style={{ padding: '6px 0' }}>
                  {others && (
                    <MenuRow strong onClick={() => nudge(r)}>
                      Relancer {firstName(r.holder!.displayName)}
                    </MenuRow>
                  )}
                  {canWrite && (
                    <>
                      <MenuRow onClick={() => setMenu({ ...menu, kind: 'due' })}>Fixer une échéance</MenuRow>
                      {r.group !== 'mine' && me && (
                        <MenuRow onClick={() => handTo(p, me)}>{r.holder ? 'Reprendre la main' : 'Prendre la main'}</MenuRow>
                      )}
                      <MenuRow disabled={!r.holder} onClick={() => handTo(p, null)}>
                        <span style={{ color: r.holder ? 'var(--muted)' : undefined }}>Laisser sans main</span>
                      </MenuRow>
                    </>
                  )}
                </div>
              </ContextMenu>
            );
          }

          // 'due' — « Fixer une échéance »: the page's existing dueDate (YYYY-MM-DD).
          const label = ['Échéance', `Pl. ${r.num}`];
          return (
            <ContextMenu at={menu.at} label={label.join(', ')} onClose={close} width={272}>
              <MenuHead title={<Parts items={label} />} />
              <form
                className="ep-relais-due"
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = new FormData(e.currentTarget).get('due') as string;
                  void run(() => updatePage(p.id, { dueDate: v || null }));
                }}
              >
                <label className="ep-label" htmlFor="relais-due">
                  Échéance de la planche
                </label>
                <input id="relais-due" name="due" type="date" className="ep-input" defaultValue={p.dueDate ?? ''} autoFocus />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="submit" className="ep-btn-compact ep-btn-compact--primary ep-relais-act" disabled={busy}>
                    Enregistrer
                  </button>
                  {p.dueDate && (
                    <button
                      type="button"
                      className="ep-btn-compact ep-btn-compact--secondary ep-relais-act"
                      disabled={busy}
                      onClick={() => run(() => updatePage(p.id, { dueDate: null }))}
                    >
                      Retirer l&apos;échéance
                    </button>
                  )}
                </div>
              </form>
            </ContextMenu>
          );
        })()}
    </div>
  );
}
