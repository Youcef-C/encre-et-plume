'use client';

// CS-11 « Droits & licence », a section of Gérer le groupe › Rôles & droits. No frame in the redesign: it reuses the
// group cards (ep-groupe-card, the section bar, the row stripes) and the on-brand controls. The terms read as a
// document (ownership, then the fixed licence clauses with their state in words), one consent row per current member,
// the member's own « J'accepte » + confirm, and the leadership's edit, which warns that every consent resets. The
// server owns every rule (version, membership, publication always granted); this only offers what it will accept.
import { useEffect, useId, useState } from 'react';
import {
  RIGHTS_CLAUSES,
  RIGHTS_CLAUSE_LABEL,
  RIGHTS_DEFAULT_CLAUSES,
  RIGHTS_NOTES_MAX,
  RIGHTS_OWNERSHIP_LABEL,
  RIGHTS_OWNERSHIP_MODELS,
  type ApiError,
  type RightsResponse,
  type UpdateRightsRequest,
} from '@encre-et-plume/shared';
import { consentRights, getRights, updateRights } from '../../lib/api';
import OnBrandCheckbox from '../form/OnBrandCheckbox';
import OnBrandSelect from '../form/OnBrandSelect';
import { CheckIcon, XIcon } from '../icons';
import ConfirmDialog from './ConfirmDialog';
import { MemberAvatar } from '../studio/groupe-shared';
import Parts from '../Parts';
import RightsHistory from './RightsHistory';
import '../studio/groupe.css'; // also rendered on its own (/droits/[slug]) for a former co-author

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const errorOf = (e: unknown) => (e as ApiError)?.message ?? 'Une erreur est survenue. Veuillez réessayer.';

const h3: React.CSSProperties = { margin: '0 0 8px', fontSize: 11, fontWeight: 700, letterSpacing: '0.13em', textTransform: 'uppercase', color: 'var(--muted2)' };
const block: React.CSSProperties = { padding: '16px 18px', borderTop: '1px solid var(--line)' };

