'use client';

// Studio · Publier — redesign « Studio - Directions » section 5f « Mettre en ligne », for the CURRENT
// chapter. The Studio layout draws the bar + tab row; this renders below it: the « Avant de publier »
// checklist (derived from the workspace with the SAME rule the server re-runs — `chapterPublishBlockers`),
// the « Mise en ligne » card (date, access, followers, options → POST /chapters/:id/publish, or PATCH
// for « Enregistrer le brouillon »), the « Exporter » menu, and the reader preview + last release cards.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CHAPTER_RESUME_MIN,
  PROJECT_RHYTHMS,
  UNPUBLISH_LOCK_MS,
  canPublishChapter,
  chapterPageNumbers,
  chapterPublishBlockers,
  nextReleaseSlot,
  plancheArt,
  type PublishBlocker,
  type WorkspaceChapter,
  type WorkspacePage,
} from '@encre-et-plume/shared';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import Parts from '../Parts';
import { anchoredPanelStyle, useAnchoredPopover } from '../useAnchoredPopover';
import { CaretDownIcon } from '../icons';
import { coverStyle } from '../../lib/cover';
import { publishChapter, unpublishChapter, updateChapter, updateProjectInfo } from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { Splitter, usePanelSize } from './Resizable';
import { useStudioProject } from './StudioProject';
import { chapterLabel } from './StudioBar';
import { infosHref } from './infos-kit';
import { craftLabel } from './groupe-shared';
import './publier.css';

