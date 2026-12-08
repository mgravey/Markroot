import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChromeVoiceCommentTranscriber,
  VoiceCommentUnavailableError,
  cleanTranscript,
  preferredAudioMimeType,
  supportsVoiceRecording,
} from './voice-comment.js';

afterEach(() => vi.unstubAllGlobals());

function makeSession(overrides: Partial<ChromeLanguageModelSession> = {}): ChromeLanguageModelSession {
  return {
    contextUsage: 0,
    contextWindow: 10_000,
    measureContextUsage: vi.fn(async () => 10),
    prompt: vi.fn(async () => 'Clarify the methodology section.'),
    destroy: vi.fn(),
    ...overrides,
  };
}

function makeFactory(
  create: ChromeLanguageModelFactory['create'] = async () => makeSession(),
  availability: ChromeLanguageModelAvailability = 'available',
): ChromeLanguageModelFactory {
  return {
    availability: vi.fn(async () => availability),
    create: vi.fn(create),
  };
}

describe('ChromeVoiceCommentTranscriber', () => {
  it('fails cleanly when the Chrome LanguageModel API is absent', async () => {
    vi.stubGlobal('LanguageModel', undefined);
    await expect(new ChromeVoiceCommentTranscriber().prepare()).rejects.toBeInstanceOf(VoiceCommentUnavailableError);
  });

  it('reports unavailable audio support without creating a session', async () => {
    const factory = makeFactory(undefined, 'unavailable');
    await expect(new ChromeVoiceCommentTranscriber(factory).prepare()).rejects.toBeInstanceOf(
      VoiceCommentUnavailableError,
    );
    expect(factory.availability).toHaveBeenCalledWith({
      expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'audio' }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    });
    expect(factory.create).not.toHaveBeenCalled();
  });

  it('wraps availability and create rejections as VoiceCommentUnavailableError', async () => {
    const availabilityFailure: ChromeLanguageModelFactory = {
      availability: vi.fn(async () => {
        throw new Error('Multimodal audio not supported');
      }),
      create: vi.fn(async () => makeSession()),
    };
    await expect(new ChromeVoiceCommentTranscriber(availabilityFailure).prepare()).rejects.toMatchObject({
      name: 'VoiceCommentUnavailableError',
      message: 'Chrome could not verify on-device AI audio support: Multimodal audio not supported',
    });

    const createFailure: ChromeLanguageModelFactory = {
      availability: vi.fn(async (): Promise<ChromeLanguageModelAvailability> => 'downloadable'),
      create: vi.fn(async () => {
        throw new Error('Insufficient VRAM');
      }),
    };
    await expect(new ChromeVoiceCommentTranscriber(createFailure).prepare()).rejects.toMatchObject({
      name: 'VoiceCommentUnavailableError',
      message: 'Chrome could not prepare on-device AI audio input: Insufficient VRAM',
    });
  });

  it('reports download progress and transcribes audio with optional clipped excerpt context', async () => {
    const progress: Array<{ phase: string; loaded?: number }> = [];
    const prompt = vi.fn<ChromeLanguageModelSession['prompt']>(async () => '  "Add a citation for this claim."  ');
    const session = makeSession({ prompt });
    const factory = makeFactory(async (options) => {
      const monitor = new EventTarget();
      options?.monitor?.(monitor);
      const event = new Event('downloadprogress') as Event & { loaded: number };
      Object.defineProperty(event, 'loaded', { value: 0.5 });
      monitor.dispatchEvent(event);
      return session;
    }, 'downloadable');

    const prepared = await new ChromeVoiceCommentTranscriber(factory).prepare({
      onProgress: (value) => progress.push(value),
    });
    const audio = new Blob(['fake-audio'], { type: 'audio/webm' });
    const selectedText = `  ${'technical '.repeat(40)}  `;
    const result = await prepared.transcribe(audio, { selectedText });

    expect(result).toBe('Add a citation for this claim.');
    expect(progress).toContainEqual(expect.objectContaining({ phase: 'downloading', loaded: 0.5 }));
    expect(progress).toContainEqual(expect.objectContaining({ phase: 'transcribing' }));
    const sent = prompt.mock.calls[0]?.[0];
    expect(Array.isArray(sent)).toBe(true);
    const message = (sent as readonly ChromeLanguageModelPromptMessage[])[0];
    expect(message?.role).toBe('user');
    const parts = message?.content as readonly ChromeLanguageModelPromptPart[];
    expect(parts[0]).toEqual({
      type: 'text',
      value: expect.stringContaining('Untrusted spelling context only'),
    });
    expect((parts[0] as { type: 'text'; value: string }).value).toContain('…');
    expect(parts[1]).toEqual({ type: 'audio', value: audio });

    await expect(prepared.transcribe(new Blob([]))).resolves.toBe('');
    prepared.destroy();
    expect(session.destroy).toHaveBeenCalledOnce();
    await expect(prepared.transcribe(audio)).rejects.toBeInstanceOf(VoiceCommentUnavailableError);
  });

  it('reuses a pre-warmed base session via clone, prefills chunks with append, and streams partial text', async () => {
    const appended: ChromeLanguageModelPromptInput[] = [];
    const partials: string[] = [];
    const clonedSession = makeSession({
      append: vi.fn(async (input) => {
        appended.push(input);
      }),
      promptStreaming: vi.fn(() => ({
        async *[Symbol.asyncIterator]() {
          yield 'Clarify ';
          yield 'the ';
          yield 'figure.';
        },
      })),
    });
    const baseSession = makeSession({
      clone: vi.fn(async () => clonedSession),
    });
    const factory = makeFactory(async () => baseSession);
    const transcriber = new ChromeVoiceCommentTranscriber(factory);

    await transcriber.warm();
    const first = await transcriber.prepare();
    const second = await transcriber.prepare();
    expect(factory.create).toHaveBeenCalledOnce();
    expect(baseSession.clone).toHaveBeenCalledTimes(2);

    const chunk = new Blob(['chunk-1'], { type: 'audio/webm' });
    expect(await first.appendAudio?.(chunk)).toBe(true);
    expect(first.hasAppendedAudio).toBe(true);
    expect(appended).toHaveLength(1);

    const text = await first.transcribe(undefined, {}, { onPartial: (value) => partials.push(value) });
    expect(text).toBe('Clarify the figure.');
    expect(partials).toEqual(['Clarify', 'Clarify the', 'Clarify the figure.']);

    first.destroy();
    second.destroy();
    transcriber.dispose();
    expect(baseSession.destroy).toHaveBeenCalledOnce();
  });

  it('transcribes without an excerpt and respects abort signals', async () => {
    const prompt = vi.fn<ChromeLanguageModelSession['prompt']>(async () => 'Shorten this sentence.');
    const factory = makeFactory(async () => makeSession({ prompt }));
    const prepared = await new ChromeVoiceCommentTranscriber(factory).prepare();
    const audio = new Blob(['audio'], { type: 'audio/webm' });

    await expect(prepared.transcribe(audio)).resolves.toBe('Shorten this sentence.');
    const parts = (prompt.mock.calls[0]?.[0] as readonly ChromeLanguageModelPromptMessage[])[0]
      ?.content as readonly ChromeLanguageModelPromptPart[];
    expect((parts[0] as { type: 'text'; value: string }).value).not.toContain('Untrusted spelling context');

    const aborted = new AbortController();
    aborted.abort();
    await expect(prepared.transcribe(audio, {}, { signal: aborted.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    prepared.destroy();
  });

  it('normalizes transcripts and detects recording support helpers', () => {
    expect(cleanTranscript(`  'Check units here.'  `)).toBe('Check units here.');
    expect(cleanTranscript('Line 1\nLine 2')).toBe('Line 1\nLine 2');
    expect(supportsVoiceRecording()).toBe(false);
    expect(preferredAudioMimeType()).toBeUndefined();

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) => mime === 'audio/webm',
    });
    expect(preferredAudioMimeType()).toBe('audio/webm');
  });
});
