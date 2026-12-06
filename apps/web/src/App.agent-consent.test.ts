// @vitest-environment jsdom
import { act, createElement } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { setSettingsBackend } from '@markroot/settings';
import type { MemoryWorkspace } from '@markroot/workspace';
import { button, element, field, mountUi } from '../test/ui-test-utils.js';
import { AGENT_CONNECT_PATH } from './agent-activation.js';
import { AGENT_STATE_PATH } from './agent-channel.js';
import { AGENTS_PATH, SKILL_PATH } from './agent-instructions.js';
import { App } from './App.js';

const workspaces = vi.hoisted(() => new Map<unknown, MemoryWorkspace>());
vi.mock('@markroot/workspace', async (original) => {
  const actual = await original<typeof import('@markroot/workspace')>();
  return {
    ...actual,
    ensureDirectoryPermission: vi.fn().mockResolvedValue('granted'),
    FileSystemAccessWorkspace: class TestWorkspace extends actual.MemoryWorkspace {
      readonly skippedEntries = new Set<string>();
      constructor(handle: FileSystemDirectoryHandle) {
        super();
        const existing = workspaces.get(handle);
        if (existing instanceof TestWorkspace) return existing;
        workspaces.set(handle, this);
      }
    },
  };
});

function folder() {
  const handle = { name: 'Paper', isSameEntry: async (other: unknown) => other === handle, resolve: async () => null };
  return handle;
}

it('requires consent per identity and previews instructions independently of channel access', async () => {
  const one = folder();
  const two = folder();
  const settings = new Map<string, unknown>([['global', { agentChannel: true }]]);
  setSettingsBackend({
    get: async <T>(key: string) => settings.get(key) as T | undefined,
    set: async (key, value) => {
      settings.set(key, value);
    },
    delete: async (key) => {
      settings.delete(key);
    },
  });
  vi.stubGlobal('showDirectoryPicker', vi.fn().mockResolvedValueOnce(one).mockResolvedValueOnce(two));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const { host } = mountUi(createElement(App));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setSettingsBackend();
    workspaces.clear();
  });

  const click = (target: HTMLElement) =>
    act(async () => {
      target.click();
    });
  const toggle = () => field<HTMLInputElement>(host, 'Let AI agents talk to this tab for Paper');
  await click(button(host, 'Open folder'));
  await click(button(host, 'Settings'));
  await vi.waitFor(() => expect(host.textContent).toContain('Let AI agents talk to this tab for Paper'));
  const first = workspaces.get(one)!;
  expect(toggle().checked).toBe(false);
  await expect(first.stat(AGENT_STATE_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });

  await click(button(host, 'Add agent instructions to this folder'));
  const prompt = confirm.mock.calls[0]?.[0];
  expect(prompt).toContain('Create AGENTS.md with:\n\n## Markroot');
  expect(prompt).toContain(new URL('agent-guide.md', document.baseURI).href);
  expect(prompt).toContain(`Create ${SKILL_PATH}`);
  expect(prompt).toContain('Create CLAUDE.md with:\n\n@AGENTS.md');
  await expect(first.stat(AGENTS_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(first.stat(SKILL_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await click(button(host, 'Add agent instructions to this folder'));
  expect(await first.readFile(AGENTS_PATH)).toContain('This folder is a Markroot project');
  expect(await first.readFile(SKILL_PATH)).toContain('name: markroot');
  expect(host.textContent).toContain(`Created AGENTS.md, created ${SKILL_PATH} and created CLAUDE.md.`);
  expect(toggle().checked).toBe(false);

  await click(toggle());
  expect(toggle().checked).toBe(true);
  await vi.waitFor(() => expect(first.stat(AGENT_STATE_PATH)).resolves.toMatchObject({ kind: 'file' }));
  await click(button(host, 'Switch project: Paper'));
  await click(button(host, 'Open folder…'));
  const second = workspaces.get(two)!;
  expect(toggle().checked).toBe(false);
  expect(host.querySelector('.agent-channel-status')).toBeNull();
  await expect(second.stat(AGENT_STATE_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(second.stat(AGENTS_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });

  await click(button(host, 'Switch project: Paper'));
  await click(element(host, '[role="menuitemradio"][aria-checked="false"]'));
  expect(toggle().checked).toBe(true);
  await click(toggle());
  expect(toggle().checked).toBe(false);
  await expect(first.stat(AGENT_STATE_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(settings.get('agent-channel-folders')).toEqual([]);
});

it('prompts to activate the agent channel when an incoming agent knock arrives while off', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  const target = folder();
  const settings = new Map<string, unknown>();
  setSettingsBackend({
    get: async <T>(key: string) => settings.get(key) as T | undefined,
    set: async (key, value) => {
      settings.set(key, value);
    },
    delete: async (key) => {
      settings.delete(key);
    },
  });
  vi.stubGlobal('showDirectoryPicker', vi.fn().mockResolvedValueOnce(target));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const { host } = mountUi(createElement(App));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setSettingsBackend();
    workspaces.clear();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  const click = (control: HTMLElement) =>
    act(async () => {
      control.click();
    });
  await click(button(host, 'Open folder'));
  const workspace = workspaces.get(target)!;

  await workspace.writeFile(
    AGENT_CONNECT_PATH,
    JSON.stringify({
      protocol: 1,
      id: 'knock-1',
      requestedAt: new Date().toISOString(),
      tool: 'review',
      branch: 'agent/edit',
      path: 'paper.qmd',
    }),
  );
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect(host.textContent).toContain('Activate AI agent channel?'));
  expect(host.textContent).toContain('Review proposed changes from branch "agent/edit" in paper.qmd.');

  await click(button(host, 'Not now'));
  expect(host.querySelector('.agent-activation-dialog')).toBeNull();
  await expect(workspace.stat(AGENT_STATE_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });

  await workspace.writeFile(
    AGENT_CONNECT_PATH,
    JSON.stringify({
      protocol: 1,
      id: 'knock-2',
      requestedAt: new Date().toISOString(),
      message: 'Send revised abstract to paper.qmd for review.',
    }),
  );
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect(host.textContent).toContain('Send revised abstract to paper.qmd for review.'));

  await click(button(host, 'Activate for Paper'));
  await vi.waitFor(() => expect(workspace.stat(AGENT_STATE_PATH)).resolves.toMatchObject({ kind: 'file' }));
  await expect(workspace.stat(AGENT_CONNECT_PATH)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(host.querySelector('.agent-activation-dialog')).toBeNull();
});
