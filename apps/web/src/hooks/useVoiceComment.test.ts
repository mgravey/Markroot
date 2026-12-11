// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { defaultSettings } from '@markroot/settings';
import type { PreparedVoiceCommentTranscriber, VoiceCommentTranscriber } from '../voice-comment.js';
import { deferred, mountHook } from './hook-test-utils.js';
import { isVoiceShortcutKey, useVoiceComment } from './useVoiceComment.js';

class FakeMediaRecorder {
  static isTypeSupported = vi.fn((mime: string) => mime === 'audio/webm');
  static instances: FakeMediaRecorder[] = [];

  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    public readonly stream: MediaStream,
    options?: MediaRecorderOptions,
  ) {
    this.mimeType = options?.mimeType ?? 'audio/webm';
    FakeMediaRecorder.instances.push(this);
  }

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['recorded-audio'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

afterEach(() => {
  FakeMediaRecorder.instances = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubMicrophone(getUserMedia?: () => Promise<MediaStream>) {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  const request = vi.fn(getUserMedia ?? (async () => stream));
  vi.stubGlobal('AudioContext', undefined);
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: request },
  });
  return { stop, stream, request };
}

function makeTranscriber(
  impl?: Partial<PreparedVoiceCommentTranscriber>,
  prepareImpl?: VoiceCommentTranscriber['prepare'],
): {
  transcriber: VoiceCommentTranscriber;
  prepared: PreparedVoiceCommentTranscriber;
  prepare: ReturnType<typeof vi.fn<VoiceCommentTranscriber['prepare']>>;
  warm: ReturnType<typeof vi.fn<NonNullable<VoiceCommentTranscriber['warm']>>>;
  dispose: ReturnType<typeof vi.fn<NonNullable<VoiceCommentTranscriber['dispose']>>>;
} {
  const prepared: PreparedVoiceCommentTranscriber = {
    transcribe: vi.fn(impl?.transcribe ?? (async () => 'Check this figure caption.')),
    destroy: vi.fn(impl?.destroy),
    ...(impl?.appendAudio ? { appendAudio: impl.appendAudio } : {}),
    ...(impl?.hasAppendedAudio !== undefined ? { hasAppendedAudio: impl.hasAppendedAudio } : {}),
  };
  const prepare = vi.fn<VoiceCommentTranscriber['prepare']>(prepareImpl ?? (async () => prepared));
  const warm = vi.fn<NonNullable<VoiceCommentTranscriber['warm']>>(async () => undefined);
  const dispose = vi.fn<NonNullable<VoiceCommentTranscriber['dispose']>>();
  return { transcriber: { prepare, warm, dispose }, prepared, prepare, warm, dispose };
}

function setup(overrides: Partial<Parameters<typeof useVoiceComment>[0]> = {}) {
  const settings = overrides.settings ?? { ...defaultSettings(), aiVoiceComments: true };
  const updateSettings = vi.fn();
  const onPartial = vi.fn();
  const onTranscript = vi.fn();
  const onCancel = vi.fn();
  const { transcriber, prepared, prepare, warm, dispose } = makeTranscriber();
  const hook = mountHook(useVoiceComment, {
    settings,
    updateSettings,
    selectedText: 'Figure 2 shows the baseline curve.',
    onPartial,
    onTranscript,
    onCancel,
    transcriber,
    ...overrides,
  });
  let mounted = true;
  function unmount() {
    if (!mounted) return;
    mounted = false;
    hook.unmount();
  }
  onTestFinished(unmount);
  return {
    hook,
    unmount,
    settings,
    updateSettings,
    onPartial,
    onTranscript,
    onCancel,
    transcriber,
    prepared,
    prepare,
    warm,
    dispose,
  };
}

it('verifies model readiness in settings when enabled and clears state when disabled', async () => {
  const preparation = deferred<PreparedVoiceCommentTranscriber>();
  const session: PreparedVoiceCommentTranscriber = { transcribe: vi.fn(), destroy: vi.fn() };
  const transcriber: VoiceCommentTranscriber = {
    prepare: vi.fn((options) => {
      options?.onProgress?.({ phase: 'downloading', message: 'Downloading model', loaded: 0.4 });
      return preparation.promise;
    }),
    dispose: vi.fn(),
  };
  const { hook, settings, updateSettings } = setup({
    settings: { ...defaultSettings(), aiVoiceComments: false },
    transcriber,
  });

  act(() => hook.current.updateAiVoiceComments(true));
  expect(updateSettings).toHaveBeenLastCalledWith({ ...settings, aiVoiceComments: true });
  expect(hook.current.voiceModelSetup).toEqual({
    phase: 'downloading',
    message: 'Downloading model',
    loaded: 0.4,
  });

  await act(async () => {
    preparation.resolve(session);
    await preparation.promise;
  });
  expect(session.destroy).toHaveBeenCalledOnce();
  expect(hook.current.voiceModelSetup).toEqual({
    phase: 'ready',
    message: 'Chrome on-device AI audio input is ready',
  });

  act(() => hook.current.updateAiVoiceComments(false));
  expect(updateSettings).toHaveBeenLastCalledWith({ ...settings, aiVoiceComments: false });
  expect(hook.current.voiceModelSetup).toBeUndefined();
});

