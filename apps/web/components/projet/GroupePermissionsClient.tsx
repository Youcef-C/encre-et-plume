'use client';

// Studio · Groupe › Rôles & droits — redesign 5D « Ce que chacun peut » (/projet/[slug]/groupe). The
// Studio layout draws the bar + tab row (Groupe active); this renders below it: the rights matrix,
// then the members × part table (« Modifier » → edit the split, « Enregistrer » PROPOSES it), then CS-11's
// « Droits & licence » (own data and save: see DroitsLicence). The aside: « Modification en attente » (a
// split that takes from someone waits for their consent, CS-10) and « Historique des parts ».
//
// The matrix shows the rights the SERVER enforces (CS-10), mapped onto the redesign's columns — see
// RIGHTS below. Rows the redesign draws without a server gate (« Poser les bulles », « Publier un
// chapitre ») are left out; « Revenus du projet » is MR-5's page, not drawn from here.
// Induced deviation (owner decision 2026-12-15, Q2; the redesign draws no Fusion control): the « Droit
// « Fusion » » card under the matrix, one OnBrandCheckbox per member. A leader (or the owner) grants or revokes
// it; leadership always holds it (checked, locked); nobody toggles their own. The server enforces all of it.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ApiError, GroupMemberDto, GroupMembersResponse, GroupPermission, ProposalAnswer } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { answerGroupProposal, getGroupMembers, updateGroupMember, updateRevenueSplit, withdrawGroupProposal } from '../../lib/api';
import ContextMenu, { MenuHead, MenuRow, type MenuPoint } from '../studio/ContextMenu';
import { useStudioProject } from '../studio/StudioProject';
import { MemberAvatar, PendingProposal, SplitHistory, isLead, roleLines } from '../studio/groupe-shared';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import DroitsLicence from './DroitsLicence';
import '../studio/groupe.css';

type Cell = 'A' | 'C' | '-';
const COLUMNS = ['Fondation', 'Scénario', 'Dessin', 'Lettrage', 'Lecture seule'] as const;
const CELL_LABEL: Record<Cell, string> = { A: 'Autorisé', C: 'Sous condition', '-': 'Interdit' };

// Server gate per row → cells. « Écriture » = assertCanWrite (scénario, versions, planches & cases,
// fichiers, main, fiche) — the three crafts hold it by default, « Lecture seule » does not.
// « Corrections » = assertCanCorrect. Leadership (owner / chef·fe / co-chef·fe) = canManageProject.
const WRITE: Cell[] = ['A', 'A', 'A', 'A', '-'];
const LEAD_ONLY: Cell[] = ['A', '-', '-', '-', '-'];
const RIGHTS: { group: string; rows: { label: string; sub?: string; cells: Cell[] }[] }[] = [
  {
    group: 'Écrire',
    rows: [
      { label: 'Modifier le scénario du chapitre', cells: WRITE },
      { label: 'Figer une version du scénario', cells: WRITE },
      { label: 'Modifier les cases d’une planche', cells: WRITE },
    ],
  },
  {
    group: 'Dessiner',
    rows: [
      { label: 'Déposer un nemu ou un encrage', cells: WRITE },
      // CS-26: entering « Validé » needs Écriture AND no open correction — for everyone.
      { label: 'Valider une planche', sub: 'Seulement si aucune correction n’est ouverte', cells: ['C', 'C', 'C', 'C', '-'] },
    ],
  },
  {
    group: 'Relayer',
    rows: [
      { label: 'Ouvrir une correction', sub: 'Tout le monde sauf la lecture seule', cells: WRITE },
      { label: 'Passer la main', cells: WRITE },
      { label: 'Reprendre la main de quelqu’un', cells: WRITE },
    ],
  },
  {
    group: 'Administrer',
    rows: [
      { label: 'Inviter ou retirer un membre', cells: LEAD_ONLY },
      // Écriture edits the sheet; visibility is a leadership decision (projects.service updateInfo).
      { label: 'Modifier la fiche publique', sub: 'Visibilité et demandes de collaboration : direction du groupe seulement', cells: ['A', 'C', 'C', 'C', '-'] },
      { label: 'Modifier le partage des revenus', sub: 'Toute modification demande l’accord de la personne concernée', cells: LEAD_ONLY },
    ],
  },
];

