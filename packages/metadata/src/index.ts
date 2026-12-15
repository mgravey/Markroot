import { parseDocument } from 'yaml';

/**
 * Document title block read from YAML front matter. Accepts plain Pandoc metadata (`author: Jane Doe`,
 * `author: [{name, affiliation, email}]`) and the Quarto author/affiliation schema (`affiliations` with `id`/`ref`).
 * Values stay Markdown strings; renderers format them.
 */
export interface TitleBlock {
  readonly title?: string;
  readonly subtitle?: string;
  readonly thanks?: string;
  readonly authors: readonly TitleBlockAuthor[];
  readonly date?: string;
  readonly abstract?: string;
  readonly abstractTitle: string;
  readonly keywords: readonly string[];
}

export interface TitleBlockAuthor {
  readonly name: string;
  readonly affiliations: readonly string[];
  readonly email?: string;
  readonly orcid?: string;
  readonly corresponding: boolean;
}

export interface TitleBlockOptions {
  /** Used for `date: today`, `now` and `last-modified`. Defaults to the current time. */
  readonly now?: Date;
}

export interface Frontmatter {
  /** YAML text between the delimiters. */
  readonly yaml: string;
  /** Source offsets of the whole block, delimiters included. */
  readonly from: number;
  readonly to: number;
}

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function findFrontmatter(source: string): Frontmatter | undefined {
  const match = FRONTMATTER.exec(source);
  return match ? { yaml: match[1]!, from: 0, to: match[0].length } : undefined;
}

/** Parsed front matter mapping, or undefined when there is none or it is not valid YAML. */
export function parseFrontmatter(source: string): Readonly<Record<string, unknown>> | undefined {
  const frontmatter = findFrontmatter(source);
  if (!frontmatter) return undefined;
  const document = parseDocument(frontmatter.yaml);
  if (document.errors.length) return undefined;
  const value: unknown = document.toJS();
  return record(value);
}

export function readTitleBlock(
  metadata: Readonly<Record<string, unknown>> | undefined,
  options: TitleBlockOptions = {},
): TitleBlock {
  const meta = metadata ?? {};
  const registry = affiliationRegistry(meta.affiliations ?? meta.affiliation);
  const date = text(meta.date);
  const title = text(meta.title);
  const subtitle = text(meta.subtitle);
  const thanks = text(meta.thanks);
  const abstract = text(meta.abstract);
  return {
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(thanks ? { thanks } : {}),
    authors: list(meta.author ?? meta.authors).flatMap((value) => {
      const author = readAuthor(value, registry);
      return author ? [author] : [];
    }),
    ...(date ? { date: resolveDate(date, options.now ?? new Date()) } : {}),
    ...(abstract ? { abstract } : {}),
    abstractTitle: text(meta['abstract-title']) ?? 'Abstract',
    keywords: keywords(meta.keywords),
  };
}

/** `email · ORCID 0000-…`, the third line under an author name. */
export function authorContact(author: TitleBlockAuthor): string | undefined {
  const parts = [author.email, author.orcid ? `ORCID ${author.orcid}` : undefined].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}

/**
 * The abstract box as printed: keywords follow the abstract, or stand alone under a "Keywords" label.
 * Pandoc's default templates only store keywords as document metadata, so Markroot prints them this way in both the
 * preview and exports.
 */
export function printedAbstract(block: TitleBlock): { readonly title: string; readonly body: string } | undefined {
  const keywordLine = block.keywords.join(', ');
  if (block.abstract)
    return {
      title: block.abstractTitle,
      body: keywordLine ? `${block.abstract.trimEnd()}\n\n**Keywords:** ${keywordLine}` : block.abstract,
    };
  return keywordLine ? { title: 'Keywords', body: keywordLine } : undefined;
}

export type PandocTitleFormat = 'typst' | 'html' | 'docx';

/**
 * Rewrites the title metadata into the shape Pandoc's built-in templates print, so exports match the preview:
 * resolved affiliations, contact details, `date: today`, and keywords. Other keys and YAML comments are preserved.
 * Do not use with a custom template, which may expect the original schema.
 */
