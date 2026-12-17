'use client';

// Studio · Chapitres (romans) — redesign 6B « Chemin de fer · romans »: the manuscript in one screen, one
// card per chapter (stage band, signes against the objective, la main), the menus a card opens on
// right-click, drag to reorder, the « À toi » bar. « Table » is the same chapters as rows; « Éditeur »
// (?view=editeur) mounts 6A. A novel's unit of work is the CHAPTER: no planches here.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { NOVEL_STAGES, type NovelChapterState, type NovelStage, type WorkspaceChapter } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { createChapter, deleteChapter, duplicateChapter, updateManuscriptChapter } from '../../lib/api';
import Parts from '../Parts';
import ConfirmDialog from '../projet/ConfirmDialog';
import ContextMenu, { MenuHead, MenuNote, MenuRow, type MenuPoint } from './ContextMenu';
import { useStudioProject } from './StudioProject';
import NovelEditor from './NovelEditor';
import { NOVEL_STAGE_META, firstName, fmt, novelHref, pad, pctOf, since, stateOf } from './novel-kit';
import './planches.css';
import './romans.css';

// « 1 chapitre à écrire » — what the holder still has to do, by stage (the redesign says « à écrire »
// for a chapter in corrections too: the writer rewrites).
const TODO_VERB: Record<NovelStage, string> = { plan: 'à écrire', brouillon: 'à écrire', relecture: 'à relire', corrections: 'à écrire', valide: 'à relire' };

type Menu = { at: MenuPoint; chapter: WorkspaceChapter; view: 'root' | 'stage' | 'main' | 'target' };

export default function NovelChaptersTab() {
  const view = useSearchParams().get('view');
  if (view === 'editeur') return <NovelEditor />;
  return <NovelChemin table={view === 'table'} />;
}

