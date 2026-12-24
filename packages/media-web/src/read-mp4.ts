import {
  av1Codec,
  avcCodec,
  containerColor,
  fourcc,
  hevcCodec,
  UnsupportedMedia,
  vp9Color,
  VP9_PROFILE_0,
  type ByteReader,
  type ContainerColor,
  type VideoIndex,
  type VideoSample,
} from './video-index';

const MAX_MOOV = 128 * 1024 * 1024;

/** A box inside a buffer already in memory. */
interface Box {
  type: string;
  body: DataView;
}

const u8 = (v: DataView) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
const sub = (v: DataView, from: number, to = v.byteLength) => new DataView(v.buffer, v.byteOffset + from, to - from);
const u64 = (v: DataView, at: number) => v.getUint32(at) * 2 ** 32 + v.getUint32(at + 4);
const i64 = (v: DataView, at: number) => v.getInt32(at) * 2 ** 32 + v.getUint32(at + 4);

function children(v: DataView, from = 0): Box[] {
  const out: Box[] = [];
  let p = from;
  while (p + 8 <= v.byteLength) {
    let size = v.getUint32(p);
    let header = 8;
    if (size === 1 && p + 16 <= v.byteLength) {
      size = u64(v, p + 8);
      header = 16;
    } else if (size === 0) size = v.byteLength - p;
    if (size < header || p + size > v.byteLength) break;
    out.push({ type: fourcc(u8(v), p + 4), body: sub(v, p + header, p + size) });
    p += size;
  }
  return out;
}

const child = (v: DataView, type: string, from = 0) => children(v, from).find((b) => b.type === type)?.body;

function need(v: DataView | undefined, what: string): DataView {
  if (!v) throw new UnsupportedMedia(`no ${what}`);
  return v;
}

/** Decoding-order samples with times still in the track's own units. */
interface RawSample {
  offset: number;
  size: number;
  cts: number;
  /** Shown before its decoding time. */
  early: boolean;
  key: boolean;
}

export async function indexMp4(reader: ByteReader): Promise<VideoIndex> {
  let moov: DataView | null = null;
  const moofs: { at: number; body: DataView }[] = [];
  let p = 0;
  while (p + 8 <= reader.size) {
    const head = await reader.bytes(p, Math.min(16, reader.size - p));
    const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let size = v.getUint32(0);
    let header = 8;
    if (size === 1 && head.length >= 16) {
      size = u64(v, 8);
      header = 16;
    } else if (size === 0) size = reader.size - p;
    if (size < header) throw new UnsupportedMedia('box size');
    const type = fourcc(head, 4);
    if (type === 'moov' || type === 'moof') {
      if (size > MAX_MOOV) throw new UnsupportedMedia('index too large');
      // Copied: the reader reuses its window.
      const body = (await reader.bytes(p + header, size - header)).slice();
      const view = new DataView(body.buffer);
      if (type === 'moov') moov = view;
      else moofs.push({ at: p, body: view });
    }
    p += size;
  }
  const mv = need(moov ?? undefined, 'moov');
  const traks = children(mv).filter((b) => b.type === 'trak' && handler(b.body) === 'vide');
  if (traks.length !== 1) throw new UnsupportedMedia(`${traks.length} video tracks`);
  const trak = traks[0]!.body;
  const mdia = need(child(trak, 'mdia'), 'mdia');
  const mdhd = need(child(mdia, 'mdhd'), 'mdhd');
  const timescale = mdhd.getUint32(mdhd.getUint8(0) === 1 ? 20 : 12);
  const stbl = need(child(need(child(mdia, 'minf'), 'minf'), 'stbl'), 'stbl');
  const entry = sampleEntry(need(child(stbl, 'stsd'), 'stsd'));
  const trackId = checkHeader(need(child(trak, 'tkhd'), 'tkhd'));

  const raw = tableSamples(stbl);
  const mvex = child(mv, 'mvex');
  if (mvex) {
    const trex = children(mvex).find((b) => b.type === 'trex' && b.body.getUint32(4) === trackId)?.body;
    let dts = tableDuration(stbl);
    for (const m of moofs) dts = fragmentSamples(m.at, m.body, trackId, trex, dts, raw);
  }
  if (raw.length === 0 || !timescale) throw new UnsupportedMedia('no samples');

  // Players shift the whole track when a picture is shown before it is decoded (negative offsets).
  if (raw.some((s) => s.early)) throw new UnsupportedMedia('negative composition offsets');

  const mvhd = need(child(mv, 'mvhd'), 'mvhd');
  const movieScale = mvhd.getUint32(mvhd.getUint8(0) === 1 ? 20 : 12);
  const edit = editShift(child(trak, 'edts'), movieScale, timescale);
  const samples: VideoSample[] = raw.map((s) => ({
    offset: s.offset,
    size: s.size,
    time: Math.round(((s.cts - edit.skip) * 1e6) / timescale + edit.delay * 1e6),
    key: s.key,
  }));
  if (!samples[0]!.key) throw new UnsupportedMedia('starts without a key frame');
  if (entry.codec === VP9_PROFILE_0) entry.color = vp9Color(await reader.bytes(samples[0]!.offset, Math.min(16, samples[0]!.size)), entry.color);
  return { ...entry, samples, extend: async () => undefined };
}

