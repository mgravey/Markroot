// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { IsomorphicGitRepository, type GitCommitCandidate } from '@markroot/git';
import { defaultSettings } from '@markroot/settings';
import { MemoryWorkspace } from '@markroot/workspace';
import { deferred, mountHook } from './hook-test-utils.js';
import { useAiCommit } from './useAiCommit.js';

const path = workspacePath('chapter.md');
const snapshot = new DocumentSession(path, 'New paragraph').snapshot();
const candidate: GitCommitCandidate = {
  openPath: path,
  paths: [path],
  diff: 'diff --git a/chapter.md b/chapter.md\n@@ -1 +1 @@\n-Old paragraph\n+New paragraph',
  repositoryFingerprint: 'fingerprint',
  openFileOid: 'file',
  diffOid: 'diff',
};
const author = { actorId: 'ada', displayName: 'Ada', email: 'ada@example.test' };
const response = JSON.stringify({
  type: 'docs',
  scope: 'chapter',
  subject: 'update the paragraph',
  body: 'Clarify the introduction.',
});
const proposal = { subject: 'docs(chapter): update the paragraph', body: 'Clarify the introduction.' };

afterEach(() => vi.unstubAllGlobals());

function modelSession(contextWindow = 20_000) {
  return {
    contextUsage: 0,
    contextWindow,
    measureContextUsage: vi
      .fn<ChromeLanguageModelSession['measureContextUsage']>()
      .mockImplementation(async (input) => input.length),
    prompt: vi.fn<ChromeLanguageModelSession['prompt']>().mockResolvedValue(response),
    destroy: vi.fn(),
  };
}

function stubModel(
  session: ChromeLanguageModelSession = modelSession(),
  availability: ChromeLanguageModelAvailability = 'available',
) {
  const model = {
    availability: vi.fn<ChromeLanguageModelFactory['availability']>().mockResolvedValue(availability),
    create: vi.fn<ChromeLanguageModelFactory['create']>().mockResolvedValue(session),
  };
  vi.stubGlobal('LanguageModel', model);
  return model;
}

function setup(overrides: Partial<Parameters<typeof useAiCommit>[0]> = {}) {
  const git = new IsomorphicGitRepository(new MemoryWorkspace());
  const prepareCandidate = vi.spyOn(git, 'prepareCommitCandidate').mockResolvedValue(candidate);
  const commitCandidate = vi.spyOn(git, 'commitCandidate').mockResolvedValue('abcdef0123456789');
  const callbacks = {
    updateSettings: vi.fn(),
    saveDocument: vi.fn<Parameters<typeof useAiCommit>[0]['saveDocument']>().mockResolvedValue(snapshot),
    setNotice: vi.fn(),
    openGitPanel: vi.fn(),
    onCommitted: vi.fn(),
  };
  const settings = { ...defaultSettings(), aiCommitSuggestions: true, profile: author };
  const hook = mountHook(useAiCommit, { git, commentStore: undefined, settings, ...callbacks, ...overrides });
  let mounted = true;
  function unmount() {
    if (!mounted) return;
    mounted = false;
    hook.unmount();
  }
  onTestFinished(unmount);
  return { hook, unmount, settings, prepareCandidate, commitCandidate, ...callbacks };
}

it('reports a missing Prompt API in setup and saves without creating a commit', async () => {
  vi.stubGlobal('LanguageModel', undefined);
  const { hook, openGitPanel, saveDocument, commitCandidate, updateSettings, settings } = setup();
  await act(async () => hook.current.updateAiCommitSuggestions(true));
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith(settings);
  expect(hook.current.aiModelSetup).toEqual({ phase: 'unavailable', message: 'Chrome on-device AI is unavailable.' });
  expect(hook.current.aiErrorNotice).toBe('Chrome on-device AI is unavailable.');

  await act(async () => hook.current.explicitSave());
  expect(saveDocument).toHaveBeenCalledOnce();
  expect(openGitPanel).toHaveBeenCalledOnce();
  expect(hook.current.aiErrorNotice).toBe('AI-generated commit message unavailable; no commit was created.');
  expect(hook.current.commitDialog).toBeUndefined();
  expect(commitCandidate).not.toHaveBeenCalled();

  act(() => hook.current.updateAiCommitSuggestions(false));
  expect(updateSettings).toHaveBeenLastCalledWith({ ...settings, aiCommitSuggestions: false });
  expect(hook.current.aiModelSetup).toBeUndefined();
  expect(hook.current.aiErrorNotice).toBeUndefined();
});

