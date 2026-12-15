'use client';

// Studio · Groupe › Rôles & droits — redesign 5D « Ce que chacun peut » (/projet/[slug]/groupe). The
// Studio layout draws the bar + tab row (Groupe active); this renders below it: the rights matrix,
// then the members × part table (« Modifier » → edit the split, « Enregistrer » saves it), then CS-11's
// « Droits & licence » (own data and save: see DroitsLicence).
//
// The matrix shows the rights the SERVER enforces (CS-10), mapped onto the redesign's columns — see
// RIGHTS below. Rows the redesign draws without a server gate (« Poser les bulles », « Publier un
// chapitre ») are left out; « Revenus du projet », « Modification en attente » and « Historique des
// parts » have no data source (MR-* not built, no split proposals, no split history) and are omitted.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ApiError, GroupMemberDto, GroupMembersResponse } from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { getGroupMembers, updateRevenueSplit } from '../../lib/api';
import ContextMenu, { MenuHead, MenuRow, type MenuPoint } from '../studio/ContextMenu';
import { useStudioProject } from '../studio/StudioProject';
import { MemberAvatar, roleLines } from '../studio/groupe-shared';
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
      { label: 'Modifier la fiche publique', sub: 'Visibilité : direction du groupe seulement', cells: ['A', 'C', 'C', 'C', '-'] },
      { label: 'Modifier le partage des revenus', sub: 'Personne ne peut réduire la part d’autrui', cells: LEAD_ONLY },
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
  const [menu, setMenu] = useState<{ member: GroupMemberDto; at: MenuPoint } | null>(null);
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

  // « Part des revenus N % › » from the Groupe tab lands on #parts — scroll there once it renders.
  useEffect(() => {
    if (group && window.location.hash === '#parts') document.getElementById('parts')?.scrollIntoView();
  }, [group]);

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
  // Mirrors the server's consent rule: give from your own share, never take from someone else's.
  const takesFromOther = editing && group.members.some((m) => m.accountId !== selfId && pctOf(m) < m.sharePct);
  const problem = !editing
    ? null
    : total !== 100
      ? 'Le total des parts doit faire 100 %.'
      : takesFromOther
        ? 'Seule la personne concernée peut réduire sa part.'
        : null;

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
    try {
      setGroup(await updateRevenueSplit(slug, { shares: group.members.map((m) => ({ memberId: m.id, pct: pctOf(m) })) }));
      setEditing(false);
    } catch (err) {
      setError((err as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.');
    } finally {
      setSaving(false);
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
              Seule la personne concernée peut réduire sa part : on ne peut donner que sur la sienne. Un membre retiré du
              projet rend sa part à la fondation.
            </div>
          </section>

          <DroitsLicence slug={slug} />
        </div>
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
