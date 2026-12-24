import { describe, expect, it } from 'vitest';
import { box, ByteWriter, fullBox, type Sink } from './bytes';
import { Mp4Writer } from './mp4';
import { ByteReader, indexVideo, UnsupportedMedia, type VideoIndex } from './video-index';
import { WebmWriter } from './webm';

const AVCC = new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 0]);
/** Start of a VP9 profile 0 key frame that says BT.709. */
const VP9_KEY = [0x82, 0x49, 0x83, 0x42, 0x40];

function memory(): { sink: Sink; bytes: () => Uint8Array } {
  let buf = new Uint8Array(0);
  return {
    sink: async (data, position) => {
      const at = position ?? buf.length;
      const next = new Uint8Array(Math.max(buf.length, at + data.length));
      next.set(buf);
      next.set(data, at);
      buf = next;
    },
    bytes: () => buf,
  };
}

const index = (b: Uint8Array): Promise<VideoIndex> => indexVideo(async (from, to) => b.slice(from, to), b.length);
const content = (b: Uint8Array, x: VideoIndex) => x.samples.map((s) => b[s.offset + s.size - 1]);
const us = (n: number) => Math.round((n * 1e6) / 30);

describe('indexVideo: MP4', () => {
  /** Pictures given in decoding order by the number they are shown at. */
  async function written(order: number[]): Promise<Uint8Array> {
    const m = memory();
    const w = new Mp4Writer({
      video: { codec: 'avc1', width: 1920, height: 1080, description: AVCC },
      audio: { codec: 'opus', sampleRate: 48000, channels: 1 },
      sink: m.sink,
    });
    for (const [i, n] of order.entries()) {
      await w.addAudio(new Uint8Array(9).fill(200), i * 20_000, 20_000);
      await w.addVideo(new Uint8Array(10 + i).fill(n), us(n), 1e6 / 30, i === 0);
    }
    await w.finish();
    return m.bytes();
  }

  it('finds every sample with its time, among the sound', async () => {
    const b = await written([0, 1, 2, 3, 4]);
    const x = await index(b);
    expect(x).toMatchObject({ codec: 'avc1.640028', description: AVCC, width: 1920, height: 1080 });
    expect(x.samples.map((s) => s.time)).toEqual([0, 1, 2, 3, 4].map(us));
    expect(x.samples.map((s) => s.key)).toEqual([true, false, false, false, false]);
    expect(content(b, x)).toEqual([0, 1, 2, 3, 4]);
  });

  it('keeps the shown times of reordered pictures (ctts and the edit that hides the delay)', async () => {
    const order = [0, 3, 1, 2, 6, 4, 5];
    const x = await index(await written(order));
    expect(x.samples.map((s) => s.time)).toEqual(order.map(us));
  });

  /** A small file built by hand: `traf` boxes hold the samples. */
  function fragmented(o: { matrix?: number[]; offsets?: number[]; edits?: [number, number][] } = {}): Uint8Array {
    const w = new ByteWriter();
    const fragment = (seq: number, start: number, sizes: number[], keyFirst: boolean) => {
      const at = w.pos;
      let dataOffset = 0;
      box(w, 'moof', (m) => {
        fullBox(m, 'mfhd', 0, 0, (b) => b.u32(seq));
        box(m, 'traf', (t) => {
          fullBox(t, 'tfhd', 0, 0x20020, (b) => b.u32(1).u32(0x10000));
          fullBox(t, 'tfdt', 1, 0, (b) => b.u64(start));
          fullBox(t, 'trun', 1, 0x1 | 0x4 | 0x200 | 0x800, (b) => {
            b.u32(sizes.length);
            dataOffset = b.pos;
            b.i32(0).u32(keyFirst ? 0 : 0x10000);
            sizes.forEach((s, i) => b.u32(s).i32(o.offsets?.[i] ?? 0));
          });
        });
      });
      w.setU32(dataOffset, w.pos - at + 8);
      box(w, 'mdat', (b) => sizes.forEach((s, i) => b.bytes(new Uint8Array(s).fill(seq * 10 + i))));
    };
    box(w, 'ftyp', (b) => b.ascii('isom').u32(0));
    box(w, 'moov', (m) => {
      fullBox(m, 'mvhd', 0, 0, (b) => b.u32(0).u32(0).u32(1000).u32(0).zeros(80));
      box(m, 'trak', (t) => {
        fullBox(t, 'tkhd', 0, 3, (b) => {
          b.zeros(8).u32(1).zeros(24);
          for (const v of o.matrix ?? [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]) b.i32(v);
          b.zeros(8);
        });
        if (o.edits)
          box(t, 'edts', (e) =>
            fullBox(e, 'elst', 0, 0, (b) => {
              b.u32(o.edits!.length);
              for (const [duration, media] of o.edits!) b.u32(duration).i32(media).u32(0x10000);
            }),
          );
        box(t, 'mdia', (d) => {
          fullBox(d, 'mdhd', 0, 0, (b) => b.zeros(8).u32(30).u32(0).u32(0));
          fullBox(d, 'hdlr', 0, 0, (b) => b.u32(0).ascii('vide').zeros(13));
          box(d, 'minf', (i) =>
            box(i, 'stbl', (s) => {
              fullBox(s, 'stsd', 0, 0, (b) => {
                b.u32(1);
                box(b, 'avc1', (e) => {
                  e.zeros(24).u16(640).u16(480).zeros(50);
                  box(e, 'avcC', (c) => c.bytes(AVCC));
                });
              });
              for (const type of ['stts', 'stsc', 'stco']) fullBox(s, type, 0, 0, (b) => b.u32(0));
              fullBox(s, 'stsz', 0, 0, (b) => b.u32(0).u32(0));
            }),
          );
        });
      });
      box(m, 'mvex', (x) => fullBox(x, 'trex', 0, 0, (b) => b.u32(1).u32(1).u32(1).u32(0).u32(0)));
    });
    fragment(1, 0, [5, 6, 7], true);
    fragment(2, 3, [8, 9], true);
    return w.result();
  }

  it('reads a recording written in fragments', async () => {
    const b = fragmented();
    const x = await index(b);
    expect(x.samples.map((s) => s.time)).toEqual([0, 1, 2, 3, 4].map(us));
    expect(x.samples.map((s) => s.size)).toEqual([5, 6, 7, 8, 9]);
    expect(x.samples.map((s) => s.key)).toEqual([true, false, false, true, false]);
    expect(content(b, x)).toEqual([10, 11, 12, 20, 21]);
  });

  it('applies a leading pause and the edit after it', async () => {
    const x = await index(
      fragmented({
        edits: [
          [500, -1],
          [0, 1],
        ],
      }),
    );
    expect(x.samples.slice(0, 2).map((s) => s.time)).toEqual([500_000 - 33_333, 500_000]);
  });

  it.each([
    ['a rotated picture', { matrix: [0, 0x10000, 0, -0x10000, 0, 0, 0, 0, 0x40000000] }],
    ['pictures shown before they are decoded', { offsets: [0, -1, 0] }],
    ['a start inside the video', { edits: [[0, 30]] as [number, number][] }],
    [
      'several edits',
      {
        edits: [
          [100, 0],
          [100, 9],
        ] as [number, number][],
      },
    ],
  ])('leaves %s to the player', async (_, o) => {
    await expect(index(fragmented(o))).rejects.toThrow(UnsupportedMedia);
  });
});