function Mark({ cell }: { cell: Cell }) {
  return (
    <span
      role="img"
      aria-label={CELL_LABEL[cell]}
      data-cell={cell}
      style={{
        width: 13,
        height: 13,
        display: 'inline-block',
        ...(cell === 'A'
          ? { background: 'var(--ink)' }
          : cell === 'C'
            ? { background: 'var(--stage-b)' }
            : { border: '1px solid var(--line)' }),
      }}
    />
  );
}

const clampPct = (raw: string): number => {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
};

export default function GroupePermissionsClient() {
  const { slug } = useStudioProject();
  const { account } = useSession();
  const router = useRouter();
  const selfId = account?.id ?? null;

  const [group, setGroup] = useState<GroupMembersResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const [menu, setMenu] = useState<{ member: GroupMemberDto; at: MenuPoint } | null>(null);
  const [fusionBusy, setFusionBusy] = useState<string | null>(null);
  const [fusionError, setFusionError] = useState<string | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const focusId = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    getGroupMembers(slug)
      .then((g) => {
        if (!alive) return;
        setGroup(g);
        setLoadError(null);
      })
      .catch((err: ApiError) => alive && setLoadError(err?.message ?? 'Groupe indisponible'));
    return () => {
      alive = false;
    };
  }, [slug, reloadKey]);

  // « Part des revenus N % › » from the Groupe tab lands on #parts — scroll there once it renders. A consent
  // request (CS-10 notification) lands there too: when the pending split asks this viewer, show that card first
  // (below the table on a narrow screen).
  const asksMe = !!group?.proposals?.some((p) => p.kind === 'split' && p.viewerCanAnswer);
  useEffect(() => {
    if (!group || window.location.hash !== '#parts') return;
    document.getElementById(asksMe ? 'modification-en-attente' : 'parts')?.scrollIntoView();
  }, [group, asksMe]);

  useEffect(() => {
    if (editing && focusId.current) inputs.current[focusId.current]?.focus();
  }, [editing]);

  if (loadError) {
    return (
      <div className="ep-groupe">
        <div role="alert" className="ep-groupe-card" style={{ margin: '24px 26px', padding: '22px 20px', maxWidth: 560 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, textTransform: 'uppercase', marginBottom: 8 }}>
            Groupe indisponible
          </div>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 14px' }}>{loadError}</p>
          <button type="button" className="ep-btn-primary" onClick={() => setReloadKey((k) => k + 1)}>
            Réessayer
          </button>
        </div>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="ep-groupe" role="status" aria-label="Chargement…" style={{ padding: '20px 26px' }}>
        <div aria-hidden="true" style={{ height: 520, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
      </div>
    );
  }

  const canManage = group.viewer.canManage;
  const pctOf = (m: GroupMemberDto) => (editing ? clampPct(draft[m.id] ?? '') : m.sharePct);
  const total = group.members.reduce((sum, m) => sum + pctOf(m), 0);
  const dirty = editing && group.members.some((m) => pctOf(m) !== m.sharePct);
  const problem = editing && total !== 100 ? 'Le total des parts doit faire 100 %.' : null;
  // The server's consent rule, said before saving: taking from someone becomes a proposal that waits for them.
  const reduced = editing ? group.members.filter((m) => m.accountId !== selfId && pctOf(m) < m.sharePct).map((m) => m.name) : [];
  const consentHint =
    reduced.length === 0
      ? null
      : reduced.length === 1
        ? `Réduire la part de ${reduced[0]} demande son accord : la modification attendra sa réponse.`
        : `Réduire la part de ${reduced.join(', ')} demande leur accord : la modification attendra leurs réponses.`;
  const pendingSplits = (group.proposals ?? []).filter((p) => p.kind === 'split');

  const startEdit = (m: GroupMemberDto) => {
    focusId.current = m.id;
    if (editing) {
      inputs.current[m.id]?.focus();
      return;
    }
    setDraft(Object.fromEntries(group.members.map((x) => [x.id, String(x.sharePct)])));
    setError(null);
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await updateRevenueSplit(slug, { shares: group.members.map((m) => ({ memberId: m.id, pct: pctOf(m) })) });
      setGroup(next);
      setEditing(false);
      setHistoryKey((k) => k + 1);
      if (consentHint && (next.proposals ?? []).some((p) => p.kind === 'split')) {
        setNotice('Proposition envoyée : elle s’appliquera quand les personnes concernées l’auront acceptée.');
      }
    } catch (err) {
      setError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setSaving(false);
    }
  };

  const answer = async (proposalId: string, action: ProposalAnswer | 'withdraw') => {
    setAnswering(true);
    setError(null);
    setNotice(null);
    try {
      setGroup(await (action === 'withdraw' ? withdrawGroupProposal(slug, proposalId) : answerGroupProposal(slug, proposalId, action)));
      setHistoryKey((k) => k + 1);
    } catch (err) {
      setError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
      setReloadKey((k) => k + 1); // a proposal closed meanwhile: show the group as it is now
    } finally {
      setAnswering(false);
    }
  };

  const toggleFusion = async (m: GroupMemberDto, on: boolean) => {
    setFusionBusy(m.id);
    setFusionError(null);
    const permissions: GroupPermission[] = on ? [...m.permissions, 'fusion'] : m.permissions.filter((p) => p !== 'fusion');
    try {
      setGroup(await updateGroupMember(m.id, { permissions }));
    } catch (err) {
      setFusionError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setFusionBusy(null);
    }
  };

  let rowIndex = 0;

  return (
    <div className="ep-groupe">
      <div className="ep-groupe-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div className="ep-eyebrow">Groupe › Rôles &amp; droits</div>
          <h1 className="ep-page-title" style={{ fontSize: 34 }}>
            Ce que chacun peut
          </h1>
        </div>
        <div style={{ flex: 1 }} />
        <Link href={`/projet/${slug}?tab=groupe`} className="ep-btn-secondary ep-groupe-headbtn">
          ‹ Retour au groupe
        </Link>
        {canManage && (
          <button
            type="button"
            className="ep-btn-dark ep-groupe-headbtn"
            disabled={!dirty || !!problem || saving}
            aria-busy={saving || undefined}
            onClick={() => void save()}
          >
            Enregistrer
          </button>
        )}
      </div>

      <div className="ep-groupe-body">
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="ep-groupe-card" role="table" aria-label="Droits par rôle">
            <div role="row" className="ep-droits-grid ep-droits-head">
              <span role="columnheader">Droit</span>
              {COLUMNS.map((c) => (
                <span role="columnheader" key={c} className="ep-droits-col">
                  <span>{c}</span>
                </span>
              ))}
            </div>
            {RIGHTS.map((g, gi) => (
              <div role="rowgroup" key={g.group}>
                <div role="row" className="ep-droits-section" style={gi > 0 ? { borderTop: '1px solid var(--line)' } : undefined}>
                  <span role="rowheader">{g.group}</span>
                </div>
                {g.rows.map((r) => {
                  const alt = rowIndex++ % 2 === 1;
                  return (
                    <div role="row" key={r.label} className="ep-droits-grid ep-droits-row" data-alt={alt || undefined}>
                      <span role="rowheader" style={{ minWidth: 0 }}>
                        {r.label}
                        {r.sub && (
                          <>
                            <br />
                            <span style={{ fontSize: 11, color: 'var(--muted2)' }}>{r.sub}</span>
                          </>
                        )}
                      </span>
                      {r.cells.map((cell, ci) => (
                        <span role="cell" key={COLUMNS[ci]} aria-label={`${COLUMNS[ci]} : ${CELL_LABEL[cell]}`} className="ep-droits-cell">
                          <Mark cell={cell} />
                        </span>
                      ))}
                    </div>
                  );
                })}
              </div>
            ))}
            <div className="ep-droits-legend">
              {(['A', 'C', '-'] as Cell[]).map((c) => (
                <span key={c} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Mark cell={c} /> {CELL_LABEL[c]}
                </span>
              ))}
              <div style={{ flex: 1 }} />
              <span>La fondation est unique ; les responsables et co-responsables de groupe ont ses droits.</span>
            </div>
          </section>

          <section id="fusion" className="ep-groupe-card" aria-label="Droit « Fusion »" aria-busy={!!fusionBusy || undefined} style={{ padding: '16px 18px' }}>
            <div className="ep-groupe-aside-title">Droit « Fusion »</div>
            <p style={{ margin: '0 0 10px', fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
              Intégrer une version proposée, ou un fichier proposé pour une planche. Les responsables et co-responsables de groupe
              l&apos;ont toujours ; une personne responsable de groupe l&apos;accorde ou le retire aux autres membres.
            </p>
            {fusionError && (
              <p role="alert" style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 700, color: 'var(--red-text)' }}>
                {fusionError}
              </p>
            )}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {group.members.map((m) => {
                const always = isLead(m);
                const editable = group.viewer.isLeader && !always && m.accountId !== selfId;
                return (
                  <li key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 11, minHeight: 44, borderTop: '1px solid var(--line)', flexWrap: 'wrap' }}>
                    <MemberAvatar avatar={m.avatar} size={24} />
                    <b style={{ fontSize: 13, flex: '1 1 140px', minWidth: 0, overflowWrap: 'anywhere' }}>{m.name}</b>
                    {always && <span style={{ fontSize: 11, color: 'var(--muted2)' }}>toujours</span>}
                    <OnBrandCheckbox
                      label="Fusion"
                      aria-label={`Fusion pour ${m.name}`}
                      checked={m.effectivePermissions.includes('fusion')}
                      disabled={!editable || fusionBusy !== null}
                      onChange={(e) => void toggleFusion(m, e.target.checked)}
                      style={{ minHeight: 44 }}
                    />
                  </li>
                );
              })}
            </ul>
          </section>

          <section id="parts" className="ep-groupe-card" aria-label="Partage des revenus">
            <div className="ep-parts-grid ep-parts-head" aria-hidden="true">
              <span>Membre</span>
              <span>Rôle</span>
              <span>Part</span>
              <span>%</span>
              <span style={{ textAlign: 'right' }}>Action</span>
            </div>
            {(error || problem) && (
              <p role="alert" className="ep-groupe-error">
                {error ?? problem}
              </p>
            )}
            {!error && !problem && consentHint && (
              <p className="ep-groupe-error" style={{ color: 'var(--muted)' }}>
                {consentHint}
              </p>
            )}
            {notice && (
              <p role="status" className="ep-groupe-error" style={{ color: 'var(--ink)' }}>
                {notice}
              </p>
            )}
            {group.members.map((m, i) => {
              const pct = pctOf(m);
              const self = m.accountId === selfId;
              const lines = roleLines(m);
              return (
                <div key={m.id} className="ep-parts-grid ep-parts-row" data-alt={i % 2 === 0 || undefined}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <MemberAvatar avatar={m.avatar} size={30} />
                    <b style={{ fontSize: 13 }}>{m.name}</b>
                  </span>
                  <span className="ep-parts-role" style={{ fontSize: 12, fontWeight: 700 }}>
                    {lines.main}
                    {lines.sub && m.isOwner ? ` ${lines.sub}` : ''}
                  </span>
                  <span className="ep-parts-bar" aria-hidden="true">
                    <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: self ? 'var(--red)' : 'var(--ink)' }} />
                  </span>
                  {editing ? (
                    <span className="ep-parts-pct" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <input
                        ref={(el) => {
                          inputs.current[m.id] = el;
                        }}
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        inputMode="numeric"
                        className="ep-input"
                        aria-label={self ? 'Votre part exacte' : `Part exacte de ${m.name}`}
                        value={draft[m.id] ?? ''}
                        disabled={saving}
                        onChange={(e) => setDraft((d) => ({ ...d, [m.id]: e.target.value }))}
                        style={{ width: 64, minHeight: 36, padding: '4px 8px', fontWeight: 700 }}
                      />
                      <span aria-hidden="true" style={{ fontWeight: 700 }}>
                        %
                      </span>
                    </span>
                  ) : (
                    <span className="ep-parts-pct" style={{ fontFamily: 'var(--font-display)', fontSize: 19 }}>
                      {pct} %{self && <span className="sr-only"> (votre part)</span>}
                    </span>
                  )}
                  <span className="ep-groupe-actions">
                    {canManage && (
                      <button
                        type="button"
                        className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                        aria-label={self ? 'Modifier votre part' : `Modifier la part de ${m.name}`}
                        onClick={() => startEdit(m)}
                      >
                        Modifier
                      </button>
                    )}
                    {m.slug && (
                      <button
                        type="button"
                        className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                        aria-label={`Plus d’actions pour ${m.name}`}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setMenu({ member: m, at: { x: r.right - 220, y: r.bottom + 4 } });
                        }}
                      >
                        ⋯
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
            <div className="ep-parts-grid ep-parts-row" style={{ borderTop: '1px solid var(--line)', borderBottom: 'none' }}>
              <span style={{ fontWeight: 700 }}>Total</span>
              <span className="ep-parts-role" />
              <span className="ep-parts-bar" aria-hidden="true">
                <span style={{ display: 'block', height: '100%', width: `${Math.min(100, total)}%`, background: 'var(--ink)' }} />
              </span>
              <span className="ep-parts-pct" aria-live="polite" style={{ fontFamily: 'var(--font-display)', fontSize: 19 }}>
                {total} %
              </span>
              <span style={{ textAlign: 'right', fontSize: 11, fontWeight: 700, color: 'var(--muted2)' }}>
                {editing ? (
                  <button
                    type="button"
                    className="ep-btn-compact ep-btn-compact--secondary ep-groupe-act"
                    disabled={saving}
                    onClick={() => {
                      setEditing(false);
                      setError(null);
                    }}
                  >
                    Annuler
                  </button>
                ) : (
                  'Réparti'
                )}
              </span>
            </div>
            <div style={{ padding: '13px 18px', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.5 }}>
              Réduire la part de quelqu&apos;un demande son accord ; donner sur la sienne s&apos;applique tout de suite. Un
              membre retiré garde sa part sur ce qui a déjà été gagné, la suite revient à la fondation.
            </div>
          </section>

          <DroitsLicence slug={slug} />
        </div>

        <aside className="ep-groupe-aside" style={{ '--groupe-aside': '274px' } as React.CSSProperties}>
          {pendingSplits.map((p) => (
            <PendingProposal
              key={p.id}
              id="modification-en-attente"
              p={p}
              busy={answering}
              onAnswer={(a) => void answer(p.id, a)}
              onWithdraw={() => void answer(p.id, 'withdraw')}
            />
          ))}
          <SplitHistory slug={slug} reloadKey={historyKey} />
        </aside>
      </div>

      {menu && menu.member.slug && (
        <ContextMenu at={menu.at} label={`Actions pour ${menu.member.name}`} onClose={() => setMenu(null)} width={220}>
          <MenuHead title={menu.member.name} />
          <div style={{ padding: '6px 0' }}>
            <MenuRow hint="›" onClick={() => router.push(`/${menu.member.slug}`)}>
              Voir le profil
            </MenuRow>
          </div>
        </ContextMenu>
      )}
    </div>
  );
}
