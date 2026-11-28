import { createHash } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { build, type Plugin, type ResolvedConfig } from 'vite';
import {
  engineLabel,
  OFFLINE_MANIFEST_PATH,
  SERVICE_WORKER_PATH,
  type OfflineManifest,
} from './src/offline-protocol.js';

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? filesUnder(join(directory, entry.name)) : Promise.resolve([join(directory, entry.name)]),
    ),
  );
  return nested.flat();
}

/** Builds the offline manifest from a finished `dist` directory. Exported for tests. */
export async function createOfflineManifest(outDir: string): Promise<OfflineManifest> {
  const ignored = new Set([SERVICE_WORKER_PATH, OFFLINE_MANIFEST_PATH]);
  const files = (await filesUnder(outDir))
    .map((file) => relative(outDir, file).split(sep).join('/'))
    .filter((file) => !ignored.has(file) && !file.endsWith('.map') && !file.split('/').pop()!.startsWith('.'))
    .sort();
  const hash = createHash('sha256');
  const shell: string[] = [];
  const engines: OfflineManifest['engines'][number][] = [];
  for (const file of files) {
    const bytes = (await stat(join(outDir, file))).size;
    hash.update(`${file}\0${bytes}\0`);
    if (file.endsWith('.wasm')) engines.push({ url: file, bytes, label: engineLabel(file) });
    else shell.push(file);
  }
  // index.html carries the build timestamp and the hashed entry names, so it versions the whole shell.
  hash.update(await readFile(join(outDir, 'index.html')));
  return { version: hash.digest('hex').slice(0, 12), shell: [...shell, OFFLINE_MANIFEST_PATH], engines };
}

/**
 * Emits `sw.js` (bundled from src/service-worker.ts with the manifest inlined, so every deploy changes its bytes
 * and triggers an update) and `offline-manifest.json` for the Settings panel. Production builds only.
 */
export function offlineServiceWorker(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'markroot-service-worker',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      const outDir = resolve(config.root, config.build.outDir);
      const manifest = await createOfflineManifest(outDir);
      await writeFile(join(outDir, OFFLINE_MANIFEST_PATH), `${JSON.stringify(manifest, null, 2)}\n`);
      // configFile: false keeps this nested build from loading (and re-running) this plugin.
      await build({
        configFile: false,
        logLevel: 'warn',
        root: config.root,
        define: { __MARKROOT_OFFLINE_MANIFEST__: JSON.stringify(manifest) },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          target: 'es2022',
          minify: true,
          lib: {
            entry: resolve(config.root, 'src/service-worker.ts'),
            formats: ['es'],
            fileName: () => SERVICE_WORKER_PATH,
          },
        },
      });
      config.logger.info(
        `markroot-service-worker: ${manifest.shell.length} shell files precached, ${manifest.engines.length} engines on demand (version ${manifest.version})`,
      );
    },
  };
}
