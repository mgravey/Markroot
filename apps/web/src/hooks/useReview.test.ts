// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { createReviewDraft } from '@markroot/review';
import { MemoryWorkspace } from '@markroot/workspace';
import { attributeReviewChangesInWorker, createReviewDraftInWorker } from '../workers/review-client.js';
import { ScrollStore } from './scroll-store.js';
import { useReview } from './useReview.js';
import { deferred, mountHook } from './hook-test-utils.js';

vi.mock('../workers/review-client.js', () => ({
  createReviewDraftInWorker: vi.fn(),
  attributeReviewChangesInWorker: vi.fn(),
}));

function setup(overrides: Partial<Parameters<typeof useReview>[0]> = {}) {
  const session = new DocumentSession(workspacePath('a.md'), 'text');
  const git = {
    readFileAtRef: vi.fn().mockResolvedValue('text'),
    fingerprint: vi.fn().mockResolvedValue('fp'),
    branches: vi.fn().mockResolvedValue(['agent/edit']),
    history: vi.fn().mockResolvedValue([]),
  };
  const options: Parameters<typeof useReview>[0] = {
    git: git as unknown as Parameters<typeof useReview>[0]['git'],
    workspace: undefined,
    snapshot: session.snapshot(),
    getSnapshot: () => session.snapshot(),
    scroll: new ScrollStore(),
    setSelection: vi.fn(),
    setSourceCursorTarget: vi.fn(),
    applySource: vi.fn(),
    setNotice: vi.fn(),
    reportError: vi.fn(),
    onOpened: vi.fn(),
    onApplied: vi.fn(),
    ...overrides,
  };
  return { hook: mountHook(useReview, options), options, session, git };
}

describe('review lifecycle', () => {
  it('aborts the previous worker comparison and cancels outstanding work on unmount', async () => {
    const started = [deferred<AbortSignal>(), deferred<AbortSignal>()];
    let index = 0;
    vi.mocked(createReviewDraftInWorker).mockImplementation(
      (_base, _compare, _fingerprint, options) =>
        new Promise((_resolve, reject) => {
          const signal = options!.signal!;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          started[index++]!.resolve(signal);
        }),
    );
    const { hook, options } = setup();
    const first = hook.current.compare('first');
    const firstSignal = await started[0]!.promise;
    const second = hook.current.compare('second');
    const secondSignal = await started[1]!.promise;
    expect(firstSignal.aborted).toBe(true);
    hook.unmount();
    expect(secondSignal.aborted).toBe(true);
    await Promise.all([first, second]);
    expect(options.reportError).not.toHaveBeenCalled();
    expect(options.onOpened).not.toHaveBeenCalled();
  });

  it('reports too-large comparisons before considering an empty changes array', async () => {
    vi.mocked(createReviewDraftInWorker).mockResolvedValue({ tooLarge: true, changes: [] } as unknown as Awaited<
      ReturnType<typeof createReviewDraftInWorker>
    >);
    const { hook, options } = setup();
    await act(async () => {
      await hook.current.compare('large');
    });
    expect(options.setNotice).toHaveBeenLastCalledWith(expect.stringContaining('too large to review inline'));
    expect(options.onOpened).not.toHaveBeenCalled();
    hook.unmount();
  });
});

