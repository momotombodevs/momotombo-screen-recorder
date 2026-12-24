import {
  av1Codec,
  sameColor,
  containerColor,
  UnsupportedMedia,
  vp9Color,
  VP9_PROFILE_0,
  type ByteReader,
  type ContainerColor,
  type VideoIndex,
  type VideoSample,
} from './video-index';

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  ContentEncodings: 0x6d80,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  DisplayWidth: 0x54b0,
  DisplayHeight: 0x54ba,
  AlphaMode: 0x53c0,
  Projection: 0x7670,
  CropBottom: 0x54aa,
  CropTop: 0x54bb,
  CropLeft: 0x54cc,
  CropRight: 0x54dd,
  Colour: 0x55b0,
  MatrixCoefficients: 0x55b1,
  Range: 0x55b9,
  Transfer: 0x55ba,
  Primaries: 0x55bb,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  ReferenceBlock: 0xfb,
};

interface Element {
  id: number;
  /** Null when the writer left it open (a live recording). */
  size: number | null;
  body: number;
}

/** Reads an EBML number; `keepMarker` for ids. Returns null for "unknown size". */
function vint(b: Uint8Array, at: number, keepMarker: boolean): { value: number | null; length: number } {
  const first = b[at] ?? 0;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
  if (length > 8 || at + length > b.length) throw new UnsupportedMedia('EBML number');
  let value = keepMarker ? first : first & (0xff >> length);
  let ones = !keepMarker && value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const v = b[at + i]!;
    if (v !== 0xff) ones = false;
    value = value * 256 + v;
  }
  return { value: ones ? null : value, length };
}

async function element(reader: ByteReader, at: number): Promise<Element | null> {
  if (at + 2 > reader.size) return null;
  const head = await reader.bytes(at, Math.min(12, reader.size - at));
  const id = vint(head, 0, true);
  const size = vint(head, id.length, false);
  return { id: id.value!, size: size.value, body: at + id.length + size.length };
}

const uint = (b: Uint8Array) => b.reduce((n, v) => n * 256 + v, 0);

/** Every child of an element small enough to be in memory. */
function parse(b: Uint8Array): Map<number, Uint8Array[]> {
  const out = new Map<number, Uint8Array[]>();
  let p = 0;
  while (p < b.length) {
    const id = vint(b, p, true);
    const size = vint(b, p + id.length, false);
    const from = p + id.length + size.length;
    const to = size.value === null ? b.length : from + size.value;
    if (to > b.length) throw new UnsupportedMedia('EBML size');
    const list = out.get(id.value!) ?? [];
    list.push(b.subarray(from, to));
    out.set(id.value!, list);
    p = to;
  }
  return out;
}

interface Track {
  number: number;
  codecId: string;
  width: number;
  height: number;
  codecPrivate?: Uint8Array;
  color?: ContainerColor;
  alpha: boolean;
}

function videoTrack(tracks: Uint8Array): Track {
  const videos = (parse(tracks).get(ID.TrackEntry) ?? []).map(parse).filter((t) => uint(t.get(ID.TrackType)?.[0] ?? new Uint8Array(0)) === 1);
  if (videos.length !== 1) throw new UnsupportedMedia(`${videos.length} video tracks`);
  const t = videos[0]!;
  if (t.has(ID.ContentEncodings)) throw new UnsupportedMedia('compressed track');
  const video = parse(t.get(ID.Video)?.[0] ?? new Uint8Array(0));
  const n = (id: number, fallback = 0) => {
    const v = video.get(id)?.[0];
    return v ? uint(v) : fallback;
  };
  const width = n(ID.PixelWidth);
  const height = n(ID.PixelHeight);
  if (n(ID.DisplayWidth, width) !== width || n(ID.DisplayHeight, height) !== height) throw new UnsupportedMedia('display size');
  if (n(ID.CropTop) || n(ID.CropBottom) || n(ID.CropLeft) || n(ID.CropRight) || video.has(ID.Projection)) throw new UnsupportedMedia('crop or projection');
  return {
    number: uint(t.get(ID.TrackNumber)?.[0] ?? new Uint8Array(0)),
    codecId: String.fromCharCode(...(t.get(ID.CodecID)?.[0] ?? [])).replace(/\0+$/, ''),
    width,
    height,
    codecPrivate: t.get(ID.CodecPrivate)?.[0]?.slice(),
    color: colour(video.get(ID.Colour)?.[0]),
    alpha: n(ID.AlphaMode) !== 0,
  };
}

function colour(b: Uint8Array | undefined): ContainerColor | undefined {
  if (!b) return undefined;
  const c = parse(b);
  const n = (id: number, fallback: number) => {
    const v = c.get(id)?.[0];
    return v ? uint(v) : fallback;
  };
  const range = n(ID.Range, 0);
  return containerColor(n(ID.Primaries, 2), n(ID.Transfer, 2), n(ID.MatrixCoefficients, 2), range === 1 ? false : range === 2 ? true : undefined);
}