it('reports model download progress and releases the setup session when ready', async () => {
  const session = modelSession();
  const model = stubModel(session, 'downloadable');
  const creation = deferred<ChromeLanguageModelSession>();
  const monitoring = deferred<EventTarget>();
  model.create.mockImplementationOnce((options) => {
    const monitor = new EventTarget();
    options?.monitor?.(monitor);
    monitoring.resolve(monitor);
    return creation.promise;
  });
  const { hook } = setup();
  act(() => hook.current.updateAiCommitSuggestions(true));
  expect(hook.current.aiModelSetup?.phase).toBe('checking');
  let monitor!: EventTarget;
  await act(async () => {
    monitor = await monitoring.promise;
  });
  expect(hook.current.aiModelSetup?.phase).toBe('downloading');
  act(() => {
    monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: 0.42 }));
  });
  expect(hook.current.aiModelSetup).toEqual({
    phase: 'downloading',
    message: 'Chrome is downloading the on-device AI model',
    loaded: 0.42,
  });
  await act(async () => {
    creation.resolve(session);
  });
  expect(hook.current.aiModelSetup).toEqual({ phase: 'ready', message: 'Chrome on-device AI is downloaded and ready' });
  expect(session.destroy).toHaveBeenCalledOnce();
  expect(session.prompt).not.toHaveBeenCalled();
});

it('surfaces Chrome session-creation failures in model setup', async () => {
  const model = stubModel();
  model.create.mockRejectedValueOnce(new Error('Model component failed'));
  const { hook } = setup();

  await act(async () => hook.current.updateAiCommitSuggestions(true));
  const message = 'Chrome could not prepare the on-device AI model: Model component failed';
  expect(hook.current.aiModelSetup).toEqual({ phase: 'unavailable', message });
  expect(hook.current.aiErrorNotice).toBe(message);
});

it('saves before preparing a diff, shows an editable proposal, and commits the accepted message', async () => {
  const session = modelSession();
  const model = stubModel(session);
  const completion = deferred<string>();
  const saved = deferred<typeof snapshot>();
  const { hook, saveDocument, prepareCandidate, commitCandidate, setNotice, onCommitted, openGitPanel } = setup();
  saveDocument.mockReturnValueOnce(saved.promise);
  commitCandidate.mockReturnValueOnce(completion.promise);

  let pending!: Promise<void>;
  act(() => {
    pending = hook.current.explicitSave();
  });
  expect(hook.current.commitDialog?.phase).toBe('preparing');
  expect(prepareCandidate).not.toHaveBeenCalled();
  await act(async () => {
    saved.resolve(snapshot);
    await pending;
  });
  expect(prepareCandidate).toHaveBeenCalledExactlyOnceWith(path, undefined);
  expect(hook.current.commitDialog).toEqual({ phase: 'ready', candidate, proposal });
  expect(session.prompt).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(candidate.diff),
    expect.objectContaining({
      signal: model.create.mock.calls[0]?.[0]?.signal,
      responseConstraint: expect.any(Object),
    }),
  );
  expect(commitCandidate).not.toHaveBeenCalled();

  act(() => hook.current.changeProposal({ subject: '  docs: revise chapter  ', body: '  Clarify the evidence.  ' }));
  act(() => {
    pending = hook.current.acceptAiCommit();
  });
  expect(hook.current.commitDialog?.phase).toBe('committing');
  expect(commitCandidate).toHaveBeenCalledExactlyOnceWith(
    candidate,
    'docs: revise chapter\n\nClarify the evidence.',
    author,
  );
  await act(async () => {
    completion.resolve('abcdef0123456789');
    await pending;
  });
  expect(hook.current.commitDialog).toBeUndefined();
  expect(setNotice).toHaveBeenCalledExactlyOnceWith('Committed abcdef01.');
  expect(onCommitted).toHaveBeenCalledOnce();
  expect(openGitPanel).not.toHaveBeenCalled();
  expect(session.destroy).toHaveBeenCalledOnce();
});

it('closes a rejected generation and reports that no commit was made', async () => {
  const session = modelSession();
  session.prompt.mockRejectedValueOnce(new DOMException('Prompt rejected', 'OperationError'));
  stubModel(session);
  const { hook, openGitPanel, commitCandidate } = setup();

  await act(async () => hook.current.explicitSave());
  expect(hook.current.commitDialog).toBeUndefined();
  expect(hook.current.aiErrorNotice).toBe('AI-generated commit message unavailable; no commit was created.');
  expect(openGitPanel).toHaveBeenCalledOnce();
  expect(commitCandidate).not.toHaveBeenCalled();
  expect(session.destroy).toHaveBeenCalledOnce();
});

it('summarizes an oversized candidate by file and proposes a commit from those summaries', async () => {
  const session = modelSession(1_100);
  session.prompt.mockImplementation(async (input) => {
    if (typeof input === 'string' && input.startsWith('Summarize')) {
      const file = input.includes('chapter.md') ? 'chapter' : 'appendix';
      return JSON.stringify({ summary: `Update the ${file} references.` });
    }
    return response;
  });
  stubModel(session);
  const { hook, prepareCandidate, commitCandidate } = setup();
  const sections = ['chapter.md', 'appendix.md'].map(
    (file) => `diff --git a/${file} b/${file}\n@@ -1,18 +1,18 @@\n${'+Add one supporting source\n'.repeat(14)}`,
  );
  const largeCandidate = { ...candidate, diff: sections.join('\n') };
  prepareCandidate.mockResolvedValueOnce(largeCandidate);

  await act(async () => hook.current.explicitSave());
  expect(hook.current.commitDialog).toEqual({ phase: 'ready', candidate: largeCandidate, proposal });
  const inputs = session.prompt.mock.calls.map(([input]) => input);
  expect(inputs).toHaveLength(3);
  expect(inputs[0]).toContain(sections[0]!.trim());
  expect(inputs[0]).not.toContain('appendix.md');
  expect(inputs[1]).toContain(sections[1]!.trim());
  expect(inputs[1]).not.toContain('chapter.md');
  expect(inputs[2]).toContain('Update the chapter references.\nUpdate the appendix references.');
  expect(inputs[2]).not.toContain('+Add one supporting source');
  expect(commitCandidate).not.toHaveBeenCalled();
});

