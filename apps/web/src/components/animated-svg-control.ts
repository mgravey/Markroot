import { sanitizeAnimatedSvgMarkup } from './preview-sanitize.js';
import { estimateFiniteSvgDurationMs, splitSvgColorSchemeCss, type SvgColorScheme } from '../svg-figure.js';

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
 * circular Pause / Play / Reload icon button. Returns the mounted wrapper, or `undefined`
 * if sanitization yields no usable `<svg>` element.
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
  const { baseSvg, lightCss, darkCss } = splitSvgColorSchemeCss(sanitizedMarkup);
  let currentScheme = options.colorScheme;
  const initialSvg = parseSvgElement(ownerDocument, baseSvg);
  if (!initialSvg) return undefined;
  const reducedMotion = /prefers-reduced-motion/i.test(baseSvg)
    ? eventWindow.matchMedia?.('(prefers-reduced-motion: reduce)')
    : undefined;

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
  // Kept separate from the SVG's own <style> so theme toggles never reset running CSS animations.
  const themeStyle = ownerDocument.createElement('style');
  themeStyle.dataset.svgThemeStyle = 'true';
  themeStyle.textContent = currentScheme === 'dark' ? darkCss : lightCss;
  const pauseStyle = ownerDocument.createElement('style');
  stageShadow.append(baseStyle, initialSvg, themeStyle, pauseStyle);

  const button = ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'animated-svg-control';

  let currentSvg: SVGSVGElement = initialSvg;
  let state: AnimatedSvgState = 'playing';
  let runId = 0;
  let destroyed = false;
  let rafId = 0;
  let settleRafId = 0;
  let fallbackTimer = 0;
  let fallbackRemainingMs = 0;
  let fallbackStartedAt = 0;
  let removeAnimationEndListener: (() => void) | undefined;
  const finiteFallbackMs = estimateFiniteSvgDurationMs(sanitizedMarkup);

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
    if (settleRafId) {
      eventWindow.cancelAnimationFrame(settleRafId);
      settleRafId = 0;
    }
    if (fallbackTimer) {
      eventWindow.clearTimeout(fallbackTimer);
      fallbackTimer = 0;
    }
  };

  const clearAnimationEndListener = () => {
    removeAnimationEndListener?.();
    removeAnimationEndListener = undefined;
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
      const live = getAllAnimations(stageShadow, currentSvg);
      if (live.some((anim) => anim.playState === 'running' || anim.pending)) {
        watchLiveAnimations(currentRun, currentSvg, live);
        return;
      }
      setState('finished');
    }, fallbackRemainingMs);
  };

  const hasWebAnimationsApi = (svgEl: SVGSVGElement): boolean =>
    typeof stageShadow.getAnimations === 'function' || typeof svgEl.getAnimations === 'function';

  const remainingFallbackMs = (): number =>
    fallbackTimer ? Math.max(0, fallbackRemainingMs - (Date.now() - fallbackStartedAt)) : 0;

  const markFinished = () => {
    clearTimers();
    fallbackRemainingMs = 0;
    setState('finished');
  };

  const watchLiveAnimations = (currentRun: number, svgEl: SVGSVGElement, animations: readonly Animation[]) => {
    if (state === 'paused') {
      for (const anim of animations) anim.pause();
    }
    const isInfinite = animations.some((anim) => anim.effect?.getComputedTiming().iterations === Infinity);
    if (isInfinite) {
      if (fallbackTimer) {
        eventWindow.clearTimeout(fallbackTimer);
        fallbackTimer = 0;
        fallbackRemainingMs = 0;
      }
      return;
    }

    void Promise.all(animations.map((anim) => anim.finished.catch(() => undefined))).then(() => {
      if (destroyed || runId !== currentRun || state !== 'playing') return;
      const remaining = getAllAnimations(stageShadow, svgEl);
      const active = remaining.filter((anim) => anim.playState === 'running' || anim.pending);
      if (active.length > 0) {
        watchLiveAnimations(currentRun, svgEl, active);
        return;
      }
      // If paused mid-flight, stay paused.
      if (remaining.some((anim) => anim.playState === 'paused')) return;
      // Avoid finishing early while a delayed animation without backwards fill has not started yet.
      if (remainingFallbackMs() > 120) return;
      markFinished();
    });
  };

  const watchCompletion = (currentRun: number, svgEl: SVGSVGElement) => {
    clearAnimationEndListener();

    // Listen for bubbling CSS animationend events so completion is always caught even without fill: forwards.
    const onAnimationEnd = () => {
      if (destroyed || runId !== currentRun || state !== 'playing') return;
      if (settleRafId) eventWindow.cancelAnimationFrame(settleRafId);
      settleRafId = eventWindow.requestAnimationFrame(() => {
        settleRafId = 0;
        if (destroyed || runId !== currentRun || state !== 'playing') return;
        const live = getAllAnimations(stageShadow, svgEl);
        if (live.some((anim) => anim.effect?.getComputedTiming().iterations === Infinity)) return;
        if (live.some((anim) => anim.playState === 'running' || anim.pending || anim.playState === 'paused')) {
          return;
        }
        if (remainingFallbackMs() > 120) return;
        markFinished();
      });
    };
    svgEl.addEventListener('animationend', onAnimationEnd);
    removeAnimationEndListener = () => svgEl.removeEventListener('animationend', onAnimationEnd);

    // Start the finite-duration safety timer whenever the CSS/SMIL markup is deterministically finite.
    if (finiteFallbackMs !== undefined) {
      if (state === 'paused') {
        fallbackRemainingMs = finiteFallbackMs;
      } else {
        startFallbackTimer(currentRun, finiteFallbackMs);
      }
    }

    const inspect = (attempt: number) => {
      if (destroyed || runId !== currentRun) return;
      const animations = getAllAnimations(stageShadow, svgEl);
      if (animations.length > 0) {
        watchLiveAnimations(currentRun, svgEl, animations);
        return;
      }
      // Retry up to 2 frames in case the article was attached right after mountAnimatedSvgFigure returned.
      if (attempt < 2 && hasWebAnimationsApi(svgEl)) {
        rafId = eventWindow.requestAnimationFrame(() => {
          rafId = 0;
          inspect(attempt + 1);
        });
      } else if (reducedMotion?.matches && !svgEl.querySelector('animate, animateMotion, animateTransform, set')) {
        // The figure's own media rules turned off all CSS animations. There is nothing to pause or replay.
        button.style.display = 'none';
        markFinished();
      }
    };

    if (hasWebAnimationsApi(svgEl)) {
      rafId = eventWindow.requestAnimationFrame(() => {
        rafId = 0;
        inspect(0);
      });
    }
  };

  const pause = () => {
    if (destroyed || state !== 'playing') return;
    setState('paused');
    pauseStyle.textContent = PAUSE_CSS;
    for (const anim of getAllAnimations(stageShadow, currentSvg)) anim.pause();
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
    const animations = getAllAnimations(stageShadow, currentSvg);
    for (const anim of animations) anim.play();
    try {
      currentSvg.unpauseAnimations?.();
    } catch {
      // SMIL unpause is optional across environments.
    }
    if (animations.length > 0) {
      watchLiveAnimations(runId, currentSvg, animations);
    }
    if (fallbackRemainingMs > 0) {
      startFallbackTimer(runId, fallbackRemainingMs);
    }
  };

  const reload = () => {
    if (destroyed) return;
    runId += 1;
    clearTimers();
    clearAnimationEndListener();
    fallbackRemainingMs = 0;
    pauseStyle.textContent = '';
    const freshSvg = parseSvgElement(ownerDocument, baseSvg);
    if (!freshSvg) return;
    currentSvg.replaceWith(freshSvg);
    currentSvg = freshSvg;
    button.style.removeProperty('display');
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
  reducedMotion?.addEventListener('change', reload);
  watchCompletion(runId, currentSvg);

  const controller: AnimatedSvgController = {
    state: () => state,
    setColorScheme(nextScheme) {
      if (destroyed || nextScheme === currentScheme) return;
      currentScheme = nextScheme;
      themeStyle.textContent = currentScheme === 'dark' ? darkCss : lightCss;
    },
    destroy() {
      destroyed = true;
      reducedMotion?.removeEventListener('change', reload);
      runId += 1;
      clearTimers();
      clearAnimationEndListener();
    },
  };
  controllers.set(wrapper, controller);
  return wrapper;
}

