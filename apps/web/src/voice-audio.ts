export const TARGET_SAMPLE_RATE = 16_000;
const SILENCE_RMS_THRESHOLD = 0.008;
const FRAME_MS = 50;
const PADDING_MS = 120;
const PAUSE_FLUSH_MS = 500;
const MIN_PAUSE_CHUNK_MS = 1_200;
const MAX_CHUNK_MS = 3_500;

/** Linearly resamples mono PCM samples to the target sample rate (default 16 kHz). */
export function downsampleMono(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Float32Array {
  if (samples.length === 0 || inputSampleRate <= 0) return new Float32Array(0);
  if (inputSampleRate === targetSampleRate) return new Float32Array(samples);
  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(samples.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio;
    const index = Math.floor(position);
    const next = Math.min(samples.length - 1, index + 1);
    const frac = position - index;
    result[i] = samples[index]! * (1 - frac) + samples[next]! * frac;
  }
  return result;
}

/** Trims leading and trailing low-energy silence while keeping brief padding around speech. */
export function trimSilence(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE,
  threshold = SILENCE_RMS_THRESHOLD,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  const frameSize = Math.max(1, Math.floor((sampleRate * FRAME_MS) / 1000));
  const padding = Math.floor((sampleRate * PADDING_MS) / 1000);
  let firstSpeech = -1;
  let lastSpeech = -1;
  for (let offset = 0; offset < samples.length; offset += frameSize) {
    const end = Math.min(samples.length, offset + frameSize);
    if (rmsEnergy(samples, offset, end) >= threshold) {
      if (firstSpeech === -1) firstSpeech = offset;
      lastSpeech = end;
    }
  }
  if (firstSpeech === -1 || lastSpeech === -1) return new Float32Array(0);
  const start = Math.max(0, firstSpeech - padding);
  const stop = Math.min(samples.length, lastSpeech + padding);
  return samples.slice(start, stop);
}

/** Concatenates multiple mono PCM slices into a single Float32Array. */
export function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * Accumulates 16 kHz mono PCM samples during live speech and emits natural chunks
 * (on short pauses or every few seconds) so the model can prefill audio while speaking.
 */
export class AudioChunkAccumulator {
  private readonly pending: Float32Array[] = [];
  private readonly allSpeech: Float32Array[] = [];
  private pendingSamples = 0;
  private heardSpeech = false;
  private trailingSilenceSamples = 0;
  private readonly minPauseChunkSamples: number;
  private readonly pauseFlushSamples: number;
  private readonly maxChunkSamples: number;

  constructor(
    private readonly onChunk: (chunk: Float32Array) => void,
    private readonly sampleRate = TARGET_SAMPLE_RATE,
    private readonly threshold = SILENCE_RMS_THRESHOLD,
  ) {
    this.minPauseChunkSamples = Math.floor((sampleRate * MIN_PAUSE_CHUNK_MS) / 1000);
    this.pauseFlushSamples = Math.floor((sampleRate * PAUSE_FLUSH_MS) / 1000);
    this.maxChunkSamples = Math.floor((sampleRate * MAX_CHUNK_MS) / 1000);
  }

  push(samples: Float32Array): void {
    if (samples.length === 0) return;
    const energy = rmsEnergy(samples, 0, samples.length);
    const active = energy >= this.threshold;
    if (!this.heardSpeech) {
      if (!active) return;
      this.heardSpeech = true;
    }

    this.pending.push(samples);
    this.pendingSamples += samples.length;
    if (active) {
      this.trailingSilenceSamples = 0;
    } else {
      this.trailingSilenceSamples += samples.length;
    }

    const hitPause =
      this.pendingSamples >= this.minPauseChunkSamples && this.trailingSilenceSamples >= this.pauseFlushSamples;
    const hitMax = this.pendingSamples >= this.maxChunkSamples;
    if (hitPause || hitMax) {
      this.flush(true);
    }
  }

  /** Flushes any remaining buffered speech and returns the trimmed tail plus all speech recorded so far. */
  finish(): { readonly tail: Float32Array; readonly combined: Float32Array } {
    const tail = this.takeTrimmed();
    if (tail.length > 0) this.allSpeech.push(tail);
    return { tail, combined: concatFloat32(this.allSpeech) };
  }

  private flush(emit: boolean): void {
    const chunk = this.takeTrimmed();
    if (chunk.length === 0) return;
    this.allSpeech.push(chunk);
    if (emit) this.onChunk(chunk);
  }

  private takeTrimmed(): Float32Array {
    if (this.pending.length === 0) return new Float32Array(0);
    const merged = concatFloat32(this.pending);
    this.pending.length = 0;
    this.pendingSamples = 0;
    this.trailingSilenceSamples = 0;
    return trimSilence(merged, this.sampleRate, this.threshold);
  }
}

export function createMonoAudioBuffer(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE,
  context?: AudioContext,
): AudioBuffer {
  if (context && typeof context.createBuffer === 'function') {
    const buffer = context.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    return buffer;
  }
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate });
  buffer.getChannelData(0).set(samples);
  return buffer;
}

export function supportsPcmAudioCapture(): boolean {
  return (
    typeof AudioContext !== 'undefined' &&
    typeof AudioContext.prototype.createMediaStreamSource === 'function' &&
    typeof AudioContext.prototype.createScriptProcessor === 'function'
  );
}

function rmsEnergy(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  const count = end - start;
  if (count <= 0) return 0;
  for (let i = start; i < end; i += 1) {
    const value = samples[i]!;
    sum += value * value;
  }
  return Math.sqrt(sum / count);
}
