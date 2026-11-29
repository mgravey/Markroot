// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { MemoryWorkspace } from '@markroot/workspace';
import { useExport } from './useExport.js';
import { deferred, mountHook } from './hook-test-utils.js';

const client = vi.hoisted(() => {
  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  return { gate, started: gate(), ready: gate(), construct: vi.fn(), terminate: vi.fn(), export: vi.fn() };
});
vi.mock('../workers/export-client.js', async () => {
  client.started.resolve();
  await client.ready.promise;
  return {
    WorkerExporter: class {
      constructor() {
        client.construct();
      }
      export = client.export;
      terminate = client.terminate;
    },
  };
});
vi.mock('@markroot/export', () => ({ parseExportOptions: () => ({ htmlCss: [], typstTemplatePartials: [] }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  client.started = client.gate();
  client.ready = client.gate();
});

function setup(source = 'hello') {
  const options: Parameters<typeof useExport>[0] = {
    snapshot: new DocumentSession(workspacePath('a.md'), source).snapshot(),
    workspace: undefined,
    justified: false,
    setNotice: vi.fn(),
    onWorkspaceChanged: vi.fn(),
  };
  return { options, hook: mountHook(useExport, options) };
}

it('cancels while export modules are loading without starting a worker', async () => {
  const { hook, options } = setup();
  let pending!: Promise<unknown>;
  try {
    expect(client.construct).not.toHaveBeenCalled();
    await act(async () => {
      pending = hook.current.exportDocument('html', 'download');
      await client.started.promise;
    });
    await act(async () => {
      hook.current.cancel();
      client.ready.resolve();
      await pending;
    });
    expect(client.construct).not.toHaveBeenCalled();
    expect(client.export).not.toHaveBeenCalled();
    expect(options.setNotice).toHaveBeenLastCalledWith('Export cancelled.');
    expect(hook.current.busy).toBe(false);
  } finally {
    hook.unmount();
  }
});

it('opens Save As synchronously, then loads the exporter and writes the selected file', async () => {
  client.ready.resolve();
  const { hook, options } = setup('---\ntitle: "Field notes: spring"\n---\n\nhello');
  const picker = deferred<FileSystemFileHandle>();
  const showSaveFilePicker = vi.fn(() => picker.promise);
  Object.assign(window, { showSaveFilePicker });
  const writable = { write: vi.fn(), close: vi.fn() };
  const blob = new Blob(['<p>hello</p>'], { type: 'text/html' });
  client.export.mockResolvedValue({ blob, filename: 'a.html', warnings: [] });
  try {
    await act(async () => {
      const pending = hook.current.exportDocument('html', 'save-as');
      expect(showSaveFilePicker).toHaveBeenCalledWith(
        expect.objectContaining({ suggestedName: expect.stringMatching(/^Field notes spring \d{8}-\d{4}\.html$/) }),
      );
      expect(client.construct).not.toHaveBeenCalled();
      picker.resolve({
        name: 'Chosen.html',
        createWritable: async () => writable,
      } as unknown as FileSystemFileHandle);
      await pending;
    });
    expect(client.export).toHaveBeenCalledOnce();
    expect(writable.write).toHaveBeenCalledWith(blob);
    expect(writable.close).toHaveBeenCalledOnce();
    expect(options.setNotice).toHaveBeenLastCalledWith('Chosen.html is ready.');
    expect(hook.current.progress?.phase).toBe('complete');
  } finally {
    hook.unmount();
    delete (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker;
  }
  expect(client.terminate).toHaveBeenCalledOnce();
});

it('exports QMD chunks the way the preview shows them', async () => {
  client.ready.resolve();
  const { hook } = setup('Intro\n\n```{r}\n#| include: false\nsecret()\n```\n');
  client.export.mockResolvedValue({ blob: new Blob(['x']), filename: 'a.html', warnings: [] });
  const download = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export');
  try {
    await act(async () => {
      await hook.current.exportDocument('html', 'download');
    });
    expect(client.export).toHaveBeenCalledWith(expect.objectContaining({ source: 'Intro\n\n' }), expect.anything());
    expect(hook.current.progress?.message).toMatch(/^a \d{8}-\d{4}\.html is ready$/);
  } finally {
    download.mockRestore();
    hook.unmount();
  }
});

it('reads an unopened document and writes beside it, keeping the open source and bibliography separate', async () => {
  client.ready.resolve();
  const { hook, options } = setup('Open document');
  const target = workspacePath('notes/b.qmd');
  const output = workspacePath('notes/b.html');
  const workspace = new MemoryWorkspace({ [target]: 'Disk draft\n\n![Image](image.png)', 'notes/image.png': 'image' });
  const read = vi.spyOn(workspace, 'readFile');
  const bytes = new TextEncoder().encode('output');
  const blob = Object.assign(new Blob(['output']), { arrayBuffer: async () => bytes.buffer });
  client.export.mockResolvedValue({ blob, filename: 'b.html', warnings: [] });
  try {
    hook.render({ ...options, workspace, extraBibliography: '@article{open, title="From the open file"}' });
    await act(async () => {
      await expect(hook.current.exportDocument('html', 'workspace', target)).resolves.toEqual({
        ok: true,
        filename: 'b.html',
        path: output,
      });
    });
    expect(read).toHaveBeenCalledWith(target, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const input = client.export.mock.calls[0]![0] as object;
    expect(input).toMatchObject({
      filename: target,
      source: expect.stringContaining('Disk draft'),
      resources: [expect.objectContaining({ path: 'image.png' })],
    });
    expect(input).not.toHaveProperty('extraBibliography');
    expect(await workspace.readFile(output)).toBe('output');
    expect(options.onWorkspaceChanged).toHaveBeenCalledOnce();
  } finally {
    hook.unmount();
  }
});
