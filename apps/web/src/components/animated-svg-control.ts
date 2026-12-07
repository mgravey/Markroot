import { sanitizeAnimatedSvgMarkup } from './preview-sanitize.js';
import { applySvgColorScheme, estimateFiniteSvgDurationMs, type SvgColorScheme } from '../svg-figure.js';

export type AnimatedSvgState = 'playing' | 'paused' | 'finished';

export interface AnimatedSvgController {
  readonly state: () => AnimatedSvgState;
  setColorScheme(scheme: SvgColorScheme): void;
  destroy(): void;
}

const controllers = new WeakMap<HTMLElement, AnimatedSvgController>();
const SVG_NS = 'http://www.w3.org/2000/svg';
const SAFE_CSS_LENGTH = /^\d+(?:\.\d+)?(?:%|px|em|rem|cm|mm|in|pt|pc|vw|vh)$/i;
const PAUSE_CSS = '*, *::before, *::after { animation-play-state: paused !important; }';
const STAGE_BASE_CSS = `
  :host { display: block; line-height: 0; }
  svg { display: block; max-width: 100%; height: auto; border-radius: .235em; }
  :host([data-has-width="true"]) svg { width: 100%; }
  :host([data-has-height="true"]) svg { height: 100%; width: auto; }
  :host([data-has-width="true"][data-has-height="true"]) svg { width: 100%; height: 100%; }
`;

export function animatedSvgControllerFor(element: HTMLElement): AnimatedSvgController | undefined {
  return controllers.get(element);
}

export function updateAnimatedSvgColorSchemes(root: ParentNode, scheme: SvgColorScheme): void {
  for (const wrapper of root.querySelectorAll<HTMLElement>('.animated-svg-figure[data-animated-svg="true"]')) {
    controllers.get(wrapper)?.setColorScheme(scheme);
  }
}

export function destroyAnimatedSvgControllers(root: ParentNode): void {
  for (const wrapper of root.querySelectorAll<HTMLElement>('.animated-svg-figure[data-animated-svg="true"]')) {
    controllers.get(wrapper)?.destroy();
    controllers.delete(wrapper);
  }
}

/**
 * Replaces an animated SVG `<img>` with a Shadow-DOM-isolated SVG stage and a single
 * Pause / Play / Reload control button. Returns the mounted wrapper, or `undefined` if
 * sanitization yields no usable `<svg>` element.
 */
