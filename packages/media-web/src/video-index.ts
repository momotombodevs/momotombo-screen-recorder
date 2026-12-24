import { indexMp4 } from './read-mp4';
import { indexWebm } from './read-webm';

/** Reads the bytes from `start` up to (not including) `end`; shorter only at the end of the file. */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array>;

export interface VideoSample {
  offset: number;
  size: number;
  /** When the picture is shown, in microseconds of the file's own timeline. */
  time: number;
  key: boolean;
}

/** Colour description in WebCodecs' names, from the container. */
export interface ContainerColor {
  primaries?: string;
  transfer?: string;
  matrix?: string;
  fullRange?: boolean;
}

/** The video track of a file, ready for a WebCodecs decoder. */
export interface VideoIndex {
  codec: string;
  description?: Uint8Array;
  width: number;
  height: number;
  color?: ContainerColor;
  /** The file also keeps transparency, which is not part of these samples. */
  alpha?: boolean;
  /** In decoding order. Grows while `extend` reads on (WebM); complete from the start for MP4. */
  samples: VideoSample[];
  /** Reads on until the samples reach past `time` (microseconds) or the file ends. */
  extend(time: number): Promise<void>;
}

/** The file has something this reader does not handle; the caller must play it another way. */
export class UnsupportedMedia extends Error {
  override name = 'UnsupportedMedia';
}

/**
 * Finds the video track of an MP4/QuickTime or WebM file. Throws UnsupportedMedia for anything
 * whose pictures would not come out exactly as a player shows them (rotation, several edits…).
 */
export async function indexVideo(read: ReadRange, fileSize: number): Promise<VideoIndex> {
  const reader = new ByteReader(read, fileSize);
  const head = await reader.bytes(0, Math.min(12, fileSize));
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return indexWebm(reader);
  if (head.length >= 8 && ['ftyp', 'moov', 'wide', 'mdat', 'free', 'skip'].includes(fourcc(head, 4))) return indexMp4(reader);
  throw new UnsupportedMedia('unknown container');
}

export const fourcc = (b: Uint8Array, at: number): string => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

/** Random access over ReadRange through one window, so neighbouring small reads cost one request. */
export class ByteReader {
  private window: Uint8Array = new Uint8Array(0);
  private at = 0;

  constructor(
    private readonly read: ReadRange,
    readonly size: number,
    private readonly ahead = 256 * 1024,
  ) {}

  async bytes(start: number, length: number): Promise<Uint8Array> {
    if (start < 0 || length < 0 || start + length > this.size) throw new UnsupportedMedia('the file ends early');
    if (start < this.at || start + length > this.at + this.window.length) {
      const end = Math.min(this.size, start + Math.max(length, this.ahead));
      this.window = await this.read(start, end);
      this.at = start;
      if (this.window.length < length) throw new UnsupportedMedia('the file ends early');
    }
    return this.window.subarray(start - this.at, start - this.at + length);
  }
}

const PRIMARIES: Record<number, string> = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
const TRANSFER: Record<number, string> = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1' };
const MATRIX: Record<number, string> = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };

/** ISO/IEC 23091-2 code points to WebCodecs' names; 2 means "unspecified". HDR and rare values are refused. */
export function containerColor(primaries: number, transfer: number, matrix: number, fullRange?: boolean): ContainerColor | undefined {
  const name = (table: Record<number, string>, v: number) => {
    if (v === 2) return undefined;
    const n = table[v];
    if (!n) throw new UnsupportedMedia(`colour value ${v}`);
    return n;
  };
  const color = { primaries: name(PRIMARIES, primaries), transfer: name(TRANSFER, transfer), matrix: name(MATRIX, matrix), fullRange };
  return color.primaries || color.transfer || color.matrix || fullRange ? color : undefined;
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
const dec2 = (n: number) => String(n).padStart(2, '0');

export function avcCodec(avcC: Uint8Array): string {
  if (avcC.length < 7 || avcC[0] !== 1) throw new UnsupportedMedia('avcC');
  return `avc1.${hex2(avcC[1]!)}${hex2(avcC[2]!)}${hex2(avcC[3]!)}`;
}

export function hevcCodec(hvcC: Uint8Array): string {
  if (hvcC.length < 23) throw new UnsupportedMedia('hvcC');
  const space = hvcC[1]! >> 6;
  const profile = hvcC[1]! & 31;
  // Main only: Main 10 is mostly HDR, which a player tone-maps.
  if (space !== 0 || profile !== 1) throw new UnsupportedMedia(`HEVC profile ${profile}`);
  const tier = hvcC[1]! & 32 ? 'H' : 'L';
  let compat = 0;
  for (let i = 0; i < 32; i++) if (hvcC[2 + (i >> 3)]! & (128 >> (i & 7))) compat += 2 ** i;
  let constraints = [...hvcC.subarray(6, 12)].map((b) => `.${b.toString(16).toUpperCase()}`);
  while (constraints.length && constraints.at(-1) === '.0') constraints = constraints.slice(0, -1);
  return `hvc1.${profile}.${compat.toString(16).toUpperCase()}.${tier}${hvcC[12]}${constraints.join('')}`;
}

export function av1Codec(av1C: Uint8Array): string {
  if (av1C.length < 4 || av1C[0] !== 0x81) throw new UnsupportedMedia('av1C');
  const profile = av1C[1]! >> 5;
  const highDepth = av1C[2]! & 0x40;
  if (profile !== 0 || highDepth) throw new UnsupportedMedia('AV1 above 8 bits');
  return `av01.0.${dec2(av1C[1]! & 31)}${av1C[2]! & 0x80 ? 'H' : 'M'}.08`;
}

/** VP9 profile 0 (8-bit 4:2:0) at a level that covers every size; decoders only look at the profile. */
export const VP9_PROFILE_0 = 'vp09.00.62.08';

/**
 * The colours of a VP9 track: what its key frame says, else what players assume (BT.709 at any size). Only profile 0 is
 * read. Refuses a file whose container says something else than its pictures.
 */
export function vp9Color(keyFrame: Uint8Array, container: ContainerColor | undefined): ContainerColor {
  // frame_marker(2) profile(2) show_existing_frame, frame_type, show_frame, error_resilient_mode; sync code.
  const [b0 = 0, s0, s1, s2, b4 = 0] = keyFrame;
  if (b0 >> 6 !== 2 || (b0 & 0x3c) !== 0 || s0 !== 0x49 || s1 !== 0x83 || s2 !== 0x42) throw new UnsupportedMedia('VP9 profile');
  const space = b4 >> 5;
  const fullRange = (b4 & 0x10) !== 0;
  const name = space === 0 ? undefined : space === 1 || space === 3 ? 'smpte170m' : space === 2 ? 'bt709' : null;
  if (name === null) throw new UnsupportedMedia(`VP9 colour ${space}`);
  if (container?.matrix) {
    if (name && container.matrix !== name) throw new UnsupportedMedia('colours do not agree');
    return container;
  }
  return sameColor(name ?? 'bt709', fullRange);
}

export function sameColor(name: 'bt709' | 'smpte170m', fullRange = false): ContainerColor {
  return { primaries: name, transfer: name, matrix: name, fullRange };
}
