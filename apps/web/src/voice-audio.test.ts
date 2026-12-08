import { describe, expect, it, vi } from 'vitest';
import { AudioChunkAccumulator, TARGET_SAMPLE_RATE, downsampleMono, trimSilence } from './voice-audio.js';

function tone(durationMs: number, amplitude = 0.2, sampleRate = TARGET_SAMPLE_RATE): Float32Array {
  const length = Math.floor((sampleRate * durationMs) / 1000);
  const data = new Float32Array(length);
  for (let i = 0; i < length; i += 1) data[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  return data;
}

function silence(durationMs: number, sampleRate = TARGET_SAMPLE_RATE): Float32Array {
  return new Float32Array(Math.floor((sampleRate * durationMs) / 1000));
}

describe('voice-audio', () => {
  it('downsamples mono PCM to 16 kHz', () => {
    const input = new Float32Array([0, 0.25, 0.5, 0.75, 1, 0.5]);
    const down = downsampleMono(input, 48_000, 16_000);
    expect(down.length).toBe(2);
    expect(down[0]).toBeCloseTo(0, 5);
    expect(down[1]).toBeCloseTo(0.75, 5);
    expect(downsampleMono(new Float32Array(0), 48_000)).toHaveLength(0);
  });

  it('trims leading and trailing silence while preserving short padding around speech', () => {
    const lead = silence(500);
    const speech = tone(300, 0.15);
    const trail = silence(500);
    const combined = new Float32Array(lead.length + speech.length + trail.length);
    combined.set(lead, 0);
    combined.set(speech, lead.length);
    combined.set(trail, lead.length + speech.length);

    const trimmed = trimSilence(combined);
    expect(trimmed.length).toBeGreaterThan(speech.length);
    expect(trimmed.length).toBeLessThan(combined.length);
    expect(trimSilence(silence(400))).toHaveLength(0);
  });

  it('ignores leading silence and emits chunks on pauses and max chunk duration', () => {
    const chunks: Float32Array[] = [];
    const accumulator = new AudioChunkAccumulator((chunk) => chunks.push(chunk));

    // Leading silence is ignored before speech starts.
    accumulator.push(silence(600));
    expect(chunks).toHaveLength(0);

    // 1.3s of speech + 550ms silence triggers a natural pause chunk flush.
    accumulator.push(tone(1_300, 0.2));
    accumulator.push(silence(550));
    expect(chunks).toHaveLength(1);

    // Continuous 3.6s of speech triggers a max-duration flush without waiting for a pause.
    accumulator.push(tone(3_600, 0.2));
    expect(chunks).toHaveLength(2);

    // Trailing short phrase is returned as tail on finish().
    accumulator.push(tone(400, 0.2));
    const result = accumulator.finish();
    expect(result.tail.length).toBeGreaterThan(0);
    expect(result.combined.length).toBeGreaterThan(result.tail.length);
  });

  it('returns empty tail and combined speech when only silence is pushed', () => {
    const onChunk = vi.fn();
    const accumulator = new AudioChunkAccumulator(onChunk);
    accumulator.push(silence(500));
    const result = accumulator.finish();
    expect(onChunk).not.toHaveBeenCalled();
    expect(result.tail).toHaveLength(0);
    expect(result.combined).toHaveLength(0);
  });
});
