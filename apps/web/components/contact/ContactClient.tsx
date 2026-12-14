'use client';

// F-21: "Aide & contact" — public support / contact / bug-report form.
// P15 redesign (Plateforme - Ecrans #p15): eyebrow + title with « Chercher dans l’aide », three help
// topics, the FAQ accordion, and the « Nous écrire » panel. There is no help-article backend: the
// topics' « Voir les articles » filter the FAQ below, and the search filters it by text.

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  type SupportCategory,
  type SupportTicketContext,
  type CreateSupportTicketRequest,
  type ApiError,
} from '@encre-et-plume/shared';
import { createSupportTicket, getLastRequestId } from '../../lib/api';
import { useSession } from '../../lib/session';
import OnBrandSelect from '../form/OnBrandSelect';
import { SearchIcon, XIcon } from '../icons';
import './contact.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUPPORT_EMAIL = 'support@encre-et-plume.fr';

type Topic = 'creer' | 'collaborer' | 'compte';

const TOPICS: { id: Topic; title: string; desc: string }[] = [
  { id: 'creer', title: 'Créer et publier', desc: 'Projets, chapitres, formats de planches' },
  { id: 'collaborer', title: 'Collaborer', desc: 'Rôles, relais, corrections, revenus' },
  { id: 'compte', title: 'Compte et sécurité', desc: 'Connexion, données, blocages' },
];

// The redesign's five questions (only the first answer is drawn). The other answers state what the
// codebase does today — owner to confirm the wording. The « Compte et sécurité » entry is induced so
// that topic's « Voir les articles » is not empty.
const FAQ: { topic: Topic; q: string; a: string; link?: { href: string; label: string } }[] = [
  {
    topic: 'creer',
    q: 'Quel format pour mes planches ?',
    a: 'B5 manga : 1400 × 1900 px pour une page simple, 2800 × 1900 px pour une double. Tout autre rapport est refusé à l’import.',
  },
  {
    topic: 'collaborer',
    q: 'Comment sont répartis les revenus ?',
    a: 'Le partage des revenus entre membres d’un projet est fixé par le groupe, dans la page Rôles & droits du studio. Chaque revenu est attribué selon le partage en vigueur au moment où il est gagné.',
  },
  {
    topic: 'creer',
    q: 'Puis-je retirer un chapitre publié ?',
    a: 'Pas encore depuis le studio : écrivez-nous avec le formulaire « Nous écrire » en précisant l’œuvre et le chapitre.',
  },
  {
    topic: 'collaborer',
    q: 'Qui peut valider une planche ?',
    a: 'Tout membre du groupe qui a la permission Écriture, une fois résolues les corrections ouvertes sur la version en cours de la planche.',
  },
  {
    topic: 'collaborer',
    q: 'Comment quitter un projet ?',
    a: 'Quitter un projet ne vous retire ni vos crédits ni les revenus déjà gagnés : vos contributions restent à votre nom. Parlez-en au groupe ou écrivez-nous avec le formulaire « Nous écrire ».',
  },
  {
    topic: 'compte',
    q: 'Où gérer ma connexion, mes données et mes blocages ?',
    a: 'Dans les paramètres : Sécurité (e-mail, mot de passe, double authentification, sessions), Comptes bloqués et Mes données (export et suppression du compte).',
    link: { href: '/parametres', label: 'Ouvrir les paramètres' },
  },
];

/** Case- and accent-insensitive match for the help search. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

type FormState = 'idle' | 'submitting' | 'success' | 'error';

interface FieldErrors {
  name?: string;
  email?: string;
  message?: string;
}

/** Fields captured for a bug report; each row is user-removable. */
type BugField = keyof SupportTicketContext;

