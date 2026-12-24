import { describe, expect, it } from 'vitest';
import { secondsToTicks as sec } from '@momotombo/timing';
import { addRecording, createProject, evaluate, type Project, type Recording } from './index';

function video(id: string, width: number, height: number, more: Partial<Recording['sources']> = {}): Recording {
  return {
    id,
    createdAt: '2026-12-24T00:00:00Z',
    duration: sec(5),
    sources: { screen: { kind: 'screen', file: `media/${id}/v.mp4`, mime: 'video/mp4', width, height, startOffset: 0, duration: sec(5) }, ...more },
    capture: {
      backend: 'import',
      platform: 'file',
      target: { kind: 'display', label: id, bounds: { x: 0, y: 0, w: width, h: height }, scaleFactor: 1 },
      cursorInFrames: true,
      hasClicks: false,
    },
    syncOffsets: {},
    markers: [],
  };
}

const screenIn = (p: Project, variantId: string) => {
  const v = p.variants.find((x) => x.id === variantId)!;
  return evaluate(p, sec(1), { variantId, cursors: {}, size: { width: v.width, height: v.height } }).screen!;
};

describe('a project that starts with an upright video', () => {
  it('covers the whole 9:16 canvas with a 9:16 video and shows that format', () => {
    const p = addRecording(createProject('p'), video('a', 1080, 1920));
    expect(p.activeVariantId).toBe('v_9x16');
    const s = screenIn(p, 'v_9x16');
    expect(s.frame).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    expect(s.viewport).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
    expect(s.radius).toBe(0);
  });

  it('shows a taller phone recording whole, centred and as large as it fits', () => {
    const p = addRecording(createProject('p'), video('a', 1170, 2532));
    expect(p.activeVariantId).toBe('v_9x16');
    const { frame, viewport } = screenIn(p, 'v_9x16');
    expect(frame.w / frame.h).toBeCloseTo(1170 / 2532, 3);
    expect(frame.x + frame.w / 2).toBeCloseTo(540, 3);
    expect(frame.h).toBeGreaterThan(1920 * 0.9);
    expect(viewport.w).toBeCloseTo(1, 6);
    expect(viewport.h).toBeCloseTo(1, 6);
  });

  it('leaves screen recordings and nearly square videos as they were', () => {
    const empty = createProject('p');
    const phoneWindow = video('a', 1080, 1920);
    const recorded = addRecording(empty, { ...phoneWindow, capture: { ...phoneWindow.capture, backend: 'web' } });
    for (const p of [recorded, addRecording(empty, video('b', 1000, 1100))]) expect([p.variants, p.activeVariantId]).toEqual([empty.variants, 'v_16x9']);
  });

  it('leaves wide videos, videos with a camera, later videos and changed framings as they were', () => {
    const empty = createProject('p');
    expect(addRecording(empty, video('a', 1920, 1080)).variants).toEqual(empty.variants);
    const camera = { kind: 'camera' as const, file: 'media/a/c.mp4', mime: 'video/mp4', width: 640, height: 480, startOffset: 0, duration: sec(5) };
    expect(addRecording(empty, video('a', 1080, 1920, { camera })).variants).toEqual(empty.variants);
    const wide = addRecording(empty, video('a', 1920, 1080));
    const both = addRecording(wide, video('b', 1080, 1920));
    expect([both.variants, both.activeVariantId]).toEqual([empty.variants, 'v_16x9']);
    const own = { ...empty, variants: empty.variants.map((v) => (v.id === 'v_9x16' ? { ...v, frameOverride: { padding: 0.2 } } : v)) };
    expect(addRecording(own, video('a', 1080, 1920)).variants.find((v) => v.id === 'v_9x16')!.frameOverride).toEqual({ padding: 0.2 });
  });
});
