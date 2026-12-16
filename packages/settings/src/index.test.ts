import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultSettings,
  deletePendingSession,
  loadAgentChannelFolders,
  loadPendingSession,
  loadSettings,
  normalizeSettings,
  savePendingSession,
  setAgentChannelFolder,
  setSettingsBackend,
  workspaceIdFor,
  type SettingsBackend,
} from './index.js';

function memoryBackend(
  seed: Record<string, unknown> = {},
): SettingsBackend & { readonly values: Map<string, unknown> } {
  const values = new Map(Object.entries(seed));
  return {
    values,
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set<T>(key: string, value: T) {
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
  };
}
/** Handles compare by an underlying entry, like FileSystemHandle.isSameEntry. */
const handle = (name: string, entry: object) =>
  ({
    name,
    entry,
    isSameEntry: async (other: { entry?: object }) => other.entry === entry,
  }) as unknown as FileSystemDirectoryHandle;

afterEach(() => setSettingsBackend());

describe('settings', () => {
  it('persists the generated profile so the actor id is stable across launches', async () => {
    const storage = memoryBackend();
    setSettingsBackend(storage);
    const first = await loadSettings();
    expect(storage.values.get('global')).toEqual(first);
    expect((await loadSettings()).profile.actorId).toBe(first.profile.actorId);
  });

  it('falls back field by field for invalid stored values', () => {
    const defaults = defaultSettings();
    const repaired = normalizeSettings(
      {
        theme: 'neon',
        autosave: 'yes',
        aiVoiceComments: true,
        viewerJustified: true,
        sourceFont: 'comic',
        viewerFont: 'sans',
        sourceFontSize: '99',
        outlineDepth: 4,
        profile: { actorId: '', displayName: 'Ada', email: 3 },
      },
      defaults,
    );
    expect(repaired).toMatchObject({
      theme: 'system',
      autosave: false,
      aiVoiceComments: true,
      viewerJustified: true,
      sourceFont: 'mono',
      viewerFont: 'sans',
      sourceFontSize: 14,
      outlineDepth: 2,
    });
    expect(repaired.profile).toEqual({ actorId: defaults.profile.actorId, displayName: 'Ada' });
    expect(normalizeSettings(null, defaults)).toEqual(defaults);
  });

  it('drops browser-wide agent consent during upgrade without allowing any folder', async () => {
    const storage = memoryBackend({ global: { agentChannel: true, autosave: true } });
    setSettingsBackend(storage);
    expect(await loadAgentChannelFolders()).toEqual([]);
    expect(await loadSettings()).toMatchObject({ autosave: true });
    expect(storage.values.get('global')).not.toHaveProperty('agentChannel');
    expect(await loadAgentChannelFolders()).toEqual([]);
  });

  it('parses consent records and revokes only the matching folder identity', async () => {
    const a = { id: 'one', name: 'Paper' };
    const b = { id: 'two', name: 'Paper' };
    const storage = memoryBackend({
      'agent-channel-folders': [null, 'on', { id: '', name: 'Missing ID' }, { id: 'no-name', name: 1 }, a, a],
    });
    setSettingsBackend(storage);
    expect(await loadAgentChannelFolders()).toEqual([a]);
    await Promise.all([setAgentChannelFolder(b, true), setAgentChannelFolder(a, false)]);
    expect(await loadAgentChannelFolders()).toEqual([b]);
    expect(storage.values.get('agent-channel-folders')).toEqual([b]);
    storage.values.set('agent-channel-folders', { id: 'unexpected', name: 'Paper' });
    expect(await loadAgentChannelFolders()).toEqual([]);
  });

  it('keys pending sessions by stable workspace id so same-named folders do not collide', async () => {
    setSettingsBackend(memoryBackend());
    const a = handle('paper', {});
    const b = handle('paper', {});
    const idA = await workspaceIdFor(a);
    const idB = await workspaceIdFor(b);
    expect(idA).not.toBe(idB);
    expect(await workspaceIdFor(handle('paper', (a as unknown as { entry: object }).entry))).toBe(idA);
    await savePendingSession({
      workspaceName: 'paper',
      workspaceId: idA,
      path: 'a.md',
      source: 'A',
      baseVersion: '1:1',
      updatedAt: 'now',
    });
    expect(await loadPendingSession({ id: idB }, 'a.md')).toBeUndefined();
    expect(await loadPendingSession({ id: idA }, 'a.md')).toMatchObject({ source: 'A', baseVersion: '1:1' });
    await deletePendingSession({ id: idA }, 'a.md');
    expect(await loadPendingSession({ id: idA }, 'a.md')).toBeUndefined();
  });

  it('serializes concurrent first connections without losing identities or other folders', async () => {
    const storage = memoryBackend();
    setSettingsBackend(storage);
    const entry = {};
    const [a, same, b] = await Promise.all([
      workspaceIdFor(handle('paper', entry)),
      workspaceIdFor(handle('paper', entry)),
      workspaceIdFor(handle('paper', {})),
    ]);
    expect(same).toBe(a);
    expect(b).not.toBe(a);
    expect(storage.values.get('workspace-ids')).toHaveLength(2);
  });

  it('deletes only id-owned recovery when a same-named legacy draft exists', async () => {
    setSettingsBackend(memoryBackend());
    await savePendingSession({ workspaceName: 'paper', path: 'a.md', source: 'other folder', updatedAt: 'then' });
    await savePendingSession({
      workspaceName: 'paper',
      workspaceId: 'ours',
      path: 'a.md',
      source: 'ours',
      updatedAt: 'now',
    });
    expect(await loadPendingSession({ id: 'ours', name: 'paper' }, 'a.md')).toMatchObject({ source: 'ours' });
    await deletePendingSession({ id: 'ours', name: 'paper' }, 'a.md');
    expect(await loadPendingSession('paper', 'a.md')).toMatchObject({ source: 'other folder' });
  });

  it('does not delete an unclaimed legacy draft, and migrates only a loaded legacy draft', async () => {
    const storage = memoryBackend();
    setSettingsBackend(storage);
    await savePendingSession({ workspaceName: 'paper', path: 'a.md', source: 'legacy', updatedAt: 'then' });
    await deletePendingSession({ id: 'unclaimed', name: 'paper' }, 'a.md');
    expect(await loadPendingSession('paper', 'a.md')).toMatchObject({ source: 'legacy' });
    expect(await loadPendingSession({ id: 'claimed', name: 'paper' }, 'a.md')).toMatchObject({ source: 'legacy' });
    expect(storage.values.get('pending-id:claimed:a.md')).toMatchObject({ workspaceId: 'claimed', source: 'legacy' });
    expect(await loadPendingSession('paper', 'a.md')).toBeUndefined();
    await deletePendingSession({ id: 'claimed', name: 'paper' }, 'a.md');
    expect(await loadPendingSession({ id: 'claimed' }, 'a.md')).toBeUndefined();
  });

  it('still reads recovery data saved under the legacy folder-name key', async () => {
    setSettingsBackend(memoryBackend());
    await savePendingSession({ workspaceName: 'paper', path: 'a.md', source: 'old', updatedAt: 'then' });
    expect(await loadPendingSession('paper', 'a.md')).toMatchObject({ source: 'old' });
    expect(await loadPendingSession({ id: 'ws', name: 'paper' }, 'a.md')).toMatchObject({ source: 'old' });
    await deletePendingSession({ id: 'ws', name: 'paper' }, 'a.md');
    expect(await loadPendingSession('paper', 'a.md')).toBeUndefined();
  });
});

describe('viewer layout settings', () => {
  it('defaults to automatic spacing and hides line numbers until enabled', () => {
    expect(normalizeSettings({})).toMatchObject({ viewerLineHeight: 0, viewerA4LineNumbers: false });
    expect(normalizeSettings({ viewerLineHeight: 1.85, viewerA4LineNumbers: true })).toMatchObject({
      viewerLineHeight: 1.85,
      viewerA4LineNumbers: true,
    });
    expect(normalizeSettings({ viewerLineHeight: 9 }).viewerLineHeight).toBe(2.5);
    expect(normalizeSettings({ viewerLineHeight: 'bad' }).viewerLineHeight).toBe(0);
  });

  it('stores page zoom independently of the viewer font size', () => {
    expect(normalizeSettings({ viewerFontSize: 14 })).toMatchObject({ viewerA4Zoom: 100, viewerA4FontSize: 12 });
    expect(normalizeSettings({ viewerA4FontSize: 10.5 }).viewerA4FontSize).toBe(10.5);
    expect(normalizeSettings({ viewerA4FontSize: 80 }).viewerA4FontSize).toBe(24);
    expect(normalizeSettings({ viewerFontSize: 14, viewerA4Zoom: 130 })).toMatchObject({
      viewerFontSize: 14,
      viewerA4Zoom: 130,
    });
    expect(normalizeSettings({ viewerA4Zoom: 300 }).viewerA4Zoom).toBe(200);
    expect(normalizeSettings({ viewerA4Zoom: 0 }).viewerA4Zoom).toBe(50);
  });

  it('remembers source visibility independently of the split width', () => {
    expect(normalizeSettings({}).sourceHidden).toBe(false);
    expect(normalizeSettings({ sourceHidden: true, sourcePaneRatio: 0.4 })).toMatchObject({
      sourceHidden: true,
      sourcePaneRatio: 0.4,
    });
  });

  it('keeps A4 opt-in for existing profiles', () => {
    expect(normalizeSettings({}).viewerA4).toBe(false);
    expect(normalizeSettings({ viewerA4: 'false' }).viewerA4).toBe(false);
    expect(normalizeSettings({ viewerA4: true }).viewerA4).toBe(true);
  });

  it('defaults to the standard measure, keeps fit-pane, and clamps stored values', () => {
    expect(normalizeSettings({}).viewerWidth).toBe(100);
    expect(normalizeSettings({ viewerWidth: 0 }).viewerWidth).toBe(0);
    expect(normalizeSettings({ viewerWidth: 10 }).viewerWidth).toBe(60);
    expect(normalizeSettings({ viewerWidth: 999 }).viewerWidth).toBe(250);
    expect(normalizeSettings({ viewerWidth: 132.4 }).viewerWidth).toBe(132);
    expect(normalizeSettings({ viewerWidth: 'wide' }).viewerWidth).toBe(100);
  });
});
