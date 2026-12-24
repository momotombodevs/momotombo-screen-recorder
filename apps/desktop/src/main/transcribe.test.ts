import { describe, expect, it } from 'vitest';
import { parseTranscript } from './transcribe';

describe('parseTranscript', () => {
  it('reads words, known problems, and anything else as a failure', () => {
    expect(parseTranscript('{"type":"transcript","language":"es","words":[{"text":"Hola","start":0,"end":1}]}\n')).toEqual({
      words: [{ text: 'Hola', start: 0, end: 1 }],
      language: 'es',
    });
    expect(parseTranscript('{"type":"transcript","issue":"model"}')).toEqual({ issue: 'model' });
    for (const bad of ['', 'crash', '{"type":"audio"}', '{"type":"transcript","issue":"other"}']) expect(parseTranscript(bad)).toEqual({ issue: 'failed' });
  });
});
