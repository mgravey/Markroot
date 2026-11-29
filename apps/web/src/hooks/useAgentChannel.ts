import { useEffect, useRef, useState } from 'react';
import { AgentChannel, type AgentArgs, type AgentChannelWorkspace, type AgentTabState } from '../agent-channel.js';
import type { AgentInbox, AgentInboxItem } from '../agent-inbox.js';
import type { AgentTool } from '../agent-tools.js';

interface Options {
  readonly enabled: boolean;
  readonly workspace: AgentChannelWorkspace | undefined;
  readonly inbox?: AgentInbox | undefined;
  /** One name per folder: only one tab answers for a folder at a time. */
  readonly lockName: string | undefined;
  readonly state: AgentTabState;
  readonly tools: readonly AgentTool[];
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
  tools,
  onRequest,
  onError,
  guideUrl,
  intervalMs = 500,
  createTicker = workerTicker,
}: Options): AgentChannelStatus {
  const [status, setStatus] = useState<AgentChannelStatus>(INACTIVE);
  const latest = useRef({ workspace, enabled, state, tools, onRequest, onError });
  latest.current = { workspace, enabled, state, tools, onRequest, onError };
  const tickerRef = useRef(createTicker);
  tickerRef.current = createTicker;

  useEffect(() => {
    if (!enabled || !workspace || !lockName) return;
    const lifecycle = new AbortController();
    const isCurrent = () =>
      !lifecycle.signal.aborted && latest.current.enabled && latest.current.workspace === workspace;
    let pickupTimer: number | undefined;
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const report = (error: unknown) => {
      if (!lifecycle.signal.aborted) latest.current.onError?.(error);
    };

    const serve = async () => {
      if (!isCurrent()) return;
      let folderState = latest.current.state;
      const channel = new AgentChannel({
        workspace,
        inbox,
        tools: () => (isCurrent() ? latest.current.tools : []),
        state: () => {
          if (isCurrent()) folderState = latest.current.state;
          return folderState;
        },
        onRequest: (tool, args) => {
          if (isCurrent()) latest.current.onRequest?.(tool, args);
        },
        onInboxChange: (inbox, pickedUp) => {
          if (!isCurrent()) return;
          setStatus((current) => ({ ...current, inbox, pickedUp: current.pickedUp || pickedUp }));
          if (pickedUp) {
            window.clearTimeout(pickupTimer);
            pickupTimer = window.setTimeout(() => setStatus((current) => ({ ...current, pickedUp: false })), 4000);
          }
        },
        ...(guideUrl ? { guideUrl } : {}),
      });
      let pendingTick: Promise<void> | undefined;
      const tick = () => {
        if (pendingTick || !isCurrent()) return;
        pendingTick = (async () => {
          try {
            await channel.publish();
            if (isCurrent()) await channel.poll();
          } catch (error) {
            report(error);
          } finally {
            pendingTick = undefined;
          }
        })();
      };
      const onVisibility = () => tick();
      let stopTicker: (() => void) | undefined;
      try {
        await channel.start();
        if (isCurrent()) {
          setStatus({ active: true, waiting: false, channel, inbox: channel.pendingInbox, pickedUp: false });
          stopTicker = tickerRef.current(intervalMs, tick);
          document.addEventListener('visibilitychange', onVisibility);
          tick();
        }
      } catch (error) {
        report(error);
        if (isCurrent()) setStatus(INACTIVE);
      }
      await released;
      stopTicker?.();
      document.removeEventListener('visibilitychange', onVisibility);
      await pendingTick;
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
