// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { button, click, element, mountUi } from '../../test/ui-test-utils.js';
import { AGENT_GUIDE_PATH, AgentGuideLink, agentGuideUrl } from './AgentGuideLink.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

it('resolves the guide next to the app, under any deployment path', () => {
  expect(agentGuideUrl('https://mgravey.com/Markroot/?example#intro')).toBe(
    'https://mgravey.com/Markroot/agent-guide.md',
  );
  expect(agentGuideUrl('https://www.mgravey.com/markroot/')).toBe('https://www.mgravey.com/markroot/agent-guide.md');
  expect(agentGuideUrl('https://www.mgravey.com/markroot/index.html')).toBe(
    'https://www.mgravey.com/markroot/agent-guide.md',
  );
});

it('opens the guide in a new tab and copies its absolute address', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const { host } = mountUi(createElement(AgentGuideLink));

  const link = element<HTMLAnchorElement>(host, 'a');
  expect(link.getAttribute('href')).toBe(AGENT_GUIDE_PATH);
  expect(link.target).toBe('_blank');

  const copy = button(host, 'Copy AI agent guide link');
  expect(copy.textContent).toBe('Copy link');
  click(copy);
  await flush();
  expect(writeText).toHaveBeenCalledWith(new URL(AGENT_GUIDE_PATH, document.baseURI).href);
  expect(element(host, '.agent-guide-status').textContent).toBe('Link copied');

  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(copy.textContent).toBe('Copy link');
});

it('reports a clipboard failure', async () => {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
  const { host } = mountUi(createElement(AgentGuideLink));
  click(button(host, 'Copy AI agent guide link'));
  await flush();
  expect(element(host, '.agent-guide-status').textContent).toBe('Copy failed');
});
