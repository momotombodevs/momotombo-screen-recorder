export type WindowRole = 'main' | 'hud' | 'capture';

const LIMITED: Record<Exclude<WindowRole, 'main'>, ReadonlySet<string>> = {
  hud: new Set(['capture:state', 'capture:pause', 'capture:resume', 'capture:mark', 'capture:stop', 'capture:cancel', 'settings:get', 'settings:changed']),
  capture: new Set(['settings:get', 'settings:changed']),
};

export function roleOf<S>(sender: S | undefined, windows: { main?: S | null; hud?: S | null; isCapture: (sender: S) => boolean }): WindowRole | null {
  if (sender === undefined || sender === null) return null;
  if (sender === windows.main) return 'main';
  if (sender === windows.hud) return 'hud';
  return windows.isCapture(sender) ? 'capture' : null;
}

export function allows(channel: string, role: WindowRole | null): boolean {
  return role === 'main' || (role !== null && LIMITED[role].has(channel));
}

export function authorize(channel: string, role: WindowRole | null): void {
  if (!allows(channel, role)) throw new Error('Not allowed');
}
