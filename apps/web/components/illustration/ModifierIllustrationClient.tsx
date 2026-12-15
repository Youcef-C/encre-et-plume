'use client';

// CS-13 FE-3 — full-page owner editor for one illustration at /illustration/:id/modifier. Mirrors
// IllustrationClient's state machine (loading/notfound/error/ready) but renders the shared
// IllustrationEditFields in a plain document flow (no dialog → no focus trap needed). Owner-only:
// a non-owner or unknown id gets the same "Illustration introuvable" block, never the form (the
// server still enforces on PATCH). Anonymous → /connexion.
// Redesign P18 page idiom: Anton 38 title, a white form card closed by a --surface2 footer band, and
// the « Aperçu galerie » aside (live title over the current image). The P18 stepper and the
// « Différences » note belong to the publish wizard, not to editing, so they are not shown here.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ApiError, IllustrationDetail } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { useSession } from '../../lib/session';
import { coverStyle } from '../../lib/cover';
import IllustrationEditFields, {
  buildUpdateRequest,
  initialEditValues,
  type IllustrationEditValues,
} from './IllustrationEditFields';
import './illustration.css';

type State = 'loading' | 'ready' | 'notfound' | 'error';

const footerBtn: React.CSSProperties = { fontSize: 12, padding: '10px 15px' };
const errText: React.CSSProperties = { fontSize: 12, color: 'var(--red-text)', fontWeight: 700, margin: '8px 0 0' };
const eyebrow: React.CSSProperties = { fontSize: 10, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--muted2)', fontWeight: 700 };

export default function ModifierIllustrationClient({ id }: { id: string }) {
  const { account, loading: sessionLoading } = useSession();
  const router = useRouter();

  const [state, setState] = useState<State>('loading');
  const [detail, setDetail] = useState<IllustrationDetail | null>(null);
  const [values, setValues] = useState<IllustrationEditValues | null>(null);

  const [titleError, setTitleError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);

  // Anonymous (session resolved, no account) → sign-in.
  useEffect(() => {
    if (!sessionLoading && !account) router.replace('/connexion');
  }, [sessionLoading, account, router]);

  useEffect(() => {
    if (sessionLoading || !account) return; // wait for a resolved, signed-in session
    let cancelled = false;
    setState('loading');
    api
      .getIllustration(id)
      .then((data) => {
        if (cancelled) return;
        // Owner-only: a non-owner never sees the form (mirrors the server's uniform 404).
        if (data.artist.id !== account.id) {
          setState('notfound');
          return;
        }
        setDetail(data);
        setValues(initialEditValues(data));
        setState('ready');
      })
      .catch((err: ApiError) => {
        if (cancelled) return;
        setState(err.statusCode === 404 ? 'notfound' : 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [id, account, sessionLoading]);

  async function handleSubmit() {
    if (pending || !values) return;
    if (!values.title.trim()) {
      setTitleError('Un titre est requis');
      return;
    }
    setTitleError(null);
    setServerError(null);
    setPending(true);
    try {
      await api.updateIllustration(id, buildUpdateRequest(values));
      router.push('/illustration/' + id);
    } catch (err) {
      setServerError((err as ApiError).message ?? 'Une erreur est survenue. Réessayez.');
      setPending(false);
    }
  }

  if (state === 'loading' || sessionLoading || !account) {
    return (
      <div
        role="status"
        aria-label="Chargement de l'illustration…"
        className="ep-skeleton-delayed"
        style={{ maxWidth: 1080, margin: '0 auto', padding: '26px 24px 48px' }}
      >
        <div aria-hidden="true" style={{ height: 480, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />
      </div>
    );
  }

  if (state === 'notfound' || state === 'error') {
    return (
      <div style={{ maxWidth: 1080, margin: '0 auto', padding: '60px 24px', textAlign: 'center' }}>
        <Link href="/galerie" style={{ fontSize: 13, fontWeight: 700, color: 'var(--muted2)', textDecoration: 'none' }}>
          ‹ Retour à la galerie
        </Link>
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(32px, 6vw, 56px)', textTransform: 'uppercase', margin: '20px 0 12px' }}>
          Illustration introuvable
        </h1>
        <p style={{ color: 'var(--muted)', fontSize: 15 }}>
          Cette illustration n&apos;existe pas ou vous n&apos;avez pas le droit de la modifier.
        </p>
      </div>
    );
  }

  if (!detail || !values) return null;

  return (
    <div data-page="modifierillus" style={{ maxWidth: 1080, margin: '0 auto', padding: '22px 24px 48px' }}>
      <Link href={`/illustration/${id}`} style={{ fontSize: 13, fontWeight: 700, color: 'var(--muted2)', textDecoration: 'none' }}>
        ‹ Retour à l’illustration
      </Link>

      <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 38, lineHeight: 0.94, textTransform: 'uppercase', margin: '14px 0 14px' }}>
        Modifier l’illustration
      </h1>

      <div className="ep-illus-cols" style={{ gap: 20 }}>
        <div style={{ flex: 1, minWidth: 0, background: 'var(--surface)', borderRadius: 4, overflow: 'hidden' }}>
          <div style={{ padding: 20 }}>
            <IllustrationEditFields
              detail={detail}
              values={values}
              onChange={setValues}
              titleError={titleError}
              onUploadBusyChange={setUploadBusy}
              idPrefix="modifier-illus"
            />

            {serverError && (
              <p role="alert" style={{ ...errText, marginTop: 12 }}>
                {serverError}
              </p>
            )}
          </div>

          <div style={{ padding: '15px 20px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => router.push('/illustration/' + id)} className="ep-btn-secondary ep-tap44" style={footerBtn}>
              Annuler
            </button>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={pending || uploadBusy}
              className="ep-btn-primary ep-tap44"
              style={{ ...footerBtn, padding: '11px 18px' }}
            >
              {pending ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </div>

        {/* « Aperçu galerie » (P18 aside): how the tile reads in the Galerie, live title. */}
        <aside className="ep-illus-aside ep-illus-aside--narrow" style={{ background: 'var(--surface)', borderRadius: 4, padding: 17, display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={eyebrow}>Aperçu galerie</div>
          <div aria-hidden="true" style={{ aspectRatio: '1', border: '1px solid var(--line)', borderRadius: 4, ...coverStyle(detail.id, detail.image) }} />
          <div style={{ fontSize: 12, color: 'var(--muted2)' }}>
            <b style={{ color: 'var(--ink)', fontSize: 13, display: 'block', overflowWrap: 'anywhere' }}>{values.title.trim() || 'Sans titre'}</b>
            {detail.artist.name}
          </div>
        </aside>
      </div>
    </div>
  );
}
