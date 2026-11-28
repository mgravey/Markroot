import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbortError } from '@markroot/core';
import {
  downloadEngines,
  engineStatus,
  formatMegabytes,
  loadOfflineManifest,
  removeEngines,
  useOfflineState,
  type EngineStatus,
  type OfflineState,
} from '../offline.js';

function shellMessage(state: OfflineState): string {
  switch (state.phase) {
    case 'ready':
      return 'Markroot opens without a network connection.';
    case 'update-ready':
      return 'Markroot opens offline. A newer version is ready; reload to use it.';
    case 'installing':
      return 'Storing Markroot for offline use…';
    case 'error':
      return `Offline use is unavailable: ${state.message}`;
    case 'unavailable':
      return import.meta.env.DEV
        ? 'Offline use is only enabled in production builds.'
        : 'This browser did not enable offline use.';
  }
}

/** Offline status for the app shell, plus explicit caching of the large export engines. */
export function OfflineSettings() {
  const state = useOfflineState();
  const [engines, setEngines] = useState<readonly EngineStatus[]>();
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<string>();
  const controller = useRef<AbortController | undefined>(undefined);

  const refresh = useCallback(async () => {
    const manifest = typeof caches === 'undefined' ? undefined : await loadOfflineManifest();
    setEngines(manifest ? await engineStatus(manifest) : undefined);
  }, []);

  useEffect(() => {
    void refresh().catch(() => setEngines(undefined));
    return () => controller.current?.abort();
  }, [refresh, state.phase]);

  const download = async () => {
    if (!engines) return;
    controller.current = new AbortController();
    setError(undefined);
    try {
      await downloadEngines(engines, setProgress, controller.current.signal);
    } catch (cause) {
      if (!isAbortError(cause)) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setProgress(undefined);
      controller.current = undefined;
      await refresh();
    }
  };

  const remove = async () => {
    setError(undefined);
    await removeEngines();
    await refresh();
  };

  const missing = engines?.filter((engine) => !engine.cached) ?? [];
  const cachedBytes = engines?.filter((engine) => engine.cached).reduce((sum, engine) => sum + engine.bytes, 0) ?? 0;
  const missingBytes = missing.reduce((sum, engine) => sum + engine.bytes, 0);
  const percent = progress === undefined ? undefined : Math.round(progress * 100);

  return (
    <>
      <div className="section-label">
        <span>Offline</span>
      </div>
      <div className={`ai-model-status offline-status ${state.phase === 'error' ? 'unavailable' : state.phase}`}>
        <div>
          <strong>
            {state.phase === 'ready' || state.phase === 'update-ready' ? 'Available offline' : 'Online only'}
          </strong>
        </div>
        <p>{shellMessage(state)}</p>
      </div>
      {engines && engines.length > 0 && (
        <div className="offline-engines">
          <ul>
            {engines.map((engine) => (
              <li key={engine.url}>
                <span>{engine.label}</span>
                <span className={engine.cached ? 'cached' : ''}>
                  {engine.cached ? 'Stored' : formatMegabytes(engine.bytes)}
                </span>
              </li>
            ))}
          </ul>
          {percent !== undefined ? (
            <>
              <div
                className="ai-model-progress"
                role="progressbar"
                aria-label="Export engine download"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <button onClick={() => controller.current?.abort()}>Cancel download ({percent}%)</button>
            </>
          ) : missing.length ? (
            <button onClick={() => void download()}>
              Download export engines for offline use ({formatMegabytes(missingBytes)})
            </button>
          ) : (
            <button onClick={() => void remove()}>Remove stored export engines ({formatMegabytes(cachedBytes)})</button>
          )}
          {error && (
            <p className="offline-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
      <p className="microcopy">
        Export engines are otherwise stored the first time you export. Documents always stay in your folder.
      </p>
    </>
  );
}
