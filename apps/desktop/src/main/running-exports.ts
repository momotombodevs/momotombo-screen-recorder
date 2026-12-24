import { powerSaveBlocker, type WebContents } from 'electron';
import type { ExportWriter } from './export-writer';
import type { MfEncodeOptions, MfExports } from './mf-export';
import { tm } from './settings';

interface Target {
  path: string;
  overwrite: boolean;
}

/**
 * The exports in progress, whichever way each file is written (ExportWriter, or Windows' Media
 * Foundation). While one runs, its window keeps decoding and drawing at full speed even in the
 * background (another app or Space in front); otherwise Chromium slows its video seeks and timers
 * there and the export all but stops. The computer must not sleep in the middle of one either: a
 * single power save blocker is held while any export runs. An export whose window closes or whose
 * renderer dies is cancelled at once and its partial file deleted.
 */
export class RunningExports {
  private readonly owners = new Map<string, WebContents>();
  private readonly watched = new WeakSet<WebContents>();
  private sleepBlocker: number | null = null;

  /** `throttleIdle`: false keeps an idle window at full speed too (the test suites' window, windows.ts). */
  constructor(
    private readonly writer: ExportWriter,
    private readonly mf: MfExports,
    private readonly throttleIdle: boolean,
  ) {}

  /** Files being written, including those being closed right now. */
  get count(): number {
    return this.writer.pending + this.mf.pending;
  }

  async begin(target: Target, window: WebContents): Promise<{ exportId: string; path: string }> {
    const r = await this.writer.begin(target.path, { overwrite: target.overwrite });
    await this.watch(r.exportId, window);
    return r;
  }

  async beginMf(target: Target, options: MfEncodeOptions, window: WebContents): Promise<{ exportId: string; path: string }> {
    const r = await this.mf.begin(target.path, { overwrite: target.overwrite }, options);
    await this.watch(r.exportId, window);
    return r;
  }

  async end(exportId: string, cancel: boolean): Promise<{ path: string; bytes: number } | null> {
    try {
      return await this.close(exportId, cancel);
    } finally {
      this.release(exportId);
    }
  }

  async cancel(exportId: string): Promise<void> {
    this.release(exportId);
    await this.close(exportId, true);
  }

  async cancelAll(): Promise<void> {
    await Promise.allSettled([this.writer.cancelAll(), this.mf.cancelAll()]);
  }

  /** Lets an idle window be slowed down in the background again; no effect while it exports. */
  restoreThrottling(window: WebContents | undefined): void {
    if (window && !window.isDestroyed() && ![...this.owners.values()].includes(window)) window.setBackgroundThrottling(this.throttleIdle);
  }

  private close(exportId: string, cancel: boolean) {
    return exportId.startsWith('mf_') ? this.mf.end(exportId, cancel) : this.writer.end(exportId, cancel);
  }

  private async watch(exportId: string, window: WebContents): Promise<void> {
    if (window.isDestroyed()) {
      await this.close(exportId, true);
      throw new Error(tm('No se encontró la exportación'));
    }
    this.owners.set(exportId, window);
    if (!this.watched.has(window)) {
      this.watched.add(window);
      const lost = () => this.cancelExportsOf(window);
      window.once('destroyed', lost);
      window.on('render-process-gone', lost);
    }
    window.setBackgroundThrottling(false);
    this.sleepBlocker ??= powerSaveBlocker.start('prevent-app-suspension');
  }

  private release(exportId: string): void {
    const window = this.owners.get(exportId);
    this.owners.delete(exportId);
    this.restoreThrottling(window);
    if (this.owners.size === 0 && this.sleepBlocker !== null) {
      if (powerSaveBlocker.isStarted(this.sleepBlocker)) powerSaveBlocker.stop(this.sleepBlocker);
      this.sleepBlocker = null;
    }
  }

  private cancelExportsOf(window: WebContents): void {
    for (const [id, owner] of [...this.owners]) if (owner === window) void this.cancel(id).catch(() => undefined);
  }
}
