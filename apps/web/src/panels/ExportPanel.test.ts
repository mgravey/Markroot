// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { ExportPanel } from './ExportPanel.js';

function setup(overrides: Partial<ComponentProps<typeof ExportPanel>> = {}) {
  const props = {
    disabled: false,
    busy: false,
    progress: undefined,
    onCancel: vi.fn(),
    onExport: vi.fn().mockResolvedValue(undefined),
  };
  const { host, render } = mountUi(createElement(ExportPanel, { ...props, ...overrides }));
  return {
    host,
    props,
    render: (next: Partial<ComponentProps<typeof ExportPanel>>) =>
      render(createElement(ExportPanel, { ...props, ...overrides, ...next })),
  };
}

function formatButtons(host: HTMLElement) {
  return [...host.querySelectorAll('button')].filter((control) => control.querySelector('strong'));
}

it('uses the selected destination for each export format', () => {
  const { host, props } = setup();
  const formats = formatButtons(host);
  expect(formats.map((control) => control.querySelector('strong')?.textContent)).toEqual(['HTML', 'DOCX', 'PDF']);
  expect(host.querySelector('[role="progressbar"]')).toBeNull();

  const destination = field<HTMLSelectElement>(host, 'Destination');
  expect(destination.value).toBe('download');
  click(formats[0]!);
  changeValue(destination, 'save-as');
  click(formats[1]!);
  changeValue(destination, 'workspace');
  click(formats[2]!);
  expect(props.onExport.mock.calls).toEqual([
    ['html', 'download'],
    ['docx', 'save-as'],
    ['pdf', 'workspace'],
  ]);
});

it('disables exports without a document and announces running and completed progress', () => {
  const { host, props, render } = setup({ disabled: true });
  const formats = formatButtons(host);
  expect(formats.every((control) => control.disabled)).toBe(true);
  click(formats[0]!);
  expect(props.onExport).not.toHaveBeenCalled();

  render({
    disabled: false,
    busy: true,
    progress: { format: 'pdf', phase: 'typst', completed: 2, total: 4 },
  });
  expect(formats.every((control) => control.disabled)).toBe(true);
  expect(field<HTMLSelectElement>(host, 'Destination').disabled).toBe(true);
  const live = element(host, 'section[aria-live="polite"]');
  const progress = element(live, '[role="progressbar"][aria-label="PDF export progress"]');
  expect(progress.getAttribute('aria-valuemin')).toBe('0');
  expect(progress.getAttribute('aria-valuemax')).toBe('100');
  expect(progress.getAttribute('aria-valuenow')).toBe('50');
  expect(live.textContent).toContain('Exporting PDF…');
  expect(live.querySelector('li.active')?.textContent).toContain('Typst');
  click(button(live, 'Cancel export'));
  expect(props.onCancel).toHaveBeenCalledOnce();

  render({
    disabled: false,
    busy: false,
    progress: { format: 'html', phase: 'complete', completed: 3, total: 3, message: 'chapter.html is ready' },
  });
  expect(live.textContent).toContain('chapter.html is ready');
  expect(live.textContent).not.toContain('Typst');
  expect(live.querySelector('[aria-label="HTML export progress"]')?.getAttribute('aria-valuenow')).toBe('100');
  expect(live.querySelector('button')).toBeNull();
  expect(formats.every((control) => !control.disabled)).toBe(true);
});
