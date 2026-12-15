'use client';

import { useState, useCallback } from 'react';
import Cropper from 'react-easy-crop';
import type { Area } from 'react-easy-crop';
import { XIcon } from './icons';

interface Props {
  imageSrc: string;
  contentType: string;
  onConfirm: (blob: Blob, contentType: string) => void;
  onCancel: () => void;
}

/** Crop image to the selected square area and return a JPEG Blob. */
export async function getCroppedImg(imageSrc: string, croppedAreaPixels: Area): Promise<Blob> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Impossible de charger l\'image'));
    image.src = imageSrc;
  });

  const size = Math.min(croppedAreaPixels.width, croppedAreaPixels.height);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.drawImage(
    image,
    croppedAreaPixels.x,
    croppedAreaPixels.y,
    croppedAreaPixels.width,
    croppedAreaPixels.height,
    0,
    0,
    size,
    size,
  );

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Export canvas échoué'));
      },
      'image/jpeg',
      0.92,
    );
  });
}

/**
 * P10 « Recadrer l'avatar » — 1:1 square crop shown as a round mask (the avatar is displayed round
 * everywhere), pan + zoom, no distortion. Used by UploadControl when kind==='avatar'.
 */
export default function AvatarCropModal({ imageSrc, onConfirm, onCancel }: Props) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);
  const [processing, setProcessing] = useState(false);

  const onCropComplete = useCallback((_croppedArea: Area, croppedPixels: Area) => {
    setCroppedAreaPixels(croppedPixels);
  }, []);

  const handleConfirm = async () => {
    if (!croppedAreaPixels) return;
    setProcessing(true);
    try {
      const blob = await getCroppedImg(imageSrc, croppedAreaPixels);
      onConfirm(blob, 'image/jpeg');
    } catch {
      // ponytail: on canvas error, bail — user can retry with a different file
      setProcessing(false);
    }
  };

  return (
    /* Backdrop */
    <div
      onKeyDown={(e) => e.key === 'Escape' && !processing && onCancel()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'rgba(22,19,15,0.75)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        role="dialog"
        aria-labelledby="avatar-crop-title"
        aria-modal="true"
        style={{
          width: '100%',
          maxWidth: 320,
          background: 'var(--surface)',
          border: '1px solid var(--ink)',
          borderRadius: 4,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center' }}>
          <h2
            id="avatar-crop-title"
            style={{ fontFamily: 'var(--font-display)', fontWeight: 400, fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', margin: 0 }}
          >
            Recadrer l&apos;avatar
          </h2>
          <button
            type="button"
            aria-label="Fermer"
            onClick={onCancel}
            disabled={processing}
            style={{ marginLeft: 'auto', display: 'flex', padding: 4, border: 0, background: 'none', color: 'var(--muted2)', cursor: 'pointer' }}
          >
            <XIcon size={14} />
          </button>
        </div>

        <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Crop area — the square crop is masked round, the outside dimmed to the panel grey. */}
          <div style={{ position: 'relative', height: 200, background: 'var(--surface2)', borderRadius: 4, overflow: 'hidden' }}>
            <Cropper
              image={imageSrc}
              crop={crop}
              zoom={zoom}
              aspect={1}
              cropShape="round"
              showGrid={false}
              onCropChange={setCrop}
              onZoomChange={setZoom}
              onCropComplete={onCropComplete}
              style={{
                cropAreaStyle: {
                  border: '2px solid var(--red)',
                  color: 'color-mix(in srgb, var(--surface2) 75%, transparent)',
                },
              }}
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11, color: 'var(--muted2)' }}>
            Zoom
            <input
              type="range"
              min={1}
              max={3}
              step={0.01}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              style={{ flex: 1, accentColor: 'var(--ink)' }}
              aria-label="Zoom de la photo"
            />
          </label>
          <p style={{ fontSize: 11, color: 'var(--muted2)', lineHeight: 1.45, margin: 0 }}>
            L&apos;image est recadrée en carré, puis affichée en rond partout dans le site.
          </p>
        </div>

        <div style={{ padding: '11px 14px', borderTop: '1px solid var(--line)', background: 'var(--surface2)', display: 'flex', gap: 7 }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={processing}
            className="ep-btn-secondary"
            style={{ flex: 1, fontSize: 12, padding: 9, minHeight: 40 }}
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={!croppedAreaPixels || processing}
            className="ep-btn-primary"
            style={{ flex: 1, fontSize: 12, padding: 9, minHeight: 40 }}
          >
            {processing ? 'Préparation…' : 'Recadrer'}
          </button>
        </div>
      </div>
    </div>
  );
}
