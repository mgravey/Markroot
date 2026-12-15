// Merge inline fragments (links, emphasis, superscripts) on the same baseline.
export function lineCenters(rects: DOMRect[]): number[] {
  const lines: number[] = [];
  let bottom = -Infinity;
  for (const rect of rects.sort((a, b) => a.top - b.top || b.height - a.height)) {
    if (!rect.width || !rect.height) continue;
    const center = rect.top + rect.height / 2;
    if (center >= bottom) lines.push(center);
    bottom = Math.max(bottom, rect.bottom);
  }
  return lines;
}

export function observePaperLines(layout: HTMLElement) {
  const doc = layout.ownerDocument;
  const view = doc.defaultView!;
  const gutter = doc.createElement('div');
  gutter.className = 'paper-lines';
  gutter.setAttribute('aria-hidden', 'true');
  layout.append(gutter);
  let frame = 0;
  const draw = () => {
    frame = 0;
    const article = layout.querySelector('article');
    if (!article) return;
    const range = doc.createRange();
    const rects: DOMRect[] = [];
    const walker = doc.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !node.textContent?.trim() ||
        !parent?.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6') ||
        parent.closest('figure,table,pre,.math-display,.katex,.mr-title-block,.comment-gutter')
      )
        continue;
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    }
    const bounds = layout.getBoundingClientRect();
    const scale = paperScale(layout);
    const fragment = doc.createDocumentFragment();
    for (const [index, center] of lineCenters(rects).entries()) {
      const label = doc.createElement('span');
      label.style.top = `${(center - bounds.top) / scale}px`;
      label.textContent = String(index + 1);
      fragment.append(label);
    }
    gutter.replaceChildren(fragment);
  };
  const schedule = () => {
    frame ||= view.requestAnimationFrame(draw);
  };
  schedule();
  doc.fonts?.addEventListener('loadingdone', schedule);
  layout.addEventListener('load', schedule, true);
  layout.addEventListener('error', schedule, true);
  return () => {
    view.cancelAnimationFrame(frame);
    doc.fonts?.removeEventListener('loadingdone', schedule);
    layout.removeEventListener('load', schedule, true);
    layout.removeEventListener('error', schedule, true);
    gutter.remove();
  };
}

// DOM ranges use screen coordinates. Overlays live inside the transformed page.
export function paperScale(layout: HTMLElement) {
  return Number(layout.style.getPropertyValue('--paper-scale')) || 1;
}