const pad = (n: number) => String(n).padStart(2, '0');
/** A Date as the value of an <input type="datetime-local"> (local time, minute precision). */
const toLocalInput = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
const whenLabel = (iso: string) =>
  `${dayLabel(iso)}, ${new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

/** « P.09 et P.14 » — the first few planches of a list, then « +N ». */
function plancheList(labels: string[]): string {
  const shown = labels.slice(0, 3).map((l) => `P.${l.padStart(2, '0')}`);
  const rest = labels.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} +${rest}`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} et ${shown[shown.length - 1]}` : (shown[0] ?? '');
}

const isOnline = (c: WorkspaceChapter, now: number) => c.status === 'published' && !!c.publishAt && new Date(c.publishAt).getTime() <= now;

export default function Publier() {
  const { chapter } = useStudioProject();
  if (!chapter) {
    return (
      <div role="status" style={{ padding: 28, fontSize: 13, color: 'var(--muted)' }}>
        Créez un chapitre pour le publier.
      </div>
    );
  }
  // Keyed: the form state is the chapter's — switching chapter starts from that chapter's options.
  return <PublierChapter key={chapter.id} chapter={chapter} />;
}

function PublierChapter({ chapter }: { chapter: WorkspaceChapter }) {
  const aside = usePanelSize('publier-aside', 290, 200, 480); // the right column, resizable from 1100px
  const { slug, workspace: ws, reload, chapterPages } = useStudioProject();
  const canManage = ws.viewer.canManage;
  const now = Date.now();
  const published = chapter.status === 'published';
  const scheduledAt = chapter.status === 'scheduled' && chapter.publishAt ? chapter.publishAt : null;
  const announced = chapter.publishAt && new Date(chapter.publishAt).getTime() > now ? new Date(chapter.publishAt) : new Date(now);

  // CS-9 « Rythme »: the slot after the latest other release (scheduled or online) at the project's rhythm.
  const slotFor = (r: string | null) => {
    const latest = Math.max(0, ...ws.chapters.filter((c) => c.id !== chapter.id && c.publishAt && c.status !== 'draft').map((c) => new Date(c.publishAt!).getTime()));
    const slot = latest ? nextReleaseSlot(new Date(latest), r) : null;
    return slot && slot.getTime() > now ? slot : null;
  };
  const [rhythm, setRhythm] = useState(ws.rhythm ?? '');
  // An online chapter shows its release date (read-only); otherwise an announced date ahead, else the
  // rhythm's next slot, else now.
  const [when, setWhen] = useState(toLocalInput(published && chapter.publishAt ? new Date(chapter.publishAt) : chapter.publishAt && announced.getTime() > now ? announced : (slotFor(ws.rhythm ?? null) ?? announced)));
  const [premium, setPremium] = useState(!!chapter.premium);
  const [notifyFollowers, setNotifyFollowers] = useState(true);
  const [allowComments, setAllowComments] = useState(chapter.allowComments ?? true);
  const [allowOffline, setAllowOffline] = useState(!!chapter.allowOffline);
  const [readingVersion, setReadingVersion] = useState(!!chapter.readingVersion);
  const [busy, setBusy] = useState<'draft' | 'publish' | 'unpublish' | null>(null);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const chQs = `ch=${chapter.number}`;
  const numbers = useMemo(() => chapterPageNumbers(chapterPages), [chapterPages]);
  const numberOf = (p: WorkspacePage) => numbers[chapterPages.indexOf(p)]?.label ?? '';
  const art = (p: WorkspacePage) => plancheArt(p.linkedFiles);
  const rightsPending = ws.rightsPending ?? 0;
  const blockers: PublishBlocker[] = [
    ...chapterPublishBlockers({
      pages: chapterPages.map((p) => ({ stage: p.stage, openCorrectionCount: p.openCorrectionCount, hasArt: art(p) !== null })),
      coverImage: chapter.coverImage,
      resume: chapter.resume,
    }),
    // CS-11: the server adds it too (every current member accepted the rights & licence in force).
    ...(rightsPending > 0 ? (['droits'] as const) : []),
  ];
  const blocking = (b: PublishBlocker) => blockers.includes(b);
  const publishable = canPublishChapter(blockers, readingVersion, chapterPages.length);

  // ── checklist rows (label, state, action), all from the workspace ──
  // A state with a detail reads as two parts (lead + lighter detail); a plain state stays plain.
  const parts = (lead: string, detail: string | null) => (detail ? <Parts items={[lead, detail]} /> : lead);
  const total = chapterPages.length;
  const notValidated = chapterPages.filter((p) => p.stage !== 'valide');
  const withCorrections = chapterPages.filter((p) => p.openCorrectionCount > 0);
  const openCorrections = withCorrections.reduce((n, p) => n + p.openCorrectionCount, 0);
  const missingArt = chapterPages.filter((p) => !art(p));
  const resumeLen = (chapter.resume ?? '').trim().length;
  const warnings = [...new Set([...(ws.warnings ?? []), ...(chapter.warnings ?? [])])];
  const rating = ws.audienceRating ?? 'Tous publics';
  const credits = ws.credits ?? ws.members;
  const crafts = [...new Set(credits.map((m) => m.role).filter((r): r is string => !!r))].map((r) => craftLabel(r).toLowerCase());
  const sheetHref = infosHref(slug, 'chapitre', chapter.number);

  const rows: { key: string; label: string; state: React.ReactNode; bad: boolean; action?: { label: string; href: string } }[] = [
    {
      key: 'planches',
      label: `${plural(total, 'planche')} ${total > 1 ? 'validées' : 'validée'}`,
      bad: blocking('planches'),
      state:
        total === 0
          ? 'Aucune planche'
          : parts(`${total - notValidated.length} sur ${total}`, notValidated.length ? plancheList(notValidated.map(numberOf)) : null),
      action: { label: 'Voir le relais', href: `/projet/${slug}?tab=relais&${chQs}` },
    },
    {
      key: 'corrections',
      label: 'Corrections ouvertes',
      bad: blocking('corrections'),
      state:
        openCorrections === 0
          ? 'Aucune'
          : withCorrections.length === 1
            ? `${openCorrections} sur la planche ${numberOf(withCorrections[0]!).padStart(2, '0')}`
            : `${openCorrections} sur ${withCorrections.length} planches`,
      action: withCorrections[0] ? { label: 'Ouvrir', href: `/projet/${slug}/revision/${withCorrections[0].id}` } : undefined,
    },
    {
      key: 'couverture',
      label: 'Couverture du chapitre',
      bad: blocking('couverture'),
      state: chapter.coverImage ? 'Importée' : 'Manquante',
      action: { label: chapter.coverImage ? 'Modifier' : 'Importer', href: sheetHref },
    },
    {
      key: 'resume',
      label: 'Résumé du chapitre',
      bad: blocking('resume'),
      state: blocking('resume') ? `${resumeLen} caractères sur ${CHAPTER_RESUME_MIN} minimum` : plural(resumeLen, 'caractère'),
      action: { label: blocking('resume') ? 'Compléter' : 'Modifier', href: sheetHref },
    },
    {
      key: 'avertissements',
      label: 'Avertissements renseignés',
      bad: false,
      state: parts(warnings.length ? plural(warnings.length, 'avertissement') : 'Aucun avertissement', /\d/.test(rating) ? `âge ${rating}` : rating.toLowerCase()),
      action: { label: 'Modifier', href: sheetHref },
    },
    {
      key: 'credits',
      label: 'Crédits du groupe',
      bad: false,
      state: parts(`${credits.length} crédité${credits.length > 1 ? 's' : ''}`, crafts.length ? crafts.join(', ') : null),
      action: { label: 'Voir le groupe', href: `/projet/${slug}?tab=groupe&${chQs}` },
    },
    {
      key: 'droits',
      label: 'Droits & licence acceptés',
      bad: blocking('droits'),
      state:
        rightsPending > 0
          ? `${rightsPending} acceptation${rightsPending > 1 ? 's' : ''} en attente`
          : ws.members.length <= 1
            ? 'Projet solo'
            : 'Accord complet',
      action: { label: 'Voir', href: `/projet/${slug}/groupe#droits` },
    },
    {
      key: 'fichiers',
      label: 'Fichiers au bon format',
      bad: blocking('fichiers'),
      state: missingArt.length
        ? parts(`${missingArt.length} sans image publiable`, plancheList(missingArt.map(numberOf)))
        : `${plural(total, 'planche')} en B5`,
      action: { label: 'Voir les fichiers', href: `/projet/${slug}?tab=fichiers&${chQs}` },
    },
  ];

  const whenDate = new Date(when);
  const future = !Number.isNaN(whenDate.getTime()) && whenDate.getTime() > Date.now();
  const options = { premium, allowComments, allowOffline, readingVersion };

  async function changeRhythm(value: string) {
    setRhythm(value);
    setMsg(null);
    try {
      await updateProjectInfo(slug, { rhythm: value || null });
      const slot = slotFor(value || null);
      if (slot && !published && !scheduledAt) setWhen(toLocalInput(slot));
      reload();
    } catch (e) {
      setRhythm(ws.rhythm ?? '');
      setMsg({ ok: false, text: apiErrorMessage(e, 'Le rythme n’a pas été enregistré. Réessayez.') });
    }
  }

  async function saveDraft() {
    setBusy('draft');
    setMsg(null);
    try {
      // A past « Quand » means « dès la publication »: nothing to announce, and an online date is history.
      await updateChapter(chapter.id, { ...options, ...(future && !published ? { publishAt: whenDate.toISOString() } : {}) });
      setMsg({ ok: true, text: 'Brouillon enregistré.' });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessage(e, 'L’enregistrement n’a pas abouti. Réessayez.') });
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    setBusy('publish');
    setMsg(null);
    try {
      const res = await publishChapter(chapter.id, { ...options, notifyFollowers, ...(rhythm ? { cadence: rhythm } : {}), ...(future ? { publishAt: whenDate.toISOString() } : {}) });
      setMsg({ ok: true, text: res.status === 'published' ? 'Le chapitre est en ligne.' : `Sortie programmée le ${whenLabel(res.publishAt)}.` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessage(e, 'La publication n’a pas abouti. Réessayez.') });
    } finally {
      setBusy(null);
    }
  }

  // PUB-1 « Dépublier »: back to draft (a scheduled release is cancelled the same way). Two steps, both danger.
  // Redesign 5F « irréversible pour les 24 premières heures », from the real go-live (the API enforces it too).
  const liveSince = chapter.onlineAt ?? chapter.publishAt;
  const unpublishLocked = published && !!liveSince && now - new Date(liveSince).getTime() < UNPUBLISH_LOCK_MS;
  async function unpublish() {
    setBusy('unpublish');
    setMsg(null);
    try {
      await unpublishChapter(chapter.id);
      setConfirmUnpublish(false);
      setMsg({ ok: true, text: published ? 'Le chapitre est retiré : il repasse en brouillon.' : 'La sortie est annulée : le chapitre repasse en brouillon.' });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessage(e, 'Le retrait n’a pas abouti. Réessayez.') });
    } finally {
      setBusy(null);
    }
  }

  // CS-9: the other chapters still to come, each with « Publier maintenant » / « Programmer » (same endpoint;
  // the server re-runs the checklist, so a chapter that is not ready answers with its refusal).
  const others = ws.chapters.filter((c) => c.id !== chapter.id && c.status !== 'published');
  async function releaseOther(c: WorkspaceChapter, mode: 'now' | 'scheduled') {
    setMsg(null);
    const slot = mode === 'scheduled' ? slotFor(rhythm || null) : null;
    if (mode === 'scheduled' && !slot) {
      setMsg({ ok: false, text: 'Choisissez un rythme pour programmer une série de chapitres.' });
      return;
    }
    setBusy('publish');
    try {
      const res = await publishChapter(c.id, {
        premium: !!c.premium,
        allowComments: c.allowComments ?? true,
        allowOffline: !!c.allowOffline,
        readingVersion: !!c.readingVersion,
        notifyFollowers: true,
        ...(rhythm ? { cadence: rhythm } : {}),
        ...(slot ? { publishAt: slot.toISOString() } : {}),
      });
      setMsg({ ok: true, text: res.status === 'published' ? `${chapterLabel(c)} est en ligne.` : `${chapterLabel(c)}, sortie programmée le ${whenLabel(res.publishAt)}.` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: apiErrorMessage(e, 'La publication n’a pas abouti. Réessayez.') });
    } finally {
      setBusy(null);
    }
  }

  const lastOnline = [...ws.chapters].filter((c) => isOnline(c, now)).sort((a, b) => b.number - a.number)[0] ?? null;
  const readerHref = `/lecteur/${ws.workSlug}?chapitre=${chapter.number}`;
  const disabledWhy = !canManage
    ? 'Réservé à la direction du groupe'
    : published
      ? 'Ce chapitre est déjà en ligne'
      : !publishable
        ? 'Des points bloquants restent à régler'
        : undefined;

  return (
    <div className="ep-pub">
      <div className="ep-pub-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div className="ep-eyebrow">
            <Parts lead items={['Publier', `Chapitre ${chapter.number}`]} />
          </div>
          <h1 className="ep-pub-title">Mettre en ligne</h1>
        </div>
        <div className="ep-pub-actions">
          {isOnline(chapter, now) ? (
            <Link href={readerHref} className="ep-btn-secondary ep-pub-tap" style={{ fontSize: 12, padding: '9px 14px', textDecoration: 'none' }}>
              Aperçu lecteur
            </Link>
          ) : (
            // The reader serves online chapters only — a draft has nothing to open yet.
            <button type="button" className="ep-btn-secondary ep-pub-tap" disabled title="Disponible une fois le chapitre en ligne" style={{ fontSize: 12, padding: '9px 14px' }}>
              Aperçu lecteur
            </button>
          )}
          <ExportMenu pageCount={total} />
        </div>
      </div>

      <div className="ep-pub-body">
        <div className="ep-pub-main">
          <section className="ep-pub-card" aria-labelledby="pub-check-title" style={{ overflow: 'hidden' }}>
            <div className="ep-pub-cardhead">
              <h2 id="pub-check-title" className="ep-pub-h">Avant de publier</h2>
              <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: blockers.length ? 'var(--red-text)' : 'var(--muted)' }}>
                {blockers.length ? `${blockers.length} point${blockers.length > 1 ? 's' : ''} bloquant${blockers.length > 1 ? 's' : ''}` : 'Aucun point bloquant'}
              </span>
            </div>
            <ul className="ep-pub-checks" data-testid="publier-checklist">
              {rows.map((r) => (
                <li key={r.key} className="ep-pub-check" data-check={r.key} data-blocking={r.bad ? 'true' : 'false'}>
                  <span className="ep-pub-sq" aria-hidden="true" style={{ background: r.bad ? 'var(--red)' : 'var(--ink)' }} />
                  <span style={{ minWidth: 0 }}>
                    <b style={{ fontWeight: 700 }}>{r.label}</b>
                    <span className="ep-pub-sr">{r.bad ? ', bloquant' : ', en ordre'}</span>
                  </span>
                  <span className="ep-pub-state" style={{ color: r.bad ? 'var(--red-text)' : 'var(--muted)', fontWeight: r.bad ? 700 : 400 }}>
                    {r.state}
                  </span>
                  <span className="ep-pub-act">
                    {r.action && (
                      <Link href={r.action.href} className="ep-btn-compact ep-btn-compact--secondary ep-pub-tap" style={{ fontSize: 11, padding: '6px 11px', textDecoration: 'none', whiteSpace: 'nowrap' }}>
                        {r.action.label}
                      </Link>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <div style={{ padding: '13px 18px', background: 'var(--surface2)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.5, borderTop: '1px solid var(--line)' }}>
              Une planche non validée peut être publiée si le groupe l&apos;accepte : le chapitre part alors marqué « version de lecture », et la planche reste modifiable.
            </div>
          </section>

          <section className="ep-pub-card ep-pub-release" aria-labelledby="pub-release-title">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <h2 id="pub-release-title" className="ep-pub-h">Mise en ligne</h2>
              {(published || scheduledAt) && (
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)' }}>
                  {published && chapter.publishAt
                    ? `En ligne depuis le ${dayLabel(chapter.publishAt)}`
                    : <Parts items={['Programmé', whenLabel(scheduledAt!)]} />}
                </span>
              )}
            </div>

            <div className="ep-pub-grid">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="pub-when" className="ep-pub-k">Quand</label>
                <input
                  id="pub-when"
                  type="datetime-local"
                  className="ep-input ep-pub-when"
                  value={when}
                  min={toLocalInput(new Date())}
                  disabled={published || !canManage}
                  onChange={(e) => setWhen(e.target.value)}
                />
                <div className="ep-pub-hint">{future || published ? 'Sortie annoncée sur la fiche du chapitre.' : 'En ligne dès la publication.'}</div>
                <label htmlFor="pub-rhythm" className="ep-pub-k" style={{ marginTop: 8 }}>Rythme</label>
                <OnBrandSelect id="pub-rhythm" value={rhythm} disabled={!canManage} onChange={(e) => void changeRhythm(e.target.value)}>
                  <option value="">Non annoncé</option>
                  {PROJECT_RHYTHMS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </OnBrandSelect>
                <div className="ep-pub-hint">Propose la date suivant la dernière sortie du projet.</div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label htmlFor="pub-access" className="ep-pub-k">Accès</label>
                <OnBrandSelect
                  id="pub-access"
                  value={premium ? 'premium' : 'free'}
                  disabled={!canManage}
                  onChange={(e) => setPremium(e.target.value === 'premium')}
                >
                  <option value="free">Tout le monde</option>
                  <option value="premium">Soutiens seulement</option>
                </OnBrandSelect>
                <div className="ep-pub-hint">
                  {/* MR-1: a premium chapter opens for an active supporter of the work, for no one else (chapter-access.ts). */}
                  {premium ? 'Réservé aux personnes qui soutiennent l’œuvre : pour le reste du lectorat, le chapitre reste verrouillé.' : 'Gratuit pour tout le lectorat.'}
                </div>
              </div>
            </div>

            <div className="ep-pub-split">
              <fieldset className="ep-pub-set">
                <legend className="ep-pub-k">Prévenir</legend>
                <OnBrandCheckbox
                  label={`Les ${(ws.favoriteCount ?? 0).toLocaleString('fr-FR')} personnes qui suivent l’œuvre`}
                  checked={notifyFollowers}
                  disabled={published || !canManage}
                  onChange={(e) => setNotifyFollowers(e.target.checked)}
                />
              </fieldset>
              <fieldset className="ep-pub-set">
                <legend className="ep-pub-k">Options</legend>
                <OnBrandCheckbox label="Autoriser les commentaires" checked={allowComments} disabled={!canManage} onChange={(e) => setAllowComments(e.target.checked)} />
                <OnBrandCheckbox
                  label="Autoriser le téléchargement hors-ligne"
                  checked={allowOffline}
                  disabled={!canManage}
                  onChange={(e) => setAllowOffline(e.target.checked)}
                />
                <OnBrandCheckbox
                  label={
                    <span>
                      Marquer comme version de lecture
                      <br />
                      <span style={{ color: 'var(--muted2)', fontSize: 11 }}>À cocher si vous publiez avec des planches non validées</span>
                    </span>
                  }
                  checked={readingVersion}
                  disabled={published || !canManage}
                  onChange={(e) => setReadingVersion(e.target.checked)}
                />
              </fieldset>
            </div>

            <div className="ep-pub-foot">
              <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5, flex: '1 1 260px' }}>
                Publier est irréversible pour les 24 premières heures : passé ce délai, un chapitre peut être retiré mais reste dans l’historique du lectorat.
              </span>
              <div className="ep-pub-foot-btns">
                {canManage && (published || scheduledAt) && (
                  <button
                    type="button"
                    className="ep-btn-danger-outline ep-pub-tap"
                    disabled={unpublishLocked || busy !== null}
                    title={unpublishLocked ? 'Possible 24 heures après la mise en ligne' : undefined}
                    aria-expanded={confirmUnpublish}
                    onClick={() => setConfirmUnpublish(true)}
                    style={{ fontSize: 12, padding: '11px 16px' }}
                  >
                    {published ? 'Dépublier le chapitre' : 'Annuler la sortie'}
                  </button>
                )}
                <button type="button" className="ep-btn-secondary ep-pub-tap" disabled={!canManage || busy !== null} onClick={() => void saveDraft()} style={{ fontSize: 12, padding: '11px 16px' }}>
                  {busy === 'draft' ? 'Enregistrement…' : 'Enregistrer le brouillon'}
                </button>
                <button
                  type="button"
                  className="ep-btn-primary ep-pub-tap"
                  disabled={!!disabledWhy || busy !== null}
                  title={disabledWhy}
                  onClick={() => void publish()}
                  style={{ padding: '12px 20px' }}
                >
                  {busy === 'publish' ? 'Publication…' : 'Publier le chapitre'}
                </button>
              </div>
            </div>
            {confirmUnpublish && (
              <div role="alertdialog" aria-label={published ? 'Dépublier le chapitre' : 'Annuler la sortie'} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', padding: 12, border: '1px solid var(--line)', borderRadius: 4, background: 'var(--surface2)' }}>
                <span style={{ fontSize: 12, lineHeight: 1.5, flex: '1 1 260px' }}>
                  {published
                    ? 'Le chapitre quitte le lecteur, le catalogue et le calendrier, et repasse en brouillon. Les revenus, les commentaires et l’historique des lecteurs sont conservés.'
                    : 'La sortie programmée est annulée et le chapitre repasse en brouillon.'}
                </span>
                <button type="button" className="ep-btn-secondary ep-pub-tap" disabled={busy !== null} onClick={() => setConfirmUnpublish(false)} style={{ fontSize: 12, padding: '11px 16px' }}>
                  Garder en ligne
                </button>
                <button type="button" className="ep-btn-danger ep-pub-tap" disabled={busy !== null} aria-busy={busy === 'unpublish'} onClick={() => void unpublish()} style={{ fontSize: 12, padding: '11px 16px' }}>
                  {busy === 'unpublish' ? 'Retrait…' : published ? 'Confirmer : dépublier' : 'Confirmer : annuler la sortie'}
                </button>
              </div>
            )}
            {msg && (
              <p role={msg.ok ? 'status' : 'alert'} style={{ margin: 0, fontSize: 12, fontWeight: 700, color: msg.ok ? 'var(--green)' : 'var(--red-text)' }}>
                {msg.text}
              </p>
            )}
            {!canManage && <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>Seule la direction du groupe peut publier un chapitre.</p>}
          </section>
        </div>

        <aside className="ep-pub-aside" aria-label="Aperçu de la publication" style={{ '--pub-aside': `${aside.size}px` } as React.CSSProperties}>
          <Splitter {...aside} edge="start" label="Redimensionner la colonne de droite" minViewport={1100} />
          <section className="ep-pub-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 11 }}>
            <h2 className="ep-pub-k" style={{ fontSize: 10, letterSpacing: '.16em', margin: 0 }}>Ce que verra le lectorat</h2>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <span aria-hidden="true" style={{ width: 56, height: 74, border: '1px solid var(--line)', flex: '0 0 auto', ...coverStyle(chapter.id, chapter.coverImage ?? null) }} />
              <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, lineHeight: 1.45 }}>
                <b style={{ fontSize: 13 }}>{chapterLabel(chapter)}</b>
                <span style={{ color: 'var(--muted2)' }}>
                  <Parts items={[ws.title, plural(total, 'planche')]} />
                </span>
                <span style={{ color: 'var(--red-text)', fontWeight: 700 }}>
                  <Parts items={[rating, warnings.map((w) => w.toLowerCase()).join(', ')]} />
                </span>
              </span>
            </div>
            <Link href={sheetHref} className="ep-btn-secondary ep-pub-tap" style={{ fontSize: 12, padding: 9, textAlign: 'center', textDecoration: 'none' }}>
              Modifier la fiche du chapitre
            </Link>
          </section>

          {others.length > 0 && (
            <section className="ep-pub-card" style={{ padding: 16 }} aria-label="Autres chapitres">
              <h2 className="ep-pub-k" style={{ fontSize: 10, letterSpacing: '.16em', margin: '0 0 11px' }}>Autres chapitres</h2>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {others.map((c) => (
                  <li key={c.id} style={{ fontSize: 12, lineHeight: 1.45 }}>
                    <b>{chapterLabel(c)}</b>
                    <br />
                    <span style={{ color: 'var(--muted2)' }}>
                      {c.status === 'scheduled' && c.publishAt ? `Programmé le ${whenLabel(c.publishAt)}` : 'Pas encore programmé'}
                    </span>
                    {canManage && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={busy !== null} onClick={() => void releaseOther(c, 'now')}>
                          Publier maintenant
                        </button>
                        <button type="button" className="ep-btn-compact ep-btn-compact--secondary" disabled={busy !== null} onClick={() => void releaseOther(c, 'scheduled')}>
                          Programmer
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="ep-pub-card" style={{ padding: 16, flex: 1 }}>
            <h2 className="ep-pub-k" style={{ fontSize: 10, letterSpacing: '.16em', margin: '0 0 11px' }}>Dernière publication</h2>
            {lastOnline ? (
              <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                <b>{chapterLabel(lastOnline)}</b>
                <br />
                <span style={{ color: 'var(--muted2)' }}>
                  <Parts items={[dayLabel(lastOnline.publishAt!), plural(lastOnline.readerPageCount || lastOnline.plancheCount, 'planche')]} />
                </span>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted2)' }}>Aucun chapitre en ligne pour l’instant.</p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

/** « Exporter ▾ » — the redesign's menu, anchored to its trigger (floating-layer rule). No export is
 *  built yet: every entry is listed, disabled, with « bientôt ». */
const EXPORTS: { group: string; items: { label: string; meta: string }[] }[] = [
  {
    group: 'Le chapitre',
    items: [
      { label: 'PDF planches', meta: 'B5' },
      { label: 'Images PNG', meta: '.zip' },
      { label: 'Scénario', meta: '.docx' },
      { label: 'Scénario découpé en cases', meta: '.csv' },
    ],
  },
  {
    group: 'Le tome',
    items: [
      { label: 'PDF prêt-presse', meta: 'fonds perdus' },
      { label: 'Dossier éditeur', meta: 'PDF ＋ fiche' },
      { label: 'Sources complètes', meta: 'archive' },
    ],
  },
];

function ExportMenu({ pageCount }: { pageCount: number }) {
  const [open, setOpen] = useState(false);
  const width = 290;
  const { rootRef, triggerRef, panelRef, pos } = useAnchoredPopover(
    open,
    (restoreFocus) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    { width },
  );
  return (
    <div ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="ep-btn-secondary ep-pub-tap"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{ fontSize: 12, padding: '9px 14px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        Exporter <CaretDownIcon size={9} />
      </button>
      {open && (
        <div ref={panelRef} role="menu" aria-label="Exporter" style={{ ...anchoredPanelStyle(pos, width), zIndex: 60, boxShadow: '0 8px 26px rgba(20,20,20,.2)' }}>
          <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', fontFamily: 'var(--font-display)', fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase' }}>
            Exporter
          </div>
          <div style={{ padding: '6px 0', fontSize: 13 }}>
            {EXPORTS.map((g, gi) => (
              <div key={g.group} role="group" aria-label={g.group}>
                <div
                  className="ep-pub-k"
                  style={{ padding: '5px 14px', ...(gi > 0 ? { borderTop: '1px solid var(--line)', marginTop: 5, paddingTop: 10 } : {}) }}
                >
                  {g.group}
                </div>
                {g.items.map((it, i) => (
                  <button key={it.label} type="button" role="menuitem" aria-disabled="true" className="ep-menu-item ep-pub-export" style={{ fontWeight: gi === 0 && i === 0 ? 700 : 400 }}>
                    {it.label}
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted2)', fontWeight: 400 }}>
                      <Parts items={[gi === 0 && i === 0 && `${pageCount} p.`, it.meta, 'bientôt']} />
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div style={{ padding: '11px 14px', background: 'var(--surface2)', borderTop: '1px solid var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.45 }}>
            Les planches non validées sortent filigranées. L&apos;export prêt-presse demande les {pageCount} planches validées.
          </div>
        </div>
      )}
    </div>
  );
}
