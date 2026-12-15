'use client';

// CS-5 → Studio 1D « Atelier » — the planche canvas. The displayed file's image with a numbered pin per
// correction (status-coloured; the region outline shows on hover / selection), an always-active
// draw surface (a drag places a normalized 0–1 region, the committed draft box stays movable), an
// optional nemu superposition, and the side-by-side old ↔ new compare (with an opacity onion-skin)
// when a newer version is shown. NO pixel diff.
import { useId, useRef, useState, type CSSProperties } from 'react';
import { CORRECTION_STATUS_LABELS, type CorrectionDto, type DessinRegion } from '@encre-et-plume/shared';
import { statusColor } from './shared';
import Parts from '../Parts';

export interface DessinSurfaceProps {
  fromImageUrl: string | null;
  toImageUrl: string | null;
  fromVersion: number;
  toVersion: number;
  corrections: CorrectionDto[]; // dessin corrections for this file
  /** The pin's label (the case number in the Atelier). */
  numberOf: (id: string) => number | string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  draftRegion: DessinRegion | null;
  onDrawRegion: (r: DessinRegion | null) => void;
  /** false = read-only (an older version is shown, or the viewer cannot file): no drawing at all, so a
   *  stray drag can't file a phantom region. */
  interactive?: boolean;
  /** Decorative layer drawn over the image (the Atelier's planche number + caption). */
  overlay?: React.ReactNode;
  /** « Superposer le nemu » — another file's image laid over the displayed one at 40 %. */
  overlayImageUrl?: string | null;
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const MOVE_STEP = 0.02; // keyboard nudge (2% of the image) for the movable draft box

// The frame HUGS the fitted image (`flex:0 1 auto`, not flex:1) so its border sits on the image bounds.
const imgWrap: CSSProperties = { position: 'relative', flex: '0 1 auto', minWidth: 0, maxWidth: '100%', border: '1px solid var(--line)', background: 'var(--thumb)' };
// Fitted keeping its aspect ratio (object-fit: contain, no forced width) so a tall planche never
// overflows. The Atelier sets `--ep-dessin-max-h` to the canvas height; normalized coords stay exact
// because the draw surface shrink-wraps this fitted box.
const fittedImg: CSSProperties = {
  display: 'block',
  maxWidth: '100%',
  maxHeight: 'var(--ep-dessin-max-h, clamp(220px, calc(100dvh - 300px), 78vh))',
  width: 'auto',
  height: 'auto',
  objectFit: 'contain',
};
const paneLabel: CSSProperties = { padding: '6px 10px', borderBottom: '1px solid var(--line)', fontSize: 11, fontWeight: 700, background: 'var(--surface)', color: 'var(--ink)' };

export default function DessinSurface({
  fromImageUrl,
  toImageUrl,
  fromVersion,
  toVersion,
  corrections,
  numberOf,
  selectedId,
  onSelect,
  draftRegion,
  onDrawRegion,
  interactive = true,
  overlay,
  overlayImageUrl = null,
}: DessinSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; r: DessinRegion } | null>(null);
  // Moving the not-yet-submitted draft box: pointer origin + region at grab time.
  const [moveDrag, setMoveDrag] = useState<{ px: number; py: number; r: DessinRegion } | null>(null);
  // CS-25 onion-skin: a viewing control, NOT a pixel diff — only the opacity of a second <img>.
  const [fade, setFade] = useState(0);
  const fadeId = useId();
  const hasNewer = toImageUrl != null && toVersion > fromVersion;
  // Keep the box fully on the image: x ∈ [0, 1−w], y ∈ [0, 1−h].
  const clampPos = (v: number, size: number) => Math.min(1 - size, Math.max(0, v));

  if (!fromImageUrl) {
    return <div style={{ padding: 24, color: 'var(--muted)', fontSize: 13 }}>Aucun fichier de dessin sur cette planche.</div>;
  }