function getAllAnimations(stageShadow: ShadowRoot, svgEl: SVGSVGElement): Animation[] {
  const seen = new Set<Animation>();
  if (typeof stageShadow.getAnimations === 'function') {
    try {
      for (const anim of stageShadow.getAnimations()) seen.add(anim);
    } catch {
      // Ignore environments where ShadowRoot.getAnimations throws.
    }
  }
  if (typeof svgEl.getAnimations === 'function') {
    try {
      for (const anim of svgEl.getAnimations({ subtree: true })) seen.add(anim);
    } catch {
      // Ignore environments where Element.getAnimations throws.
    }
  }
  return [...seen];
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
  const ariaLabel =
    state === 'playing' ? 'Pause animation' : state === 'paused' ? 'Play animation' : 'Reload animation';
  button.setAttribute('aria-label', ariaLabel);
  button.title = ariaLabel;

  const icon = ownerDocument.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('width', '14');
  icon.setAttribute('height', '14');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.7');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');

  if (state === 'playing') {
    const left = ownerDocument.createElementNS(SVG_NS, 'rect');
    left.setAttribute('x', '3.75');
    left.setAttribute('y', '2.75');
    left.setAttribute('width', '2.8');
    left.setAttribute('height', '10.5');
    left.setAttribute('rx', '0.85');
    left.setAttribute('fill', 'currentColor');
    left.setAttribute('stroke', 'none');
    const right = ownerDocument.createElementNS(SVG_NS, 'rect');
    right.setAttribute('x', '9.45');
    right.setAttribute('y', '2.75');
    right.setAttribute('width', '2.8');
    right.setAttribute('height', '10.5');
    right.setAttribute('rx', '0.85');
    right.setAttribute('fill', 'currentColor');
    right.setAttribute('stroke', 'none');
    icon.append(left, right);
  } else if (state === 'paused') {
    const triangle = ownerDocument.createElementNS(SVG_NS, 'path');
    triangle.setAttribute('d', 'M5 3.1 12.8 8 5 12.9Z');
    triangle.setAttribute('fill', 'currentColor');
    triangle.setAttribute('stroke', 'none');
    icon.append(triangle);
  } else {
    // Circular replay arrow
    const arc = ownerDocument.createElementNS(SVG_NS, 'path');
    arc.setAttribute('d', 'M13.2 8a5.2 5.2 0 1 1-1.35-3.5');
    const head = ownerDocument.createElementNS(SVG_NS, 'path');
    head.setAttribute('d', 'M13.2 2.4v2.9h-2.9');
    icon.append(arc, head);
  }

  button.replaceChildren(icon);
}
