import { describe, expect, it } from 'vitest';
import {
  alignedRenderedToSource,
  alignedSourceToRendered,
  projectMarkdownSource,
  wordRangeAtOffset,
} from './inline-source-map.js';

describe('inline-source-map', () => {
  it('maps repeated words accurately even when long links shift character ratios', () => {
    const source =
      'See [the detailed methodology](https://example.org/very/long/url/that/heavily/shifts/ratios/in/source) and the **second** the word.\n';
    const rendered = 'See the detailed methodology and the second the word.';

    const rFirstThe = rendered.indexOf('the');
    const rSecondThe = rendered.indexOf('the', rFirstThe + 3);
    const rThirdThe = rendered.indexOf('the', rSecondThe + 3);

    const sFirstThe = source.indexOf('the detailed');
    const sSecondThe = source.indexOf('the **second**');
    const sThirdThe = source.indexOf('the word');

    expect(alignedRenderedToSource(source, rendered, rFirstThe)).toBe(sFirstThe);
    expect(alignedRenderedToSource(source, rendered, rSecondThe)).toBe(sSecondThe);
    expect(alignedRenderedToSource(source, rendered, rThirdThe)).toBe(sThirdThe);

    expect(alignedSourceToRendered(source, rendered, sFirstThe)).toBe(rFirstThe);
    expect(alignedSourceToRendered(source, rendered, sSecondThe)).toBe(rSecondThe);
    expect(alignedSourceToRendered(source, rendered, sThirdThe)).toBe(rThirdThe);
  });

  it('skips HTML comments, headings, citations, and formatting delimiters while keeping exact source indices', () => {
    const source = '## Methods {#sec-methods}\n<!-- hidden note --> We used `alpha` and *beta* [@smith2020] results.';
    const rendered = '1.2 Methods We used alpha and beta (Smith, 2020) results.';

    expect(alignedRenderedToSource(source, rendered, rendered.indexOf('Methods'))).toBe(source.indexOf('Methods'));
    expect(alignedRenderedToSource(source, rendered, rendered.indexOf('alpha'))).toBe(source.indexOf('alpha'));
    expect(alignedRenderedToSource(source, rendered, rendered.indexOf('beta'))).toBe(source.indexOf('beta'));
    expect(alignedRenderedToSource(source, rendered, rendered.indexOf('results'))).toBe(source.indexOf('results'));
  });

  it('maps characters inside intra-word bold formatting accurately', () => {
    const source = 'An un**believ**able result.';
    const rendered = 'An unbelievable result.';

    const rBeliev = rendered.indexOf('believ');
    const rAble = rendered.indexOf('able');

    expect(alignedRenderedToSource(source, rendered, rBeliev)).toBe(source.indexOf('believ'));
    expect(alignedRenderedToSource(source, rendered, rAble)).toBe(source.indexOf('able'));
    expect(alignedSourceToRendered(source, rendered, source.indexOf('believ'))).toBe(rBeliev);
    expect(alignedSourceToRendered(source, rendered, source.indexOf('able'))).toBe(rAble);
  });

  it('projects smart punctuation and expands word ranges cleanly', () => {
    const projected = projectMarkdownSource("> It's **great** — really.");
    expect(projected.text).toContain("It's great");
    expect(wordRangeAtOffset('hello world', 2)).toEqual({ from: 0, to: 5 });
    expect(wordRangeAtOffset('hello, world', 5)).toEqual({ from: 0, to: 5 });
    expect(wordRangeAtOffset('a + b', 2)).toEqual({ from: 2, to: 3 });
  });
});
