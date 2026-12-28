import { useEffect } from 'react';

/** The same easing as opening a page. */
const TIMING = { duration: 360, easing: 'cubic-bezier(.22, 1, .36, 1)' };
const DISTANCE = 36;
/** Give up waiting for a slow list after this long; it then simply appears. */
const MAX_WAIT = 8000;

const LISTS = '[role="tablist"], .vendor-dashboard-period';
const LOADING = '.table-loading, .vendor-dashboard-loading';

/** Everything that follows `list` on its level, or on the nearest level above that has something after it. */
function contentAfter(list: Element, main: Element): Element[] {
  for (let at: Element | null = list; at && at !== main; at = at.parentElement) {
    const rest: Element[] = [];
    for (let next = at.nextElementSibling; next; next = next.nextElementSibling) rest.push(next);
    if (rest.length) return rest;
  }
  return [];
}

/**
 * What a tab list switches: the elements named by its `data-slides` selector, else the panel its tab controls,
 * else whatever comes after it.
 */
function contentOf(list: HTMLElement, tab: HTMLElement, main: Element): Element[] {
  if (list.dataset.slides) return [...main.querySelectorAll(list.dataset.slides)];
  const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
  return panel ? [panel] : contentAfter(list, main);
}

/** How far an element can move without leaving its card or making the page scroll sideways. */
function room(el: Element, main: Element): number {
  const card = el.parentElement?.closest('.card');
  if (card && getComputedStyle(card).overflowX !== 'visible') return DISTANCE;
  const space = (card ?? main).getBoundingClientRect().right - el.getBoundingClientRect().right;
  return Math.max(0, Math.min(DISTANCE, space));
}

/**
 * Switching any tab or status card inside the page: its marker (the ::before of the selected one) slides over from the
 * last one, and the content comes in from that side once it has loaded. New tab lists get this without extra code.
 */
export function TabMotion() {
  useEffect(() => {
    let running: Animation[] = [];
    let waiting: { list: HTMLElement; tab: HTMLElement; side: number; since: number } | null = null;

    const slideContent = () => {
      if (!waiting) return;
      const { list, tab, side, since } = waiting;
      const main = list.closest('.main');
      if (!main || performance.now() - since > MAX_WAIT) {
        waiting = null;
        return;
      }
      const content = contentOf(list, tab, main);
      if (content.some((el) => el.matches(LOADING) || el.querySelector(LOADING))) return;
      waiting = null;
      const moves = content.map((el) => [el, side * room(el, main)] as const);
      for (const [el, x] of moves) running.push(el.animate([{ opacity: 0, translate: `${x}px 0` }, { opacity: 1, translate: '0 0' }], TIMING));
    };

    const observer = new MutationObserver((records) => {
      const changed = records.filter((r) => r.type === 'attributes' && r.oldValue !== (r.target as Element).getAttribute(r.attributeName!));
      const to = changed.find((r) => r.oldValue === 'false')?.target as HTMLElement | undefined;
      const list = to?.closest<HTMLElement>(LISTS);
      const from = changed.find((r) => r.oldValue === 'true' && list?.contains(r.target))?.target as HTMLElement | undefined;
      if (to && from && list?.closest('.main')) {
        running.forEach((animation) => animation.cancel());
        running = [];
        waiting = null;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        running.push(to.animate(
          [{
            translate: `${from.offsetLeft - to.offsetLeft}px ${from.offsetTop - to.offsetTop}px`,
            width: `${from.offsetWidth}px`,
            // cards can differ in height; every other marker keeps its own
            ...(to.matches('.po-metric') ? { height: `${from.offsetHeight}px` } : {}),
          }, {}],
          { ...TIMING, pseudoElement: '::before' },
        ));
        const side = from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
        waiting = { list, tab: to, side, since: performance.now() };
      }
      slideContent();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['aria-selected', 'aria-pressed'] });
    return () => {
      observer.disconnect();
      running.forEach((animation) => animation.cancel());
    };
  }, []);

  return null;
}
