import { describe, expect, it } from 'vitest';
import { compactTimestamp, exportDownloadName } from './export-filename.js';

const now = new Date(2026, 10, 29, 9, 5, 42);

describe('exportDownloadName', () => {
  it('uses the front matter title and a compact local timestamp to the minute', () => {
    const source = '---\ntitle: "Spatial *QuickSampling*: a/b test?"\n---\n\nBody';
    expect(exportDownloadName('papers/paper.qmd', source, 'pdf', now)).toBe(
      'Spatial QuickSampling a b test 20261129-0905.pdf',
    );
  });

  it('falls back to the source file name without a usable title', () => {
    expect(exportDownloadName('papers/my_paper.qmd', 'No front matter', 'docx', now)).toBe(
      'my_paper 20261129-0905.docx',
    );
    expect(exportDownloadName('paper.md', '---\ntitle: "  "\n---\n', 'html', now)).toBe('paper 20261129-0905.html');
    expect(exportDownloadName('paper.md', undefined, 'html', now)).toBe('paper 20261129-0905.html');
    expect(exportDownloadName('.qmd', undefined, 'pdf', now)).toBe('document 20261129-0905.pdf');
  });

  it('keeps long titles to a bounded length', () => {
    const source = `---\ntitle: ${'word '.repeat(60)}\n---\n`;
    expect(exportDownloadName('a.md', source, 'pdf', now).length).toBeLessThanOrEqual(
      120 + ' 20261129-0905.pdf'.length,
    );
  });
});

it('pads every timestamp field', () => {
  expect(compactTimestamp(new Date(2027, 0, 2, 3, 4))).toBe('20270102-0304');
});
