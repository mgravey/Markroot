import { describe, expect, it } from 'vitest';
import {
  authorContact,
  authorLine,
  findFrontmatter,
  normalizeFrontmatterForPandoc,
  parseFrontmatter,
  printedAbstract,
  addBibliography,
  readTitleBlock,
} from './index.js';

const QUARTO = `---
title: "Groundwater Recharge Under Climate Change"
subtitle: A multi-scale analysis
thanks: Funded by the Example Foundation.
author:
  - name: Jane Doe
    orcid: https://orcid.org/0000-0002-1825-0097
    email: jane@example.org
    corresponding: true
    affiliations:
      - ref: igf
  - name:
      given: John
      family: Smith
    affiliations:
      - ref: igf
      - ref: unil
affiliations:
  - id: igf
    name: Institute of Geophysics
    department: Earth Sciences
    city: Vienna
    country: Austria
  - id: unil
    name: University of Lausanne
date: today
abstract: |
  We study **recharge** at three scales.
keywords: [groundwater, climate]
# reviewers keep this comment
number-sections: true
---

# Introduction
`;

const now = new Date(2026, 10, 28, 12);

describe('front matter', () => {
  it('finds the leading YAML block only', () => {
    expect(findFrontmatter(QUARTO)?.yaml).toContain('title:');
    expect(findFrontmatter('# Title\n\n---\na: 1\n---\n')).toBeUndefined();
    expect(findFrontmatter('---\r\ntitle: A\r\n...\r\nBody')).toEqual({ yaml: 'title: A', from: 0, to: 20 });
  });

  it('ignores invalid YAML instead of throwing', () => {
    expect(parseFrontmatter('---\ntitle: [unclosed\n---\n')).toBeUndefined();
    expect(parseFrontmatter('---\n- just a list\n---\n')).toBeUndefined();
  });
});

describe('title block', () => {
  it('resolves the Quarto author and affiliation schema', () => {
    const block = readTitleBlock(parseFrontmatter(QUARTO), { now });
    expect(block).toMatchObject({
      title: 'Groundwater Recharge Under Climate Change',
      subtitle: 'A multi-scale analysis',
      thanks: 'Funded by the Example Foundation.',
      date: '2026-11-28',
      abstract: 'We study **recharge** at three scales.',
      abstractTitle: 'Abstract',
      keywords: ['groundwater', 'climate'],
    });
    expect(block.authors).toEqual([
      {
        name: 'Jane Doe',
        affiliations: ['Earth Sciences, Institute of Geophysics, Vienna, Austria'],
        email: 'jane@example.org',
        orcid: '0000-0002-1825-0097',
        corresponding: true,
      },
      {
        name: 'John Smith',
        affiliations: ['Earth Sciences, Institute of Geophysics, Vienna, Austria', 'University of Lausanne'],
        corresponding: false,
      },
    ]);
  });

  it('accepts plain Pandoc author forms', () => {
    const single = readTitleBlock(parseFrontmatter('---\nauthor: Jane Doe\n---\n'));
    expect(single.authors).toEqual([{ name: 'Jane Doe', affiliations: [], corresponding: false }]);

    const pandoc = readTitleBlock(
      parseFrontmatter(
        '---\nauthor:\n  - Ada Lovelace\n  - name: Alan Turing\n    affiliation: University of Manchester\n  - literal: The Consortium\n---\n',
      ),
    );
    expect(pandoc.authors.map((author) => [author.name, author.affiliations])).toEqual([
      ['Ada Lovelace', []],
      ['Alan Turing', ['University of Manchester']],
      ['The Consortium', []],
    ]);
  });

  it('resolves affiliation ids given as plain strings, inline objects and unknown refs', () => {
    const block = readTitleBlock(
      parseFrontmatter(
        `---
authors:
  - name: A
    affiliation: lab
  - name: B
    affiliations:
      - name: Field Station
        country: Chile
      - ref: missing
affiliation:
  - id: lab
    name: The Lab
---
`,
      ),
    );
    expect(block.authors.map((author) => author.affiliations)).toEqual([
      ['The Lab'],
      ['Field Station, Chile', 'missing'],
    ]);
  });

  it('keeps literal dates, comma-separated keywords and a custom abstract title', () => {
    const block = readTitleBlock(
      parseFrontmatter('---\ndate: March 2026\nkeywords: a, b ,c\nabstract-title: Summary\nabstract: Text\n---\n'),
    );
    expect(block).toMatchObject({ date: 'March 2026', keywords: ['a', 'b', 'c'], abstractTitle: 'Summary' });
    expect(readTitleBlock(undefined)).toEqual({ authors: [], abstractTitle: 'Abstract', keywords: [] });
  });

  it('prints keywords after the abstract, or alone under a Keywords label', () => {
    const base = { authors: [], abstractTitle: 'Abstract' } as const;
    expect(printedAbstract({ ...base, abstract: 'Text\n', keywords: ['a', 'b'] })).toEqual({
      title: 'Abstract',
      body: 'Text\n\n**Keywords:** a, b',
    });
    expect(printedAbstract({ ...base, keywords: ['a'] })).toEqual({ title: 'Keywords', body: 'a' });
    expect(printedAbstract({ ...base, keywords: [] })).toBeUndefined();
  });

  it('formats contact details and one-line authors', () => {
    const author = {
      name: 'Jane Doe',
      affiliations: ['A', 'B'],
      email: 'j@x.org',
      orcid: '0000',
      corresponding: true,
    };
    expect(authorContact(author)).toBe('j@x.org · ORCID 0000');
    expect(authorLine(author)).toBe('Jane Doe — A; B — j@x.org · ORCID 0000');
    expect(authorContact({ name: 'X', affiliations: [], corresponding: false })).toBeUndefined();
  });
});

