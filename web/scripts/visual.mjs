// Visual pass for check:ui. For one theme and one viewport width it walks the
// demo path in a fresh browser context and, at each state, saves:
//   <state>-<width>.png          element screenshot (text containing digits is
//                                made transparent only while capturing, since
//                                measured times differ on every run)
//   <state>-<width>.styles.json  computed colors, borders, radii, shadows,
//                                fonts of every element in the region, keyed by
//                                DOM position (not class names), exact
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect, pageHelpers, sleep } from './cdp.mjs';

export const VISUAL_WIDTHS = [1280, 390];
export const VISUAL_STATES = ['initial', 'consent', 'run', 'inspector', 'heatmap', 'crash', 'race', 'fork'];

const STYLE_PROPS = [
  'color', 'background-color', 'background-image', 'background-size',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'box-shadow', 'outline-color', 'outline-style', 'outline-width', 'accent-color', 'opacity',
  'font-family', 'font-size', 'font-weight', 'text-decoration-color', 'animation-name',
];

// Runs in the page: computed styles of `root` and its descendants by DOM position.
const DUMP = `(selector, props) => {
  const root = selector === 'html' ? document.documentElement : document.querySelector(selector);
  if (!root) throw new Error('missing ' + selector);
  const out = {};
  const walk = (el, path) => {
    const cs = getComputedStyle(el);
    out[path] = Object.fromEntries(props.map(p => [p, cs.getPropertyValue(p)]));
    [...el.children].forEach((child, i) => walk(child, path + '/' + child.tagName.toLowerCase() + '[' + i + ']'));
  };
  walk(root, root.tagName.toLowerCase());
  return out;
}`;

// Runs in the page: WCAG 2 contrast of every visible text element in `selector`.
// Colors are resolved by drawing them on a canvas (handles oklab/color-mix).
// Text whose background is a pattern (background-image) is reported as such:
// the theme must keep text off patterns. Disabled controls are exempt (WCAG).
export const CONTRAST = `(selector) => {
  const root = selector === 'html' ? document.body : document.querySelector(selector);
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = c => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, bottom) => { const a = top[3]; return [0, 1, 2].map(i => top[i] * a + bottom[i] * (1 - a)).concat(1); };
  const lum = c => { const l = c.slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const failures = [];
  const patterned = [];
  let checked = 0;
  for (const el of root.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'OPTION', 'TITLE'].includes(el.tagName)) continue;
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    if (!text) continue;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.closest('button:disabled, select:disabled, input:disabled')) continue;
    const cs = getComputedStyle(el);
    let fg = rgba(cs.color);
    let opacity = 1;
    for (let a = el; a; a = a.parentElement) opacity *= Number(getComputedStyle(a).opacity);
    fg = [fg[0], fg[1], fg[2], fg[3] * opacity];
    const layers = [];
    let pattern = null;
    for (let a = el; a; a = a.parentElement) {
      const acs = getComputedStyle(a);
      if (acs.backgroundImage !== 'none') { pattern = a; break; }
      const bg = rgba(acs.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) break;
    }
    const label = (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')) + ' "' + text.slice(0, 40) + '"';
    if (pattern) { patterned.push(label); continue; }
    let bg = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    const color = over(fg, bg);
    const size = parseFloat(cs.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    const value = ratio(color, bg);
    checked++;
    if (value < need) failures.push({ label, ratio: Math.round(value * 100) / 100, need });
  }
  return { checked, failures, patterned };
}`;

const MASK = `(on) => {
  for (const el of document.querySelectorAll('body *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && /\\d/.test(n.textContent));
    if (!own) continue;
    if (on) { el.dataset.visualMask = el.style.color; el.style.color = 'transparent'; }
    else if ('visualMask' in el.dataset) { el.style.color = el.dataset.visualMask; delete el.dataset.visualMask; }
  }
  // The race bars are as wide as the measured medians, which differ on every run just as the digits do:
  // pin their width while capturing (measured Dec 3: left alone they differed by 136 to 168 pixels
  // between two captures of the same build). The page itself is not changed.
  for (const bar of document.querySelectorAll('#race-results .bg-raised > div')) {
    if (on) { bar.dataset.visualWidth = bar.style.width; bar.style.width = '50%'; }
    else if ('visualWidth' in bar.dataset) { bar.style.width = bar.dataset.visualWidth; delete bar.dataset.visualWidth; }
  }
  document.activeElement?.blur?.();
  return true;
}`;