function handler(trak: DataView): string {
  const hdlr = child(child(trak, 'mdia') ?? sub(trak, 0, 0), 'hdlr');
  return hdlr && hdlr.byteLength >= 12 ? fourcc(u8(hdlr), 8) : '';
}

/** The track's id; refuses a rotated, mirrored or scaled picture, which the player turns itself. */
function checkHeader(tkhd: DataView): number {
  const v1 = tkhd.getUint8(0) === 1;
  const m = v1 ? 52 : 40;
  const matrix = [0, 1, 3, 4].map((i) => tkhd.getInt32(m + i * 4));
  if (matrix[0] !== 0x10000 || matrix[1] !== 0 || matrix[2] !== 0 || matrix[3] !== 0x10000) throw new UnsupportedMedia('rotation');
  return tkhd.getUint32(v1 ? 20 : 12);
}

function sampleEntry(stsd: DataView): Pick<VideoIndex, 'codec' | 'description' | 'width' | 'height' | 'color'> {
  const entries = children(stsd, 8);
  if (entries.length !== 1) throw new UnsupportedMedia(`${entries.length} sample formats`);
  const { type, body } = entries[0]!;
  const width = body.getUint16(24);
  const height = body.getUint16(26);
  const boxes = children(body, 78);
  const get = (t: string) => boxes.find((b) => b.type === t)?.body;
  const pasp = get('pasp');
  if (pasp && pasp.getUint32(0) !== pasp.getUint32(4)) throw new UnsupportedMedia('non-square pixels');
  if (get('clap')) throw new UnsupportedMedia('clean aperture');
  const color = colr(get('colr'));
  const config = (t: string) => u8(need(get(t), t)).slice();
  switch (type) {
    case 'avc1': {
      const description = config('avcC');
      return { codec: avcCodec(description), description, width, height, color };
    }
    case 'hvc1': {
      const description = config('hvcC');
      return { codec: hevcCodec(description), description, width, height, color };
    }
    case 'av01':
      return { codec: av1Codec(config('av1C')), width, height, color };
    case 'vp09':
      return { codec: VP9_PROFILE_0, width, height, color: color ?? vpColor(get('vpcC')) };
    default:
      throw new UnsupportedMedia(`codec ${type}`);
  }
}

function colr(box: DataView | undefined): ContainerColor | undefined {
  if (!box) return undefined;
  const kind = fourcc(u8(box), 0);
  if (kind !== 'nclx' && kind !== 'nclc') throw new UnsupportedMedia('colour profile');
  return containerColor(box.getUint16(4), box.getUint16(6), box.getUint16(8), kind === 'nclx' ? (box.getUint8(10) & 128) !== 0 : undefined);
}

function vpColor(vpcC: DataView | undefined): ContainerColor | undefined {
  if (!vpcC || vpcC.byteLength < 10) return undefined;
  return containerColor(vpcC.getUint8(7), vpcC.getUint8(8), vpcC.getUint8(9), (vpcC.getUint8(6) & 1) !== 0);
}

/** One optional leading pause and one edit at normal speed; anything else is left to the player. */
function editShift(edts: DataView | undefined, movieScale: number, timescale: number): { skip: number; delay: number } {
  const elst = edts && child(edts, 'elst');
  if (!elst) return { skip: 0, delay: 0 };
  const v1 = elst.getUint8(0) === 1;
  const step = v1 ? 20 : 12;
  const edits = Array.from({ length: elst.getUint32(4) }, (_, i) => {
    const at = 8 + i * step;
    return {
      duration: v1 ? u64(elst, at) : elst.getUint32(at),
      media: v1 ? i64(elst, at + 8) : elst.getInt32(at + 4),
      rate: elst.getInt32(at + step - 4),
    };
  });
  let delay = 0;
  if (edits.length > 1 && edits[0]!.media === -1) delay = edits.shift()!.duration / movieScale;
  if (edits.length === 0) return { skip: 0, delay };
  if (edits.length > 1 || edits[0]!.rate !== 0x10000 || edits[0]!.media < 0) throw new UnsupportedMedia('edit list');
  // A start inside the video (more than the reordering delay of a few frames) hides pictures.
  if (edits[0]!.media / timescale > 0.5) throw new UnsupportedMedia('edit list');
  return { skip: edits[0]!.media, delay };
}

function tableDuration(stbl: DataView): number {
  const stts = need(child(stbl, 'stts'), 'stts');
  let total = 0;
  for (let i = 0; i < stts.getUint32(4); i++) total += stts.getUint32(8 + i * 8) * stts.getUint32(12 + i * 8);
  return total;
}