describe('indexVideo: WebM', () => {
  async function written(): Promise<Uint8Array> {
    const m = memory();
    const w = new WebmWriter({ video: { codec: 'V_VP9', width: 1280, height: 720 }, audio: { codec: 'A_OPUS', sampleRate: 48000, channels: 2 }, sink: m.sink });
    for (let i = 0; i < 90; i++) {
      await w.addAudio(new Uint8Array(30).fill(1), i * 20_000);
      await w.addVideo(new Uint8Array([...VP9_KEY, ...new Uint8Array(200).fill(i)]), us(i), i % 30 === 0);
    }
    await w.finish(33);
    return m.bytes();
  }

  it('reads on as later times are asked for, up to the end', async () => {
    const b = await written();
    const x = await index(b);
    expect(x).toMatchObject({ width: 1280, height: 720, color: { matrix: 'bt709', fullRange: false } });
    expect(x.samples.length).toBeLessThan(5);
    await x.extend(1e6);
    expect(x.samples.at(-1)!.time).toBeGreaterThan(1e6);
    expect(x.samples.length).toBeLessThan(40);
    await x.extend(1e9);
    expect(x.samples.map((s) => s.time)).toEqual(Array.from({ length: 90 }, (_, i) => Math.round((i * 1000) / 30) * 1000));
    expect(x.samples.flatMap((s, i) => (s.key ? [i] : []))).toEqual([0, 30, 60]);
    expect(content(b, x)).toEqual(Array.from({ length: 90 }, (_, i) => i));
  });

  /** What a browser writes while it records: sizes left open, no cues. */
  function live(o: { blocks?: number[]; video?: number[]; closed?: boolean } = {}): Uint8Array {
    const w = new ByteWriter();
    const el = (id: number[], body: number[]) => w.bytes(new Uint8Array([...id, 0x40 | (body.length >> 8), body.length & 255, ...body]));
    const open = (id: number[]) => w.bytes(new Uint8Array([...id, 0x01, 255, 255, 255, 255, 255, 255, 255]));
    el([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
    open([0x18, 0x53, 0x80, 0x67]);
    const video = [0xb0, 0x82, 2, 0x80, 0xba, 0x82, 1, 0xe0, ...(o.video ?? [])];
    const track = [0xd7, 0x81, 1, 0x83, 0x81, 1, 0x86, 0x85, ...new TextEncoder().encode('V_VP9'), 0xe0, 0x80 | video.length, ...video];
    el([0x16, 0x54, 0xae, 0x6b], [0xae, 0x80 | track.length, ...track]);
    for (const [c, times] of [[0, o.blocks ?? [0, 40, 900]] as const, [1000, [0, 33]] as const]) {
      const blocks = times.flatMap((t, i) => {
        const body = [0x81, t >> 8, t & 255, i === 0 ? 0x80 : 0, ...VP9_KEY, i];
        return [0xa3, 0x80 | body.length, ...body];
      });
      const cluster = [0xe7, 0x82, c >> 8, c & 255, ...blocks];
      if (o.closed) el([0x1f, 0x43, 0xb6, 0x75], cluster);
      else {
        open([0x1f, 0x43, 0xb6, 0x75]);
        w.bytes(new Uint8Array(cluster));
      }
    }
    return w.result();
  }

  it('reads a live recording with open sizes', async () => {
    const x = await index(live());
    await x.extend(1e9);
    expect(x.samples.map((s) => s.time)).toEqual([0, 40_000, 900_000, 1_000_000, 1_033_000]);
    expect(x.alpha).toBe(false);
  });

  it.each([false, true])('keeps the whole pictures of a recording cut short (closed clusters: %s)', async (closed) => {
    const x = await index(live({ closed }).slice(0, -3));
    await x.extend(1e9);
    expect(x.samples.map((s) => s.time)).toEqual([0, 40_000, 900_000, 1_000_000]);
  });

  it('says when a video has transparency, and refuses times that go back or a cropped picture', async () => {
    expect((await index(live({ video: [0x53, 0xc0, 0x81, 1] }))).alpha).toBe(true);
    const back = await index(live({ blocks: [0, 40, 20] }));
    await expect(back.extend(1e9)).rejects.toThrow(UnsupportedMedia);
    await expect(index(live({ video: [0x54, 0xaa, 0x81, 8] }))).rejects.toThrow(UnsupportedMedia);
  });

  it('refuses other files', async () => {
    await expect(index(new Uint8Array(64).fill(7))).rejects.toThrow(UnsupportedMedia);
    await expect(index(new Uint8Array(0))).rejects.toThrow(UnsupportedMedia);
  });
});

describe('ByteReader', () => {
  it('serves neighbouring reads from one request', async () => {
    const asked: [number, number][] = [];
    const r = new ByteReader(
      async (a, b) => {
        asked.push([a, b]);
        return Uint8Array.from({ length: b - a }, (_, i) => a + i);
      },
      100,
      20,
    );
    expect([...(await r.bytes(0, 2))]).toEqual([0, 1]);
    expect([...(await r.bytes(10, 3))]).toEqual([10, 11, 12]);
    expect([...(await r.bytes(18, 40))].at(-1)).toBe(57);
    expect(asked).toEqual([
      [0, 20],
      [18, 58],
    ]);
    await expect(r.bytes(99, 2)).rejects.toThrow(UnsupportedMedia);
  });
});
