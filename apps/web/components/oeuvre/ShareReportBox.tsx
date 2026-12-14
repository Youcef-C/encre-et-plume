'use client';

// DR-3 — the redesign P2 « Avertissements » aside card: content warnings + « Partager » / « Signaler »
// (still stubs via usePersonalAction — PUB-5 share / PUB-6 report). The only warning the data carries
// is the DR-10 mature-content flag; with none, the card is just the two buttons.
import { usePersonalAction } from '../../lib/usePersonalAction';
import type { AccountSummary } from '@encre-et-plume/shared';
import { asideCard, asideEyebrow } from './Sidebar';

const btn: React.CSSProperties = { flex: 1, fontSize: 11, padding: 7 };

export default function ShareReportBox({ account, mature = false }: { account: AccountSummary | null; mature?: boolean }) {
  const { trigger, notice } = usePersonalAction(account);
  return (
    <div style={{ ...asideCard, display: 'flex', flexDirection: 'column', gap: 9 }}>
      {mature && (
        <>
          <div style={asideEyebrow}>Avertissements</div>
          <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--red-text)', fontWeight: 700 }}>Contenu mature</div>
        </>
      )}
      <div style={{ display: 'flex', gap: 7, marginTop: mature ? 2 : 0 }}>
        <button type="button" onClick={trigger} className="ep-btn-secondary ep-oeuvre-tap" style={btn}>
          Partager
        </button>
        <button type="button" onClick={trigger} className="ep-btn-secondary ep-oeuvre-tap" style={btn}>
          Signaler
        </button>
      </div>
      {notice && (
        <p role="status" style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}>
          Bientôt disponible
        </p>
      )}
    </div>
  );
}
