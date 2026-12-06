import type { SourceRange } from '@markroot/core';

interface ProjectedSource {
  readonly text: string;
  readonly sourceIndex: Int32Array;
}

interface WordToken {
  readonly norm: string;
  readonly start: number;
  readonly end: number;
}

export interface BlockAlignment {
  readonly renderedAnchors: Int32Array;
  readonly sourceAnchors: Int32Array;
  readonly sourceLength: number;
  readonly renderedLength: number;
}

const ALIGNMENT_CACHE_LIMIT = 256;
const alignmentCache = new Map<string, BlockAlignment>();
const WORD_CHAR = /[\p{L}\p{N}'’_-]/u;
const WORD_RUN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/**
 * Projects raw Markdown/QMD block source into a plain-text approximation while recording the exact
 * UTF-16 source offset of every emitted character. Syntax delimiters (comments, heading hashes,
 * link destinations, emphasis markers, citations, math) are skipped so prose tokens align 1-to-1
 * with rendered DOM text.
 */
export function projectMarkdownSource(source: string): ProjectedSource {
  const chars: string[] = [];
  const indices: number[] = [];
  const length = source.length;
  let i = 0;

  const pushChar = (char: string, index: number) => {
    chars.push(char);
    indices.push(index);
  };

  const skipLinePrefix = (pos: number): number => {
    let cur = pos;
    while (cur < length && (source[cur] === ' ' || source[cur] === '\t')) cur += 1;
    // Blockquote markers
    while (cur < length && source[cur] === '>') {
      cur += 1;
      if (source[cur] === ' ' || source[cur] === '\t') cur += 1;
    }
    // Heading hashes
    const headingMatch = /^#{1,6}[ \t]+/.exec(source.slice(cur));
    if (headingMatch) return cur + headingMatch[0].length;
    // Unordered or ordered list markers
    const listMatch = /^(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(source.slice(cur));
    if (listMatch) return cur + listMatch[0].length;
    return pos;
  };

  i = skipLinePrefix(0);

  while (i < length) {
    const ch = source[i]!;

    // Newlines: emit a space and skip next line's block prefix (plus table separator lines)
    if (ch === '\r' || ch === '\n') {
      pushChar(' ', i);
      i += ch === '\r' && source[i + 1] === '\n' ? 2 : 1;
      // Skip table separator lines like | --- | :---: |
      const lineEnd = source.indexOf('\n', i);
      const lineSlice = source.slice(i, lineEnd < 0 ? length : lineEnd);
      if (/^[ \t]*\|?(?:[ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*:?-{2,}:?[ \t]*\|?[ \t]*\r?$/.test(lineSlice)) {
        i = lineEnd < 0 ? length : lineEnd + 1;
        continue;
      }
      i = skipLinePrefix(i);
      continue;
    }

    // HTML comments: <!-- ... -->
    if (ch === '<' && source.startsWith('<!--', i)) {
      const close = source.indexOf('-->', i + 4);
      i = close < 0 ? length : close + 3;
      continue;
    }

    // Backslash escape: \* -> *
    if (ch === '\\' && i + 1 < length && /[\\`*_{}[\]()#+\-.!~|$<>]/.test(source[i + 1]!)) {
      pushChar(source[i + 1]!, i + 1);
      i += 2;
      continue;
    }

    // Inline code spans: `code` (including inline R expressions `{r} expr`)
    if (ch === '`') {
      let ticks = 1;
      while (source[i + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const close = source.indexOf(fence, i + ticks);
      if (close > i + ticks) {
        let innerStart = i + ticks;
        const inner = source.slice(innerStart, close);
        const inlineR = /^(?:r|\{r\})\s+/.exec(inner);
        if (inlineR) innerStart += inlineR[0].length;
        for (let k = innerStart; k < close; k += 1) pushChar(source[k]!, k);
        i = close + ticks;
        continue;
      }
    }

    // Display math $$...$$ or inline math $...$ (anchored by DOM data-source-offset/end)
    if (ch === '$') {
      if (source[i + 1] === '$') {
        const close = source.indexOf('$$', i + 2);
        if (close > i + 2) {
          i = close + 2;
          const eqAttr = /^[ \t]*\{#[^}\n]+\}/.exec(source.slice(i));
          if (eqAttr) i += eqAttr[0].length;
          pushChar(' ', i - 1);
          continue;
        }
      } else if (i + 1 < length && !/[\s$]/.test(source[i + 1]!)) {
        let close = i + 1;
        while (close < length && source[close] !== '\n') {
          if (source[close] === '\\') {
            close += 2;
            continue;
          }
          if (source[close] === '$' && close > i + 1 && !/\s/.test(source[close - 1]!)) break;
          close += 1;
        }
        if (close < length && source[close] === '$') {
          i = close + 1;
          pushChar(' ', close);
          continue;
        }
      }
    }

    // Images ![alt](url){attrs} or links [label](url) / [label][ref]
    if ((ch === '!' && source[i + 1] === '[') || ch === '[') {
      const isImage = ch === '!';
      const labelStart = isImage ? i + 2 : i + 1;
      const closeBracket = findClosingBracket(source, labelStart);
      if (closeBracket >= labelStart) {
        const after = source[closeBracket + 1];
        if (after === '(') {
          const closeParen = findClosingParen(source, closeBracket + 2);
          if (closeParen > closeBracket + 1) {
            const inner = projectMarkdownSource(source.slice(labelStart, closeBracket));
            for (let k = 0; k < inner.text.length; k += 1) {
              pushChar(inner.text[k]!, labelStart + inner.sourceIndex[k]!);
            }
            i = closeParen + 1;
            if (isImage) {
              const attrs = /^[ \t]*\{[^}\n]*\}/.exec(source.slice(i));
              if (attrs) i += attrs[0].length;
            }
            continue;
          }
        } else if (after === '[') {
          const closeRef = source.indexOf(']', closeBracket + 2);
          if (closeRef > closeBracket + 1) {
            const inner = projectMarkdownSource(source.slice(labelStart, closeBracket));
            for (let k = 0; k < inner.text.length; k += 1) {
              pushChar(inner.text[k]!, labelStart + inner.sourceIndex[k]!);
            }
            i = closeRef + 1;
            continue;
          }
        } else if (!isImage && /(?:^|[^\\])@[\p{L}\p{N}_]/u.test(source.slice(labelStart, closeBracket))) {
          // Bracket citation [@key1; @key2]: skip since rendered as "(Author, Year)"
          i = closeBracket + 1;
          pushChar(' ', closeBracket);
          continue;
        }
      }
    }

    // Trailing heading attributes {#sec-id .unnumbered}
    if (ch === '{') {
      const attrMatch = /^\{[#.][^}\n]*\}(?=[ \t]*(?:\r?\n|$))/.exec(source.slice(i));
      if (attrMatch) {
        i += attrMatch[0].length;
        continue;
      }
    }

    // Strong / emphasis / strikethrough markers
    if (
      (ch === '*' && source[i + 1] === '*') ||
      (ch === '_' && source[i + 1] === '_') ||
      (ch === '~' && source[i + 1] === '~')
    ) {
      i += 2;
      continue;
    }
    if (ch === '*') {
      i += 1;
      continue;
    }
    if (ch === '_') {
      const prev = i > 0 ? source[i - 1]! : ' ';
      const next = i + 1 < length ? source[i + 1]! : ' ';
      if (!/[\p{L}\p{N}]/u.test(prev) || !/[\p{L}\p{N}]/u.test(next)) {
        i += 1;
        continue;
      }
    }

    // Pipe table cell separators
    if (ch === '|' && (i === 0 || source[i - 1] === '\n' || source[i - 1] === ' ' || source[i + 1] === ' ')) {
      pushChar(' ', i);
      i += 1;
      continue;
    }

    pushChar(ch, i);
    i += 1;
  }

  return { text: chars.join(''), sourceIndex: Int32Array.from(indices) };
}

function findClosingBracket(source: string, start: number): number {
  let depth = 1;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    } else if (ch === '\n' && source[i + 1] === '\n') {
      return -1;
    }
  }
  return -1;
}

function findClosingParen(source: string, start: number): number {
  let depth = 1;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    } else if (ch === '\n') {
      return -1;
    }
  }
  return -1;
}

function normalizeToken(word: string): string {
  return word.replace(/[’‘]/g, "'").replace(/[–—]/g, '-').toLocaleLowerCase();
}

function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  WORD_RUN.lastIndex = 0;
  for (const match of text.matchAll(WORD_RUN)) {
    const value = match[0];
    if (!value) continue;
    tokens.push({ norm: normalizeToken(value), start: match.index, end: match.index + value.length });
  }
  return tokens;
}

/**
 * Finds a strictly monotone list of matched token index pairs `[renderedIdx, projectedIdx]`
 * using unique-token Patience anchors followed by bounded LCS/greedy matching in each gap.
 */
function alignTokenLists(
  rendered: readonly WordToken[],
  projected: readonly WordToken[],
): Array<readonly [number, number]> {
  const matches: Array<readonly [number, number]> = [];
  alignRange(rendered, 0, rendered.length, projected, 0, projected.length, matches);
  return matches;
}

function alignRange(
  rendered: readonly WordToken[],
  rFrom: number,
  rTo: number,
  projected: readonly WordToken[],
  pFrom: number,
  pTo: number,
  out: Array<readonly [number, number]>,
): void {
  // Trim matching prefix & suffix immediately (fast path for identical prose!)
  let rs = rFrom;
  let ps = pFrom;
  while (rs < rTo && ps < pTo && rendered[rs]!.norm === projected[ps]!.norm) {
    out.push([rs, ps]);
    rs += 1;
    ps += 1;
  }
  const suffix: Array<readonly [number, number]> = [];
  let re = rTo;
  let pe = pTo;
  while (re > rs && pe > ps && rendered[re - 1]!.norm === projected[pe - 1]!.norm) {
    re -= 1;
    pe -= 1;
    suffix.push([re, pe]);
  }
  if (rs < re && ps < pe) {
    const anchors = uniqueMonotoneAnchors(rendered, rs, re, projected, ps, pe);
    if (anchors.length > 0) {
      let curR = rs;
      let curP = ps;
      for (const [rIdx, pIdx] of anchors) {
        alignRange(rendered, curR, rIdx, projected, curP, pIdx, out);
        out.push([rIdx, pIdx]);
        curR = rIdx + 1;
        curP = pIdx + 1;
      }
      alignRange(rendered, curR, re, projected, curP, pe, out);
    } else {
      alignGap(rendered, rs, re, projected, ps, pe, out);
    }
  }
  for (let i = suffix.length - 1; i >= 0; i -= 1) out.push(suffix[i]!);
}

function uniqueMonotoneAnchors(
  rendered: readonly WordToken[],
  rFrom: number,
  rTo: number,
  projected: readonly WordToken[],
  pFrom: number,
  pTo: number,
): Array<readonly [number, number]> {
  const rCounts = new Map<string, number>();
  const rIndex = new Map<string, number>();
  for (let i = rFrom; i < rTo; i += 1) {
    const key = rendered[i]!.norm;
    rCounts.set(key, (rCounts.get(key) ?? 0) + 1);
    rIndex.set(key, i);
  }
  const pCounts = new Map<string, number>();
  for (let i = pFrom; i < pTo; i += 1) {
    const key = projected[i]!.norm;
    pCounts.set(key, (pCounts.get(key) ?? 0) + 1);
  }
  const candidates: Array<readonly [number, number]> = [];
  for (let p = pFrom; p < pTo; p += 1) {
    const key = projected[p]!.norm;
    if (pCounts.get(key) === 1 && rCounts.get(key) === 1) {
      candidates.push([rIndex.get(key)!, p]);
    }
  }
  if (candidates.length <= 1) return candidates;
  // Longest increasing subsequence on rIdx (since p is already strictly increasing)
  const tails: number[] = [];
  const prev = new Int32Array(candidates.length).fill(-1);
  for (let i = 0; i < candidates.length; i += 1) {
    const r = candidates[i]![0];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (candidates[tails[mid]!]![0] < r) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const result: Array<readonly [number, number]> = [];
  for (let idx = tails.at(-1) ?? -1; idx >= 0; idx = prev[idx]!) result.push(candidates[idx]!);
  result.reverse();
  return result;
}

function alignGap(
  rendered: readonly WordToken[],
  rFrom: number,
  rTo: number,
  projected: readonly WordToken[],
  pFrom: number,
  pTo: number,
  out: Array<readonly [number, number]>,
): void {
  const m = rTo - rFrom;
  const n = pTo - pFrom;
  if (m === 0 || n === 0) return;
  if (m * n <= 16_000) {
    // Exact LCS for moderate gaps
    const width = n + 1;
    const dp = new Int32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i -= 1) {
      const rNorm = rendered[rFrom + i]!.norm;
      for (let j = n - 1; j >= 0; j -= 1) {
        const idx = i * width + j;
        if (rNorm === projected[pFrom + j]!.norm) {
          dp[idx] = dp[(i + 1) * width + (j + 1)]! + 1;
        } else {
          dp[idx] = Math.max(dp[(i + 1) * width + j]!, dp[i * width + (j + 1)]!);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (rendered[rFrom + i]!.norm === projected[pFrom + j]!.norm) {
        out.push([rFrom + i, pFrom + j]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        i += 1;
      } else {
        j += 1;
      }
    }
    return;
  }
  // Greedy lookahead fallback for huge repeated-word gaps
  let p = pFrom;
  for (let r = rFrom; r < rTo && p < pTo; r += 1) {
    const key = rendered[r]!.norm;
    const limit = Math.min(pTo, p + 24);
    for (let k = p; k < limit; k += 1) {
      if (projected[k]!.norm === key) {
        out.push([r, k]);
        p = k + 1;
        break;
      }
    }
  }
}

export function getBlockAlignment(source: string, rendered: string): BlockAlignment {
  const key = `${source}\0${rendered}`;
  const cached = alignmentCache.get(key);
  if (cached) return cached;

  const projected = projectMarkdownSource(source);
  const renderedTokens = tokenizeWords(rendered);
  const projectedTokens = tokenizeWords(projected.text);
  const pairs = alignTokenLists(renderedTokens, projectedTokens);

  const rList: number[] = [0];
  const sList: number[] = [0];

  const pushAnchor = (rPos: number, sPos: number) => {
    const lastR = rList[rList.length - 1]!;
    const lastS = sList[sList.length - 1]!;
    if (rPos < lastR || sPos < lastS) return;
    if (rPos === lastR && sPos === lastS) return;
    rList.push(rPos);
    sList.push(sPos);
  };

  for (const [rIdx, pIdx] of pairs) {
    const rToken = renderedTokens[rIdx]!;
    const pToken = projectedTokens[pIdx]!;
    const rLen = rToken.end - rToken.start;
    const pLen = pToken.end - pToken.start;
    if (rLen === pLen) {
      for (let k = 0; k < rLen; k += 1) {
        pushAnchor(rToken.start + k, projected.sourceIndex[pToken.start + k]!);
      }
      if (pLen > 0) {
        pushAnchor(rToken.end, projected.sourceIndex[pToken.end - 1]! + 1);
      }
    } else if (pLen > 0) {
      pushAnchor(rToken.start, projected.sourceIndex[pToken.start]!);
      pushAnchor(rToken.end, projected.sourceIndex[pToken.end - 1]! + 1);
    }
  }

  pushAnchor(rendered.length, source.length);

  const alignment: BlockAlignment = {
    renderedAnchors: Int32Array.from(rList),
    sourceAnchors: Int32Array.from(sList),
    sourceLength: source.length,
    renderedLength: rendered.length,
  };

  if (alignmentCache.size >= ALIGNMENT_CACHE_LIMIT) {
    const oldest = alignmentCache.keys().next().value;
    if (oldest !== undefined) alignmentCache.delete(oldest);
  }
  alignmentCache.set(key, alignment);
  return alignment;
}

function interpolateAnchors(fromAnchors: Int32Array, toAnchors: Int32Array, target: number, maxTo: number): number {
  const count = fromAnchors.length;
  if (count === 0) return 0;
  if (target <= fromAnchors[0]!) return Math.max(0, Math.min(maxTo, toAnchors[0]!));
  if (target >= fromAnchors[count - 1]!) return Math.max(0, Math.min(maxTo, toAnchors[count - 1]!));

  // Binary search for greatest index where fromAnchors[idx] <= target
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fromAnchors[mid]! <= target) lo = mid;
    else hi = mid - 1;
  }

  const f0 = fromAnchors[lo]!;
  const t0 = toAnchors[lo]!;
  if (f0 === target) return t0;

  // Advance to the next strictly greater anchor
  let next = lo + 1;
  while (next < count - 1 && fromAnchors[next]! === f0) next += 1;
  const f1 = fromAnchors[next]!;
  const t1 = toAnchors[next]!;
  if (f1 === f0) return t0;

  const ratio = (target - f0) / (f1 - f0);
  return Math.max(0, Math.min(maxTo, Math.round(t0 + (t1 - t0) * ratio)));
}

export function alignedRenderedToSource(source: string, rendered: string, renderedOffset: number): number {
  const clamped = Math.max(0, Math.min(renderedOffset, rendered.length));
  const alignment = getBlockAlignment(source, rendered);
  return interpolateAnchors(alignment.renderedAnchors, alignment.sourceAnchors, clamped, source.length);
}

export function alignedSourceToRendered(source: string, rendered: string, sourceOffset: number): number {
  const clamped = Math.max(0, Math.min(sourceOffset, source.length));
  const alignment = getBlockAlignment(source, rendered);
  return interpolateAnchors(alignment.sourceAnchors, alignment.renderedAnchors, clamped, rendered.length);
}

/** Expands an offset inside text to the surrounding word range, or a 1-char / empty range on punctuation. */
export function wordRangeAtOffset(text: string, offset: number): SourceRange {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let start = clamped;
  let end = clamped;
  while (start > 0 && WORD_CHAR.test(text[start - 1]!)) start -= 1;
  while (end < text.length && WORD_CHAR.test(text[end]!)) end += 1;
  if (end > start) return { from: start, to: end };
  if (clamped < text.length && !/\s/.test(text[clamped]!)) return { from: clamped, to: clamped + 1 };
  return { from: clamped, to: clamped };
}
