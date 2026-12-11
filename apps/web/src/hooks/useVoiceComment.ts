import { useEffect, useMemo, useRef, useState } from 'react';
import { errorName, isAbortError } from '@markroot/core';
import type { MarkrootSettings } from '@markroot/settings';
import type { AiModelSetupState } from '../panels/SettingsPanel.js';
import {
  AudioChunkAccumulator,
  TARGET_SAMPLE_RATE,
  createMonoAudioBuffer,
  downsampleMono,
  supportsPcmAudioCapture,
} from '../voice-audio.js';
import {
  ChromeVoiceCommentTranscriber,
  preferredAudioMimeType,
  supportsVoiceRecording,
  type PreparedVoiceCommentTranscriber,
  type VoiceAudioInput,
  type VoiceCommentTranscriber,
} from '../voice-comment.js';
import { useEvent } from './useEvent.js';

export interface VoiceCommentUiState {
  readonly phase: 'idle' | 'starting' | 'recording' | 'transcribing';
  readonly elapsedSeconds: number;
  readonly prefilledChunks: number;
  readonly message?: string;
  readonly error?: string;
}

const IDLE_STATE: VoiceCommentUiState = { phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0 };
const MAX_RECORDING_SECONDS = 60;

export function isVoiceShortcutKey(event: KeyboardEvent): boolean {
  return (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.code === 'KeyV' || event.key.toLowerCase() === 'v')
  );
}

export function voiceShortcutHint(): string {
  const mac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
  return mac ? '⌥V' : 'Alt+V';
}

interface Options {
  readonly settings: MarkrootSettings;
  readonly updateSettings: (next: MarkrootSettings) => void;
  readonly selectedText: string;
  /** Pre-warm a reusable Gemini Nano session while the Comments panel is open. */
  readonly warm?: boolean;
  readonly onPartial?: (partial: string) => void;
  readonly onTranscript: (text: string) => void;
  readonly onCancel?: () => void;
  readonly transcriber?: VoiceCommentTranscriber;
}

interface PcmCapture {
  readonly context: AudioContext;
  readonly source: MediaStreamAudioSourceNode;
  readonly processor: ScriptProcessorNode;
  readonly gain: GainNode;
  readonly accumulator: AudioChunkAccumulator;
  readonly pendingAppends: Promise<unknown>[];
}

interface ActiveCapture {
  readonly controller: AbortController;
  readonly preparation: Promise<PreparedVoiceCommentTranscriber>;
  readonly selectedText: string;
  awaitingMicrophone: boolean;
  stream?: MediaStream | undefined;
  recorder?: MediaRecorder | undefined;
  pcm?: PcmCapture | undefined;
  chunks: Blob[];
  timer?: number | undefined;
  stoppedByCancel: boolean;
  streamedPartial: boolean;
}

