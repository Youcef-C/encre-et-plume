'use client';

// F-17 — first-run onboarding, a replica of the redesign P24 « Onboarding »: the minimal bar with the
// progress (« Étape 2 sur 4 », track, « Passer »), « Bienvenue, Maya », the four question cards (the
// current one outlined red), « ‹ Retour · Continuer », then — for creators — the « C'est prêt » band
// with the first matches. Every card stays usable; « Continuer » moves the current card.
//
// Induced deviations (the API decides what can be asked, POST /me/onboarding + PATCH profile):
//  · « Vos genres » groups the real F-17 vocabulary (ONBOARDING_GENRE_TAGS) into Démographie / Genres;
//    there is no « Ambiances » vocabulary, so that group is not drawn. The « 4 / 5 » cap is enforced.
//  · « Votre disponibilité » offers the four real looking-for statuses as radios; the drawn
//    « Immédiate / Sous 1 mois / Sous 3 mois » timing has no field and is not drawn.
//  · « Votre disponibilité » only appears once a creator role is picked (F-17: creators only), so a
//    reader answers three questions and goes straight home — the matches band is for creators.
//  · The last card's CTA keeps F-17's « C'est parti ! »; « Passer » skips the whole flow.
import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ONBOARDING_GENRE_TAGS,
  LOOKING_FOR_STATUSES,
  resolveGenreId,
  type CreatorRole,
  type LookingForStatus,
  type MediaResponse,
  type OnboardingRequest,
  type PartnerCard,
} from '@encre-et-plume/shared';
import { useSession } from '../../lib/session';
import { completeOnboarding, getPartners, setAvatar, updateMyProfile } from '../../lib/api';
import AuthBar from '../../components/AuthBar';
import UploadControl from '../../components/UploadControl';
import './onboarding.css';

const LOOKING_FOR_LABELS: Record<LookingForStatus, string> = {
  cherche_dessinateur: 'Je cherche quelqu’un au dessin',
  cherche_scenariste: 'Je cherche quelqu’un au scénario',
  ouvert: "À l'écoute des propositions",
  regarde: 'Je regarde seulement',
};

const MAX_TAGS = 5;
const DEMOGRAPHICS = ['Shōnen', 'Seinen', 'Shōjo', 'Josei'];
const DEMO_TAGS = DEMOGRAPHICS.filter((t) => (ONBOARDING_GENRE_TAGS as readonly string[]).includes(t));
const GENRE_TAGS = ONBOARDING_GENRE_TAGS.filter((t) => !DEMOGRAPHICS.includes(t));

type CardKey = 'role' | 'genres' | 'dispo' | 'profil';

const eyebrow: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.14em',
  textTransform: 'uppercase',
  color: 'var(--muted2)',
  fontWeight: 700,
  textAlign: 'left',
};
const hint: React.CSSProperties = { fontSize: 12, color: 'var(--muted2)', lineHeight: 1.5, margin: 0 };
const halftone = (size: number): React.CSSProperties => ({
  width: size,
  height: size,
  borderRadius: '50%',
  flex: '0 0 auto',
  backgroundColor: 'var(--chip)',
  backgroundImage: 'radial-gradient(var(--ink) 1.4px,transparent 1.5px)',
  backgroundSize: '5px 5px',
  display: 'inline-block',
  objectFit: 'cover',
});

function Chip({ label, selected, disabled, onToggle }: { label: string; selected: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
      className="ob-tap"
      style={{
        fontSize: 12,
        fontWeight: 700,
        borderRadius: 4,
        padding: '7px 12px',
        border: `1px solid ${selected ? 'var(--red)' : 'var(--line)'}`,
        background: selected ? 'var(--red)' : 'var(--surface)',
        color: selected ? '#fff' : 'var(--ink)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        fontFamily: 'inherit',
      }}
    >
      {label}
    </button>
  );
}

function Card({ n, title, active, headingId, children }: { n: number; title: string; active: boolean; headingId?: string; children: React.ReactNode }) {
  return (
    <section className={active ? 'ob-card ob-card--active' : 'ob-card'} aria-current={active ? 'step' : undefined}>
      <div style={{ padding: '13px 16px', borderBottom: '2px solid var(--ink)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
        <span
          aria-hidden
          style={{
            width: 24,
            height: 24,
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxSizing: 'border-box',
            background: active ? 'var(--red)' : 'var(--paper)',
            color: active ? '#fff' : 'var(--ink)',
            border: `1px solid ${active ? 'var(--red)' : 'var(--line)'}`,
          }}
        >
          {n}
        </span>
        <h2 id={headingId} style={{ fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 700, margin: 0, textTransform: 'none', letterSpacing: 0 }}>
          {title}
        </h2>
      </div>
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 13, alignItems: 'center' }}>{children}</div>
    </section>
  );
}

