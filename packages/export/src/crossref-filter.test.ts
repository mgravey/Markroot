import { describe, expect, it } from 'vitest';
import { convert } from 'pandoc-wasm';
import { CROSSREF_FILTER, CROSSREF_FILTER_FILE } from './crossref-filter.js';

// Runs the real Pandoc WASM engine (Node build) so the Lua filter is tested against the Pandoc version we ship.
const BIBTEX = '@article{doe2026, author = {Doe, Jane}, title = {A Study}, year = {2026}}';

async function pandoc(source: string, to: string, extra: Record<string, unknown> = {}) {
  const result = await convert(
    {
      from: 'markdown+fenced_divs+tex_math_dollars',
      to,
      bibliography: ['refs.bib'],
      filters: [CROSSREF_FILTER_FILE, 'citeproc'],
      wrap: 'none',
      ...extra,
    },
    source,
    { [CROSSREF_FILTER_FILE]: CROSSREF_FILTER, 'refs.bib': BIBTEX, 'a.png': 'png' },
  );
  const warnings = result.warnings
    .map((warning) => (warning as { pretty?: string }).pretty ?? '')
    .filter((pretty) => !pretty.startsWith('Loaded '));
  return { text: result.stdout, warnings, stderr: result.stderr };
}

const DOCUMENT = `---
title: Paper
---

# Introduction {#sec-intro}

See @fig-map, @tbl-data, @eq-balance, @sec-methods, [see @fig-panel] and [@doe2026]. Missing: @fig-none.

![The basin.](a.png){#fig-map}

## Background

# Methods {#sec-methods}

| A | B |
|---|---|
| 1 | 2 |
: Data table. {#tbl-data}

| C |
|---|
| 3 |

$$
R = P - E
$$ {#eq-balance}

$$
x = 1
$$

::: {#fig-panel layout-ncol=2}
![Left](a.png){#fig-left}

![Right](a.png){#fig-right}

Two panels.
:::

# Notes {.unnumbered}

See @fig-right.
`;

describe('cross-reference filter', () => {
  it('numbers like the preview and resolves cross-references before citeproc', async () => {
    const { text, warnings } = await pandoc(DOCUMENT, 'plain');
    expect(warnings).toEqual([]);
    expect(text).toContain('See Figure 1, Table 1, Equation 1, Section 2, see Figure 2 and (Doe 2026).');
    expect(text).toContain('Missing: @fig-none.');
    expect(text).toMatch(/1 Introduction/);
    expect(text).toMatch(/1\.1 Background/);
    expect(text).toMatch(/2 Methods/);
    expect(text).toMatch(/\nNotes\n/);
    expect(text).toContain('Table 1. Data table.');
    expect(text).toContain(': Table 2.');
    expect(text).toMatch(/E\s+\(1\)/u);
    expect(text).toMatch(/1\s+\(2\)/u);
    expect(text).not.toContain('{#eq-balance}');
    expect(text).toContain('See Figure 4.');
    expect(text).toContain('Doe, Jane. 2026.');
  });

  it('captions and links figures in HTML', async () => {
    const { text } = await pandoc(DOCUMENT, 'html5');
    const captions = [...text.matchAll(/<figcaption>([\s\S]*?)<\/figcaption>/g)].map((match) => match[1]!.trim());
    // The panel is numbered before its sub-figures, as in the preview.
    expect(captions).toEqual(['Figure 1. The basin.', 'Figure 3. Left', 'Figure 4. Right', 'Figure 2. Two panels.']);
    expect(text).toContain('<a href="#fig-map">Figure 1</a>');
    expect(text).toContain('<a href="#eq-balance">Equation 1</a>');
    expect(text).toContain('id="eq-balance"');
    expect(text).toMatch(/<figure id="fig-panel"[\s\S]*<figure id="fig-left"/);
    expect(text).toContain('<span class="header-section-number">1.1</span>');
  });

  it('writes Typst with labels for every link target and no duplicate figure numbers', async () => {
    const { text, warnings } = await pandoc(DOCUMENT, 'typst');
    expect(warnings).toEqual([]);
    expect(text).toMatch(/^#set figure\(numbering: none\)/);
    for (const id of ['fig-map', 'tbl-data', 'eq-balance', 'sec-methods', 'fig-panel', 'fig-right'])
      expect(text).toContain(`<${id}>`);
    expect(text).toContain('#link(<fig-map>)[Figure 1]');
    expect(text).toContain('#set math.equation(numbering: _ => "(1)")');
    expect(text).toContain('#set math.equation(numbering: _ => "(2)")');
  });

  it('turns section numbers off with number-sections: false', async () => {
    const { text } = await pandoc(`---\nnumber-sections: false\n---\n\n# Intro {#sec-a}\n\nSee @sec-a.\n`, 'plain');
    expect(text).toContain('Intro');
    expect(text).not.toMatch(/1 Intro/);
    expect(text).toContain('See Section.');
  });

  it('reads number-sections from a format block', async () => {
    const { text } = await pandoc(`---\nformat:\n  html:\n    number-sections: false\n---\n\n# Intro\n`, 'plain');
    expect(text).not.toMatch(/1 Intro/);
  });

  it('numbers a labeled image without a caption and a fig-cap div', async () => {
    const { text } = await pandoc(
      `![](a.png){#fig-bare}\n\n::: {#fig-cap fig-cap="From the *attribute*."}\nBody text.\n:::\n\n@fig-bare and @fig-cap.\n`,
      'html5',
    );
    expect(text).toMatch(/<figure id="fig-bare">[\s\S]*?<figcaption>Figure 1\.<\/figcaption>/);
    expect(text).toContain('<figcaption>Figure 2. From the <em>attribute</em>.</figcaption>');
    expect(text).toContain('<a href="#fig-bare">Figure 1</a> and <a href="#fig-cap">Figure 2</a>.');
  });
});
