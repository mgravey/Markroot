// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { IsomorphicGitRepository, type GitFileStatus } from '@markroot/git';
import { MemoryWorkspace } from '@markroot/workspace';
import { button, changeValue, click, field, mountUi } from '../../test/ui-test-utils.js';
import { GitPanel } from './GitPanel.js';

const modified = workspacePath('chapter.md');
const staged = workspacePath('outline.md');
const unchanged = workspacePath('glossary.md');

function setup(overrides: Partial<ComponentProps<typeof GitPanel>> = {}) {
  const git = new IsomorphicGitRepository(new MemoryWorkspace());
  const diff = ['--- a/chapter.md', '+++ b/chapter.md', '+New paragraph'].join('\n');
  const readDiff = vi.spyOn(git, 'diff').mockResolvedValue(diff);
  const props = {
    git,
    error: undefined,
    status: [
      { path: modified, head: 1, workdir: 2, stage: 1, state: 'modified' },
      { path: staged, head: 1, workdir: 2, stage: 2, state: 'staged' },
      { path: unchanged, head: 1, workdir: 1, stage: 1, state: 'unmodified' },
    ] satisfies GitFileStatus[],
    branches: ['main', 'outline', 'revision'],
    currentBranch: 'main',
    history: [
      {
        oid: 'abcdef0123456789',
        message: 'Update introduction\n\nAdd source notes.',
        author: { actorId: 'ada', displayName: 'Ada' },
        timestamp: 0,
        parents: [],
      },
    ],
    dirty: false,
    message: '',
    setMessage: vi.fn(),
    onStage: vi.fn().mockResolvedValue(undefined),
    onCommit: vi.fn().mockResolvedValue(undefined),
    onRefresh: vi.fn().mockResolvedValue(undefined),
    onCheckout: vi.fn().mockResolvedValue(undefined),
    onCreateBranch: vi.fn().mockResolvedValue(undefined),
    onRenameBranch: vi.fn().mockResolvedValue(undefined),
    onDeleteBranch: vi.fn().mockResolvedValue(undefined),
    onMerge: vi.fn().mockResolvedValue(undefined),
    onCompare: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
  };
  const { host, render } = mountUi(createElement(GitPanel, { ...props, ...overrides }));
  return {
    host,
    props,
    diff,
    readDiff,
    render: (next: Partial<ComponentProps<typeof GitPanel>>) =>
      render(createElement(GitPanel, { ...props, ...overrides, ...next })),
  };
}

it('explains unsupported folders and shows the repository error when available', () => {
  const { host, render } = setup({ git: undefined });
  expect(host.textContent).toContain('This folder is not a supported Git repository.');
  expect(host.querySelector('small')).toBeNull();

  render({ error: 'Permission to read .git was denied.' });
  expect(host.textContent).toContain('Permission to read .git was denied.');
  expect(host.querySelector('button[aria-label="Refresh Git status"]')).toBeNull();
});

it('routes branch actions to the selected branch and trims branch names', () => {
  const { host, props, render } = setup();
  const select = field<HTMLSelectElement>(host, 'Branch');
  expect(host.textContent).toContain('Branch · main');
  expect([...select.options].map((option) => option.value)).toEqual(['outline', 'revision']);
  expect(select.value).toBe('outline');

  click(button(host, 'Refresh Git status'));
  expect(props.onRefresh).toHaveBeenCalledOnce();
  changeValue(select, 'revision');
  for (const [label, handler] of [
    ['Checkout', props.onCheckout],
    ['Compare', props.onCompare],
    ['Merge', props.onMerge],
    ['Delete', props.onDeleteBranch],
  ] as const) {
    click(button(host, label));
    expect(handler).toHaveBeenCalledExactlyOnceWith('revision');
  }

  const create = button(host, 'Create');
  const newBranch = field<HTMLInputElement>(host, 'New branch name');
  expect(create.disabled).toBe(true);
  changeValue(newBranch, '  draft  ');
  click(create);
  expect(props.onCreateBranch).toHaveBeenCalledExactlyOnceWith('draft');
  expect(newBranch.value).toBe('');

  const rename = button(host, 'Rename');
  const renameBranch = field<HTMLInputElement>(host, 'Rename main');
  changeValue(renameBranch, ' main ');
  expect(rename.disabled).toBe(true);
  changeValue(renameBranch, '  trunk ');
  click(rename);
  expect(props.onRenameBranch).toHaveBeenCalledExactlyOnceWith('main', 'trunk');
  expect(renameBranch.value).toBe('');

  render({ currentBranch: undefined });
  expect(host.textContent).toContain('Detached HEAD');
  expect(host.querySelector('[aria-label="Rename main"]')).toBeNull();
});

it('shows changed paths and recent history and stages, unstages, and commits', () => {
  const { host, props, render } = setup();
  expect(host.textContent).toContain('Changes · 2');
  expect(host.textContent).not.toContain(unchanged);
  expect(host.textContent).toContain('abcdef0');
  expect(host.textContent).toContain('Update introduction');
  expect(host.textContent).toContain('Ada');
  expect(host.textContent).not.toContain('Add source notes.');

  click(button(host, 'Stage chapter.md'));
  click(button(host, 'Unstage outline.md'));
  expect(props.onStage.mock.calls).toEqual([
    [modified, false],
    [staged, true],
  ]);

  const commit = button(host, 'Commit staged changes');
  expect(commit.disabled).toBe(true);
  changeValue(field<HTMLTextAreaElement>(host, 'Commit message'), 'Update chapter');
  expect(props.setMessage).toHaveBeenCalledExactlyOnceWith('Update chapter');
  render({ message: 'Update chapter' });
  click(commit);
  expect(props.onCommit).toHaveBeenCalledOnce();

  render({ dirty: true, message: 'Update chapter' });
  changeValue(field<HTMLInputElement>(host, 'Rename main'), 'trunk');
  expect(host.textContent).toContain('Save the open document before staging.');
  for (const name of [
    'Stage chapter.md',
    'Unstage outline.md',
    'Commit staged changes',
    'Checkout',
    'Compare',
    'Merge',
    'Delete',
    'Rename',
  ]) {
    expect(button(host, name).disabled).toBe(true);
  }
});

it('opens and closes a path diff and reports diff failures', async () => {
  const { host, props, readDiff, diff } = setup();
  const path = button(host, 'chapter.md');
  expect(path.title).toBe('Show diff for chapter.md');
  await act(async () => path.click());
  expect(readDiff).toHaveBeenCalledExactlyOnceWith(modified);
  expect(host.querySelector('pre')?.textContent).toBe(diff);

  click(button(host, 'Close diff'));
  expect(host.querySelector('pre')).toBeNull();

  const error = new Error('Could not read index');
  readDiff.mockRejectedValueOnce(error);
  await act(async () => path.click());
  expect(props.onError).toHaveBeenCalledExactlyOnceWith(error);
  expect(host.querySelector('pre')).toBeNull();
});