  const toRegion = (clientX: number, clientY: number, el: HTMLDivElement) => {
    const b = el.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (clientX - b.left) / b.width)),
      y: Math.min(1, Math.max(0, (clientY - b.top) / b.height)),
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive || !surfaceRef.current) return;
    e.preventDefault();
    // preventDefault suppresses click-to-focus: focus explicitly (keyboard fallback reachable), without
    // scrolling the surface into view (no camera snap on box start).
    surfaceRef.current.focus({ preventScroll: true });
    const { x, y } = toRegion(e.clientX, e.clientY, surfaceRef.current);
    setDrag({ x0: x, y0: y, r: { x, y, w: 0, h: 0 } });
    try {
      surfaceRef.current.setPointerCapture(e.pointerId);
    } catch {
      /* setPointerCapture unsupported (jsdom / no active pointer) — drawing still works via move/up */
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive || !drag || !surfaceRef.current) return;
    const { x, y } = toRegion(e.clientX, e.clientY, surfaceRef.current);
    setDrag({ ...drag, r: { x: Math.min(drag.x0, x), y: Math.min(drag.y0, y), w: Math.abs(x - drag.x0), h: Math.abs(y - drag.y0) } });
  };
  const onPointerUp = () => {
    if (!interactive || !drag) return;
    const r = drag.r;
    setDrag(null);
    if (r.w > 0.02 && r.h > 0.02) onDrawRegion(r);
  };
  const onKeyPlace = (e: React.KeyboardEvent) => {
    // Keyboard fallback: Enter on the surface places a centered quarter box.
    if (!interactive) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onDrawRegion({ x: 0.375, y: 0.375, w: 0.25, h: 0.25 });
    }
  };

  const onMoveDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draftRegion) return;
    e.stopPropagation(); // don't start a new draw on the surface underneath
    e.preventDefault();
    setMoveDrag({ px: e.clientX, py: e.clientY, r: draftRegion });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom / no active pointer — move still works via move/up */
    }
  };
  const onMoveMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!moveDrag || !surfaceRef.current) return;
    const b = surfaceRef.current.getBoundingClientRect();
    if (!b.width || !b.height) return;
    const r = moveDrag.r;
    onDrawRegion({
      x: clampPos(r.x + (e.clientX - moveDrag.px) / b.width, r.w),
      y: clampPos(r.y + (e.clientY - moveDrag.py) / b.height, r.h),
      w: r.w,
      h: r.h,
    });
  };
  const onMoveUp = () => setMoveDrag(null);
  const onMoveKey = (e: React.KeyboardEvent) => {
    if (!draftRegion) return;
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-MOVE_STEP, 0],
      ArrowRight: [MOVE_STEP, 0],
      ArrowUp: [0, -MOVE_STEP],
      ArrowDown: [0, MOVE_STEP],
    };
    const d = deltas[e.key];
    if (!d) return;
    e.preventDefault();
    const r = draftRegion;
    onDrawRegion({ x: clampPos(r.x + d[0], r.w), y: clampPos(r.y + d[1], r.h), w: r.w, h: r.h });
  };

  const drawingPreview = drag?.r ?? null;
  const movable = !drag && interactive && draftRegion ? draftRegion : null;

  // ONE pin factory for BOTH panes: identical normalized coordinates, so the region lands at the same
  // place on the old and the new version. The new pane's copies are inert and aria-hidden.
  const renderPins = (pane: 'old' | 'new') =>
    corrections.map((c) => {
      if (c.type !== 'dessin' || !('region' in c.anchor) || !c.anchor.region) return null;
      const r = c.anchor.region;
      const n = numberOf(c.id);
      const selected = selectedId === c.id;
      const box: CSSProperties = {
        position: 'absolute',
        left: pct(r.x),
        top: pct(r.y),
        width: pct(r.w),
        height: pct(r.h),
        color: statusColor(c.status),
        background: 'transparent',
        padding: 0,
      };
      const pin = (
        <span aria-hidden="true" className="ep-dessin-pin" style={{ background: statusColor(c.status) }}>
          {n}
        </span>
      );
      if (pane === 'new') {
        return (
          <div key={c.id} data-correction-id={c.id} data-pane="new" aria-hidden="true" className="ep-dessin-region" style={{ ...box, pointerEvents: 'none' }}>
            {pin}
          </div>
        );
      }
      return (
        <button
          key={c.id}
          type="button"
          data-correction-id={c.id}
          data-pane="old"
          className="ep-dessin-region"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onSelect(selected ? null : c.id)}
          aria-label={`Correction ${n}, ${CORRECTION_STATUS_LABELS[c.status]}`}
          aria-pressed={selected}
          style={{ ...box, cursor: 'pointer' }}
        >
          {pin}
        </button>
      );
    });

  return (
    <div className="ep-dessin">
      {/* CS-25 onion-skin: fades the new version OVER the old one, in place. Opacity only. */}
      {hasNewer && (
        <span className="ep-onion-skin" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginBottom: 10, fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>
          <label htmlFor={fadeId} style={{ whiteSpace: 'nowrap' }}>{`Fondu v${fromVersion} → v${toVersion}`}</label>
          <input
            id={fadeId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={fade}
            onChange={(e) => setFade(Number(e.target.value))}
            aria-valuetext={`${fade} %, v${toVersion} par-dessus v${fromVersion}`}
            style={{ width: 140, minHeight: 44, accentColor: 'var(--red)', cursor: 'pointer' }}
          />
          <span style={{ minWidth: 44, color: 'var(--muted)' }}>{`${fade} %`}</span>
        </span>
      )}

      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', justifyContent: 'center' }} className="ep-dessin-compare">
        {/* Displayed (or OLD, when comparing) image with pins + draw surface */}
        <div className="ep-dessin-frame" style={imgWrap}>
          {hasNewer && <div style={paneLabel}><Parts items={[`v${fromVersion}`, 'révisée']} /></div>}
          <div
            ref={surfaceRef}
            data-dessin-surface=""
            {...(interactive
              ? ({ role: 'application', 'aria-label': 'Tracer une zone de correction', tabIndex: 0 } as const)
              : {})}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onKeyDown={onKeyPlace}
            // inline-block: the surface shrink-wraps the fitted image so its box === the rendered image.
            style={{ position: 'relative', display: 'inline-block', maxWidth: '100%', verticalAlign: 'top', cursor: interactive ? 'crosshair' : 'default', touchAction: interactive ? 'none' : 'auto' }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={fromImageUrl} alt={hasNewer ? `Planche révisée (v${fromVersion})` : `Planche (v${fromVersion})`} style={fittedImg} />
            {overlayImageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                data-nemu-overlay=""
                src={overlayImageUrl}
                alt=""
                aria-hidden="true"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', opacity: 0.4, pointerEvents: 'none' }}
              />
            )}
            {hasNewer && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                data-onion-skin=""
                src={toImageUrl!}
                alt=""
                aria-hidden="true"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', opacity: fade / 100, pointerEvents: 'none' }}
              />
            )}
            {overlay}
            {renderPins('old')}
            {drawingPreview && (drawingPreview.w > 0 || drawingPreview.h > 0) && (
              <div
                aria-hidden="true"
                className="ep-dessin-draft"
                style={{ left: pct(drawingPreview.x), top: pct(drawingPreview.y), width: pct(drawingPreview.w), height: pct(drawingPreview.h), pointerEvents: 'none' }}
              />
            )}
            {/* The committed draft box: draggable (pointer) + keyboard-movable (arrow keys). */}
            {movable && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Déplacer la zone de correction (flèches du clavier)"
                className="ep-dessin-draft"
                onPointerDown={onMoveDown}
                onPointerMove={onMoveMove}
                onPointerUp={onMoveUp}
                onKeyDown={onMoveKey}
                style={{ left: pct(movable.x), top: pct(movable.y), width: pct(movable.w), height: pct(movable.h), cursor: moveDrag ? 'grabbing' : 'grab', touchAction: 'none' }}
              />
            )}
          </div>
        </div>

        {/* NEW image (compare) when a newer version is shown */}
        {hasNewer && (
          <>
            <div style={{ flex: 'none', width: 24, alignSelf: 'center', textAlign: 'center', color: 'var(--muted2)', fontSize: 18 }} aria-hidden="true">
              →
            </div>
            <div className="ep-dessin-frame" style={imgWrap}>
              <div style={paneLabel}><Parts items={[`v${toVersion}`, 'nouvelle']} /></div>
              <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%', verticalAlign: 'top' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={toImageUrl!} alt={`Nouvelle planche (v${toVersion})`} style={fittedImg} />
                {renderPins('new')}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
