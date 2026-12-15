// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { defaultSettings } from '@markroot/settings';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { SettingsPanel } from './SettingsPanel.js';

function setup(overrides: Partial<ComponentProps<typeof SettingsPanel>> = {}) {
  const settings = defaultSettings();
  const props = {
    settings,
    aiModelSetup: undefined,
    agentFolder: undefined,
    allowedAgentFolders: [],
    onChange: vi.fn(),
    onAiCommitSuggestionsChange: vi.fn(),
    onAgentConsentChange: vi.fn(),
    onAddAgentInstructions: vi.fn(),
  };
  const { host, render } = mountUi(createElement(SettingsPanel, { ...props, ...overrides }));
  return {
    host,
    settings,
    props,
    render: (next: Partial<ComponentProps<typeof SettingsPanel>>) =>
      render(createElement(SettingsPanel, { ...props, ...overrides, ...next })),
  };
}

it('scopes controls to the open folder and lists consent for closed folders', () => {
  const folder = { id: 'paper-id', name: 'Paper' };
  const { host, props, render } = setup({ allowedAgentFolders: [folder] });
  const label = 'Let AI agents talk to this tab for Paper';
  expect(host.textContent).not.toContain(label);
  expect(host.textContent).not.toContain('Add agent instructions to this folder');
  click(button(host, 'Revoke agent access for Paper'));
  expect(props.onAgentConsentChange).toHaveBeenLastCalledWith(folder, false);

  render({ agentFolder: { name: 'Paper', id: undefined } });
  expect(field<HTMLInputElement>(host, label).disabled).toBe(true);
  click(button(host, 'Add agent instructions to this folder'));
  expect(props.onAddAgentInstructions).toHaveBeenCalledOnce();

  const other = { id: 'other-id', name: 'Paper' };
  render({ agentFolder: other });
  expect(field<HTMLInputElement>(host, label).checked).toBe(false);
  click(field(host, label));
  expect(props.onAgentConsentChange).toHaveBeenLastCalledWith(other, true);
  render({ agentFolder: other, allowedAgentFolders: [folder, other] });
  expect(field<HTMLInputElement>(host, label).checked).toBe(true);
  click(button(host, 'Revoke agent access for Paper (open) (Local folder · other-id)'));
  expect(props.onAgentConsentChange).toHaveBeenLastCalledWith(other, false);
});

it('applies theme, typography, local identity and preference changes', () => {
  const { host, props, settings, render } = setup();
  expect(button(host, 'System').getAttribute('aria-pressed')).toBe('true');
  for (const [label, theme] of [
    ['Dark', 'dark'],
    ['Light', 'light'],
    ['System', 'system'],
  ] as const) {
    click(button(host, label));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, theme });
  }
  render({ settings: { ...settings, theme: 'dark' } });
  expect(button(host, 'Dark').getAttribute('aria-pressed')).toBe('true');
  expect(button(host, 'System').getAttribute('aria-pressed')).toBe('false');
  render({});

  for (const [label, value, changes] of [
    ['Source font', 'sans', { sourceFont: 'sans' }],
    ['Viewer font', 'mono', { viewerFont: 'mono' }],
    ['Source size', '8', { sourceFontSize: 12 }],
    ['Viewer line spacing', '1.85', { viewerLineHeight: 1.85 }],
    ['A4 font size (pt)', '10.5', { viewerA4FontSize: 10.5 }],
    ['Viewer size', '35', { viewerFontSize: 28 }],
    ['Viewer size', '19.6', { viewerFontSize: 20 }],
    ['Display name', 'Ada', { profile: { ...settings.profile, displayName: 'Ada' } }],
    ['Git email', 'ada@example.test', { profile: { ...settings.profile, email: 'ada@example.test' } }],
  ] as const) {
    changeValue(field(host, label), value);
    expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, ...changes });
  }

  for (const [label, key] of [
    ['Show line numbers in A4 view', 'viewerA4LineNumbers'],
    ['Justify viewer paragraphs', 'viewerJustified'],
    ['Autosave documents', 'autosave'],
    ['Allow remote preview resources', 'allowRemoteResources'],
  ] as const) {
    click(field(host, label));
    expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, [key]: true });
  }
});