it('pre-warms the session when warm is enabled and disposes it when turned off', () => {
  const { hook, settings, updateSettings, onPartial, onTranscript, onCancel, transcriber, warm, dispose } = setup({
    warm: true,
  });
  expect(warm).toHaveBeenCalledOnce();
  hook.render({
    settings,
    updateSettings,
    selectedText: '',
    warm: false,
    onPartial,
    onTranscript,
    onCancel,
    transcriber,
  });
  expect(dispose).toHaveBeenCalled();
});

it('records audio, releases the microphone on stop, streams partials, and delivers the transcript', async () => {
  const mic = stubMicrophone();
  const { transcriber, prepared } = makeTranscriber({
    transcribe: async (_audio, _context, options) => {
      options?.onPartial?.('Check this');
      return 'Check this figure caption.';
    },
  });
  const { hook, onPartial, onTranscript } = setup({ transcriber });

  await act(async () => {
    await hook.current.startRecording();
  });
  expect(mic.request).toHaveBeenCalledWith({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  expect(hook.current.voiceState.phase).toBe('recording');

  await act(async () => {
    hook.current.stopAndTranscribe();
    await Promise.resolve();
  });
  expect(mic.stop).toHaveBeenCalledOnce();
  expect(prepared.transcribe).toHaveBeenCalledWith(
    expect.any(Blob),
    { selectedText: 'Figure 2 shows the baseline curve.' },
    expect.objectContaining({ signal: expect.any(AbortSignal), onPartial: expect.any(Function) }),
  );
  expect(prepared.destroy).toHaveBeenCalledOnce();
  expect(onPartial).toHaveBeenCalledExactlyOnceWith('Check this');
  expect(onTranscript).toHaveBeenCalledExactlyOnceWith('Check this figure caption.');
  expect(hook.current.voiceState).toEqual({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0 });
});

it('reports microphone permission errors and missing browser recording support cleanly', async () => {
  vi.stubGlobal('AudioContext', undefined);
  vi.stubGlobal('MediaRecorder', undefined);
  const first = setup();
  await act(async () => {
    await first.hook.current.startRecording();
  });
  expect(first.hook.current.voiceState.error).toBe('Microphone recording is unavailable in this browser.');

  const denied = new Error('Permission denied');
  denied.name = 'NotAllowedError';
  stubMicrophone(async () => {
    throw denied;
  });
  const second = setup();
  await act(async () => {
    await second.hook.current.startRecording();
  });
  expect(second.hook.current.voiceState.error).toContain('Microphone permission was denied');
  expect(second.prepared.destroy).toHaveBeenCalledOnce();
});

it('ignores a late permission rejection after release and a new recording', async () => {
  const permission = deferred<MediaStream>();
  const mic = stubMicrophone();
  mic.request.mockReturnValueOnce(permission.promise);
  const { hook } = setup();
  let first!: Promise<void>;
  act(() => {
    first = hook.current.startRecording();
    hook.current.stopAndTranscribe();
  });
  expect(hook.current.voiceState.phase).toBe('idle');
  await act(async () => {
    await hook.current.startRecording();
  });
  await act(async () => {
    permission.reject(new Error('Delayed refusal'));
    await first;
  });
  expect(hook.current.voiceState.phase).toBe('recording');
  expect(mic.stop).not.toHaveBeenCalled();
});

it('cancels recording cleanly without invoking transcription or leaving mic tracks open', async () => {
  const mic = stubMicrophone();
  const { hook, onTranscript, prepared } = setup();

  await act(async () => {
    await hook.current.startRecording();
  });
  expect(hook.current.voiceState.phase).toBe('recording');

  await act(async () => {
    hook.current.cancelVoice();
    await Promise.resolve();
  });
  expect(mic.stop).toHaveBeenCalled();
  expect(prepared.transcribe).not.toHaveBeenCalled();
  expect(prepared.destroy).toHaveBeenCalledOnce();
  expect(onTranscript).not.toHaveBeenCalled();
  expect(hook.current.voiceState).toEqual({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0 });
});

it('reports empty transcripts without calling onTranscript and recognizes the Alt+V shortcut', async () => {
  stubMicrophone();
  const { transcriber } = makeTranscriber({ transcribe: async () => '' });
  const { hook, onTranscript } = setup({ transcriber });

  await act(async () => {
    await hook.current.startRecording();
  });
  await act(async () => {
    hook.current.stopAndTranscribe();
    await Promise.resolve();
  });
  expect(onTranscript).not.toHaveBeenCalled();
  expect(hook.current.voiceState.error).toBe('No speech was detected in the recording.');

  expect(isVoiceShortcutKey(new KeyboardEvent('keydown', { altKey: true, code: 'KeyV', key: '√' }))).toBe(true);
  expect(isVoiceShortcutKey(new KeyboardEvent('keydown', { ctrlKey: true, code: 'KeyV', key: 'v' }))).toBe(false);
  expect(
    isVoiceShortcutKey(new KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyV', key: 'V' })),
  ).toBe(false);
});
