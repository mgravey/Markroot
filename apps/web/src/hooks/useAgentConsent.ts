import { useCallback, useEffect, useRef, useState } from 'react';
import { loadAgentChannelFolders, setAgentChannelFolder, type AgentChannelFolder } from '@markroot/settings';

export function useAgentConsent(onError: (error: unknown) => void) {
  const [folders, setFolders] = useState<readonly AgentChannelFolder[]>([]);
  const revision = useRef(0);
  const changes = useRef<BroadcastChannel>(undefined);

  const refresh = useCallback(() => {
    const request = ++revision.current;
    void loadAgentChannelFolders().then(
      (loaded) => {
        if (request === revision.current) setFolders(loaded);
      },
      () => {
        if (request === revision.current) setFolders([]);
      },
    );
  }, []);

  useEffect(() => {
    const channel =
      typeof window.BroadcastChannel === 'function' ? new window.BroadcastChannel('markroot:agent-consent') : undefined;
    changes.current = channel;
    channel?.addEventListener('message', refresh);
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      revision.current += 1;
      window.removeEventListener('focus', refresh);
      channel?.close();
      changes.current = undefined;
    };
  }, [refresh]);

  const setAllowed = useCallback(
    (folder: AgentChannelFolder, allowed: boolean) => {
      void setAgentChannelFolder(folder, allowed).then(() => {
        changes.current?.postMessage(null);
        refresh();
      }, onError);
    },
    [onError, refresh],
  );

  return { folders, setAllowed };
}