export default function OnboardingClient() {
  const { account, loading, refresh } = useSession();
  const router = useRouter();
  const headingId = useId();

  const [step, setStep] = useState(0); // index into the visible cards
  const [creatorRoles, setCreatorRoles] = useState<Set<CreatorRole>>(new Set());
  const [isReader, setIsReader] = useState(false);
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [lookingFor, setLookingFor] = useState<LookingForStatus | null>(null);
  const [bio, setBio] = useState('');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Creators finish on the « C'est prêt » band (their first matches) instead of leaving at once.
  const [matches, setMatches] = useState<PartnerCard[] | null>(null);

  // Guard: redirect when session state is resolved (never while showing the finished band).
  useEffect(() => {
    if (loading || matches) return;
    if (!account) {
      router.replace('/connexion');
    } else if (account.onboarded) {
      router.replace('/');
    }
  }, [account, loading, matches, router]);

  if (!matches && (loading || !account || account.onboarded)) {
    return (
      <div style={{ minHeight: 'calc(100dvh - 69px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 16px' }}>
        <p style={{ color: 'var(--muted)', fontSize: 15 }}>Chargement…</p>
      </div>
    );
  }

  // « Votre disponibilité » is a creator question (F-17): it appears once a creator role is picked.
  const cards: CardKey[] = creatorRoles.size > 0 ? ['role', 'genres', 'dispo', 'profil'] : ['role', 'genres', 'profil'];
  const current = cards[Math.min(step, cards.length - 1)];
  const total = cards.length;
  const isLast = step >= total - 1;
  const firstName = account?.displayName.split(' ')[0] ?? '';

  function toggleCreatorRole(role: CreatorRole) {
    setIsReader(false);
    setCreatorRoles((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  }

  function selectReader() {
    setCreatorRoles(new Set());
    setLookingFor(null);
    setIsReader(true);
  }

  function toggleTag(tag: string) {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else if (next.size < MAX_TAGS) next.add(tag);
      return next;
    });
  }

  /** The first matches: creators of the role you look for (or the other role), in your genres. */
  async function findMatches(roles: Set<CreatorRole>, tags: Set<string>, lf: LookingForStatus | null): Promise<PartnerCard[]> {
    const role: CreatorRole | null =
      lf === 'cherche_dessinateur' ? 'dessinateur' : lf === 'cherche_scenariste' ? 'scenariste' : roles.size === 1 ? (roles.has('dessinateur') ? 'scenariste' : 'dessinateur') : null;
    const query = (withGenres: boolean) => {
      const q = new URLSearchParams({ pageSize: '4' });
      if (role) q.set('role', role);
      if (withGenres) [...tags].map((t) => resolveGenreId(t)).forEach((id) => id && q.append('genres', id));
      return getPartners(q).then((r) => r.items.filter((p) => p.userId !== account?.id).slice(0, 3));
    };
    // ponytail: one widening retry (drop the genres) when nobody matches them yet.
    const first = await query(true).catch(() => []);
    return first.length ? first : query(false).catch(() => []);
  }

  async function doSubmit(roles: Set<CreatorRole>, tags: Set<string>, lf: LookingForStatus | null, about: string) {
    setSaving(true);
    setError(null);
    const body: OnboardingRequest = {};
    if (roles.size > 0) body.creatorRoles = [...roles];
    if (tags.size > 0) body.tags = [...tags];
    if (lf && roles.size > 0) body.lookingFor = lf;
    try {
      if (about.trim()) await updateMyProfile({ bio: about.trim() });
      await completeOnboarding(body);
      if (roles.size > 0) {
        setMatches(await findMatches(roles, tags, lf));
        setSaving(false);
        void refresh();
        return;
      }
      await refresh();
      router.replace('/');
    } catch {
      setError('Une erreur est survenue. Veuillez réessayer.');
      setSaving(false);
    }
  }

  // « Passer » — skip the whole flow: stamp onboardedAt, no profile writes.
  function handleSkip() {
    void doSubmit(new Set(), new Set(), null, '');
  }

  function handleNext() {
    if (isLast) void doSubmit(creatorRoles, selectedTags, lookingFor, bio);
    else setStep((s) => s + 1);
  }

  // ── Finished: « C'est prêt » — the first matches (creators) ────────────────
  if (matches) {
    const names = matches.map((m) => m.name);
    const namesLine = names.length > 1 ? `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}` : (names[0] ?? '');
    return (
      <>
        <AuthBar />
        <div className="ob-page" style={{ paddingTop: 26 }}>
          <div className="ob-done" role="status" aria-live="polite" style={{ maxWidth: 1180, margin: '0 auto', background: 'var(--bar)', color: 'var(--bar-text)', borderRadius: 4, padding: 20 }}>
            <span style={{ minWidth: 0, flex: '1 1 280px', display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span style={{ fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--red-text)', fontWeight: 700 }}>C&apos;est prêt</span>
              <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 26, textTransform: 'uppercase', margin: 0, lineHeight: 1.05 }}>
                {matches.length === 0
                  ? 'Personne ne vous correspond encore'
                  : `${matches.length === 1 ? 'Une personne vous correspond' : `${matches.length === 2 ? 'Deux' : 'Trois'} personnes vous correspondent`}`}
              </h1>
              <span style={{ fontSize: 13, color: 'var(--bar-muted)', lineHeight: 1.5 }}>
                {namesLine || 'Votre profil est prêt : les artistes de vos genres vous trouveront dans Trouver.'}
              </span>
            </span>
            {matches.length > 0 && (
              <span style={{ display: 'flex', gap: 9, flex: '0 0 auto' }}>
                {matches.map((m) =>
                  m.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={m.userId} src={m.avatarUrl} alt="" style={halftone(48)} />
                  ) : (
                    <span key={m.userId} aria-hidden style={halftone(48)} />
                  ),
                )}
              </span>
            )}
            <Link href="/trouver" className="ep-btn-primary" style={{ fontSize: 13, padding: '12px 20px', minHeight: 44, flex: '0 0 auto', whiteSpace: 'nowrap', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
              Voir les profils
            </Link>
          </div>
        </div>
      </>
    );
  }

  const numberOf = (key: CardKey) => cards.indexOf(key) + 1;

  return (
    <>
      <AuthBar>
        <span role="status" aria-live="polite" style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', flex: '0 0 auto', whiteSpace: 'nowrap' }}>
          Étape {step + 1} sur {total}
        </span>
        <span aria-hidden className="ob-track">
          <span style={{ display: 'block', height: '100%', width: `${((step + 1) / total) * 100}%`, background: 'var(--red)', borderRadius: 4 }} />
        </span>
        <button
          type="button"
          onClick={handleSkip}
          disabled={saving}
          style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted2)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', padding: '0 4px', minHeight: 44, flex: '0 0 auto', whiteSpace: 'nowrap' }}
        >
          Passer
        </button>
      </AuthBar>

      <div role="dialog" aria-labelledby={headingId} className="ob-page">
        <div style={{ padding: '30px 0 18px', display: 'flex', flexDirection: 'column', gap: 7, alignItems: 'center', textAlign: 'center' }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 'clamp(30px, 6vw, 40px)', lineHeight: 0.96, textTransform: 'uppercase', margin: 0 }}>
            Bienvenue{firstName ? `, ${firstName}` : ''}
          </h1>
          <p style={{ fontSize: 15, color: 'var(--muted)', maxWidth: 560, margin: 0 }}>
            {total === 4 ? 'Quatre' : 'Trois'} questions pour vous mettre en relation avec les bonnes personnes, et remplir votre accueil.
          </p>
        </div>

        {error && (
          <div role="alert" style={{ maxWidth: 770, margin: '0 auto 18px', background: 'var(--red-soft)', borderRadius: 4, padding: '11px 13px', color: 'var(--red-text)', fontWeight: 700, fontSize: 12 }}>
            {error}
          </div>
        )}

        <div className="ob-cards">
          {/* 1 · Vous êtes */}
          <Card n={numberOf('role')} title="Vous êtes" active={current === 'role'} headingId={current === 'role' ? headingId : undefined}>
            <div role="group" aria-label="Votre rôle" style={{ display: 'flex', gap: 7, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Chip label="Lecture" selected={isReader} onToggle={selectReader} />
              <Chip label="Dessin" selected={creatorRoles.has('dessinateur')} onToggle={() => toggleCreatorRole('dessinateur')} />
              <Chip label="Scénario" selected={creatorRoles.has('scenariste')} onToggle={() => toggleCreatorRole('scenariste')} />
            </div>
            <p style={hint}>Le rôle décide de ce que Trouver vous propose, et de ce que vous pouvez faire dans un projet.</p>
          </Card>

          {/* 2 · Vos genres */}
          <Card n={numberOf('genres')} title="Vos genres" active={current === 'genres'} headingId={current === 'genres' ? headingId : undefined}>
            {[
              { label: 'Démographie', tags: DEMO_TAGS },
              { label: 'Genres', tags: GENRE_TAGS },
            ].map((g) => (
              <div key={g.label} role="group" aria-label={g.label} style={{ alignSelf: 'stretch', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={eyebrow}>{g.label}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {g.tags.map((tag) => {
                    const on = selectedTags.has(tag);
                    return <Chip key={tag} label={tag} selected={on} disabled={!on && selectedTags.size >= MAX_TAGS} onToggle={() => toggleTag(tag)} />;
                  })}
                </div>
              </div>
            ))}
            <div style={{ alignSelf: 'stretch', display: 'flex', alignItems: 'flex-start', gap: 9, fontSize: 11, color: 'var(--muted2)', lineHeight: 1.5, textAlign: 'left' }}>
              <b style={{ color: 'var(--red-text)', fontSize: 12, flex: '0 0 auto' }}>
                {selectedTags.size} / {MAX_TAGS}
              </b>
              Cinq au maximum. Ils servent au calcul d&apos;affinité dans Trouver, et remplissent votre accueil.
            </div>
          </Card>

          {/* 3 · Votre disponibilité (creators) */}
          {cards.includes('dispo') && (
            <Card n={numberOf('dispo')} title="Votre disponibilité" active={current === 'dispo'} headingId={current === 'dispo' ? headingId : undefined}>
              <div role="radiogroup" aria-label="Votre disponibilité" style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: 13, alignItems: 'flex-start' }}>
                {LOOKING_FOR_STATUSES.map((status) => {
                  const on = lookingFor === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setLookingFor((prev) => (prev === status ? null : status))}
                      className="ob-tap"
                      style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, color: on ? 'var(--ink)' : 'var(--muted)', textAlign: 'left' }}
                    >
                      <span aria-hidden style={{ width: 14, height: 14, borderRadius: '50%', flex: '0 0 auto', boxSizing: 'border-box', border: `1px solid ${on ? 'var(--red)' : 'var(--line)'}`, background: on ? 'var(--red)' : 'transparent' }} />
                      {LOOKING_FOR_LABELS[status]}
                    </button>
                  );
                })}
              </div>
            </Card>
          )}

          {/* 4 · Votre profil */}
          <Card n={numberOf('profil')} title="Votre profil" active={current === 'profil'} headingId={current === 'profil' ? headingId : undefined}>
            <div style={{ alignSelf: 'stretch', textAlign: 'left' }}>
              <UploadControl
                kind="avatar"
                label="Ajouter une photo"
                currentUrl={account?.avatar ?? null}
                onBusyChange={setAvatarBusy}
                onUploaded={async (media: MediaResponse) => {
                  await setAvatar(media.id).catch(() => setError('La photo n’a pas pu être enregistrée.'));
                }}
              />
            </div>
            <input
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              maxLength={280}
              placeholder="Une phrase sur vous…"
              aria-label="Une phrase sur vous"
              className="ep-input"
              style={{ padding: '11px 13px', textAlign: 'left' }}
            />
            <p style={hint}>Tout est modifiable ensuite depuis Modifier mon profil.</p>
          </Card>
        </div>

        <div style={{ padding: '18px 0 0', display: 'flex', justifyContent: 'center', gap: 10 }}>
          {step > 0 && (
            <button type="button" onClick={() => setStep((s) => s - 1)} disabled={saving} className="ep-btn-secondary" style={{ fontSize: 13, padding: '11px 16px', minHeight: 44 }}>
              ‹ Retour
            </button>
          )}
          <button type="button" onClick={handleNext} disabled={saving || avatarBusy} className="ep-btn-primary" style={{ fontSize: 13, padding: '12px 22px', minHeight: 44 }}>
            {saving ? 'Envoi…' : isLast ? "C'est parti !" : 'Continuer'}
          </button>
        </div>
      </div>
    </>
  );
}
