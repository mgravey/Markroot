import { useEffect, useRef, useState } from 'react';
import {
  AgentChannel,
  type AgentArgs,
  type AgentChannelWorkspace,
  type AgentHandlers,
  type AgentTabState,
} from '../agent-channel.js';
import type { AgentInbox, AgentInboxItem } from '../agent-inbox.js';

interface Options {
  readonly enabled: boolean;
  readonly workspace: AgentChannelWorkspace | undefined;
  readonly inbox?: AgentInbox | undefined;
  /** One name per folder: only one tab answers for a folder at a time. */
  readonly lockName: string | undefined;
  readonly state: AgentTabState;
  readonly handlers: AgentHandlers;
  readonly onRequest?: (tool: string, args: AgentArgs) => void;
  readonly onError?: (error: unknown) => void;
  readonly guideUrl?: string;
  readonly intervalMs?: number;
  /** Test seam; defaults to a worker-driven ticker that background tabs do not throttle. */
  readonly createTicker?: (intervalMs: number, tick: () => void) => () => void;
}

export interface AgentChannelStatus {
  /** This tab answers agents for the open folder. */
  readonly active: boolean;
  /** Another tab already answers for this folder; this one takes over when it closes. */
  readonly waiting: boolean;
  readonly channel?: AgentChannel;
  readonly inbox: readonly AgentInboxItem[];
  readonly pickedUp: boolean;
}

const INACTIVE: AgentChannelStatus = { active: false, waiting: false, inbox: [], pickedUp: false };

/**
 * Lets AI agents that work in the same folder read what the person is doing and ask this tab to open, save or
 * export documents, through files in `.markroot/agent/` (see agent-channel.ts).
 */
export function useAgentChannel({
  enabled,
  workspace,
  inbox,
  lockName,
  state,
  handlers,
  onRequest,
  onError,
  guideUrl,
  intervalMs = 500,
  createTicker = workerTicker,
}: Options): AgentChannelStatus {
  const [status, setStatus] = useState<AgentChannelStatus>(INACTIVE);
  const latest = useRef({ state, handlers, onRequest, onError });
  latest.current = { state, handlers, onRequest, onError };
  const tickerRef = useRef(createTicker);
  tickerRef.current = createTicker;

  useEffect(() => {
    if (!enabled || !workspace || !lockName) return;
    const lifecycle = new AbortController();
    let pickupTimer: number | undefined;
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const report = (error: unknown) => {
      if (!lifecycle.signal.aborted) latest.current.onError?.(error);
    };

    const serve = async () => {
      if (lifecycle.signal.aborted) return;
      const channel = new AgentChannel({
        workspace,
        inbox,
        handlers: () => latest.current.handlers,
        state: () => latest.current.state,
        onRequest: (tool, args) => latest.current.onRequest?.(tool, args),
        onInboxChange: (inbox, pickedUp) => {
          if (lifecycle.signal.aborted) return;
          setStatus((current) => ({ ...current, inbox, pickedUp: current.pickedUp || pickedUp }));
          if (pickedUp) {
            window.clearTimeout(pickupTimer);
            pickupTimer = window.setTimeout(() => setStatus((current) => ({ ...current, pickedUp: false })), 4000);
          }
        },
        ...(guideUrl ? { guideUrl } : {}),
      });
      let busy = false;
      const tick = () => {
        if (busy || lifecycle.signal.aborted) return;
        busy = true;
        void (async () => {
          try {
            await channel.publish();
            await channel.poll();
          } catch (error) {
            report(error);
          } finally {
            busy = false;
          }
        })();
      };
      const onVisibility = () => tick();
      let stopTicker: (() => void) | undefined;
      try {
        await channel.start();
        if (!lifecycle.signal.aborted) {
          setStatus({ active: true, waiting: false, channel, inbox: channel.pendingInbox, pickedUp: false });
          stopTicker = tickerRef.current(intervalMs, tick);
          document.addEventListener('visibilitychange', onVisibility);
          tick();
        }
      } catch (error) {
        report(error);
      }
      await released;
      stopTicker?.();
      document.removeEventListener('visibilitychange', onVisibility);
      await channel.close();
    };

    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (locks) {
      setStatus({ ...INACTIVE, waiting: true });
      void locks
        .request(`markroot-agent:${lockName}`, { signal: lifecycle.signal }, serve)
        .catch((error: unknown) => (lifecycle.signal.aborted ? undefined : report(error)));
    } else void serve().catch(report);

    return () => {
      lifecycle.abort();
      release();
      window.clearTimeout(pickupTimer);
      setStatus(INACTIVE);
    };
  }, [enabled, workspace, inbox, lockName, guideUrl, intervalMs]);

  return status;
}

/** Ticks from a dedicated worker, whose timers are not throttled in background tabs; falls back to page timers. */
function workerTicker(intervalMs: number, tick: () => void): () => void {
  if (typeof Worker === 'undefined') {
    const timer = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(timer);
  }
  let worker: Worker | undefined;
  try {
    worker = new Worker(new URL('../workers/agent-ticker.worker.ts', import.meta.url), {
      type: 'module',
      name: 'markroot-agent-ticker',
    });
  } catch {
    const timer = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(timer);
  }
  worker.addEventListener('message', tick);
  worker.postMessage(intervalMs);
  return () => worker.terminate();
}
