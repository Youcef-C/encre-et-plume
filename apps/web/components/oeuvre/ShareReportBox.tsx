'use client';

// DR-3 — the redesign P2 « Avertissements » aside card: content warnings + « Partager » / « Signaler »
// (« Partager » opens the PUB-5 ShareModal, « Signaler » the PUB-6 report modal). The only warning the data carries
// is the DR-10 mature-content flag; with none, the card is just the two buttons.
import { useState } from 'react';
import { useReport } from '../../lib/useReport';
import ShareModal from '../ShareModal';
import type { AccountSummary } from '@encre-et-plume/shared';
import { asideCard, asideEyebrow } from './Sidebar';

const btn: React.CSSProperties = { flex: 1, fontSize: 11, padding: 7 };

export default function ShareReportBox({ account, workId, mature = false }: { account: AccountSummary | null; workId: string; mature?: boolean }) {
  const report = useReport(account);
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
        <button type="button" onClick={() => report.open({ type: 'work', id: workId })} className="ep-btn-secondary ep-oeuvre-tap" style={btn}>
          Signaler
        </button>
      </div>
      {shareOpen && <ShareModal targetType="work" targetId={workId} account={account} onClose={() => setShareOpen(false)} />}
      {report.element}
    </div>
  );
}
