export type WindowRole = 'main' | 'hud' | 'capture';

const LIMITED: Record<Exclude<WindowRole, 'main'>, ReadonlySet<string>> = {
  hud: new Set(['capture:state', 'capture:pause', 'capture:resume', 'capture:mark', 'capture:stop', 'capture:cancel', 'settings:get']),
  capture: new Set(['settings:get']),
};

export function roleOf<S>(sender: S | undefined, windows: { main?: S | null; hud?: S | null; isCapture: (sender: S) => boolean }): WindowRole | null {
  if (sender === undefined || sender === null) return null;
  if (sender === windows.main) return 'main';
  if (sender === windows.hud) return 'hud';
  return windows.isCapture(sender) ? 'capture' : null;
}

export function authorize(channel: string, role: WindowRole | null): void {
  if (role === 'main' || (role !== null && LIMITED[role].has(channel))) return;
  throw new Error('Not allowed');
}