describe('Pandoc normalization', () => {
  it('gives Typst authors resolved affiliations and contact lines, keeping other keys and comments', () => {
    const output = normalizeFrontmatterForPandoc(QUARTO, 'typst', { now });
    const meta = parseFrontmatter(output)!;
    expect(meta.author).toEqual([
      {
        name: 'Jane Doe',
        affiliation: 'Earth Sciences, Institute of Geophysics, Vienna, Austria',
        email: 'jane@example.org · ORCID 0000-0002-1825-0097',
      },
      {
        name: 'John Smith',
        affiliation: 'Earth Sciences, Institute of Geophysics, Vienna, Austria; University of Lausanne',
        email: '',
      },
    ]);
    expect(meta.date).toBe('2026-11-28');
    // Trailing newline: Pandoc keeps the two paragraphs instead of joining them with a line break.
    expect(meta.abstract).toBe('We study **recharge** at three scales.\n\n**Keywords:** groundwater, climate\n');
    expect(meta['abstract-title']).toBe('Abstract');
    expect(meta['number-sections']).toBe(true);
    expect(output).toContain('# reviewers keep this comment');
    expect(output.endsWith('---\n\n# Introduction\n')).toBe(true);
  });

  it('uses one-line authors for HTML and DOCX', () => {
    const meta = parseFrontmatter(normalizeFrontmatterForPandoc(QUARTO, 'docx', { now }))!;
    expect(meta.author).toEqual([
      'Jane Doe — Earth Sciences, Institute of Geophysics, Vienna, Austria — jane@example.org · ORCID 0000-0002-1825-0097',
      'John Smith — Earth Sciences, Institute of Geophysics, Vienna, Austria; University of Lausanne',
    ]);
  });

  it('defaults the built-in PDF layout and respects explicit overrides', () => {
    const source = normalizeFrontmatterForPandoc('# Only body\n', 'typst');
    expect(parseFrontmatter(source)).toEqual({
      papersize: 'a4',
      margin: { x: '20mm', y: '20mm' },
      mainfont: 'Source Serif 4',
      fontsize: '12pt',
    });
    expect(source.endsWith('---\n\n# Only body\n')).toBe(true);
    const custom =
      '---\npapersize: us-letter\nmargin: {left: 25mm}\nmainfont: Libertinus Serif\nfontsize: 11pt\n---\nBody';
    expect(parseFrontmatter(normalizeFrontmatterForPandoc(custom, 'typst'))).toEqual(parseFrontmatter(custom));
  });

  it('leaves invalid YAML and non-PDF documents without front matter untouched', () => {
    expect(normalizeFrontmatterForPandoc('# Only body\n', 'docx')).toBe('# Only body\n');
    const invalid = '---\ntitle: [x\n---\nBody';
    expect(normalizeFrontmatterForPandoc(invalid, 'typst')).toBe(invalid);
    const plain = '---\r\ntitle: A\r\ndate: 2026-01-02\r\n---\r\nBody';
    expect(normalizeFrontmatterForPandoc(plain, 'html')).toBe('---\r\ntitle: A\r\ndate: 2026-01-02\r\n---\r\nBody');
  });
});

describe('extra bibliography', () => {
  it('appends to an existing string or list and creates front matter when missing', () => {
    expect(
      parseFrontmatter(addBibliography('---\nbibliography: refs.bib\n---\nBody', 'doi.bib'))?.bibliography,
    ).toEqual(['refs.bib', 'doi.bib']);
    expect(parseFrontmatter(addBibliography('---\ntitle: T\n---\nBody', 'doi.bib'))?.bibliography).toEqual(['doi.bib']);
    expect(addBibliography('Body only\n', 'doi.bib')).toBe('---\nbibliography: "doi.bib"\n---\n\nBody only\n');
    expect(addBibliography('---\ntitle: [x\n---\nBody', 'doi.bib')).toBe('---\ntitle: [x\n---\nBody');
  });
});