/** Optional microphone capture and local Gemini Nano audio transcription for review comments. */
export function useVoiceComment({
  settings,
  updateSettings,
  selectedText,
  warm = false,
  onPartial,
  onTranscript,
  onCancel,
  transcriber,
}: Options) {
  const engine = useMemo(() => transcriber ?? new ChromeVoiceCommentTranscriber(), [transcriber]);
  const [voiceModelSetup, setVoiceModelSetup] = useState<AiModelSetupState>();
  const [voiceState, setVoiceState] = useState<VoiceCommentUiState>(IDLE_STATE);
  const setupController = useRef<AbortController | undefined>(undefined);
  const capture = useRef<ActiveCapture | undefined>(undefined);

  // Pre-warm a reusable base session while Comments is open and voice comments are enabled.
  useEffect(() => {
    if (!settings.aiVoiceComments || !warm) {
      engine.dispose?.();
      return;
    }
    const controller = new AbortController();
    void engine.warm?.({ signal: controller.signal }).catch(() => undefined);
    return () => {
      controller.abort();
      engine.dispose?.();
    };
  }, [engine, settings.aiVoiceComments, warm]);

  const teardownPcm = useEvent((pcm: PcmCapture | undefined) => {
    if (!pcm) return;
    pcm.processor.onaudioprocess = null;
    try {
      pcm.source.disconnect();
      pcm.processor.disconnect();
      pcm.gain.disconnect();
    } catch {
      // Ignore disconnect errors during teardown.
    }
    void pcm.context.close().catch(() => undefined);
  });

  const releaseCapture = useEvent((active: ActiveCapture, cancel: boolean) => {
    if (active.timer !== undefined) {
      window.clearInterval(active.timer);
      active.timer = undefined;
    }
    if (cancel) {
      active.stoppedByCancel = true;
      active.controller.abort();
      if (active.pcm) {
        teardownPcm(active.pcm);
        active.pcm = undefined;
      }
      if (active.recorder && active.recorder.state !== 'inactive') {
        try {
          active.recorder.stop();
        } catch {
          // Ignore recorder stop errors during teardown.
        }
      }
      stopTracks(active.stream);
      active.stream = undefined;
      void active.preparation.then(
        (session) => session.destroy(),
        () => undefined,
      );
      if (capture.current === active) capture.current = undefined;
    }
  });

  const cancelVoice = useEvent(() => {
    const active = capture.current;
    const hadPartial = active?.streamedPartial ?? false;
    if (active) releaseCapture(active, true);
    setVoiceState(IDLE_STATE);
    if (hadPartial) onCancel?.();
  });

  useEffect(
    () => () => {
      setupController.current?.abort();
      setupController.current = undefined;
      if (capture.current) releaseCapture(capture.current, true);
      engine.dispose?.();
    },
    [engine, releaseCapture],
  );

  const updateAiVoiceComments = useEvent((enabled: boolean) => {
    updateSettings({ ...settings, aiVoiceComments: enabled });
    setupController.current?.abort();
    setupController.current = undefined;
    if (!enabled) {
      cancelVoice();
      engine.dispose?.();
      setVoiceModelSetup(undefined);
      return;
    }

    const controller = new AbortController();
    setupController.current = controller;
    setVoiceModelSetup({ phase: 'checking', message: 'Checking Chrome on-device AI audio support' });
    const preparation = engine.prepare({
      signal: controller.signal,
      onProgress(progress) {
        if (setupController.current !== controller) return;
        setVoiceModelSetup({
          phase: progress.phase === 'downloading' ? 'downloading' : 'checking',
          message: progress.message,
          ...(typeof progress.loaded === 'number' ? { loaded: progress.loaded } : {}),
        });
      },
    });
    void preparation
      .then((session) => {
        session.destroy();
        if (setupController.current !== controller) return;
        setupController.current = undefined;
        setVoiceModelSetup({ phase: 'ready', message: 'Chrome on-device AI audio input is ready' });
      })
      .catch((error) => {
        if (controller.signal.aborted || setupController.current !== controller) return;
        setupController.current = undefined;
        setVoiceModelSetup({ phase: 'unavailable', message: voiceErrorMessage(error) });
      });
  });

  const runTranscription = useEvent(
    async (
      active: ActiveCapture,
      resolveAudio: (session: PreparedVoiceCommentTranscriber) => VoiceAudioInput | undefined,
      pendingAppends: readonly Promise<unknown>[] = [],
    ) => {
      if (active.stoppedByCancel || active.controller.signal.aborted) return;
      let session: PreparedVoiceCommentTranscriber | undefined;
      try {
        session = await active.preparation;
        if (pendingAppends.length > 0) await Promise.allSettled(pendingAppends);
        if (active.stoppedByCancel || active.controller.signal.aborted) {
          session.destroy();
          return;
        }
        const audio = resolveAudio(session);
        const transcript = await session.transcribe(
          audio,
          active.selectedText ? { selectedText: active.selectedText } : {},
          {
            signal: active.controller.signal,
            onProgress(progress) {
              if (capture.current !== active || active.stoppedByCancel) return;
              setVoiceState((current) => ({ ...current, phase: 'transcribing', message: progress.message }));
            },
            onPartial(partial) {
              if (capture.current !== active || active.stoppedByCancel) return;
              active.streamedPartial = true;
              onPartial?.(partial);
            },
          },
        );
        if (active.stoppedByCancel || active.controller.signal.aborted || capture.current !== active) return;
        capture.current = undefined;
        if (!transcript) {
          if (active.streamedPartial) onCancel?.();
          setVoiceState({
            phase: 'idle',
            elapsedSeconds: 0,
            prefilledChunks: 0,
            error: 'No speech was detected in the recording.',
          });
          return;
        }
        setVoiceState(IDLE_STATE);
        onTranscript(transcript);
      } catch (error) {
        if (active.stoppedByCancel || active.controller.signal.aborted || isAbortError(error)) return;
        if (capture.current === active) capture.current = undefined;
        if (active.streamedPartial) onCancel?.();
        setVoiceState({
          phase: 'idle',
          elapsedSeconds: 0,
          prefilledChunks: 0,
          error: voiceErrorMessage(error),
        });
      } finally {
        session?.destroy();
      }
    },
  );

  const stopAndTranscribe = useEvent(() => {
    const active = capture.current;
    if (!active || active.stoppedByCancel) return;
    // A held shortcut can be released before getUserMedia resolves. Discard its eventual stream.
    if (active.awaitingMicrophone) return cancelVoice();

    if (active.pcm) {
      const pcm = active.pcm;
      active.pcm = undefined;
      releaseCapture(active, false);
      stopTracks(active.stream);
      active.stream = undefined;
      pcm.processor.onaudioprocess = null;
      const { tail, combined } = pcm.accumulator.finish();
      const tailBuffer = tail.length > 0 ? createMonoAudioBuffer(tail, TARGET_SAMPLE_RATE, pcm.context) : undefined;
      const combinedBuffer =
        combined.length > 0 ? createMonoAudioBuffer(combined, TARGET_SAMPLE_RATE, pcm.context) : undefined;
      teardownPcm(pcm);
      setVoiceState((current) => ({
        phase: 'transcribing',
        elapsedSeconds: current.elapsedSeconds,
        prefilledChunks: current.prefilledChunks,
        message: 'Transcribing voice comment locally',
      }));
      void runTranscription(
        active,
        (session) => (session.hasAppendedAudio ? tailBuffer : combinedBuffer),
        pcm.pendingAppends,
      );
      return;
    }

    if (!active.recorder || active.recorder.state === 'inactive') return;
    releaseCapture(active, false);
    setVoiceState((current) => ({
      phase: 'transcribing',
      elapsedSeconds: current.elapsedSeconds,
      prefilledChunks: current.prefilledChunks,
      message: 'Transcribing voice comment locally',
    }));
    try {
      active.recorder.stop();
    } catch (error) {
      stopTracks(active.stream);
      active.stream = undefined;
      releaseCapture(active, true);
      setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: voiceErrorMessage(error) });
    }
  });

  const startRecording = useEvent(async () => {
    if (!settings.aiVoiceComments || capture.current) return;
    if (!supportsVoiceRecording()) {
      setVoiceState({
        phase: 'idle',
        elapsedSeconds: 0,
        prefilledChunks: 0,
        error: 'Microphone recording is unavailable in this browser.',
      });
      return;
    }

    const controller = new AbortController();
    setVoiceState({
      phase: 'starting',
      elapsedSeconds: 0,
      prefilledChunks: 0,
      message: 'Requesting microphone access',
    });

    const preparation = engine.prepare({
      signal: controller.signal,
      onProgress(progress) {
        if (capture.current?.controller !== controller) return;
        setVoiceState((current) =>
          current.phase === 'transcribing' ? { ...current, message: progress.message } : current,
        );
      },
    });
    // Prevent unhandled rejection if mic capture fails before stopAndTranscribe awaits preparation.
    void preparation.catch(() => undefined);

    const active: ActiveCapture = {
      controller,
      preparation,
      selectedText,
      awaitingMicrophone: true,
      chunks: [],
      stoppedByCancel: false,
      streamedPartial: false,
    };
    capture.current = active;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      if (capture.current !== active || active.stoppedByCancel) return;
      releaseCapture(active, true);
      if (isAbortError(error)) {
        setVoiceState(IDLE_STATE);
        return;
      }
      setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: microphoneErrorMessage(error) });
      return;
    }

    if (active.stoppedByCancel || controller.signal.aborted || capture.current !== active) {
      stopTracks(stream);
      return;
    }

    active.awaitingMicrophone = false;
    active.stream = stream;

    if (supportsPcmAudioCapture()) {
      try {
        const context = new AudioContext();
        const source = context.createMediaStreamSource(stream);
        const processor = context.createScriptProcessor(4096, 1, 1);
        const gain = context.createGain();
        gain.gain.value = 0;
        const pendingAppends: Promise<unknown>[] = [];
        const accumulator = new AudioChunkAccumulator((chunkSamples) => {
          if (active.stoppedByCancel || controller.signal.aborted) return;
          const buffer = createMonoAudioBuffer(chunkSamples, TARGET_SAMPLE_RATE, context);
          const appendTask = active.preparation.then(
            async (session) => {
              if (active.stoppedByCancel || controller.signal.aborted || !session.appendAudio) return;
              const ok = await session.appendAudio(buffer, { signal: controller.signal });
              if (ok && capture.current === active && !active.stoppedByCancel) {
                setVoiceState((current) => ({ ...current, prefilledChunks: current.prefilledChunks + 1 }));
              }
            },
            () => undefined,
          );
          pendingAppends.push(appendTask);
        }, TARGET_SAMPLE_RATE);

        processor.onaudioprocess = (event) => {
          if (active.stoppedByCancel || controller.signal.aborted) return;
          const input = event.inputBuffer.getChannelData(0);
          accumulator.push(downsampleMono(input, context.sampleRate, TARGET_SAMPLE_RATE));
        };
        source.connect(processor);
        processor.connect(gain);
        gain.connect(context.destination);
        active.pcm = { context, source, processor, gain, accumulator, pendingAppends };
      } catch (error) {
        releaseCapture(active, true);
        setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: voiceErrorMessage(error) });
        return;
      }
    } else {
      const mimeType = preferredAudioMimeType();
      let recorder: MediaRecorder;
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch (error) {
        releaseCapture(active, true);
        setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: voiceErrorMessage(error) });
        return;
      }

      active.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) active.chunks.push(event.data);
      };
      recorder.onerror = () => {
        stopTracks(active.stream);
        active.stream = undefined;
        releaseCapture(active, true);
        setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: 'Audio recording failed.' });
      };
      recorder.onstop = () => {
        stopTracks(active.stream);
        active.stream = undefined;
        if (active.stoppedByCancel || controller.signal.aborted) return;
        const resolvedType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(active.chunks, { type: resolvedType });
        active.chunks = [];
        void runTranscription(active, () => blob);
      };

      try {
        recorder.start();
      } catch (error) {
        releaseCapture(active, true);
        setVoiceState({ phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: voiceErrorMessage(error) });
        return;
      }
    }

    const startedAt = Date.now();
    setVoiceState({ phase: 'recording', elapsedSeconds: 0, prefilledChunks: 0, message: 'Listening…' });
    active.timer = window.setInterval(() => {
      if (capture.current !== active || active.stoppedByCancel) return;
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setVoiceState((current) => (current.phase === 'recording' ? { ...current, elapsedSeconds: elapsed } : current));
      if (elapsed >= MAX_RECORDING_SECONDS) stopAndTranscribe();
    }, 1000);
  });

  return {
    voiceModelSetup,
    voiceState,
    updateAiVoiceComments,
    startRecording,
    stopAndTranscribe,
    cancelVoice,
  };
}

function stopTracks(stream: MediaStream | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) track.stop();
}

function microphoneErrorMessage(error: unknown): string {
  const name = errorName(error);
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Allow microphone access for this site to dictate comments.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError') {
    return 'The microphone is already in use or could not be opened.';
  }
  return voiceErrorMessage(error);
}

function voiceErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
