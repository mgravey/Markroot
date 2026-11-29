import { parseFrontmatter } from '@markroot/metadata';
import type { ExportFormat } from '@markroot/export';

const MAX_STEM_LENGTH = 120;

/**
 * Name for a downloaded export: the front matter title when there is one (else the source file name),
 * followed by a compact local timestamp, e.g. `My Paper 20261129-1549.pdf`.
 */
export function exportDownloadName(
  sourcePath: string,
  source: string | undefined,
  format: ExportFormat,
  now = new Date(),
): string {
  const title = source === undefined ? undefined : parseFrontmatter(source)?.title;
  const stem =
    (typeof title === 'string' && safeStem(title.replace(/[*_`$]/g, ''))) ||
    safeStem(sourceStem(sourcePath)) ||
    'document';
  return `${stem} ${compactTimestamp(now)}.${format}`;
}

/** Local date and time to the minute, as `YYYYMMDD-HHMM`. */
export function compactTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function sourceStem(path: string): string {
  return (path.replaceAll('\\', '/').split('/').at(-1) ?? '').replace(/\.(?:md|qmd)$/i, '');
}

/** Drops characters that file systems reject and collapses whitespace. */
function safeStem(value: string): string {
  return value
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_STEM_LENGTH)
    .replace(/[\s.]+$/, '')
    .replace(/^\.+/, '');
}
