'use client';

// CS-17 — the −  100 %  ＋  Ajuster cluster of the editor's document bar.
import { MinusIcon, PlusIcon } from '../icons';
import { ZOOM_MAX, ZOOM_MIN, stepZoom } from './zoom';

const HIDDEN = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } as const;

export default function ZoomControl({ zoom, onZoom, onFit }: { zoom: number; onZoom: (z: number) => void; onFit: () => void }) {
  return (
    <div className="ep-ed-zoom" role="group" aria-label="Zoom">
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" aria-label="Zoom arrière" disabled={zoom <= ZOOM_MIN} onClick={() => onZoom(stepZoom(zoom, -1))}>
        <MinusIcon size={14} />
      </button>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary ep-ed-zoom-level" aria-label="100 %" title="Revenir à 100 %" onClick={() => onZoom(100)}>
        {zoom} %
      </button>
      {/* Outside the button: button children are presentational, so a live region inside is not announced. */}
      <span role="status" aria-live="polite" aria-label={`Zoom ${zoom} %`} style={HIDDEN}>
        {zoom} %
      </span>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" aria-label="Zoom avant" disabled={zoom >= ZOOM_MAX} onClick={() => onZoom(stepZoom(zoom, 1))}>
        <PlusIcon size={14} />
      </button>
      <button type="button" className="ep-btn-compact ep-btn-compact--secondary" onClick={onFit}>
        Ajuster
      </button>
    </div>
  );
}