function NovelChemin({ table }: { table: boolean }) {
  const router = useRouter();
  const { account } = useSession();
  const { slug, workspace, reload, chapter: current } = useStudioProject();
  const canWrite = workspace.viewer.canWrite;
  const me = account?.id ?? null;

  const [menu, setMenu] = useState<Menu | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<WorkspaceChapter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [targetDraft, setTargetDraft] = useState('');

  const chapters = useMemo(() => [...workspace.chapters].sort((a, b) => a.number - b.number), [workspace.chapters]);
  const people = useMemo(() => new Map([...(workspace.credits ?? []), ...workspace.members].map((m) => [m.accountId, m])), [workspace]);
  const totalSignes = chapters.reduce((n, c) => n + stateOf(c).signes, 0);
  const validated = chapters.filter((c) => stateOf(c).stage === 'valide').length;
  const held = chapters.filter((c) => stateOf(c).holderId === me && stateOf(c).stage !== 'valide');
  const editorHref = (c: WorkspaceChapter) => novelHref(slug, c.number, 'editeur');

  async function run(fn: () => Promise<unknown>) {
    setMenu(null);
    setError(null);
    setBusy(true);
    try {
      await fn();
      reload();
    } catch (e) {
      const err = e as { statusCode?: number; message?: string | string[] };
      setError(
        typeof err.message === 'string' && err.statusCode && err.statusCode < 500
          ? err.message
          : err.statusCode === 403
            ? "Vous n'avez pas le droit de faire cela sur ce projet."
            : "L'action n'a pas abouti. Réessayez.",
      );
    } finally {
      setBusy(false);
    }
  }

  function openMenu(e: React.MouseEvent | React.KeyboardEvent, c: WorkspaceChapter) {
    e.preventDefault();
    const at =
      'clientX' in e && e.clientX
        ? { x: e.clientX, y: e.clientY }
        : (() => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            return { x: r.left + 8, y: r.top + 24 };
          })();
    setMenu({ at, chapter: c, view: 'root' });
  }

  function onDrop(target: WorkspaceChapter) {
    if (!dragId || dragId === target.id) return setDragId(null);
    const id = dragId;
    setDragId(null);
    void run(() => updateManuscriptChapter(id, { position: chapters.findIndex((c) => c.id === target.id) + 1 }));
  }

  const newChapter = () => run(() => createChapter(slug, {}));
  const ctaFor = (m: NovelChapterState) =>
    m.stage === 'corrections' ? { label: 'Reprendre', cls: 'ep-btn-primary' } : m.stage === 'plan' && m.signes === 0 ? { label: 'Commencer', cls: 'ep-btn-secondary' } : { label: 'Ouvrir', cls: 'ep-btn-secondary' };
  const whoLine = (m: NovelChapterState) => {
    const holder = m.holderId ? people.get(m.holderId) : undefined;
    const date = m.stage === 'valide' && m.stageSince ? `validé le ${new Date(m.stageSince).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}` : null;
    const depuis = m.stage !== 'valide' && holder && m.heldSince ? `depuis ${since(m.heldSince)}` : null;
    return { holder, extra: date ?? depuis };
  };

  return (
    <div className="ep-romans">
      <div className="ep-romans-head">
        <div className="ep-romans-heading">
          <div className="ep-eyebrow ep-romans-eyebrow">{workspace.title}</div>
          <h1 className="ep-page-title ep-romans-title">Chemin de fer</h1>
          <div className="ep-romans-sub">
            <Parts
              peers
              items={[
                <>
                  <b>{fmt(totalSignes)}</b> signes{workspace.targetChars ? ` sur ${fmt(workspace.targetChars)} visés` : ''}
                </>,
                <>
                  <b>{validated}</b> chapitre{validated > 1 ? 's' : ''} validé{validated > 1 ? 's' : ''} sur {chapters.length}
                </>,
              ]}
            />
          </div>
        </div>
        <div style={{ flex: 1 }} />
        <Link href={`/projet/${slug}?tab=infos`} className="ep-btn-secondary ep-planches-headbtn">
          Fiche du manuscrit ›
        </Link>
        <div className="ep-planches-views" role="group" aria-label="Vue">
          {table ? <Link href={novelHref(slug, current?.number)}>Chemin de fer</Link> : <span aria-current="true">Chemin de fer</span>}
          {table ? <span aria-current="true">Table</span> : <Link href={novelHref(slug, current?.number, 'table')}>Table</Link>}
          {current ? <Link href={editorHref(current)}>Éditeur</Link> : <span aria-disabled="true">Éditeur</span>}
        </div>
      </div>

      <div className="ep-planches-legend ep-romans-legend">
        <span style={{ color: 'var(--ink)' }}>Étapes :</span>
        {NOVEL_STAGES.map((s) => (
          <span key={s} className="ep-planches-legend-item">
            <span style={{ background: NOVEL_STAGE_META[s].color }} />
            {NOVEL_STAGE_META[s].label}
          </span>
        ))}
        <span className="ep-planches-hint">Glisser une carte réordonne le manuscrit.</span>
      </div>

      {error && (
        <div role="alert" className="ep-planches-error ep-romans-error">
          {error}
        </div>
      )}

      {table ? (
        <div className="ep-romans-tablewrap">
          <table className="ep-romans-table">
            <thead>
              <tr>
                <th scope="col">N°</th>
                <th scope="col">Chapitre</th>
                <th scope="col">Étape</th>
                <th scope="col">Signes</th>
                <th scope="col">Main</th>
                <th scope="col">Commentaires</th>
              </tr>
            </thead>
            <tbody>
              {chapters.map((c) => {
                const m = stateOf(c);
                const { holder } = whoLine(m);
                return (
                  <tr key={c.id} className="ep-row-hover" onContextMenu={(e) => openMenu(e, c)}>
                    <td className="ep-romans-table-num">{pad(c.number)}</td>
                    <td>
                      <Link href={editorHref(c)}>{c.title ?? 'Sans titre'}</Link>
                    </td>
                    <td style={{ color: m.stage === 'corrections' ? 'var(--red-text)' : undefined }}>
                      <span className="ep-romans-dot" style={{ background: NOVEL_STAGE_META[m.stage].color }} aria-hidden="true" />
                      {NOVEL_STAGE_META[m.stage].label}
                    </td>
                    <td>
                      <Parts items={[`${fmt(m.signes)} / ${fmt(m.targetChars)}`, `${pctOf(m)} %`]} />
                    </td>
                    <td>{holder ? holder.displayName : 'Sans main'}</td>
                    <td style={{ color: m.openComments ? 'var(--red-text)' : 'var(--muted2)' }}>{m.openComments}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <ol className="ep-romans-grid" aria-label="Chapitres du manuscrit">
          {chapters.map((c) => {
            const m = stateOf(c);
            const meta = NOVEL_STAGE_META[m.stage];
            const pct = pctOf(m);
            const cta = ctaFor(m);
            const { holder, extra } = whoLine(m);
            const corrections = m.stage === 'corrections';
            return (
              <li
                key={c.id}
                className={['ep-romans-card', corrections ? 'is-corrections' : '', dragId === c.id ? 'is-dragging' : ''].filter(Boolean).join(' ')}
                draggable={canWrite}
                onDragStart={() => setDragId(c.id)}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => canWrite && dragId && e.preventDefault()}
                onDrop={() => onDrop(c)}
                onContextMenu={(e) => openMenu(e, c)}
                onKeyDown={(e) => {
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) openMenu(e, c);
                }}
                aria-label={`Chapitre ${pad(c.number)} : ${c.title ?? 'Sans titre'}, ${corrections ? 'corrections à traiter' : meta.label}, ${fmt(m.signes)} signes sur ${fmt(m.targetChars)}`}
              >
                <div className="ep-romans-band" style={{ background: meta.color }} />
                <div className="ep-romans-body">
                  <div className="ep-romans-top">
                    <span className="ep-romans-num" style={m.stage === 'plan' ? { color: 'var(--muted2)' } : undefined}>
                      {pad(c.number)}
                    </span>
                    <span className="ep-romans-names">
                      <b>{c.title ?? 'Sans titre'}</b>
                      <span className="ep-romans-stage" style={corrections ? { color: 'var(--red-text)' } : undefined}>
                        {corrections ? 'Corrections à traiter' : meta.label}
                      </span>
                    </span>
                  </div>
                  <div className="ep-romans-count">
                    <b>{fmt(m.signes)}</b>
                    <span>signes sur {fmt(m.targetChars)}</span>
                  </div>
                  <div className="ep-romans-progress">
                    <span className="ep-romans-bar">
                      <span style={{ width: `${pct}%`, background: meta.color }} />
                    </span>
                    <span className="ep-romans-pct">{pct} %</span>
                  </div>
                  <div className="ep-romans-foot">
                    <span className="ep-romans-avatar" style={holder ? undefined : { opacity: 0.25 }} aria-hidden="true">
                      {holder?.avatar && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={holder.avatar} alt="" />
                      )}
                    </span>
                    <span className="ep-romans-who">
                      <Parts lead={!!holder} items={[holder ? firstName(holder.displayName) : 'Sans main', extra]} />
                    </span>
                    <Link href={editorHref(c)} className={`${cta.cls} ep-romans-cta`} aria-label={`${cta.label} le chapitre ${pad(c.number)}`}>
                      {cta.label}
                    </Link>
                  </div>
                </div>
              </li>
            );
          })}
          {canWrite && (
            <li className="ep-romans-addcell">
              <button type="button" className="ep-romans-add" disabled={busy} onClick={() => void newChapter()}>
                ＋ Nouveau chapitre
              </button>
            </li>
          )}
        </ol>
      )}

      <div style={{ flex: 1 }} />
      <div className="ep-planches-atoi">
        <span className="ep-planches-atoi-label">À toi</span>
        {held.length > 0 ? (
          <>
            <span className="ep-planches-atoi-what">
              {held.length} chapitre{held.length > 1 ? 's' : ''}{' '}
              {held.every((c) => stateOf(c).stage === stateOf(held[0]!).stage) ? TODO_VERB[stateOf(held[0]!).stage] : 'à traiter'}
            </span>
            <span className="ep-planches-atoi-nums">
              <Parts
                items={[
                  `ch. ${held.map((c) => pad(c.number)).join(', ')}`,
                  `${fmt(held.reduce((n, c) => n + Math.max(0, stateOf(c).targetChars - stateOf(c).signes), 0))} signes à écrire`,
                ]}
              />
            </span>
            <div style={{ flex: '1 1 auto', minWidth: 12 }} />
            <Link href={editorHref(held[0]!)} className="ep-planches-atoi-ghost">
              Voir les commentaires
            </Link>
            <Link href={editorHref(held[0]!)} className="ep-btn-primary" style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}>
              Ouvrir le chapitre {pad(held[0]!.number)}
            </Link>
          </>
        ) : (
          <span className="ep-planches-atoi-nums">Aucun chapitre ne t&apos;attend.</span>
        )}
      </div>

      {/* ── Menus (drawn under the screen in the redesign) ── */}
      {menu &&
        (() => {
          const c = menu.chapter;
          const m = stateOf(c);
          const idx = chapters.findIndex((x) => x.id === c.id);
          const label = `Chapitre ${pad(c.number)}`;
          const close = () => setMenu(null);
          const to = (v: Menu['view']) => setMenu({ ...menu, view: v });
          const holder = m.holderId ? people.get(m.holderId) : undefined;
          const cur = NOVEL_STAGES.indexOf(m.stage);
          return (
            <ContextMenu at={menu.at} label={label} onClose={close} width={menu.view === 'root' ? 290 : 296}>
              {menu.view === 'root' && (
                <>
                  <MenuHead title={label} meta={`${fmt(m.signes)} signes`} />
                  <div style={{ padding: '6px 0' }}>
                    <MenuRow strong onClick={() => router.push(editorHref(c))}>
                      Ouvrir dans l&apos;éditeur
                    </MenuRow>
                    <MenuRow onClick={() => router.push(editorHref(c))} hint={m.openComments || undefined} hintRed>
                      Voir les commentaires
                    </MenuRow>
                    <MenuRow onClick={() => router.push(`/projet/${slug}?tab=infos&view=chapitre&ch=${c.number}`)}>Fiche du chapitre</MenuRow>
                    {canWrite && (
                      <>
                        <MenuRow sep onClick={() => to('stage')} hint="›">
                          Changer d&apos;étape
                        </MenuRow>
                        <MenuRow onClick={() => to('main')} hint={`${holder ? firstName(holder.displayName) : 'sans main'} ›`}>
                          Passer la main
                        </MenuRow>
                        <MenuRow
                          onClick={() => {
                            setTargetDraft(String(m.targetChars));
                            to('target');
                          }}
                          hint={`${fmt(m.targetChars)} ›`}
                        >
                          Objectif de signes
                        </MenuRow>
                        <MenuRow
                          sep
                          onClick={() =>
                            run(async () => {
                              const created = await createChapter(slug, {});
                              await updateManuscriptChapter(created.id, { position: idx + 2 });
                            })
                          }
                        >
                          Insérer un chapitre après
                        </MenuRow>
                        <MenuRow onClick={() => run(() => duplicateChapter(c.id))}>Dupliquer</MenuRow>
                        {workspace.viewer.canManage && (
                          // The leadership's decision (the API refuses a writer, and a chapter that was ever online).
                          <MenuRow
                            danger
                            onClick={() => {
                              close();
                              setConfirmDelete(c);
                            }}
                          >
                            Supprimer le chapitre
                          </MenuRow>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
              {menu.view === 'stage' && (
                <>
                  <div style={{ padding: '6px 0' }}>
                    <MenuRow onClick={() => to('root')}>‹ Retour</MenuRow>
                    {NOVEL_STAGES.map((s, i) => {
                      const isCurrent = s === m.stage;
                      const blocked = s === 'valide' && m.openComments > 0;
                      const dot = isCurrent ? NOVEL_STAGE_META[s].color : blocked ? 'var(--chip)' : i < cur ? 'var(--stage-d)' : 'var(--stage-a)';
                      return (
                        <div key={s} role="none" style={isCurrent ? { background: 'var(--red-soft)' } : undefined}>
                          <MenuRow
                            strong={isCurrent}
                            disabled={blocked}
                            hint={isCurrent ? 'actuelle' : blocked ? 'bloqué' : i < cur ? 'fait' : undefined}
                            hintRed={isCurrent}
                            onClick={() => (isCurrent ? close() : run(() => updateManuscriptChapter(c.id, { stage: s })))}
                          >
                            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: dot }} />
                            {NOVEL_STAGE_META[s].label}
                          </MenuRow>
                        </div>
                      );
                    })}
                  </div>
                  {m.openComments > 0 && (
                    <MenuNote>
                      <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                        {m.openComments} commentaire{m.openComments > 1 ? 's ouverts empêchent' : ' ouvert empêche'} le passage en Validé.
                      </span>
                    </MenuNote>
                  )}
                </>
              )}
              {menu.view === 'main' && (
                <>
                  <MenuHead title={<Parts items={['Passer la main', `ch. ${pad(c.number)}`]} />} />
                  <div style={{ padding: '6px 0' }}>
                    <MenuRow onClick={() => to('root')}>‹ Retour</MenuRow>
                    {workspace.members.map((p) => {
                      const isHolder = m.holderId === p.accountId;
                      return (
                        <MenuRow
                          key={p.accountId}
                          strong={isHolder}
                          hint={isHolder ? 'a la main' : undefined}
                          onClick={() => (isHolder ? close() : run(() => updateManuscriptChapter(c.id, { holderId: p.accountId })))}
                        >
                          <span aria-hidden="true" className="ep-planches-dot-avatar" />
                          {p.displayName}
                        </MenuRow>
                      );
                    })}
                    <MenuRow sep disabled={!m.holderId} onClick={() => run(() => updateManuscriptChapter(c.id, { holderId: null }))}>
                      Laisser sans main
                    </MenuRow>
                  </div>
                </>
              )}
              {menu.view === 'target' && (
                <>
                  <MenuHead title={<Parts items={['Objectif', `ch. ${pad(c.number)}`]} />} />
                  <form
                    style={{ padding: '10px 13px', display: 'flex', flexDirection: 'column', gap: 8 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = Number(targetDraft.replace(/\s/g, ''));
                      if (!Number.isInteger(n) || n < 1) return setError('L’objectif de signes doit être un entier positif.');
                      void run(() => updateManuscriptChapter(c.id, { targetChars: n }));
                    }}
                  >
                    <label className="ep-label" htmlFor="ep-romans-target" style={{ margin: 0 }}>
                      Signes visés
                    </label>
                    <input
                      id="ep-romans-target"
                      className="ep-input"
                      inputMode="numeric"
                      value={targetDraft}
                      onChange={(e) => setTargetDraft(e.target.value)}
                      autoFocus
                    />
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="ep-btn-secondary ep-romans-menubtn" onClick={() => to('root')}>
                        Annuler
                      </button>
                      <button type="submit" className="ep-btn-primary ep-romans-menubtn">
                        Enregistrer
                      </button>
                    </div>
                  </form>
                </>
              )}
            </ContextMenu>
          );
        })()}

      {confirmDelete && (
        <ConfirmDialog
          title="Supprimer le chapitre ?"
          message={`« ${confirmDelete.title ?? `Chapitre ${confirmDelete.number}`} » quitte le manuscrit. Son texte reste dans les Fichiers du projet.`}
          confirmLabel="Supprimer le chapitre"
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            const c = confirmDelete;
            setConfirmDelete(null);
            void run(() => deleteChapter(c.id));
          }}
        />
      )}
    </div>
  );
}