export async function indexWebm(reader: ByteReader): Promise<VideoIndex> {
  const ebml = await element(reader, 0);
  if (ebml?.id !== ID.EBML || ebml.size === null) throw new UnsupportedMedia('EBML header');
  const segment = await element(reader, ebml.body + ebml.size);
  if (segment?.id !== ID.Segment) throw new UnsupportedMedia('no segment');

  let track: Track | null = null;
  let scale = 1_000_000;
  let p = segment.body;
  const end = segment.size === null ? reader.size : Math.min(reader.size, segment.body + segment.size);
  // Everything before the first cluster.
  for (;;) {
    const e = p < end ? await element(reader, p) : null;
    if (!e) throw new UnsupportedMedia('no clusters');
    if (e.id === ID.Cluster) break;
    if (e.size === null) throw new UnsupportedMedia('open element');
    if (e.id === ID.Tracks) track = videoTrack((await reader.bytes(e.body, e.size)).slice());
    if (e.id === ID.Info) {
      const v = parse(await reader.bytes(e.body, e.size)).get(ID.TimecodeScale)?.[0];
      if (v) scale = uint(v);
    }
    p = e.body + e.size;
  }
  if (!track) throw new UnsupportedMedia('no tracks');
  const { number } = track;
  // Its streams do not say their colours; players go by the height.
  const vp8 = track.codecId === 'V_VP8';

  const samples: VideoSample[] = [];
  let clusterTime = 0;
  let last = -Infinity;
  let done = false;

  const block = async (at: number, size: number, key: boolean | null): Promise<void> => {
    const head = await reader.bytes(at, Math.min(size, 16));
    const n = vint(head, 0, false);
    if (n.value !== number) return;
    const flags = head[n.length + 2]!;
    if (flags & 0x06) throw new UnsupportedMedia('lacing');
    const relative = ((head[n.length]! << 24) | (head[n.length + 1]! << 16)) >> 16;
    const header = n.length + 3;
    // VP8 marks pictures that are only references; the decoder never shows them.
    if (vp8 && !(head[header]! & 0x10)) throw new UnsupportedMedia('hidden VP8 frames');
    const time = Math.round(((clusterTime + relative) * scale) / 1000);
    // These codecs store pictures in the order they are shown.
    if (time < last) throw new UnsupportedMedia('times go back');
    last = time;
    samples.push({ offset: at + header, size: size - header, time, key: key ?? (flags & 0x80) !== 0 });
  };

  const step = async (): Promise<void> => {
    let e: Element | null = null;
    if (p < end)
      e = await element(reader, p).catch((err: unknown) => {
        // A recording cut off in the middle of an element ends at its last whole one.
        if (err instanceof UnsupportedMedia && p + 12 > end) return null;
        throw err;
      });
    // Clusters are walked into, so one cut short still gives its whole blocks.
    if (e?.id === ID.Cluster) {
      p = e.body;
      return;
    }
    if (!e || (e.size !== null && e.body + e.size > end)) {
      done = true;
      return;
    }
    if (e.size === null) throw new UnsupportedMedia('open element');
    if (e.id === ID.Timecode) clusterTime = uint(await reader.bytes(e.body, e.size));
    else if (e.id === ID.SimpleBlock) await block(e.body, e.size, null);
    else if (e.id === ID.BlockGroup) {
      let q = e.body;
      let found: Element | null = null;
      let reference = false;
      while (q < e.body + e.size) {
        const c = await element(reader, q);
        if (!c || c.size === null) throw new UnsupportedMedia('block group');
        if (c.id === ID.Block) found = c;
        if (c.id === ID.ReferenceBlock) reference = true;
        q = c.body + c.size;
      }
      if (found) await block(found.body, found.size!, !reference);
    }
    p = e.body + e.size;
  };

  const index: VideoIndex = {
    ...codecOf(track),
    width: track.width,
    height: track.height,
    color: track.color ?? (vp8 ? sameColor(track.height < 720 ? 'smpte170m' : 'bt709') : undefined),
    alpha: track.alpha,
    samples,
    extend: async (time) => {
      while (!done && last <= time) await step();
    },
  };
  await index.extend(0);
  const first = samples[0];
  if (!first?.key) throw new UnsupportedMedia('starts without a key frame');
  if (track.codecId === 'V_VP9') index.color = vp9Color(await reader.bytes(first.offset, Math.min(16, first.size)), track.color);
  return index;
}

function codecOf(t: Track): Pick<VideoIndex, 'codec' | 'description'> {
  switch (t.codecId) {
    case 'V_VP8':
      return { codec: 'vp8' };
    case 'V_VP9':
      return { codec: VP9_PROFILE_0 };
    case 'V_AV1':
      return { codec: av1Codec(t.codecPrivate ?? new Uint8Array(0)) };
    default:
      throw new UnsupportedMedia(`codec ${t.codecId}`);
  }
}