export function mountAnimatedSvgFigure(
  image: HTMLImageElement,
  rawMarkup: string,
  options: {
    readonly allowRemoteResources: boolean;
    readonly baseUrl: string;
    readonly colorScheme: SvgColorScheme;
  },
): HTMLElement | undefined {
  const ownerDocument = image.ownerDocument;
  const eventWindow = ownerDocument.defaultView ?? window;
  const sanitizedMarkup = sanitizeAnimatedSvgMarkup(rawMarkup, {
    allowRemoteResources: options.allowRemoteResources,
    baseUrl: options.baseUrl,
    window: eventWindow,
  });
  let currentScheme = options.colorScheme;
  const initialSvg = parseSvgElement(ownerDocument, applySvgColorScheme(sanitizedMarkup, currentScheme));
  if (!initialSvg) return undefined;

  const wrapper = ownerDocument.createElement('span');
  wrapper.className = 'animated-svg-figure';
  wrapper.dataset.animatedSvg = 'true';
  wrapper.dataset.animationState = 'playing';
  for (const attr of [
    'data-image-source',
    'data-source-offset',
    'data-source-end',
    'data-figure-width',
    'data-figure-height',
  ]) {
    const value = image.getAttribute(attr);
    if (value !== null) wrapper.setAttribute(attr, value);
  }

  const width = image.dataset.figureWidth;
  const height = image.dataset.figureHeight;
  const hasWidth = Boolean(width && SAFE_CSS_LENGTH.test(width.trim()));
  const hasHeight = Boolean(height && SAFE_CSS_LENGTH.test(height.trim()));
  if (hasWidth) wrapper.style.width = width!.trim();
  if (hasHeight) wrapper.style.height = height!.trim();

  const stage = ownerDocument.createElement('span');
  stage.className = 'animated-svg-stage';
  stage.setAttribute('role', 'img');
  stage.setAttribute('aria-label', image.alt || image.dataset.imageSource || 'Animated SVG figure');
  if (hasWidth) stage.dataset.hasWidth = 'true';
  if (hasHeight) stage.dataset.hasHeight = 'true';

  const stageShadow = stage.attachShadow({ mode: 'open' });
  const baseStyle = ownerDocument.createElement('style');
  baseStyle.textContent = STAGE_BASE_CSS;
  const pauseStyle = ownerDocument.createElement('style');
  stageShadow.append(baseStyle, pauseStyle, initialSvg);

  const button = ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'animated-svg-control';

  let currentSvg: SVGSVGElement = initialSvg;
  let state: AnimatedSvgState = 'playing';
  let runId = 0;
  let destroyed = false;
  let rafId = 0;
  let fallbackTimer = 0;
  let fallbackRemainingMs = 0;
  let fallbackStartedAt = 0;
  const finiteFallbackMs = estimateFiniteSvgDurationMs(sanitizedMarkup);
  const usesColorScheme = /prefers-color-scheme/i.test(sanitizedMarkup);

  const setState = (next: AnimatedSvgState) => {
    state = next;
    wrapper.dataset.animationState = next;
    updateControlButton(button, ownerDocument, next);
  };

  const clearTimers = () => {
    if (rafId) {
      eventWindow.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (fallbackTimer) {
      eventWindow.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
  };

  const startFallbackTimer = (currentRun: number, delayMs: number) => {
    if (fallbackTimer) {
      eventWindow.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
    fallbackRemainingMs = Math.max(0, delayMs);
    fallbackStartedAt = Date.now();
    fallbackTimer = eventWindow.setTimeout(() => {
      fallbackTimer = 0;
      fallbackRemainingMs = 0;
      if (destroyed || runId !== currentRun || state !== 'playing') return;
      setState('finished');
    }, fallbackRemainingMs);
  };

  const getActiveAnimations = (svgEl: SVGSVGElement): Animation[] => {
    if (typeof svgEl.getAnimations !== 'function') return [];
    try {
      return svgEl.getAnimations({ subtree: true });
    } catch {
      return [];
    }
  };

  const watchCompletion = (currentRun: number, svgEl: SVGSVGElement) => {
    const inspect = () => {
      if (destroyed || runId !== currentRun) return;
      const animations = getActiveAnimations(svgEl);
      if (animations.length > 0) {
        if (state === 'paused') {
          for (const anim of animations) anim.pause();
        }
        const isInfinite = animations.some((anim) => anim.effect?.getComputedTiming().iterations === Infinity);
        if (!isInfinite) {
          void Promise.all(animations.map((anim) => anim.finished.catch(() => undefined))).then(() => {
            if (destroyed || runId !== currentRun || state === 'paused') return;
            if (animations.every((anim) => anim.playState === 'finished')) {
              setState('finished');
            }
          });
        }
        return;
      }
      if (finiteFallbackMs !== undefined) {
        if (state === 'paused') {
          fallbackRemainingMs = finiteFallbackMs;
        } else {
          startFallbackTimer(currentRun, finiteFallbackMs);
        }
      }
    };

    if (typeof svgEl.getAnimations === 'function') {
      rafId = eventWindow.requestAnimationFrame(() => {
        rafId = 0;
        inspect();
      });
    } else {
      inspect();
    }
  };

  const pause = () => {
    if (destroyed || state !== 'playing') return;
    setState('paused');
    pauseStyle.textContent = PAUSE_CSS;
    for (const anim of getActiveAnimations(currentSvg)) anim.pause();
    try {
      currentSvg.pauseAnimations?.();
    } catch {
      // SMIL pause is optional across environments.
    }
    if (fallbackTimer) {
      eventWindow.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
      fallbackRemainingMs = Math.max(0, fallbackRemainingMs - (Date.now() - fallbackStartedAt));
    }
  };

  const play = () => {
    if (destroyed || state !== 'paused') return;
    setState('playing');
    pauseStyle.textContent = '';
    for (const anim of getActiveAnimations(currentSvg)) anim.play();
    try {
      currentSvg.unpauseAnimations?.();
    } catch {
      // SMIL unpause is optional across environments.
    }
    if (fallbackRemainingMs > 0) {
      startFallbackTimer(runId, fallbackRemainingMs);
    }
  };

  const reload = () => {
    if (destroyed) return;
    runId += 1;
    clearTimers();
    fallbackRemainingMs = 0;
    pauseStyle.textContent = '';
    const freshSvg = parseSvgElement(ownerDocument, applySvgColorScheme(sanitizedMarkup, currentScheme));
    if (!freshSvg) return;
    currentSvg.replaceWith(freshSvg);
    currentSvg = freshSvg;
    setState('playing');
    watchCompletion(runId, currentSvg);
  };

  const stopBubble = (event: Event) => {
    event.stopPropagation();
  };
  button.addEventListener('pointerdown', stopBubble);
  button.addEventListener('mousedown', stopBubble);
  button.addEventListener('dblclick', stopBubble);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (state === 'playing') pause();
    else if (state === 'paused') play();
    else reload();
  });

  updateControlButton(button, ownerDocument, 'playing');
  wrapper.append(stage, button);
  image.replaceWith(wrapper);
  watchCompletion(runId, currentSvg);

  const controller: AnimatedSvgController = {
    state: () => state,
    setColorScheme(nextScheme) {
      if (destroyed || nextScheme === currentScheme) return;
      currentScheme = nextScheme;
      if (!usesColorScheme) return;
      const themed = parseSvgElement(ownerDocument, applySvgColorScheme(sanitizedMarkup, currentScheme));
      if (!themed) return;
      const currentStyles = currentSvg.querySelectorAll('style');
      const themedStyles = themed.querySelectorAll('style');
      if (currentStyles.length === themedStyles.length) {
        currentStyles.forEach((node, index) => {
          node.textContent = themedStyles[index]?.textContent ?? '';
        });
      }
    },
    destroy() {
      destroyed = true;
      runId += 1;
      clearTimers();
    },
  };
  controllers.set(wrapper, controller);
  return wrapper;
}

function parseSvgElement(ownerDocument: Document, markup: string): SVGSVGElement | undefined {
  const Parser = ownerDocument.defaultView?.DOMParser ?? DOMParser;
  const parsed = new Parser().parseFromString(markup, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root && root.localName.toLowerCase() === 'svg' && !parsed.querySelector('parsererror')) {
    return ownerDocument.importNode(root, true) as unknown as SVGSVGElement;
  }
  const template = ownerDocument.createElement('template');
  template.innerHTML = markup;
  const fallback = template.content.querySelector('svg');
  return fallback ?? undefined;
}

function updateControlButton(button: HTMLButtonElement, ownerDocument: Document, state: AnimatedSvgState): void {
  button.dataset.animationState = state;
  const label = state === 'playing' ? 'Pause' : state === 'paused' ? 'Play' : 'Reload';
  const ariaLabel =
    state === 'playing' ? 'Pause animation' : state === 'paused' ? 'Play animation' : 'Reload animation';
  button.setAttribute('aria-label', ariaLabel);
  button.title = ariaLabel;

  const icon = ownerDocument.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('width', '13');
  icon.setAttribute('height', '13');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.6');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');

  if (state === 'playing') {
    const left = ownerDocument.createElementNS(SVG_NS, 'rect');
    left.setAttribute('x', '3.5');
    left.setAttribute('y', '2.75');
    left.setAttribute('width', '3');
    left.setAttribute('height', '10.5');
    left.setAttribute('rx', '0.8');
    left.setAttribute('fill', 'currentColor');
    left.setAttribute('stroke', 'none');
    const right = ownerDocument.createElementNS(SVG_NS, 'rect');
    right.setAttribute('x', '9.5');
    right.setAttribute('y', '2.75');
    right.setAttribute('width', '3');
    right.setAttribute('height', '10.5');
    right.setAttribute('rx', '0.8');
    right.setAttribute('fill', 'currentColor');
    right.setAttribute('stroke', 'none');
    icon.append(left, right);
  } else if (state === 'paused') {
    const triangle = ownerDocument.createElementNS(SVG_NS, 'path');
    triangle.setAttribute('d', 'M4.5 3.1 12.6 8 4.5 12.9Z');
    triangle.setAttribute('fill', 'currentColor');
    triangle.setAttribute('stroke', 'none');
    icon.append(triangle);
  } else {
    const arc = ownerDocument.createElementNS(SVG_NS, 'path');
    arc.setAttribute('d', 'M13 8a5 5 0 1 1-1.35-3.42');
    const head = ownerDocument.createElementNS(SVG_NS, 'path');
    head.setAttribute('d', 'M13 2.75v2.75h-2.75');
    icon.append(arc, head);
  }

  const text = ownerDocument.createElement('span');
  text.textContent = label;
  button.replaceChildren(icon, text);
}
