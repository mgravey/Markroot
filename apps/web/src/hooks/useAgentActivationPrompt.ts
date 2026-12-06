import { useCallback, useEffect, useRef, useState } from 'react';
import {
  detectIncomingAgentRequest,
  type AgentActivationWorkspace,
  type IncomingAgentRequest,
} from '../agent-activation.js';

interface Options {
  /** Poll only while a folder is open and its agent channel is still off. */
  readonly enabled: boolean;
  readonly workspace: AgentActivationWorkspace | undefined;
  readonly intervalMs?: number;
  readonly now?: () => number;
}

/**
 * Passively watches `.markroot/agent/` while the folder's agent channel is off so Markroot can prompt the person to
 * activate the channel as soon as an AI agent tries to connect or send a request.
 */
export function useAgentActivationPrompt({ enabled, workspace, intervalMs = 1500, now }: Options) {
  const [incoming, setIncoming] = useState<IncomingAgentRequest>();
  const dismissed = useRef(new Set<string>());
  const nowRef = useRef(now);
  nowRef.current = now;

  useEffect(() => {
    dismissed.current.clear();
    setIncoming(undefined);
  }, [workspace]);

  useEffect(() => {
    if (!enabled || !workspace) {
      setIncoming(undefined);
      return;
    }
    let disposed = false;
    let pending = false;
    const check = () => {
      if (pending || disposed) return;
      pending = true;
      void detectIncomingAgentRequest(workspace, nowRef.current)
        .then(
          (request) => {
            if (disposed) return;
            if (!request || dismissed.current.has(request.key)) {
              setIncoming(undefined);
              return;
            }
            setIncoming((current) => (current?.key === request.key ? current : request));
          },
          () => {
            // Permission or transient disk errors must not spam dialogs while passively polling.
          },
        )
        .finally(() => {
          pending = false;
        });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    const timer = window.setInterval(check, intervalMs);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisibility);
    check();
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, workspace, intervalMs]);

  const dismiss = useCallback(() => {
    setIncoming((current) => {
      if (current) dismissed.current.add(current.key);
      return undefined;
    });
  }, []);

  return { incoming, dismiss };
}