it('regenerates using the same diff and reports a Git error if accepting it fails', async () => {
  const first = modelSession();
  const second = modelSession();
  second.prompt.mockResolvedValueOnce(
    JSON.stringify({ type: 'docs', scope: '', subject: 'clarify the source', body: '' }),
  );
  const model = stubModel(first);
  model.create.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const { hook, saveDocument, prepareCandidate, commitCandidate, onCommitted, openGitPanel } = setup();

  await act(async () => hook.current.explicitSave());
  await act(async () => hook.current.regenerateCommitProposal());
  expect(saveDocument).toHaveBeenCalledOnce();
  expect(prepareCandidate).toHaveBeenCalledOnce();
  expect(first.destroy).toHaveBeenCalledOnce();
  expect(second.prompt.mock.calls[0]?.[0]).toContain(candidate.diff);
  expect(hook.current.commitDialog?.proposal).toEqual({ subject: 'docs: clarify the source', body: '' });

  commitCandidate.mockRejectedValueOnce(new Error('The candidate is stale'));
  await act(async () => hook.current.acceptAiCommit());
  expect(commitCandidate).toHaveBeenCalledExactlyOnceWith(candidate, 'docs: clarify the source', author);
  expect(hook.current.commitDialog).toBeUndefined();
  expect(hook.current.aiErrorNotice).toBe('The candidate is stale');
  expect(openGitPanel).toHaveBeenCalledOnce();
  expect(onCommitted).not.toHaveBeenCalled();
  expect(second.destroy).toHaveBeenCalledOnce();
});

it('aborts setup and generation on unmount and destroys the active and late sessions', async () => {
  const generating = modelSession();
  const late = modelSession();
  const promptStarted = deferred<AbortSignal>();
  const setupStarted = deferred<AbortSignal>();
  const setupSession = deferred<ChromeLanguageModelSession>();
  generating.prompt.mockImplementation((_input, options) => {
    const signal = options?.signal;
    if (!signal) throw new Error('Expected the prompt abort signal');
    promptStarted.resolve(signal);
    return new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const model = stubModel(generating);
  model.create.mockResolvedValueOnce(generating).mockImplementationOnce((options) => {
    const signal = options?.signal;
    if (!signal) throw new Error('Expected the setup abort signal');
    setupStarted.resolve(signal);
    return setupSession.promise;
  });
  const { hook, unmount, openGitPanel, commitCandidate } = setup();
  let pending!: Promise<void>;
  let generationSignal!: AbortSignal;
  let setupSignal!: AbortSignal;
  await act(async () => {
    pending = hook.current.explicitSave();
    generationSignal = await promptStarted.promise;
  });
  await act(async () => {
    hook.current.updateAiCommitSuggestions(true);
    setupSignal = await setupStarted.promise;
  });

  unmount();
  expect(generationSignal.aborted).toBe(true);
  expect(setupSignal.aborted).toBe(true);
  expect(generating.destroy).toHaveBeenCalledOnce();
  await act(async () => {
    setupSession.resolve(late);
    await pending;
  });
  expect(late.destroy).toHaveBeenCalledOnce();
  expect(openGitPanel).not.toHaveBeenCalled();
  expect(commitCandidate).not.toHaveBeenCalled();
});

it('keeps a newer proposal when a cancelled candidate lookup finishes without changes', async () => {
  const first = modelSession();
  const second = modelSession();
  const model = stubModel(first);
  model.create.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const lookup = deferred<GitCommitCandidate | undefined>();
  const lookupStarted = deferred();
  const { hook, prepareCandidate, setNotice, commitCandidate } = setup();
  prepareCandidate.mockImplementationOnce(() => {
    lookupStarted.resolve();
    return lookup.promise;
  });
  let cancelled!: Promise<void>;
  await act(async () => {
    cancelled = hook.current.explicitSave();
    await lookupStarted.promise;
  });

  act(() => hook.current.cancelAiCommit());
  expect(hook.current.commitDialog).toBeUndefined();
  expect(setNotice).toHaveBeenCalledExactlyOnceWith('AI commit message generation cancelled; no commit was created.');
  await act(async () => hook.current.explicitSave());
  expect(hook.current.commitDialog?.phase).toBe('ready');

  await act(async () => {
    lookup.resolve(undefined);
    await cancelled;
  });
  expect(hook.current.commitDialog).toEqual({ phase: 'ready', candidate, proposal });
  expect(first.destroy).toHaveBeenCalledOnce();
  expect(second.destroy).not.toHaveBeenCalled();
  expect(commitCandidate).not.toHaveBeenCalled();
});
