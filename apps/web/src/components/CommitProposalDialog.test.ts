// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { CommitProposalDialog } from './CommitProposalDialog.js';

beforeAll(() => {
  // jsdom does not implement the native modal methods.
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

function setup(overrides: Partial<ComponentProps<typeof CommitProposalDialog>> = {}) {
  const props = {
    phase: 'preparing' as const,
    fileCount: 0,
    onProposalChange: vi.fn(),
    onAccept: vi.fn(),
    onRegenerate: vi.fn(),
    onCancel: vi.fn(),
  };
  const { host, render } = mountUi(createElement(CommitProposalDialog, { ...props, ...overrides }));
  const dialog = element<HTMLDialogElement>(host, 'dialog');
  return {
    dialog,
    props,
    render: (next: Partial<ComponentProps<typeof CommitProposalDialog>>) =>
      render(createElement(CommitProposalDialog, { ...props, ...overrides, ...next })),
  };
}

function requestCancel(dialog: HTMLDialogElement) {
  const event = new Event('cancel', { cancelable: true });
  act(() => {
    dialog.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
}

it('opens a named modal, announces model progress, and allows cancel while preparing', () => {
  const { dialog, props, render } = setup();
  expect(dialog.open).toBe(true);
  expect(dialog.getAttribute('aria-labelledby')).toBe(element(dialog, 'h2').id);
  expect(dialog.querySelector('h2')?.textContent).toBe('AI commit proposal');
  expect(dialog.textContent).toContain('… candidate files');
  const live = element(dialog, '[aria-live="polite"]');
  expect(live.textContent).toContain('Preparing local AI');
  expect(button(dialog, 'Accept & Commit').disabled).toBe(true);

  render({ fileCount: 1, progress: { phase: 'downloading', message: 'Starting download', loaded: 0 } });
  expect(dialog.textContent).toContain('1 candidate file');
  expect(dialog.textContent).not.toContain('1 candidate files');
  const progress = element(live, '[role="progressbar"][aria-label="Chrome AI model download"]');
  expect(progress.hasAttribute('aria-valuenow')).toBe(false);
  expect(live.textContent).toContain('Starting download');

  render({ progress: { phase: 'downloading', message: 'Downloading', loaded: 0.6 } });
  expect(progress.getAttribute('aria-valuenow')).toBe('60');

  requestCancel(dialog);
  click(button(dialog, 'Cancel commit proposal'));
  click(button(dialog, 'Cancel'));
  expect(props.onCancel).toHaveBeenCalledTimes(3);
});

it('focuses the proposed subject, preserves other edits and delegates ready actions', () => {
  const { dialog, props, render } = setup();
  const proposal = { subject: 'docs: update chapter', body: 'Clarify the new section.' };
  render({
    phase: 'ready',
    proposal,
    fileCount: 2,
    ignored: ['a.tmp', 'b.tmp', 'c.tmp', 'd.tmp', 'e.tmp', 'f.tmp', 'g.tmp'],
  });
  const subject = field<HTMLInputElement>(dialog, 'Subject');
  const body = field<HTMLTextAreaElement>(dialog, 'Body');
  expect(document.activeElement).toBe(subject);
  expect(subject.value).toBe(proposal.subject);
  expect(body.value).toBe(proposal.body);
  expect(dialog.textContent).toContain(
    'Ignored by .gitignore and left out of this commit: a.tmp, b.tmp, c.tmp, d.tmp, e.tmp and 2 more.',
  );
  expect(dialog.textContent).not.toContain('f.tmp');

  changeValue(subject, 'docs: revise chapter');
  changeValue(body, 'Explain the edits.');
  expect(props.onProposalChange.mock.calls).toEqual([
    [{ ...proposal, subject: 'docs: revise chapter' }],
    [{ ...proposal, body: 'Explain the edits.' }],
  ]);

  const accept = button(dialog, 'Accept & Commit');
  click(accept);
  expect(props.onAccept).toHaveBeenCalledOnce();
  click(button(dialog, 'Regenerate'));
  expect(props.onRegenerate).toHaveBeenCalledOnce();
  render({ phase: 'ready', proposal: { subject: '  ', body: proposal.body } });
  expect(accept.disabled).toBe(true);
  click(accept);
  expect(props.onAccept).toHaveBeenCalledOnce();
});

it('announces commit creation and blocks cancellation or a second acceptance', () => {
  const { dialog, props } = setup({ phase: 'committing', fileCount: 2 });
  expect(element(dialog, '[aria-live="polite"]').textContent).toContain('Creating local commit');
  for (const label of ['Cancel', 'Cancel commit proposal', 'Accept & Commit']) {
    const control = button(dialog, label);
    expect(control.disabled).toBe(true);
    click(control);
  }
  requestCancel(dialog);
  expect(props.onCancel).not.toHaveBeenCalled();
  expect(props.onAccept).not.toHaveBeenCalled();
});