describe('agent branch review', () => {
  const path = workspacePath('a.md');

  it('opens another document and shares the UI decision and apply flow', async () => {
    const target = workspacePath('b.qmd');
    const base = 'Alpha stays here. Omega.\n';
    const proposal = 'Beta stays here. Delta.\n';
    let session = new DocumentSession(path, 'Original document');
    const workspace = new MemoryWorkspace({ [target]: base });
    const { hook, git, options } = setup({ workspace, getSnapshot: () => session.snapshot() });
    git.readFileAtRef.mockResolvedValueOnce(base).mockResolvedValueOnce(proposal);
    vi.mocked(createReviewDraftInWorker).mockResolvedValue(createReviewDraft(base, proposal, 'fp'));
    vi.mocked(attributeReviewChangesInWorker).mockResolvedValue(new Map());
    const open = vi.fn(async () => {
      hook.current.reset();
      session = new DocumentSession(target, base);
      return true;
    });
    try {
      let id: number | undefined;
      await act(async () => {
        ({ id } = await hook.current.startAgentReview('agent/edit', target, open));
      });
      hook.render({ ...options, snapshot: session.snapshot() });
      expect(open).toHaveBeenCalledOnce();
      expect(git.readFileAtRef.mock.calls.slice(0, 2)).toEqual([
        [target, 'HEAD'],
        [target, 'refs/heads/agent/edit'],
      ]);
      expect(options.onOpened).toHaveBeenCalledOnce();
      expect(hook.current.reviewProgress).toEqual({
        id,
        branch: 'agent/edit',
        path: target,
        pending: 2,
        accepted: 0,
        rejected: 0,
      });
      await expect(hook.current.startAgentReview('agent/edit', target, open)).rejects.toMatchObject({ code: 'busy' });

      act(() => hook.current.decideAll('reject'));
      act(() => hook.current.decide(hook.current.review!.changes[0]!.id, 'accept'));
      expect(hook.current.reviewProgress).toMatchObject({ pending: 0, accepted: 1, rejected: 1 });
      expect(options.applySource).not.toHaveBeenCalled();
      await act(async () => hook.current.apply());
      expect(options.applySource).toHaveBeenCalledWith('Beta stays here. Omega.\n', 'review');
      expect(await workspace.readFile(target)).toBe(base);
      expect(hook.current.reviewProgress).toBeNull();
      expect(hook.current.lastReview).toEqual({
        id,
        branch: 'agent/edit',
        path: target,
        pending: 0,
        accepted: 1,
        rejected: 1,
        status: 'applied',
      });
      act(() => hook.current.reset('folder'));
      expect(hook.current.lastReview).toBeNull();
    } finally {
      hook.unmount();
    }
  });

  it('refuses missing branches, dirty documents and concurrent requests before opening another document', async () => {
    const { hook, git, session } = setup();
    const open = vi.fn(async () => true);
    const branches = deferred<string[]>();
    git.branches.mockReturnValueOnce(branches.promise);
    const first = hook.current.startAgentReview('missing', path, open);
    await expect(hook.current.startAgentReview('agent/edit', path, open)).rejects.toMatchObject({ code: 'busy' });
    await act(async () => {
      branches.resolve(['agent/edit']);
      await expect(first).rejects.toMatchObject({ code: 'branch-not-found' });
    });
    session.replace('Unsaved edit');
    await expect(hook.current.startAgentReview('agent/edit', workspacePath('b.qmd'), open)).rejects.toMatchObject({
      code: 'unsaved-changes',
    });
    expect(open).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('refuses a folder without Git and leaves no active state for an empty comparison', async () => {
    const { hook, options } = setup();
    const open = vi.fn(async () => true);
    vi.mocked(createReviewDraftInWorker).mockResolvedValue(createReviewDraft('text', 'text', 'fp'));
    await act(async () => {
      await expect(hook.current.startAgentReview('agent/edit', path, open)).rejects.toMatchObject({
        code: 'no-changes',
      });
    });
    expect(hook.current.reviewProgress).toBeNull();
    expect(hook.current.lastReview).toBeNull();
    hook.render({ ...options, git: undefined });
    await expect(hook.current.startAgentReview('agent/edit', path, open)).rejects.toMatchObject({ code: 'no-git' });
    expect(open).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('records cancellation from the existing review UI', async () => {
    const { hook } = setup();
    vi.mocked(createReviewDraftInWorker).mockResolvedValue(createReviewDraft('text', 'revision', 'fp'));
    vi.mocked(attributeReviewChangesInWorker).mockResolvedValue(new Map());
    await act(async () => hook.current.compare('agent/edit'));
    const progress = hook.current.reviewProgress;
    expect(progress).toMatchObject({ branch: 'agent/edit', path, pending: 1 });
    act(() => hook.current.reset());
    expect(hook.current.reviewProgress).toBeNull();
    expect(hook.current.lastReview).toEqual({ ...progress, status: 'cancelled' });
    hook.unmount();
  });
});