export async function visualPass({ browser, cdpPort, url, theme, width, outDir, foreignImage }) {
  mkdirSync(outDir, { recursive: true });
  const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
  const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find(t => t.id === targetId);
  const page = await connect(target.webSocketDebuggerUrl, `visual-${theme}-${width}`);
  const h = pageHelpers(page);
  const height = width < 600 ? 844 : 900;
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await page.send('Emulation.setScrollbarsHidden', { hidden: true });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // The baseline is the full page; the simple view (U4) is the default for a first visit, so the address asks for the full one.
  const fullUrl = `${url}${url.includes('?') ? '&' : '?'}view=full`;
  const pageUrl = theme === 'default' ? fullUrl : `${fullUrl}&theme=${theme}`;
  await page.send('Page.navigate', { url: pageUrl });

  const saved = [];
  const contrast = [];
  const capture = async (state, selector) => {
    await sleep(150); // let React commit the last state change
    contrast.push({ state, ...(await h.evaluate(`(${CONTRAST})(${JSON.stringify(selector)})`)) });
    const styles = await h.evaluate(`(${DUMP})(${JSON.stringify(selector)}, ${JSON.stringify(STYLE_PROPS)})`);
    writeFileSync(join(outDir, `${state}-${width}.styles.json`), `${JSON.stringify(styles, null, 1)}\n`);
    await h.evaluate(`(${MASK})(true)`);
    let params = { format: 'png' };
    if (selector !== 'html') {
      const rect = await h.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
      params = { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } };
    }
    const shot = await page.send('Page.captureScreenshot', params);
    await h.evaluate(`(${MASK})(false)`);
    writeFileSync(join(outDir, `${state}-${width}.png`), Buffer.from(shot.result.data, 'base64'));
    saved.push(state);
  };
  // Region selectors: a stable id inside each panel, then up to its <section>.
  const panelOf = async (id, mark) => {
    await h.evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}).closest('section'); el.dataset.visual = ${JSON.stringify(mark)}; return true; })()`);
    return `[data-visual="${mark}"]`;
  };

  await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
  // Harness-only CSS: no transitions, so a capture never lands mid-fade.
  await h.evaluate(`(() => { const st = document.createElement('style'); st.dataset.visualHarness = ''; st.textContent = '*, *::before, *::after { transition: none !important; caret-color: transparent !important; }'; document.head.append(st); return true; })()`);
  await capture('initial', 'html');
  // The consent notice (a module found in a file, not yet confirmed): it exists only while a file waits, so no other state shows it.
  await h.setFile('#image-file', foreignImage);
  await h.waitFor('consent notice', "!!document.getElementById('module-consent')");
  await capture('consent', '#module-consent');
  await h.click('#module-cancel');
  await h.waitFor('consent notice closed', "!document.getElementById('module-consent')");

  await h.click('#run');
  await h.waitFor('done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
  // The view follows the current step (final); select step 6 for the captures below.
  await h.click('button[data-step="6"]');
  await h.waitFor('inspector at 6', "document.getElementById('inspector-panel')?.textContent.includes('snapshot after step 6') && !!document.getElementById('config-block') && document.getElementById('inspector').textContent.includes('Step 6, measured')");
  await h.waitFor('heatmap', "document.querySelectorAll('#heatmap [data-kind]').length === 2048");
  await capture('run', await panelOf('run', 'run'));
  // Inspector, Memory, Image and Transcript are collapsed by default; open them to capture their contents.
  await h.evaluate(`(() => { document.querySelectorAll('details').forEach(d => { d.open = true; }); return true; })()`);
  await capture('inspector', '#inspector-panel');
  await capture('heatmap', await panelOf('heatmap', 'heatmap'));

  await h.click('#new-run');
  await h.waitFor('fresh run', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
  await h.click('#crash');
  await h.waitFor('notifier', "!!document.getElementById('notifier')", 60_000);
  await capture('crash', await panelOf('notifier', 'crash'));

  await h.click('#race');
  await h.waitFor('race results', "!!document.getElementById('race-results')", 180_000);
  await capture('race', await panelOf('notifier', 'race'));

  await h.click('#resume');
  await h.waitFor('ready at 9', "document.getElementById('status')?.textContent.includes('ready, step 9')");
  await h.click('#run');
  await h.waitFor('done again', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
  await h.waitFor('fork enabled', "!document.getElementById('fork-button').disabled", 60_000);
  await h.click('#fork-button');
  await h.waitFor('forked', "document.querySelectorAll('#fork [data-branch]').length === 2");
  // Contrast only: the Inspector's live editor, on branch B before it runs.
  await h.evaluate(`(() => { document.querySelectorAll('details').forEach(d => { d.open = true; }); return true; })()`);
  await h.waitFor('live editor', "!!document.getElementById('live-editor')");
  await sleep(150);
  contrast.push({ state: 'live-edit', ...(await h.evaluate(`(${CONTRAST})('#inspector-panel')`)) });
  await h.waitFor('run enabled', "!document.getElementById('run-branches').disabled");
  await h.click('#run-branches');
  await h.waitFor('branches done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 120_000);
  await h.waitFor('effect panel', "!!document.getElementById('fork-effect')");
  await capture('fork', await panelOf('fork', 'fork'));
  // Contrast only (no screenshot): the whole page with every collapsible panel open.
  await h.evaluate(`(() => { document.querySelectorAll('details').forEach(d => { d.open = true; }); return true; })()`);
  await sleep(150);
  contrast.push({ state: 'all-open', ...(await h.evaluate(`(${CONTRAST})('html')`)) });

  page.ws.close();
  await browser.send('Target.disposeBrowserContext', { browserContextId });
  return { saved, contrast };
}
