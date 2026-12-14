import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, renderHook, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ZoomControl from '../components/editeur/ZoomControl';
import { clampZoom, fitZoom, readZoom, stepZoom, useEditorZoom } from '../components/editeur/zoom';

beforeEach(() => localStorage.clear());

describe('zoom helpers', () => {
  it('steps by 25 within 50-200', () => {
    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(76, 1)).toBe(100); // a fit level snaps to the next multiple
    expect(stepZoom(76, -1)).toBe(75);
    expect(stepZoom(200, 1)).toBe(200);
    expect(stepZoom(50, -1)).toBe(50);
    expect(clampZoom(500)).toBe(200);
    expect(clampZoom(10)).toBe(50);
  });
  it('fits the sheet to the available width', () => {
    expect(fitZoom(230)).toBe(50);
    expect(fitZoom(351)).toBe(76);
    expect(fitZoom(2000)).toBe(200);
    expect(fitZoom(0)).toBe(100);
  });
});

describe('useEditorZoom', () => {
  it('restores per user, falls back to fit, and remembers a deliberate 100%', () => {
    localStorage.setItem('ep:editorZoom:u1', '150');
    expect(renderHook(() => useEditorZoom('u1', () => 80)).result.current[0]).toBe(150);
    const { result } = renderHook(() => useEditorZoom('u2', () => 80));
    expect(result.current[0]).toBe(80); // never set: the fit default
    act(() => result.current[1](100));
    expect(readZoom('u2')).toBe(100);
    expect(renderHook(() => useEditorZoom('u2', () => 80)).result.current[0]).toBe(100);
  });
  it('re-fits on resize while no level is stored, not after one is chosen', () => {
    let w = 80;
    const { result } = renderHook(() => useEditorZoom('u3', () => w));
    expect(result.current[0]).toBe(80);
    w = 60;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(result.current[0]).toBe(60);
    act(() => result.current[1](125));
    w = 70;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(result.current[0]).toBe(125);
  });
});

describe('ZoomControl', () => {
  it('drives the level, disables at the bounds and resets on the readout', async () => {
    const onZoom = vi.fn();
    const onFit = vi.fn();
    const { rerender } = render(<ZoomControl zoom={100} onZoom={onZoom} onFit={onFit} />);
    await userEvent.click(screen.getByRole('button', { name: 'Zoom avant' }));
    expect(onZoom).toHaveBeenLastCalledWith(125);
    await userEvent.click(screen.getByRole('button', { name: 'Zoom arrière' }));
    expect(onZoom).toHaveBeenLastCalledWith(75);
    await userEvent.click(screen.getByRole('button', { name: 'Ajuster' }));
    expect(onFit).toHaveBeenCalled();
    rerender(<ZoomControl zoom={150} onZoom={onZoom} onFit={onFit} />);
    await userEvent.click(screen.getByRole('button', { name: '100 %' }));
    expect(onZoom).toHaveBeenLastCalledWith(100);
    expect(screen.getByRole('status')).toHaveTextContent('150 %');
    expect(screen.getByRole('status').closest('button')).toBeNull();
    rerender(<ZoomControl zoom={50} onZoom={onZoom} onFit={onFit} />);
    expect(screen.getByRole('button', { name: 'Zoom arrière' })).toBeDisabled();
    rerender(<ZoomControl zoom={200} onZoom={onZoom} onFit={onFit} />);
    expect(screen.getByRole('button', { name: 'Zoom avant' })).toBeDisabled();
  });
});