function tableSamples(stbl: DataView): RawSample[] {
  const stsz = child(stbl, 'stsz');
  if (!stsz) throw new UnsupportedMedia('no stsz');
  const same = stsz.getUint32(4);
  const count = stsz.getUint32(8);
  if (count === 0) return [];
  if (same === 0 && 12 + count * 4 > stsz.byteLength) throw new UnsupportedMedia('stsz');

  const dts = new Float64Array(count);
  const stts = need(child(stbl, 'stts'), 'stts');
  for (let i = 0, n = 0, t = 0; i < stts.getUint32(4); i++) {
    const delta = stts.getUint32(12 + i * 8);
    for (let k = stts.getUint32(8 + i * 8); k > 0 && n < count; k--, n++, t += delta) dts[n] = t;
  }
  const cts = dts.slice();
  const ctts = child(stbl, 'ctts');
  if (ctts)
    for (let i = 0, n = 0; i < ctts.getUint32(4); i++) {
      // Version 0 is unsigned, but writers store negative offsets there too, as players expect.
      const offset = ctts.getInt32(12 + i * 8);
      for (let k = ctts.getUint32(8 + i * 8); k > 0 && n < count; k--, n++) cts[n]! += offset;
    }
  const stss = child(stbl, 'stss');
  const keys = stss ? new Set(Array.from({ length: stss.getUint32(4) }, (_, i) => stss.getUint32(8 + i * 4) - 1)) : null;

  const stco = child(stbl, 'stco');
  const co64 = child(stbl, 'co64');
  const chunks = (stco ?? need(co64, 'stco')).getUint32(4);
  const chunkAt = (i: number) => (stco ? stco.getUint32(8 + i * 4) : u64(co64!, 8 + i * 8));
  const stsc = need(child(stbl, 'stsc'), 'stsc');
  const runs = stsc.getUint32(4);
  const out: RawSample[] = [];
  let run = 0;
  for (let c = 0; c < chunks; c++) {
    while (run + 1 < runs && stsc.getUint32(8 + (run + 1) * 12) <= c + 1) run++;
    let offset = chunkAt(c);
    for (let k = stsc.getUint32(12 + run * 12); k > 0 && out.length < count; k--) {
      const n = out.length;
      const size = same || stsz.getUint32(12 + n * 4);
      out.push({ offset, size, cts: cts[n]!, early: cts[n]! < dts[n]!, key: keys ? keys.has(n) : true });
      offset += size;
    }
  }
  if (out.length !== count) throw new UnsupportedMedia('sample table');
  return out;
}

/** Adds one movie fragment's samples to `out`; returns the decoding time after them. */
function fragmentSamples(moofAt: number, moof: DataView, trackId: number, trex: DataView | undefined, next: number, out: RawSample[]): number {
  for (const { type, body: traf } of children(moof)) {
    if (type !== 'traf') continue;
    const tfhd = need(child(traf, 'tfhd'), 'tfhd');
    if (tfhd.getUint32(4) !== trackId) continue;
    const flags = tfhd.getUint32(0) & 0xffffff;
    let p = 8;
    const take = (flag: number, bytes: 4 | 8) => {
      if (!(flags & flag)) return undefined;
      const v = bytes === 8 ? u64(tfhd, p) : tfhd.getUint32(p);
      p += bytes;
      return v;
    };
    const base = take(0x1, 8);
    take(0x2, 4);
    const duration = take(0x8, 4) ?? trex?.getUint32(12) ?? 0;
    const size = take(0x10, 4) ?? trex?.getUint32(16) ?? 0;
    const sampleFlags = take(0x20, 4) ?? trex?.getUint32(20) ?? 0;
    // Without an explicit base only "relative to this moof" is certain.
    if (base === undefined && !(flags & 0x20000) && children(moof).filter((b) => b.type === 'traf').length > 1) throw new UnsupportedMedia('fragment base');
    const tfdt = child(traf, 'tfdt');
    let dts = tfdt ? (tfdt.getUint8(0) === 1 ? u64(tfdt, 4) : tfdt.getUint32(4)) : next;
    let offset = base ?? moofAt;
    for (const { type: t, body: trun } of children(traf)) {
      if (t !== 'trun') continue;
      const f = trun.getUint32(0) & 0xffffff;
      const count = trun.getUint32(4);
      let q = 8;
      if (f & 0x1) {
        offset = (base ?? moofAt) + trun.getInt32(q);
        q += 4;
      }
      let first: number | undefined;
      if (f & 0x4) {
        first = trun.getUint32(q);
        q += 4;
      }
      for (let i = 0; i < count; i++) {
        const read = (flag: number, fallback: number) => {
          if (!(f & flag)) return fallback;
          q += 4;
          return trun.getUint32(q - 4);
        };
        const d = read(0x100, duration);
        const s = read(0x200, size);
        const fl = read(0x400, i === 0 && first !== undefined ? first : sampleFlags);
        const cts = read(0x800, 0) | 0;
        // sample_is_non_sync_sample
        out.push({ offset, size: s, cts: dts + cts, early: cts < 0, key: !(fl & 0x10000) });
        offset += s;
        dts += d;
      }
    }
    next = dts;
  }
  return next;
}
