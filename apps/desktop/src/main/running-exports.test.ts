import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExportWriter } from './export-writer';
import type { MfExports } from './mf-export';

const held = new Set<number>();
let blockers = 0;
vi.mock('electron', () => ({
  powerSaveBlocker: {
    start: () => {
      held.add(++blockers);
      return blockers;
    },
    isStarted: (id: number) => held.has(id),
    stop: (id: number) => held.delete(id),
  },
}));
vi.mock('./settings', () => ({ tm: (s: string) => s }));

const { RunningExports } = await import('./running-exports');

class FakeWindow extends EventEmitter {
  destroyed = false;
  throttled = true;
  isDestroyed = () => this.destroyed;
  setBackgroundThrottling = (on: boolean) => {
    this.throttled = on;
  };
  get contents() {
    return this as unknown as WebContents;
  }
}

/** Stands in for ExportWriter and MfExports: remembers how each export ended. */
function fakeWriter(prefix: string) {
  const ended: [string, 'kept' | 'cancelled'][] = [];
  const open = new Set<string>();
  let n = 0;
  return {
    ended,
    get pending() {
      return open.size;
    },
    begin: async (path: string) => {
      const exportId = `${prefix}${++n}`;
      open.add(exportId);
      return { exportId, path };
    },
    end: async (id: string, cancel: boolean) => {
      open.delete(id);
      ended.push([id, cancel ? 'cancelled' : 'kept']);
      return cancel ? null : { path: '/x.mp4', bytes: 1 };
    },
    cancelAll: async () => open.clear(),
  };
}

const target = { path: '/x.mp4', overwrite: false };
const options = { width: 1920, height: 1080, fps: 30, bitrate: 1, audio: false };
let file: ReturnType<typeof fakeWriter>;
let mf: ReturnType<typeof fakeWriter>;
let running: InstanceType<typeof RunningExports>;
beforeEach(() => {
  held.clear();
  file = fakeWriter('ex_');
  mf = fakeWriter('mf_');
  running = new RunningExports(file as unknown as ExportWriter, mf as unknown as MfExports, true);
});

describe('running exports', () => {
  it('keeps the window at full speed and the computer awake until its last export ends', async () => {
    const win = new FakeWindow();
    const a = await running.begin(target, win.contents);
    const b = await running.beginMf(target, options, win.contents);
    expect([running.count, win.throttled, held.size]).toEqual([2, false, 1]);
    expect(await running.end(a.exportId, false)).toEqual({ path: '/x.mp4', bytes: 1 });
    expect([running.count, win.throttled, held.size]).toEqual([1, false, 1]);
    await running.end(b.exportId, false);
    expect([running.count, win.throttled, held.size]).toEqual([0, true, 0]);
    expect([file.ended, mf.ended]).toEqual([[['ex_1', 'kept']], [['mf_1', 'kept']]]);
  });

  it.each(['destroyed', 'render-process-gone'])('cancels only the exports of a window that is lost (%s)', async (event) => {
    const lost = new FakeWindow();
    const other = new FakeWindow();
    await running.begin(target, lost.contents);
    await running.beginMf(target, options, lost.contents);
    await running.begin(target, other.contents);
    lost.emit(event);
    await vi.waitFor(() => expect(running.count).toBe(1));
    expect([file.ended, mf.ended]).toEqual([[['ex_1', 'cancelled']], [['mf_1', 'cancelled']]]);
    expect([other.throttled, held.size]).toEqual([false, 1]);
  });

  it('refuses an export whose window closed while the file was being opened, and leaves no file', async () => {
    const win = new FakeWindow();
    win.destroyed = true;
    await expect(running.begin(target, win.contents)).rejects.toThrow('No se encontró la exportación');
    expect([file.ended, running.count, held.size]).toEqual([[['ex_1', 'cancelled']], 0, 0]);
  });

  it('lets the computer sleep again when closing the file fails', async () => {
    const win = new FakeWindow();
    const { exportId } = await running.begin(target, win.contents);
    file.end = async () => {
      throw new Error('disk full');
    };
    await expect(running.end(exportId, false)).rejects.toThrow('disk full');
    expect([win.throttled, held.size]).toEqual([true, 0]);
  });
});