it('supports setting, fitting, and resetting the rendered width', () => {
  const { host, props, settings, render } = setup();
  const width = field<HTMLInputElement>(host, 'Rendered width');
  const fit = field<HTMLInputElement>(host, 'Fit the pane width');
  const reset = host.querySelector<HTMLButtonElement>('[aria-label="Reset rendered width"]')!;
  expect(width.getAttribute('aria-valuetext')).toBe('100% of the default width');
  expect(reset.disabled).toBe(true);
  changeValue(width, '125');
  expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, viewerWidth: 125 });
  click(fit);
  expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, viewerWidth: 0 });

  render({ settings: { ...settings, viewerWidth: 0 } });
  expect(fit.checked).toBe(true);
  expect(width.disabled).toBe(true);
  expect(width.getAttribute('aria-valuetext')).toBe('Fit pane');
  expect(host.querySelector('output[for="viewer-width"]')?.textContent).toBe('Fit');
  click(fit);
  expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, viewerWidth: 100 });

  render({ settings: { ...settings, viewerWidth: 125 } });
  expect(width.disabled).toBe(false);
  expect(host.querySelector('output[for="viewer-width"]')?.textContent).toBe('125%');
  click(reset);
  expect(props.onChange).toHaveBeenLastCalledWith({ ...settings, viewerWidth: 100 });
});

it('announces model setup, determinate progress, readiness and errors when enabled', () => {
  const { host, props, settings, render } = setup({
    aiModelSetup: { phase: 'checking', message: 'Checking Chrome support' },
  });
  const toggle = field<HTMLInputElement>(host, 'Generate commit messages with Chrome on-device AI');
  expect(host.querySelector('[role="status"]')).toBeNull();
  click(toggle);
  expect(props.onAiCommitSuggestionsChange).toHaveBeenLastCalledWith(true);
  expect(props.onChange).not.toHaveBeenCalled();

  const enabled = { ...settings, aiCommitSuggestions: true };
  render({ settings: enabled });
  const status = element(host, '[role="status"][aria-live="polite"]');
  expect(status.textContent).toContain('Checking support');
  expect(status.textContent).toContain('Checking Chrome support');

  render({ settings: enabled, aiModelSetup: { phase: 'downloading', message: 'Contacting Chrome' } });
  const progress = element(status, '[role="progressbar"][aria-label="Chrome on-device AI model download"]');
  expect(progress.hasAttribute('aria-valuenow')).toBe(false);
  expect(status.textContent).toContain('Preparing model');

  render({ settings: enabled, aiModelSetup: { phase: 'downloading', message: 'Downloading', loaded: 0.375 } });
  expect(progress.getAttribute('aria-valuenow')).toBe('38');
  expect(status.textContent).toContain('38%');

  render({ settings: enabled, aiModelSetup: { phase: 'ready', message: 'Downloaded' } });
  expect(status.textContent).toContain('Model ready');
  expect(status.querySelector('[role="progressbar"]')).toBeNull();

  render({ settings: enabled, aiModelSetup: { phase: 'unavailable', message: 'Chrome rejected the download' } });
  const alert = element(host, '[role="alert"][aria-live="assertive"]');
  expect(alert.textContent).toContain('Model unavailable');
  expect(alert.textContent).toContain('Chrome rejected the download');
  click(toggle);
  expect(props.onAiCommitSuggestionsChange.mock.calls).toEqual([[true], [false]]);
});

it('exposes the optional voice comment prototype toggle and setup status', () => {
  const onAiVoiceCommentsChange = vi.fn();
  const { host, settings, render } = setup({
    onAiVoiceCommentsChange,
    voiceModelSetup: { phase: 'ready', message: 'Chrome on-device AI audio input is ready' },
  });
  const toggle = field<HTMLInputElement>(host, 'Dictate comments with Chrome on-device AI (prototype)');
  expect(toggle.checked).toBe(false);
  expect(host.querySelector('[role="status"]')).toBeNull();

  click(toggle);
  expect(onAiVoiceCommentsChange).toHaveBeenCalledExactlyOnceWith(true);

  render({
    settings: { ...settings, aiVoiceComments: true },
    onAiVoiceCommentsChange,
    voiceModelSetup: { phase: 'ready', message: 'Chrome on-device AI audio input is ready' },
  });
  expect(element(host, '[role="status"]').textContent).toContain('Chrome on-device AI audio input is ready');
});
