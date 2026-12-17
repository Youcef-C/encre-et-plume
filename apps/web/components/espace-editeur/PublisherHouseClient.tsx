'use client';

// Task 35 « Ma maison » (/espace-editeur/maison). Nothing drawn in the redesign: the Espace édition head and the card
// patterns of the other publisher pages. The site, the presentation and the logo save directly (toast); a new name is a
// request the administration decides on, shown in a banner until then (the name itself never changes from here).
import { useEffect, useRef, useState } from 'react';
import { HOUSE_DESCRIPTION_MAX, HOUSE_NAME_MAX, HOUSE_WEBSITE_MAX, type PublisherHouseDto, type PublisherHouseResponse } from '@encre-et-plume/shared';
import * as api from '../../lib/api';
import { apiErrorMessage } from '../../lib/apiError';
import { useFetchState } from '../../lib/useFetchState';
import { useReadOnly } from '../../lib/viewAs';
import UploadControl from '../UploadControl';
import Toast from '../Toast';
import './espace-editeur.css';

const TOAST_MS = 4000;
const card = { padding: 18, display: 'flex', flexDirection: 'column', gap: 10, border: '1px solid var(--line)' } as const;
const errStyle = { margin: 0, color: 'var(--red-text)', fontSize: 13, fontWeight: 700 } as const;
const help = { margin: 0, fontSize: 13, color: 'var(--muted)' } as const;
const tap = { minHeight: 44, padding: '0 16px' } as const;

function Head() {
  return (
    <div className="ed-head">
      <h2 className="ed-title">Ma maison</h2>
    </div>
  );
}

export default function PublisherHouseClient() {
  const feed = useFetchState<PublisherHouseResponse>(() => api.getPublisherHouse(), []);

  return (
    <div className="ed-root" style={{ maxWidth: 1280, margin: '0 auto' }}>
      <Head />
      {/* One column at every width (the desktop .ed-body is a row aligned to the start: the cards would shrink). */}
      <div className="ed-body" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 16, maxWidth: 720 }}>
        {feed.state === 'loading' && <div role="status" aria-label="Chargement de votre maison" className="ep-skeleton-delayed ep-card" style={{ ...card, minHeight: 320 }} />}
        {feed.state === 'error' && (
          <div role="alert" style={{ padding: '30px 16px', textAlign: 'center' }}>
            <p style={{ ...errStyle, marginBottom: 12 }}>Impossible de charger votre maison.</p>
            <button type="button" className="ep-btn-secondary" onClick={feed.retry} style={tap}>
              Réessayer
            </button>
          </div>
        )}
        {feed.state === 'ready' && feed.data && (feed.data.house ? <HouseForm initial={feed.data.house} /> : <p className="ep-card" style={{ ...card, margin: 0 }}>Les comptes admin n&apos;ont pas de maison.</p>)}
      </div>
    </div>
  );
}

