'use client';

// F-14: "Mes données" — data export row (P14 redesign: « Exporter mes données » → Demander).
// Shows export states: idle | pending | ready | expired | failed
import { useEffect, useState } from 'react';
import { getDataExport, requestDataExport } from '../lib/api';
import type { DataExportDto } from '@encre-et-plume/shared';
import { DownloadIcon } from './icons';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export default function MesDonnees() {
  const [data, setData] = useState<DataExportDto | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    try {
      const result = await getDataExport();
      setData(result);
    } catch {
      setData({ status: 'failed', requestedAt: null, readyAt: null, expiresAt: null, downloadUrl: null, expiresIn: null });
    }
  };

  // Initial load
  useEffect(() => {
    void refresh().finally(() => setLoading(false));
    // ponytail: no cleanup needed — refresh is idempotent
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll every 4s while pending
  useEffect(() => {
    if (data?.status !== 'pending') return;
    const id = setInterval(() => { void refresh(); }, 4000);
    return () => clearInterval(id);
    // ponytail: refresh is stable; only re-subscribe when status changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.status]);

  const handleRequest = async () => {
    // Optimistic: show generating immediately
    setData({ status: 'pending', requestedAt: new Date().toISOString(), readyAt: null, expiresAt: null, downloadUrl: null, expiresIn: null });
    try {
      const result = await requestDataExport();
      setData(result);
    } catch {
      setData({ status: 'failed', requestedAt: null, readyAt: null, expiresAt: null, downloadUrl: null, expiresIn: null });
    }
  };

  const status = data?.status ?? 'idle';
  const canRequest = !loading && (status === 'idle' || status === 'expired' || status === 'failed');

  // P14 row « Exporter mes données » → Demander; the export states read in the hint line.
  return (
    <div className="ep-set-row">
      <span className="ep-set-text">
        <b className="ep-set-title">Exporter mes données</b>
        <span className="ep-set-desc">
          Compte, profil, portfolio et notifications, au format JSON (RGPD, article 20 : portabilité).
        </span>
        {loading && <span className="ep-set-desc">Chargement…</span>}
        {status === 'expired' && (
          <span role="status" className="ep-set-desc">
            Le lien a expiré. Vous pouvez demander un nouvel export.
          </span>
        )}
        {status === 'failed' && (
          <span role="alert" className="ep-set-desc" style={{ color: 'var(--red-text)', fontWeight: 700 }}>
            Une erreur est survenue lors de la génération de l&apos;export. Veuillez réessayer.
          </span>
        )}
        {status === 'pending' && (
          <span role="status" className="ep-set-desc" style={{ color: 'var(--ink)', fontWeight: 700 }}>
            Export en cours de préparation. Vous recevrez une notification.
          </span>
        )}
        {status === 'ready' && data?.expiresAt && (
          <span className="ep-set-desc">Archive disponible jusqu&apos;au {formatDate(data.expiresAt)}.</span>
        )}
      </span>
      <span className="ep-set-ctl">
        {status === 'ready' && data?.downloadUrl ? (
          <a
            href={data.downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Télécharger l'archive de mes données au format .zip, lien valable quelques minutes"
            className="ep-btn-compact ep-btn-compact--secondary"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
          >
            <DownloadIcon size={13} />
            Télécharger l&apos;archive (.zip)
          </a>
        ) : (
          <button
            type="button"
            className="ep-btn-compact ep-btn-compact--secondary"
            onClick={() => void handleRequest()}
            disabled={!canRequest}
            aria-label="Demander l'export de mes données"
          >
            Demander
          </button>
        )}
      </span>
    </div>
  );
}
