// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import type { ReviewChange, ReviewDraft } from '@markroot/review';
import { button, click, mountUi } from '../../test/ui-test-utils.js';
import { ReviewPanel } from './ReviewPanel.js';

const first: ReviewChange = {
  id: 'first',
  baseRange: { from: 0, to: 3 },
  compareRange: { from: 0, to: 4 },
  baseText: 'One',
  compareText: 'Once',
  segments: [],
  decision: 'pending',
  authors: [],
};
const second: ReviewChange = {
  ...first,
  id: 'second',
  authors: [
    { actorId: 'ada', displayName: 'Ada' },
    { actorId: 'lin', displayName: 'Lin' },
  ],
  decision: 'accept',
};
const draft: ReviewDraft = {
  baseFingerprint: 'base',
  base: 'One',
  compare: 'Once',
  changes: [first, second],
  pieces: [],
};

function setup(overrides: Partial<ComponentProps<typeof ReviewPanel>> = {}) {
  const props = {
    draft,
    activeChangeId: undefined,
    attributionBusy: false,
    onSelect: vi.fn(),
    onDecide: vi.fn(),
    onDecideAll: vi.fn(),
    onApply: vi.fn(),
  };
  const { host, render } = mountUi(createElement(ReviewPanel, { ...props, ...overrides }));
  return {
    host,
    props,
    render: (next: Partial<ComponentProps<typeof ReviewPanel>>) =>
      render(createElement(ReviewPanel, { ...props, ...overrides, ...next })),
  };
}

it('explains when no branch comparison is open', () => {
  const { host } = setup({ draft: undefined });
  expect(host.textContent).toContain('No branch comparison is open.');
  expect(host.querySelector('button')).toBeNull();
});

it('navigates changes cyclically and reports attribution and decision state', () => {
  const { host, props, render } = setup({ attributionBusy: true });
  expect(host.textContent).toContain('Change 1 of 2');
  expect(host.textContent).toContain('Finding author… · Needs decision');
  click(button(host, 'Previous tracked change'));
  expect(props.onSelect).toHaveBeenLastCalledWith('second');

  render({ activeChangeId: 'second' });
  expect(host.textContent).toContain('Change 2 of 2');
  expect(host.textContent).toContain('Ada, Lin · Compared branch accepted');
  expect(button(host, 'Accept change').getAttribute('aria-pressed')).toBe('true');
  expect(button(host, 'Reject change').getAttribute('aria-pressed')).toBe('false');
  click(button(host, 'Next tracked change'));
  expect(props.onSelect.mock.calls).toEqual([['second'], ['first']]);
});

it('passes individual and bulk decisions and blocks applying until review is complete', () => {
  const { host, props, render } = setup({ activeChangeId: 'first' });
  const apply = button(host, 'Apply reviewed result');
  expect(apply.disabled).toBe(true);
  expect(host.textContent).toContain('1 change(s) still need a decision.');
  expect(button(host, 'Accept change').getAttribute('aria-pressed')).toBe('false');
  click(apply);
  expect(props.onApply).not.toHaveBeenCalled();

  click(button(host, 'Accept change'));
  click(button(host, 'Reject change'));
  expect(props.onDecide.mock.calls).toEqual([
    ['first', 'accept'],
    ['first', 'reject'],
  ]);
  click(button(host, 'Accept all'));
  click(button(host, 'Reject all'));
  expect(props.onDecideAll.mock.calls).toEqual([['accept'], ['reject']]);
  expect(button(host, 'Accept all').getAttribute('aria-pressed')).toBe('false');
  expect(button(host, 'Reject all').getAttribute('aria-pressed')).toBe('false');

  render({ draft: { ...draft, changes: [{ ...first, decision: 'accept' }, second] } });
  expect(button(host, 'Accept all').getAttribute('aria-pressed')).toBe('true');
  expect(button(host, 'Reject all').getAttribute('aria-pressed')).toBe('false');

  render({
    draft: {
      ...draft,
      changes: [
        { ...first, decision: 'reject' },
        { ...second, decision: 'reject' },
      ],
    },
  });
  expect(button(host, 'Accept all').getAttribute('aria-pressed')).toBe('false');
  expect(button(host, 'Reject all').getAttribute('aria-pressed')).toBe('true');

  render({ draft: { ...draft, changes: [{ ...first, decision: 'reject' }, second] } });
  expect(host.textContent).toContain('Unknown author · Current branch retained');
  expect(host.textContent).not.toContain('still need a decision');
  expect(button(host, 'Reject change').getAttribute('aria-pressed')).toBe('true');
  click(apply);
  expect(props.onApply).toHaveBeenCalledOnce();
});
