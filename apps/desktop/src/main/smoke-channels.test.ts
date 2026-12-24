import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectStore } from './projects';

const handlers = new Map<string, (e: IpcMainInvokeEvent, payload?: unknown) => unknown>();
const exit = vi.fn();
vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => tmpdir(), exit },
  ipcMain: { handle: (channel: string, fn: (e: IpcMainInvokeEvent, payload?: unknown) => unknown) => handlers.set(channel, fn) },
}));

const { registerSmokeChannels } = await import('./smoke-channels');

const root = mkdtempSync(join(tmpdir(), 'momotombo-smoke-test-'));
const authorize = vi.fn();
const event = {} as IpcMainInvokeEvent;
let smoke: ReturnType<typeof registerSmokeChannels>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  handlers.clear();
  exit.mockClear();
  authorize.mockReset();
  smoke = registerSmokeChannels({ suite: 'smoke', store: { root } as ProjectStore, window: () => null, authorize, pickToken: vi.fn(), reportFile: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('test-run channels', () => {
  it('registers exactly the smoke:* channels the preload script lets through', () => {
    const preload = readFileSync(join(__dirname, '..', 'preload', 'preload.ts'), 'utf8');
    const allowed = [...preload.matchAll(/'(smoke:[A-Za-z]+)'/g)].map((m) => m[1]);
    expect([...handlers.keys()].sort()).toEqual(allowed.sort());
  });

  it('checks the sender before doing anything', async () => {
    authorize.mockImplementation(() => {
      throw new Error('Not allowed');
    });
    expect(() => handlers.get('smoke:report')!(event, { ok: true })).toThrow('Not allowed');
    vi.advanceTimersByTime(1000);
    expect(exit).not.toHaveBeenCalled();
  });

  it('reads only inside the run’s own folders, including the one that stands in for the save dialog', async () => {
    const list = (path: string) => handlers.get('smoke:listDir')!(event, { path }) as Promise<string[]>;
    await expect(list(tmpdir())).rejects.toThrow('test path outside the test folders');
    expect(await list(await smoke.chosenFolder())).toEqual([]);
    expect(await smoke.chosenFolder()).toBe(await smoke.chosenFolder());
  });

  it('ends the app with the report’s verdict, or as failed after the time limit', async () => {
    await handlers.get('smoke:report')!(event, { ok: false });
    vi.advanceTimersByTime(100);
    expect(exit).toHaveBeenLastCalledWith(1);
    vi.advanceTimersByTime(240_000);
    expect(exit).toHaveBeenLastCalledWith(2);
  });
});
