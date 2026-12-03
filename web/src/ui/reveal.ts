/**
 * Bring the panel where a result appears into view: open any <details> it is
 * in (or that it wraps), scroll to it and, for the guided demo, outline it briefly. Waits up to
 * `timeoutMs` for the element, since results render after the state update, and for it to be shown if it is in a hidden panel.
 */
const EMPHASIS_MS = 3600; // keep in step with the chrono-emphasis animation in index.css

export async function reveal(id: string, timeoutMs = 5000, emphasize = true): Promise<void> {
  // Also wait while it sits in a hidden panel: the simple view shows the panel a moment after the page asks for it.
  const visible = (target: HTMLElement | null): target is HTMLElement => target !== null && target.closest('[hidden]') === null;
  let el = document.getElementById(id);
  for (let waited = 0; !visible(el) && waited < timeoutMs; waited += 100) {
    await new Promise(resolve => setTimeout(resolve, 100));
    el = document.getElementById(id);
  }
  if (!el) return;
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  const own = el.querySelector(':scope > details');
  if (own instanceof HTMLDetailsElement) own.open = true;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  // The red frame is the guided demo's "look here"; panel buttons that reveal a result pass emphasize=false.
  if (!emphasize) return;
  el.classList.remove('ci-emphasis');
  void el.offsetWidth; // restart the animation
  el.classList.add('ci-emphasis');
  window.setTimeout(() => el.classList.remove('ci-emphasis'), EMPHASIS_MS);
}
