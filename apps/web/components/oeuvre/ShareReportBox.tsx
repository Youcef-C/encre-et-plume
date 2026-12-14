'use client';

// DR-3 — the redesign P2 « Avertissements » aside card: content warnings + « Partager » / « Signaler »
// (« Partager » opens the PUB-5 ShareModal; « Signaler » is still a stub via usePersonalAction, PUB-6). The only warning the data carries
// is the DR-10 mature-content flag; with none, the card is just the two buttons.
import { useState } from 'react';
import { usePersonalAction } from '../../lib/usePersonalAction';
import ShareModal from '../ShareModal';
import type { AccountSummary } from '@encre-et-plume/shared';
import { asideCard, asideEyebrow } from './Sidebar';

const btn: React.CSSProperties = { flex: 1, fontSize: 11, padding: 7 };

export default function ShareReportBox({ account, workId, mature = false }: { account: AccountSummary | null; workId: string; mature?: boolean }) {
  const { trigger, notice } = usePersonalAction(account);
  const [shareOpen, setShareOpen] = useState(false);
  return (
    <div style={{ ...asideCard, display: 'flex', flexDirection: 'column', gap: 9 }}>
      {mature && (
        <>
          <div style={asideEyebrow}>Avertissements</div>
          <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--red-text)', fontWeight: 700 }}>Contenu mature</div>
        </>
      )}
      <div style={{ display: 'flex', gap: 7, marginTop: mature ? 2 : 0 }}>
        <button type="button" onClick={() => setShareOpen(true)} className="ep-btn-secondary ep-oeuvre-tap" style={btn}>
          Partager
        </button>
        <button type="button" onClick={trigger} className="ep-btn-secondary ep-oeuvre-tap" style={btn}>
          Signaler
        </button>
      </div>
      {shareOpen && <ShareModal targetType="work" targetId={workId} account={account} onClose={() => setShareOpen(false)} />}
      {notice && (
        <p role="status" style={{ fontSize: 12, color: 'var(--muted)', margin: 0 }}>
          Bientôt disponible
        </p>
      )}
    </div>
  );
}
