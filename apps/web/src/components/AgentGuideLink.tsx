import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** Served from `public/`, next to index.html, so it resolves under any deployment path. */
export const AGENT_GUIDE_PATH = 'agent-guide.md';

export function agentGuideUrl(base: string = document.baseURI): string {
  return new URL(AGENT_GUIDE_PATH, base).href;
}

/** Link to the guide that people hand to AI agents, with a button that copies its absolute URL. */
export function AgentGuideLink() {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (copied === 'idle') return;
    const timer = window.setTimeout(() => setCopied('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    const url = agentGuideUrl();
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(url))
      .then(
        () => setCopied('copied'),
        () => setCopied('failed'),
      );
  };
  return (
    <span className="agent-guide-link">
      <a href={AGENT_GUIDE_PATH} target="_blank" rel="noopener">
        Guide for AI agents
      </a>
      <button
        type="button"
        onClick={copy}
        title="Copy the guide's address to give to an AI agent"
        aria-label="Copy AI agent guide link"
      >
        {copied === 'copied' ? <Check size={13} /> : <Copy size={13} />}
        <span className="agent-guide-status" aria-live="polite">
          {copied === 'copied' ? 'Link copied' : copied === 'failed' ? 'Copy failed' : 'Copy link'}
        </span>
      </button>
    </span>
  );
}
