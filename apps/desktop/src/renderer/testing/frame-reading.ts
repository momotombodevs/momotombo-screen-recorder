import { ExportMedia, type SourceFrame } from '../export/frame-source';
import { COUNTER } from '../smoke-fixtures';

/** Largest channel difference (0–255) still taken as the same picture: decoders may round differently. */
const TOLERANCE = 3;

interface Reading {
  /** Why the file went on with the player; null when it was decoded front to back to the end. */
  why: string | null;
  compared: number;
  /** Pictures the player got wrong by its own clock; they are not compared. */
  playerSlips: number;
  /** The first few problems. */
  problems: string[];
  /** Largest colour difference with the player's copy of the same picture. */
  worst: number;
}

/**
 * The times an export and an awkward timeline ask for: every output frame, just around the moments
 * pictures change, repeats, cuts and jumps back. Never two within 0.5 ms: the player stays put then.
 */
function timesFor(duration: number): number[] {
  const out: number[] = [];
  for (let n = 0; n < Math.min(duration, 2.2) * 60; n++) out.push(n / 60);
  for (const us of [-1, 0, 1]) for (let n = 0; n < 16; n++) out.push(Math.max(0, n / 30 + us / 1e6));
  const cut = Math.max(0, duration - 1);
  out.push(cut, cut, cut + 0.1, 0.2, 0.25, duration * 0.6, duration * 0.4, duration * 0.4 + 1 / 30, duration - 0.02, duration, duration + 1);
  return out;
}

/** Reads pictures the way the compositor gets them: uploaded to a WebGL texture. */
class PictureReader {
  private readonly gl: WebGL2RenderingContext;

  constructor() {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    if (!gl) throw new Error('no WebGL2');
    this.gl = gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  }

  read(f: SourceFrame): Uint8Array {
    const { gl } = this;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f.image);
    const out = new Uint8Array(f.width * f.height * 4);
    gl.readPixels(0, 0, f.width, f.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/**
 * Largest channel difference over every third pixel. The last columns are left out: Chromium's player
 * tints them green in videos recorded with an alpha plane.
 */
function difference(a: Uint8Array, b: Uint8Array, width: number): number {
  if (a.length !== b.length) return 255;
  let worst = 0;
  for (let i = 0; i < a.length; i += 12) {
    if ((i / 4) % width >= width - 2) continue;
    const d = Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!));
    if (d > worst) worst = d;
  }
  return worst;
}

/** The number a picture of a numbered video carries (smoke-fixtures.ts: COUNTER). */
function numberIn(pixels: Uint8Array, width: number, height: number): number {
  const y = Math.floor((height * COUNTER.rows) / 2);
  let n = 0;
  for (let i = 0; i < COUNTER.blocks; i++) {
    const x = Math.floor(((i + 0.5) * width) / COUNTER.blocks);
    if (pixels[(y * width + x) * 4 + 1]! > 128) n += 2 ** i;
  }
  return n;
}

/**
 * Reads a numbered `file` the way an export does. Each picture must be the last one at or before the
 * time asked for (known exactly with an even `fps`), in the player's colours.
 */
export async function checkReading(mediaBase: string, file: string, duration: number, o: { fps: number | null; opaque?: boolean }): Promise<Reading> {
  const reader = new ExportMedia(mediaBase, { inOrder: true });
  const player = new ExportMedia(mediaBase);
  const pixels = new PictureReader();
  const result: Reading = { why: null, compared: 0, playerSlips: 0, problems: [], worst: 0 };
  const problem = (t: number, what: string) => {
    if (result.problems.length < 6) result.problems.push(`${t.toFixed(6)} s: ${what}`);
  };
  try {
    for (const t of timesFor(duration)) {
      // A recording may end a little early, and the player has its own idea of where.
      if (!o.fps && t > duration * 0.75) continue;
      const mine = await reader.frameAt(file, t, o.opaque);
      const own = pixels.read(mine);
      result.why = reader.whyPlayer(file);
      const theirs = pixels.read(await player.frameAt(file, t).catch(() => mine));
      result.compared++;
      if (!result.why) {
        const n = numberIn(own, mine.width, mine.height);
        const shown = mine.image instanceof VideoFrame ? mine.image.timestamp : Number.NaN;
        const wanted = Math.trunc(Math.max(0, t) * 1e6);
        if (shown > wanted) problem(t, `picture ${n} is from later (${shown})`);
        if (o.fps) {
          // Containers round the pictures' times, WebM to whole milliseconds.
          const when = (k: number) => (file.endsWith('.webm') ? Math.round((k * 1e3) / o.fps!) * 1e3 : Math.round((k * 1e6) / o.fps!));
          if (shown !== when(n)) problem(t, `picture ${n} is marked ${shown}`);
          else if (when(n + 1) <= wanted && t < duration - 0.1 && !file.includes('vfr')) problem(t, `picture ${n} is not the last one for this time`);
        }
        if (numberIn(theirs, mine.width, mine.height) !== n) {
          result.playerSlips++;
          continue;
        }
      }
      const d = difference(own, theirs, mine.width);
      result.worst = Math.max(result.worst, d);
      if (d > TOLERANCE) problem(t, `differs by ${d} from the player`);
      // The player answers everything from here on: nothing more to compare.
      if (result.why) break;
    }
    return result;
  } finally {
    reader.dispose();
    player.dispose();
    pixels.dispose();
  }
}