export default function ContactClient() {
  const { account } = useSession();

  const [category, setCategory] = useState<SupportCategory | ''>('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [formState, setFormState] = useState<FormState>('idle');
  const [serverError, setServerError] = useState<string | null>(null);

  // Bug-report technical context (captured when "Signaler un bug" is picked).
  const [bugContext, setBugContext] = useState<SupportTicketContext | null>(null);

  // Signed-in submitters: server trusts the session e-mail; prefill read-only.
  const displayName = account ? account.displayName : name;
  const displayEmail = account ? account.email : email;
  const locked = !!account;

  useEffect(() => {
    if (category === 'bug') {
      // The page the user came from (tracked by Header across client-side navs, since
      // document.referrer stays stale on SPA navigation); fall back to referrer/current URL.
      const prevPath = sessionStorage.getItem('ep:prevPath');
      const url = prevPath
        ? window.location.origin + prevPath
        : document.referrer || window.location.href;
      const requestId = getLastRequestId();
      setBugContext({
        url,
        userAgent: navigator.userAgent,
        ...(requestId ? { requestId } : {}),
      });
    } else {
      setBugContext(null);
    }
  }, [category]);

  const errors = useMemo<FieldErrors>(() => {
    const e: FieldErrors = {};
    if (!displayName.trim()) e.name = 'Nom requis';
    if (!EMAIL_RE.test(displayEmail.trim())) e.email = 'Adresse e-mail invalide';
    if (!message.trim()) e.message = 'Message requis';
    return e;
  }, [displayName, displayEmail, message]);

  const valid = category !== '' && Object.keys(errors).length === 0;

  const removeBugField = (field: BugField) => {
    setBugContext((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const buildContext = (): SupportTicketContext | undefined => {
    if (category !== 'bug' || !bugContext) return undefined;
    const ctx: SupportTicketContext = {};
    if (bugContext.url) ctx.url = bugContext.url;
    if (bugContext.userAgent) ctx.userAgent = bugContext.userAgent;
    if (bugContext.requestId) ctx.requestId = bugContext.requestId;
    return Object.keys(ctx).length ? ctx : undefined;
  };

  const resetForm = () => {
    setCategory('');
    if (!account) {
      setName('');
      setEmail('');
    }
    setMessage('');
    setWebsite('');
    setTouched({});
    setBugContext(null);
    setServerError(null);
    setFormState('idle');
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTouched({ name: true, email: true, message: true, category: true });
    if (!valid) return;

    const body: CreateSupportTicketRequest = {
      category: category as SupportCategory,
      name: displayName.trim(),
      email: displayEmail.trim(),
      message: message.trim(),
      ...(buildContext() ? { context: buildContext() } : {}),
      ...(website ? { website } : {}),
    };

    setFormState('submitting');
    setServerError(null);
    try {
      await createSupportTicket(body);
      setFormState('success');
    } catch (err) {
      setServerError((err as ApiError)?.message ?? 'Une erreur est survenue. Réessayez.');
      setFormState('error');
    }
  };

  const submitting = formState === 'submitting';

  // ── Help search + topic filter over the FAQ ────────────────────────────────
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState<Topic | null>(null);
  const faqRef = useRef<HTMLElement>(null);
  const faq = useMemo(() => {
    const q = fold(query.trim());
    return FAQ.filter(
      (f) => (!topic || f.topic === topic) && (!q || fold(`${f.q} ${f.a}`).includes(q)),
    );
  }, [query, topic]);

  const showTopic = (id: Topic) => {
    setTopic((cur) => (cur === id ? null : id));
    faqRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const filtered = topic !== null || query.trim() !== '';

  return (
    <main className="ep-help">
      <div className="ep-help-head">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div className="ep-eyebrow">Compte › Aide</div>
          <h1 className="ep-page-title">Aide &amp; contact</h1>
        </div>
        <label className="ep-help-search">
          <SearchIcon size={12} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Chercher dans l’aide"
            aria-label="Chercher dans l’aide"
          />
        </label>
      </div>

      <div className="ep-help-body">
        <div className="ep-help-main">
          <div className="ep-help-topics">
            {TOPICS.map((t) => (
              <div key={t.id} className="ep-help-topic" data-active={topic === t.id}>
                <h2>{t.title}</h2>
                <span style={{ fontSize: 12, color: 'var(--muted2)', lineHeight: 1.45 }}>{t.desc}</span>
                <button
                  type="button"
                  className="ep-help-more"
                  aria-pressed={topic === t.id}
                  aria-label={`Voir les articles : ${t.title}`}
                  onClick={() => showTopic(t.id)}
                >
                  Voir les articles
                </button>
              </div>
            ))}
          </div>

          <section ref={faqRef} className="ep-help-card" aria-labelledby="faq-heading">
            <div className="ep-help-card-head">
              <h2 id="faq-heading">Questions fréquentes</h2>
              {filtered && (
                <button
                  type="button"
                  className="ep-btn-compact ep-btn-compact--secondary"
                  onClick={() => {
                    setTopic(null);
                    setQuery('');
                  }}
                >
                  Tout afficher
                </button>
              )}
            </div>
            {faq.length === 0 && (
              <p className="ep-help-answer" style={{ margin: 0, padding: '13px 16px' }}>
                Aucune question ne correspond. Écrivez-nous avec le formulaire « Nous écrire ».
              </p>
            )}
            {faq.map((f, i) => (
              <details key={f.q} className="ep-help-faq" open={i === 0 && !filtered ? true : undefined}>
                <summary>
                  <b>{f.q}</b>
                  <span aria-hidden="true" className="ep-help-plus">
                    ＋
                  </span>
                </summary>
                <p className="ep-help-answer">
                  {f.a}
                  {f.link && (
                    <>
                      {' '}
                      <Link href={f.link.href}>{f.link.label}</Link>
                    </>
                  )}
                </p>
              </details>
            ))}
          </section>
        </div>

        <aside className="ep-help-aside" aria-labelledby="contact-heading">
          <h2 id="contact-heading">Nous écrire</h2>
          {formState === 'success' ? (
            <>
              <p role="status" style={{ margin: 0, fontSize: 13, fontWeight: 700 }}>
                Message envoyé. Nous vous répondrons par e-mail.
              </p>
              <button type="button" className="ep-btn-secondary" onClick={resetForm}>
                Nouveau message
              </button>
            </>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
                Réponse sous 48 h ouvrées. Pour un signalement urgent, utilisez le bouton Signaler de la
                page concernée.
              </p>

              <form onSubmit={(e) => void handleSubmit(e)} noValidate aria-label="Formulaire de contact">
                {formState === 'error' && serverError && (
                  <div
                    role="alert"
                    aria-live="assertive"
                    style={{
                      background: 'var(--red-soft)',
                      border: '1px solid var(--red)',
                      borderRadius: 4,
                      padding: '9px 11px',
                      color: 'var(--red-text)',
                      fontWeight: 700,
                      fontSize: 12,
                    }}
                  >
                    {serverError}
                  </div>
                )}

                {/* Category */}
                <div>
                  <label htmlFor="contact-sujet" className="ep-label">
                    Sujet
                  </label>
                  <OnBrandSelect
                    id="contact-sujet"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as SupportCategory | '')}
                    style={{ background: 'var(--surface2)', fontWeight: 400, padding: '9px 11px' }}
                  >
                    <option value="" disabled>
                      Choisissez un sujet
                    </option>
                    {SUPPORT_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {SUPPORT_CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </OnBrandSelect>
                </div>

                <Field id="contact-nom" label="Nom" error={touched.name ? errors.name : undefined}>
                  <input
                    id="contact-nom"
                    className="ep-input"
                    value={displayName}
                    readOnly={locked}
                    autoComplete="name"
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                    aria-invalid={touched.name && !!errors.name}
                    aria-describedby={touched.name && errors.name ? 'contact-nom-error' : undefined}
                    style={locked ? { color: 'var(--muted)' } : undefined}
                  />
                </Field>

                <Field id="contact-email" label="E-mail" error={touched.email ? errors.email : undefined}>
                  <input
                    id="contact-email"
                    type="email"
                    className="ep-input"
                    value={displayEmail}
                    readOnly={locked}
                    autoComplete="email"
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, email: true }))}
                    aria-invalid={touched.email && !!errors.email}
                    aria-describedby={touched.email && errors.email ? 'contact-email-error' : undefined}
                    style={locked ? { color: 'var(--muted)' } : undefined}
                  />
                </Field>

                <Field id="contact-message" label="Message" error={touched.message ? errors.message : undefined}>
                  <textarea
                    id="contact-message"
                    className="ep-input"
                    value={message}
                    maxLength={5000}
                    rows={4}
                    placeholder="Décrivez ce qui s'est passé…"
                    onChange={(e) => setMessage(e.target.value)}
                    onBlur={() => setTouched((t) => ({ ...t, message: true }))}
                    aria-invalid={touched.message && !!errors.message}
                    aria-describedby={touched.message && errors.message ? 'contact-message-error' : undefined}
                    style={{ resize: 'vertical', minHeight: 86, lineHeight: 1.45 }}
                  />
                </Field>

                {/* Bug-report technical context — « Joint automatiquement », each chip removable.
                    The full captured value sits in the chip's tooltip. */}
                {category === 'bug' && bugContext && (
                  <div data-testid="bug-context" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    <span className="ep-label" style={{ margin: 0 }}>
                      Joint automatiquement
                    </span>
                    <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                      {bugContext.url !== undefined && (
                        <ContextChip
                          label={`Page : ${pathOf(bugContext.url)}`}
                          value={bugContext.url}
                          removeLabel="Retirer la page"
                          onRemove={() => removeBugField('url')}
                        />
                      )}
                      {bugContext.userAgent !== undefined && (
                        <ContextChip
                          label="Navigateur"
                          value={bugContext.userAgent}
                          removeLabel="Retirer le navigateur"
                          onRemove={() => removeBugField('userAgent')}
                        />
                      )}
                      {bugContext.requestId !== undefined && (
                        <ContextChip
                          label="Identifiant"
                          value={bugContext.requestId}
                          removeLabel="Retirer l’identifiant"
                          onRemove={() => removeBugField('requestId')}
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* Honeypot — off-screen, never focusable, real users never fill it. */}
                <div
                  aria-hidden="true"
                  style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}
                >
                  <label htmlFor="contact-website">Ne pas remplir</label>
                  <input
                    id="contact-website"
                    name="website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden="true"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </div>

                <button
                  type="submit"
                  className="ep-btn-primary"
                  disabled={!valid || submitting}
                  aria-busy={submitting}
                  style={{ width: '100%', fontSize: 12, padding: 11 }}
                >
                  {submitting ? 'Envoi…' : 'Envoyer'}
                </button>
              </form>
            </>
          )}

          <p
            style={{
              margin: 0,
              fontSize: 11,
              color: 'var(--muted2)',
              lineHeight: 1.45,
              borderTop: '1px solid var(--line)',
              paddingTop: 11,
            }}
          >
            Ou par e-mail :{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: 'var(--ink)', fontWeight: 700, textDecoration: 'none' }}>
              {SUPPORT_EMAIL}
            </a>
          </p>
        </aside>
      </div>
    </main>
  );
}

/** The path the bug happened on, for the chip label (« Page : /projets »). */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={id} className="ep-label">
        {label}
      </label>
      {children}
      {error && (
        <span id={`${id}-error`} className="ep-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function ContextChip({
  label,
  value,
  removeLabel,
  onRemove,
}: {
  label: string;
  value: string;
  removeLabel: string;
  onRemove: () => void;
}) {
  return (
    <span className="ep-help-chip" title={value}>
      <span>{label}</span>
      <button type="button" onClick={onRemove} aria-label={removeLabel}>
        <XIcon size={11} />
      </button>
    </span>
  );
}
