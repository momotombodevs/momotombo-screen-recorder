const LENGTH = 8192;
const CLICK = 3000;

/** Where the loudest sample is. */
export function loudest(x: Float32Array): number {
  let at = 0;
  for (let i = 1; i < x.length; i++) if (Math.abs(x[i]!) > Math.abs(x[at]!)) at = i;
  return at;
}

/**
 * Samples of silence an AAC encoder puts before the sound (2112 on macOS). A player skips them only
 * if the file says so; otherwise the sound is late. Measured, because encoders do not tell.
 */
export async function encoderDelay(config: AudioEncoderConfig): Promise<number> {
  const chunks: EncodedAudioChunk[] = [];
  let decoderConfig: AudioDecoderConfig | undefined;
  let failed = false;
  const error = () => {
    failed = true;
  };
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      chunks.push(chunk);
      decoderConfig ??= meta?.decoderConfig;
    },
    error,
  });
  const parts: Float32Array[] = [];
  const decoder = new AudioDecoder({
    output: (data) => {
      const part = new Float32Array(data.numberOfFrames);
      data.copyTo(part, { planeIndex: 0, format: 'f32-planar' });
      parts.push(part);
      data.close();
    },
    error,
  });
  try {
    encoder.configure(config);
    const planar = new Float32Array(LENGTH * config.numberOfChannels);
    for (let c = 0; c < config.numberOfChannels; c++) planar[c * LENGTH + CLICK] = 1;
    const click = new AudioData({
      format: 'f32-planar',
      sampleRate: config.sampleRate,
      numberOfFrames: LENGTH,
      numberOfChannels: config.numberOfChannels,
      timestamp: 0,
      data: planar,
    });
    encoder.encode(click);
    click.close();
    await encoder.flush();
    if (!decoderConfig || failed) return 0;
    decoder.configure(decoderConfig);
    for (const c of chunks) decoder.decode(c);
    await decoder.flush();
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return Math.max(0, loudest(all) - CLICK);
  } catch {
    return 0;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}