export default function DroitsLicence({ slug }: { slug: string }) {
  const id = useId();
  const [data, setData] = useState<RightsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState<UpdateRightsRequest | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getRights(slug)
      .then((r) => {
        if (!alive) return;
        setData(r);
        setLoadError(null);
      })
      .catch((e: unknown) => alive && setLoadError(errorOf(e)));
    return () => {
      alive = false;
    };
  }, [slug, reloadKey]);

  // The Publier checklist links here (#droits): scroll once the section has rendered with its data.
  const loaded = data !== null;
  useEffect(() => {
    if (loaded && window.location.hash === '#droits') document.getElementById('droits')?.scrollIntoView();
  }, [loaded]);

  if (loadError) {
    return (
      <section className="ep-groupe-card" aria-label="Droits & licence" style={{ padding: '18px 18px 20px' }}>
        <p role="alert" style={{ margin: '0 0 12px', fontSize: 13, fontWeight: 700, color: 'var(--red-text)' }}>
          {loadError}
        </p>
        <button type="button" className="ep-btn-secondary" onClick={() => setReloadKey((k) => k + 1)}>
          Réessayer
        </button>
      </section>
    );
  }
  if (!data) {
    return <div role="status" aria-label="Chargement…" style={{ height: 220, background: 'var(--chip)', opacity: 0.5, borderRadius: 4 }} />;
  }

  const a = data.agreement;
  const pending = data.members.filter((m) => !m.acceptedAt && m.required).length;
  // No agreement yet: the leadership starts from the proposed defaults (the platform's behaviour today).
  const form = draft ?? (!a && data.viewer.canEdit ? { ownershipModel: 'equal' as const, soleOwnerId: null, clauses: RIGHTS_DEFAULT_CLAUSES, notes: null } : null);
  const status = data.solo ? 'Projet solo' : !a ? 'Aucun accord' : data.complete ? 'Accord complet' : `${pending} acceptation${pending > 1 ? 's' : ''} en attente`;

  const run = async (call: () => Promise<RightsResponse>) => {
    setBusy(true);
    setError(null);
    try {
      setData(await call());
      setDraft(null);
      setAgreed(false);
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const save = () => form && void run(() => updateRights(slug, form));
  const edit = () =>
    a && setDraft({ ownershipModel: a.ownershipModel, soleOwnerId: a.soleOwner?.accountId ?? null, clauses: { ...a.clauses }, notes: a.notes });
  const set = (patch: Partial<UpdateRightsRequest>) => form && setDraft({ ...form, ...patch });
  const soleMissing = form?.ownershipModel === 'sole' && !form.soleOwnerId;

  return (
    <section id="droits" className="ep-groupe-card" aria-labelledby={`${id}-title`}>
      <div className="ep-droits-cardhead">
        <h2 id={`${id}-title`}>Droits &amp; licence</h2>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, color: a && !data.complete ? 'var(--red-text)' : undefined }}>
          {data.complete && a && <CheckIcon size={11} aria-hidden="true" />}
          {status}
        </span>
      </div>

      {data.viewer.former && (
        <p style={{ ...block, borderTop: 'none', margin: 0, fontSize: 13, lineHeight: 1.5 }}>
          Vous avez quitté le groupe : vous restez titulaire des droits sur ce que vous avez créé. Votre accord est demandé
          pour tout changement qui touche à la propriété, aux précisions ou qui retire une clause que vous aviez accordée.
        </p>
      )}

      {error && (
        <p role="alert" className="ep-groupe-error">
          {error}
        </p>
      )}

      {form ? (
        <div style={block}>
          <h3 style={h3}>Propriété</h3>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <OnBrandSelect
              aria-label="Modèle de propriété"
              value={form.ownershipModel}
              disabled={busy}
              onChange={(e) => set({ ownershipModel: e.target.value as UpdateRightsRequest['ownershipModel'], soleOwnerId: null })}
              style={{ minWidth: 260, padding: '10px 12px' }}
            >
              {RIGHTS_OWNERSHIP_MODELS.map((m) => (
                <option key={m} value={m}>
                  {RIGHTS_OWNERSHIP_LABEL[m]}
                </option>
              ))}
            </OnBrandSelect>
            {form.ownershipModel === 'sole' && (
              <OnBrandSelect
                aria-label="Personne propriétaire"
                value={form.soleOwnerId ?? ''}
                disabled={busy}
                onChange={(e) => set({ soleOwnerId: e.target.value || null })}
                style={{ minWidth: 220, padding: '10px 12px' }}
              >
                <option value="">Choisir une personne</option>
                {data.members.filter((m) => !m.erased).map((m) => (
                  <option key={m.accountId} value={m.accountId}>
                    {m.name}
                  </option>
                ))}
              </OnBrandSelect>
            )}
          </div>
          <label htmlFor={`${id}-notes`} style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
            Précisions
          </label>
          <textarea
            id={`${id}-notes`}
            className="ep-input"
            rows={3}
            maxLength={RIGHTS_NOTES_MAX}
            disabled={busy}
            value={form.notes ?? ''}
            onChange={(e) => set({ notes: e.target.value || null })}
            style={{ width: '100%', resize: 'vertical' }}
          />

          <h3 style={{ ...h3, marginTop: 16 }}>Licence de publication</h3>
          <div role="group" aria-label="Licence de publication" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {RIGHTS_CLAUSES.map((c) => (
              <OnBrandCheckbox
                key={c}
                label={<span style={{ fontSize: 13 }}>{RIGHTS_CLAUSE_LABEL[c]}</span>}
                checked={form.clauses[c]}
                // Publication on Encre & Plume is the licence itself: always granted, never withdrawn.
                disabled={busy || c === 'publication'}
                onChange={(e) => set({ clauses: { ...form.clauses, [c]: e.target.checked } })}
              />
            ))}
          </div>

          <p role="note" style={{ margin: '14px 0 0', fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
            {a
              ? "Enregistrer de nouveaux termes remet chaque acceptation « En attente » : la publication reste bloquée jusqu'à ce que chaque membre les accepte de nouveau."
              : "Chaque membre du groupe devra accepter ces termes avant la prochaine publication."}
            {!data.solo && " Une clause retirée l'est tout de suite ; une clause rétablie attend l'accord de chaque membre."}
          </p>
          {soleMissing && <p style={{ margin: '8px 0 0', fontSize: 12, fontWeight: 700, color: 'var(--red-text)' }}>Choisissez la personne propriétaire.</p>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
            {a && (
              <button type="button" className="ep-btn-secondary" disabled={busy} onClick={() => setDraft(null)} style={{ minHeight: 44 }}>
                Annuler
              </button>
            )}
            <button
              type="button"
              className="ep-btn-dark"
              disabled={busy || soleMissing}
              aria-busy={busy || undefined}
              onClick={() => (a ? setConfirming(true) : save())}
              style={{ minHeight: 44 }}
            >
              {a ? 'Enregistrer les termes' : 'Proposer ces termes'}
            </button>
          </div>
        </div>
      ) : a ? (
        <div style={block}>
          <h3 style={h3}>Propriété</h3>
          <p style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>
            {RIGHTS_OWNERSHIP_LABEL[a.ownershipModel]}
            {a.soleOwner && <span style={{ fontWeight: 400 }}> ({a.soleOwner.name})</span>}
          </p>
          {a.notes && <p style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-line' }}>{a.notes}</p>}

          <h3 id={`${id}-clauses`} style={{ ...h3, marginTop: 16 }}>
            Licence de publication
          </h3>
          <ul aria-labelledby={`${id}-clauses`} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
            {RIGHTS_CLAUSES.map((c) => (
              <li key={c} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {a.clauses[c] ? <CheckIcon size={13} aria-hidden="true" /> : <XIcon size={13} aria-hidden="true" style={{ color: 'var(--muted2)' }} />}
                <span>
                  {RIGHTS_CLAUSE_LABEL[c]}
                  <span style={{ color: 'var(--muted2)' }}> : {a.clauses[c] ? 'autorisé' : 'non autorisé'}</span>
                </span>
              </li>
            ))}
          </ul>
          <p style={{ margin: '12px 0 0', fontSize: 11, color: 'var(--muted2)' }}>
            Version {a.version}, enregistrée le {dateLabel(a.updatedAt)} par {a.updatedBy}.
          </p>
          {data.viewer.canEdit && (
            <button type="button" className="ep-btn-secondary" onClick={edit} style={{ marginTop: 12, minHeight: 44 }}>
              Modifier les termes
            </button>
          )}
        </div>
      ) : (
        <p style={{ ...block, margin: 0, fontSize: 13, color: 'var(--muted)' }}>
          {data.solo ? 'Aucun accord enregistré.' : "La direction du groupe n'a pas encore proposé de termes."}
        </p>
      )}

      <p style={{ ...block, margin: 0, background: 'var(--surface2)', fontSize: 12, lineHeight: 1.5, color: 'var(--muted)' }}>
        Cet accord porte sur l&apos;exploitation de l&apos;œuvre. Il ne touche pas aux crédits : chaque personne reste créditée sur ce
        qu&apos;elle a créé, même après avoir quitté le groupe.
      </p>

      <div style={block}>
        <h3 id={`${id}-consents`} style={h3}>
          Consentements
        </h3>
        {data.solo && <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>Projet solo : votre accord est implicite à la première publication.</p>}
        {/* A solo project lists only the parts of erased co-authors (owner 2026-12-15): still part owners, never asked. */}
        {(!data.solo || data.members.some((m) => m.erased)) && (
          <ul aria-labelledby={`${id}-consents`} style={{ listStyle: 'none', margin: data.solo ? '8px 0 0' : 0, padding: 0 }}>
            {data.members.filter((m) => !data.solo || m.erased).map((m) => (
              <li
                key={m.accountId}
                style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '9px 0', borderBottom: '1px solid var(--line)', fontSize: 13 }}
              >
                <MemberAvatar avatar={m.avatar} size={26} />
                {/* A former co-author keeps the credit and the rights (CPI L113-3): listed, told apart, never dropped. */}
                {m.former && !m.erased ? <Parts items={[m.name, 'a quitté le groupe']} /> : <b>{m.name}</b>}
                <span
                  style={{
                    marginLeft: 'auto',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontWeight: m.acceptedAt || !m.required ? 400 : 700,
                    color: m.acceptedAt || !m.required ? 'var(--muted)' : 'var(--red-text)',
                  }}
                >
                  {m.acceptedAt && <CheckIcon size={12} aria-hidden="true" />}
                  {m.acceptedAt
                    ? `Accepté le ${dateLabel(m.acceptedAt)}`
                    : m.erased
                      ? "Compte supprimé : sa part reste inscrite, son accord n'est pas demandé"
                      : m.required
                        ? 'En attente'
                        : 'Non requis (ces termes ne font qu’ajouter des droits)'}
                </span>
              </li>
            ))}
          </ul>
        )}

        {a && !data.solo && !form && (data.viewer.accepted ? (
          <p style={{ margin: '12px 0 0', fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <CheckIcon size={13} aria-hidden="true" />
            Vous avez accepté ces termes.
          </p>
        ) : (
          <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <OnBrandCheckbox
              label={<span style={{ fontSize: 13, fontWeight: 700 }}>J&apos;accepte les termes ci-dessus</span>}
              checked={agreed}
              disabled={busy}
              aria-describedby={`${id}-title`}
              onChange={(e) => setAgreed(e.target.checked)}
            />
            <button
              type="button"
              className="ep-btn-success"
              disabled={!agreed || busy}
              aria-busy={busy || undefined}
              onClick={() => void run(() => consentRights(slug, a.version))}
              style={{ minHeight: 44 }}
            >
              Confirmer mon accord
            </button>
          </div>
        ))}
      </div>

      {a && <RightsHistory slug={slug} />}

      {confirming && (
        <ConfirmDialog
          title="Enregistrer de nouveaux termes ?"
          message="Chaque acceptation repasse « En attente » et la publication reste bloquée jusqu'à ce que chaque membre accepte les nouveaux termes. Les membres sont prévenus."
          confirmLabel="Enregistrer"
          cancelLabel="Annuler"
          confirmIntent="success"
          onConfirm={save}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}