function HouseForm({ initial }: { initial: PublisherHouseDto }) {
  const [house, setHouse] = useState(initial);
  const { lock } = useReadOnly(); // « Voir en tant que »
  const [name, setName] = useState(initial.name);
  const [website, setWebsite] = useState(initial.website ?? '');
  const [description, setDescription] = useState(initial.description ?? '');
  const [busy, setBusy] = useState<'name' | 'info' | 'logo' | null>(null);
  const [error, setError] = useState<{ at: 'name' | 'site' | 'info' | 'logo'; message: string } | null>(null);
  const [logoKey, setLogoKey] = useState(0);
  const [confirmLogo, setConfirmLogo] = useState(false); // « Retirer le logo » asks first, like the avatar's « Retirer »
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const say = (message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS);
  };
  /** One write at a time; the server's answer is the house from then on. */
  const run = async (what: 'name' | 'info' | 'logo', call: () => Promise<PublisherHouseResponse>, done: string) => {
    setBusy(what);
    setError(null);
    try {
      const { house: next } = await call();
      if (next) {
        setHouse(next);
        if (what === 'name') setName(next.name); // a site or logo save keeps a name typed but not sent yet
      }
      say(done);
      return true;
    } catch (e) {
      setError({ at: what, message: apiErrorMessage(e) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const pending = house.pendingName;
  const renamed = name.trim() !== '' && name.trim() !== house.name;

  const submitName = (e: React.FormEvent) => {
    e.preventDefault();
    if (renamed) void run('name', () => api.requestHouseNameChange(name.trim()), "Demande envoyée à l'administration.");
  };
  const saveInfo = (e: React.FormEvent) => {
    e.preventDefault();
    const site = website.trim();
    if (site && !/^https:\/\//i.test(site)) return setError({ at: 'site', message: 'Le site doit commencer par https://' });
    void run('info', () => api.updatePublisherHouse({ website: site || null, description: description.trim() || null }), 'Maison enregistrée.');
  };
  const removeLogo = async () => {
    if (await run('logo', () => api.updatePublisherHouse({ logoMediaId: null }), 'Logo retiré.')) setLogoKey((k) => k + 1);
    setConfirmLogo(false);
  };

  return (
    <>
      <form onSubmit={submitName} className="ep-card" style={card} aria-busy={busy === 'name'}>
        <label className="ep-label" htmlFor="house-name" style={{ margin: 0 }}>
          Nom de la maison
        </label>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            id="house-name"
            className="ep-input"
            value={pending ? house.name : name}
            readOnly={!!pending}
            maxLength={HOUSE_NAME_MAX}
            aria-describedby="house-name-help"
            onChange={(e) => setName(e.target.value)}
            style={{ flex: '1 1 240px', minWidth: 0, minHeight: 44 }}
          />
          {!pending && (
            <button type="submit" className="ep-btn-secondary" disabled={busy !== null || !renamed} {...lock} style={tap}>
              Demander le changement
            </button>
          )}
        </div>
        {pending ? (
          <div
            id="house-name-help"
            role="status"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, padding: '10px 14px', border: '1px dashed var(--ink)', borderRadius: 4 }}
          >
            <span style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{`En attente de validation par l'administration : ${pending}`}</span>
            <button type="button" className="ep-btn-secondary" disabled={busy !== null} {...lock} onClick={() => void run('name', api.cancelHouseNameChange, 'Demande annulée.')} style={tap}>
              Annuler la demande
            </button>
          </div>
        ) : (
          <p id="house-name-help" style={help}>
            Un nouveau nom s&apos;affiche une fois validé par l&apos;administration.
          </p>
        )}
        {error?.at === 'name' && (
          <p role="alert" style={errStyle}>
            {error.message}
          </p>
        )}
      </form>

      <form onSubmit={saveInfo} noValidate className="ep-card" style={card} aria-busy={busy === 'info'}>
        <label className="ep-label" htmlFor="house-site" style={{ margin: 0 }}>
          Site web
        </label>
        <input
          id="house-site"
          type="url"
          inputMode="url"
          placeholder="https://"
          className="ep-input"
          maxLength={HOUSE_WEBSITE_MAX}
          value={website}
          aria-invalid={error?.at === 'site'}
          aria-describedby={error?.at === 'site' ? 'house-site-err' : undefined}
          onChange={(e) => setWebsite(e.target.value)}
          style={{ minHeight: 44 }}
        />
        {error?.at === 'site' && (
          <p id="house-site-err" role="alert" style={errStyle}>
            {error.message}
          </p>
        )}
        <label className="ep-label" htmlFor="house-desc" style={{ margin: '6px 0 0' }}>
          Présentation
        </label>
        <textarea
          id="house-desc"
          className="ep-input"
          rows={5}
          maxLength={HOUSE_DESCRIPTION_MAX}
          value={description}
          aria-describedby="house-desc-count"
          onChange={(e) => setDescription(e.target.value)}
          style={{ resize: 'vertical' }}
        />
        <span id="house-desc-count" style={{ ...help, fontSize: 12, alignSelf: 'flex-end' }}>
          {`${description.length} / ${HOUSE_DESCRIPTION_MAX}`}
        </span>
        {error?.at === 'info' && (
          <p role="alert" style={errStyle}>
            {error.message}
          </p>
        )}
        <div>
          <button type="submit" className="ep-btn-primary" disabled={busy !== null} {...lock} style={tap}>
            Enregistrer
          </button>
        </div>
      </form>

      <section className="ep-card" style={card} aria-busy={busy === 'logo'}>
        <UploadControl
          key={logoKey}
          kind="house_logo"
          label="Logo"
          currentUrl={house.logoUrl}
          onUploaded={(m) => void run('logo', () => api.updatePublisherHouse({ logoMediaId: m.id }), 'Logo enregistré.')}
        />
        {house.logoUrl && !confirmLogo && (
          <div>
            <button type="button" className="ep-btn-danger-outline" disabled={busy !== null} {...lock} onClick={() => setConfirmLogo(true)} style={tap}>
              Retirer le logo
            </button>
          </div>
        )}
        {house.logoUrl && confirmLogo && (
          <div style={{ padding: '10px 12px', border: '1px solid var(--red)', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, flex: 1 }}>Retirer le logo ?</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="ep-btn-secondary" disabled={busy !== null} onClick={() => setConfirmLogo(false)} style={tap}>
                Non
              </button>
              <button type="button" className="ep-btn-danger" disabled={busy !== null} {...lock} onClick={() => void removeLogo()} style={tap}>
                {busy === 'logo' ? 'Retrait…' : 'Oui, retirer'}
              </button>
            </div>
          </div>
        )}
        {error?.at === 'logo' && (
          <p role="alert" style={errStyle}>
            {error.message}
          </p>
        )}
      </section>
      <Toast message={toast} />
    </>
  );
}
