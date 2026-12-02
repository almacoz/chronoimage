/**
 * Bring the panel where a result appears into view: open any <details> it is
 * in (or that it wraps), scroll to it and outline it briefly. Waits up to
 * `timeoutMs` for the element, since results render after the state update.
 */
export async function reveal(id: string, timeoutMs = 5000): Promise<void> {
  let el = document.getElementById(id);
  for (let waited = 0; !el && waited < timeoutMs; waited += 100) {
    await new Promise(resolve => setTimeout(resolve, 100));
    el = document.getElementById(id);
  }
  if (!el) return;
  for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
  const own = el.querySelector(':scope > details');
  if (own instanceof HTMLDetailsElement) own.open = true;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  el.classList.remove('ci-emphasis');
  void el.offsetWidth; // restart the animation
  el.classList.add('ci-emphasis');
  window.setTimeout(() => el.classList.remove('ci-emphasis'), 2400);
}
