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
export const VISUAL_STATES = ['initial', 'run', 'inspector', 'heatmap', 'crash', 'race', 'fork'];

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

const MASK = `(on) => {
  for (const el of document.querySelectorAll('body *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && /\\d/.test(n.textContent));
    if (!own) continue;
    if (on) { el.dataset.visualMask = el.style.color; el.style.color = 'transparent'; }
    else if ('visualMask' in el.dataset) { el.style.color = el.dataset.visualMask; delete el.dataset.visualMask; }
  }
  document.activeElement?.blur?.();
  return true;
}`;

export async function visualPass({ browser, cdpPort, url, theme, width, outDir }) {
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
  const pageUrl = theme === 'default' ? url : `${url}${url.includes('?') ? '&' : '?'}theme=${theme}`;
  await page.send('Page.navigate', { url: pageUrl });

  const saved = [];
  const capture = async (state, selector) => {
    await sleep(150); // let React commit the last state change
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

  await h.click('#run');
  await h.waitFor('done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
  await h.waitFor('inspector at 6', "document.getElementById('inspector-panel')?.textContent.includes('snapshot after step 6') && !!document.getElementById('config-block')");
  await h.waitFor('heatmap', "document.querySelectorAll('#heatmap [data-kind]').length === 2048");
  await capture('run', await panelOf('run', 'run'));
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
  await h.click('#fork-button');
  await h.waitFor('forked', "document.querySelectorAll('#fork [data-branch]').length === 2");
  await h.click('#run-branches');
  await h.waitFor('branches done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 120_000);
  await h.waitFor('sharing line', "!!document.getElementById('fork-sharing')");
  await capture('fork', await panelOf('fork', 'fork'));

  page.ws.close();
  await browser.send('Target.disposeBrowserContext', { browserContextId });
  return saved;
}