export function normalizeFrontmatterForPandoc(
  source: string,
  format: PandocTitleFormat,
  options: TitleBlockOptions = {},
): string {
  const frontmatter = findFrontmatter(source);
  if (!frontmatter && format !== 'typst') return source;
  const document = parseDocument(frontmatter?.yaml ?? '{}');
  if (document.errors.length) return source;
  const meta = record(document.toJS());
  if (!meta) return source;
  if (format === 'typst') {
    // Pandoc's built-in Typst template otherwise uses Letter and Libertinus.
    const defaults = {
      papersize: 'a4',
      margin: { x: '20mm', y: '20mm' },
      mainfont: 'Source Serif 4',
      fontsize: '12pt',
    };
    for (const [key, value] of Object.entries(defaults)) {
      if (!document.has(key)) document.set(key, value);
    }
  }
  const block = readTitleBlock(meta, options);
  if (block.authors.length) {
    document.set(
      'author',
      block.authors.map((author) =>
        format === 'typst'
          ? { name: author.name, affiliation: author.affiliations.join('; '), email: authorContact(author) ?? '' }
          : authorLine(author),
      ),
    );
    document.delete('authors');
  }
  if (block.date && block.date !== text(meta.date)) document.set('date', block.date);
  const printed = printedAbstract(block);
  if (printed) {
    // Pandoc parses a metadata value that does not end in a newline as inline text, turning paragraph breaks into
    // line breaks. Keep multi-paragraph values in block form.
    document.set('abstract', printed.body.includes('\n\n') ? `${printed.body.trimEnd()}\n` : printed.body);
    document.set('abstract-title', printed.title);
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const yaml = String(document).replace(/\n/g, newline);
  const body = frontmatter ? source.slice(frontmatter.to) : newline + source;
  return `---${newline}${yaml}---${newline}${body}`;
}

/**
 * Adds a bibliography file to the front matter, after any the document already lists, creating the front matter
 * when there is none. Invalid YAML is left alone.
 */
export function addBibliography(source: string, path: string): string {
  const frontmatter = findFrontmatter(source);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  if (!frontmatter)
    return `---${newline}bibliography: ${JSON.stringify(path)}${newline}---${newline}${newline}${source}`;
  const document = parseDocument(frontmatter.yaml);
  const meta = document.errors.length ? undefined : record(document.toJS());
  if (!meta) return source;
  const existing = list(meta.bibliography).flatMap((item) => (typeof item === 'string' ? [item] : []));
  document.set('bibliography', [...existing, path]);
  return `---${newline}${String(document).replace(/\n/g, newline)}---${newline}${source.slice(frontmatter.to)}`;
}

/** One-line author for formats whose default template prints each author as a single paragraph (HTML, DOCX). */
export function authorLine(author: TitleBlockAuthor): string {
  return [author.name, author.affiliations.join('; '), authorContact(author)].filter(Boolean).join(' — ');
}

function readAuthor(value: unknown, registry: ReadonlyMap<string, string>): TitleBlockAuthor | undefined {
  const plain = text(value);
  if (plain) return { name: plain, affiliations: [], corresponding: false };
  const author = record(value);
  if (!author) return undefined;
  const name = personName(author.name) ?? personName(author);
  if (!name) return undefined;
  const email = text(author.email);
  const orcid = text(author.orcid)?.replace(/^https?:\/\/orcid\.org\//i, '');
  return {
    name,
    affiliations: list(author.affiliations ?? author.affiliation).flatMap((item) => {
      const resolved = resolveAffiliation(item, registry);
      return resolved ? [resolved] : [];
    }),
    ...(email ? { email } : {}),
    ...(orcid ? { orcid } : {}),
    corresponding: author.corresponding === true,
  };
}

function personName(value: unknown): string | undefined {
  const plain = text(value);
  if (plain) return plain;
  const name = record(value);
  if (!name) return undefined;
  return text(name.literal) ?? ([text(name.given), text(name.family)].filter(Boolean).join(' ') || undefined);
}

function affiliationRegistry(value: unknown): ReadonlyMap<string, string> {
  const registry = new Map<string, string>();
  for (const item of list(value)) {
    const affiliation = record(item);
    const id = text(affiliation?.id);
    const formatted = affiliation ? formatAffiliation(affiliation) : undefined;
    if (id && formatted) registry.set(id, formatted);
  }
  return registry;
}

function resolveAffiliation(value: unknown, registry: ReadonlyMap<string, string>): string | undefined {
  const plain = text(value);
  if (plain) return registry.get(plain) ?? plain;
  const affiliation = record(value);
  if (!affiliation) return undefined;
  const ref = text(affiliation.ref);
  if (ref) return registry.get(ref) ?? ref;
  return formatAffiliation(affiliation) ?? (text(affiliation.id) ? registry.get(text(affiliation.id)!) : undefined);
}

function formatAffiliation(affiliation: Readonly<Record<string, unknown>>): string | undefined {
  const parts = [
    affiliation.department,
    affiliation.name,
    affiliation.city,
    affiliation.region ?? affiliation.state,
    affiliation.country,
  ]
    .map(text)
    .filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(', ') : undefined;
}

function resolveDate(value: string, now: Date): string {
  if (!/^(?:today|now|last-modified)$/i.test(value.trim())) return value;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function keywords(value: unknown): readonly string[] {
  const plain = text(value);
  if (plain)
    return plain
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  return list(value).flatMap((item) => {
    const keyword = text(item);
    return keyword ? [keyword] : [];
  });
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() ? value.trim() : undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return undefined;
}

function list(value: unknown): readonly unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
