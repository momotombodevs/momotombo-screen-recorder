import { describe, expect, it } from 'vitest';
import { allows, authorize, roleOf } from './ipc-guard';

describe('roleOf', () => {
  const main = { id: 1 };
  const hud = { id: 2 };
  const capture = { id: 3 };
  const noCapture = () => false;

  it('names the window that sent the request', () => {
    expect(roleOf(main, { main, hud, isCapture: noCapture })).toBe('main');
    expect(roleOf(hud, { main, hud, isCapture: noCapture })).toBe('hud');
    expect(roleOf(capture, { main, hud, isCapture: (s) => s === capture })).toBe('capture');
  });

  it('knows no sender while its window is closed, and no unknown sender', () => {
    expect(roleOf(main, { main: undefined, hud: undefined, isCapture: noCapture })).toBeNull();
    expect(roleOf({ id: 9 }, { main, hud, isCapture: noCapture })).toBeNull();
    expect(roleOf(undefined, { main: undefined, hud: undefined, isCapture: noCapture })).toBeNull();
  });
});

describe('allows', () => {
  it('sends the recording controls only the recording state and settings', () => {
    expect(allows('capture:state', 'hud')).toBe(true);
    expect(allows('settings:changed', 'hud')).toBe(true);
    expect(allows('projects:changed', 'hud')).toBe(false);
    expect(allows('export:cliRequest', 'hud')).toBe(false);
  });

  it('sends the capture window only settings, the main window everything, an unknown window nothing', () => {
    expect(allows('settings:changed', 'capture')).toBe(true);
    expect(allows('capture:state', 'capture')).toBe(false);
    expect(allows('projects:changed', 'main')).toBe(true);
    expect(allows('settings:changed', null)).toBe(false);
  });
});

describe('authorize', () => {
  it('lets the main window call every channel', () => {
    for (const channel of ['projects:trash', 'export:begin', 'capture:start', 'projects:readPeaks', 'settings:set', 'smoke:report']) {
      expect(() => authorize(channel, 'main')).not.toThrow();
    }
  });

  it('lets the recording controls drive the recording and read settings, nothing else', () => {
    for (const channel of ['capture:state', 'capture:pause', 'capture:resume', 'capture:mark', 'capture:stop', 'capture:cancel', 'settings:get']) {
      expect(() => authorize(channel, 'hud')).not.toThrow();
    }
    for (const channel of [
      'projects:trash',
      'projects:save',
      'export:begin',
      'capture:start',
      'settings:set',
      'shell:showItem',
      'app:relaunch',
      'smoke:writeFile',
    ]) {
      expect(() => authorize(channel, 'hud')).toThrow('Not allowed');
    }
  });

  it('lets the hidden capture window read settings only', () => {
    expect(() => authorize('settings:get', 'capture')).not.toThrow();
    for (const channel of ['projects:trash', 'capture:stop', 'export:write', 'projects:readText']) {
      expect(() => authorize(channel, 'capture')).toThrow('Not allowed');
    }
  });

  it('refuses every channel to a sender that is no known window', () => {
    for (const channel of ['settings:get', 'capture:state', 'projects:list']) {
      expect(() => authorize(channel, null)).toThrow('Not allowed');
    }
  });
});
