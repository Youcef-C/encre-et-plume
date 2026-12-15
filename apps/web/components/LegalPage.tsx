// F-13: Shared legal document renderer — server-renderable.
// P25 redesign (Plateforme - Ecrans #p25): the « Pages légales » rail beside a white document card;
// the version line sits right under the document title. content is trusted HTML from the backend
// seed (not user input) and is never altered — it is only split after its first </h1> so the version
// line can be placed under the title.

import Link from 'next/link';
import type { LegalDocumentDto, LegalKind } from '@encre-et-plume/shared';
import LegalCookiesButton from './LegalCookiesButton';
import Parts from './Parts';
import './LegalPage.css';

const PAGES: { kind: LegalKind; href: string; label: string }[] = [
  { kind: 'cgu', href: '/cgu', label: 'Conditions générales' },
  { kind: 'charte', href: '/charte', label: 'Charte de la communauté' },
  { kind: 'privacy', href: '/confidentialite', label: 'Politique de confidentialité' },
  { kind: 'mentions', href: '/mentions-legales', label: 'Mentions légales' },
];

interface Props {
  kind: LegalKind;
  doc?: LegalDocumentDto;
  error?: string;
}

export default function LegalPage({ kind, doc, error }: Props) {
  const cut = doc ? doc.content.indexOf('</h1>') : -1;
  const head = doc && cut >= 0 ? doc.content.slice(0, cut + 5) : '';
  const rest = doc ? doc.content.slice(head.length) : '';

  return (
    <div className="ep-legal">
      <aside className="ep-legal-aside">
        <nav aria-label="Pages légales" className="ep-legal-rail">
          <span className="ep-legal-railhead">Pages légales</span>
          {PAGES.map((p) => (
            <Link
              key={p.kind}
              href={p.href}
              className="ep-legal-navlink"
              aria-current={p.kind === kind ? 'page' : undefined}
            >
              {p.label}
            </Link>
          ))}
          <span aria-hidden="true" className="ep-legal-sep" />
          <LegalCookiesButton />
          <Link href="/contact" className="ep-legal-navlink">
            Nous écrire
          </Link>
        </nav>
      </aside>

      {error ?? !doc ? (
        <div className="ep-legal-doc">
          <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>
            {error ?? 'Contenu indisponible pour le moment.'}
          </p>
        </div>
      ) : (
        <article className="ep-legal-doc">
          {/* ponytail: trusted team/seed HTML — not user-generated content */}
          {head && <div dangerouslySetInnerHTML={{ __html: head }} />}
          <p className="ep-legal-version">
            <Parts lead items={[`Version ${doc.version}`, new Date(doc.publishedAt).toLocaleDateString('fr-FR')]} />
          </p>
          <div dangerouslySetInnerHTML={{ __html: rest }} />
        </article>
      )}
    </div>
  );
}
