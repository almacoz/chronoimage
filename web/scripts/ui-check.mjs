// End-to-end UI check (npm run check:ui): production build, vite preview,
// headless Chrome over the DevTools protocol, clean profile. Walks the demo
// path by clicking the real UI, moves a saved image into a fresh browser
// context, and fails on any console error or exception.
//   CHECK_THEME=default|smalltalk  theme for the functional pass (default: default)
//   VISUAL=baseline                save reference screenshots + computed styles of the
//                                  default theme to tests/visual/baseline/
//   VISUAL=compare                 capture again (VISUAL_THEME, default "default") and
//                                  compare with the baseline; fails on any computed-style
//                                  difference or more than VISUAL_MAX_PIXELS differing
//                                  pixels per image (default 0)
//   VISUAL_ONLY=1                  skip the functional pass
//   SCREENSHOT_DIR=/path           also saves full-page screenshots
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, createServer, preview } from 'vite';
import { connect, pageHelpers, problems, sleep } from './cdp.mjs';
import { decodePng, diffPng, encodePng } from './png.mjs';
import { CONTRAST, visualPass, VISUAL_STATES, VISUAL_WIDTHS } from './visual.mjs';

const CHECK_THEME = process.env.CHECK_THEME === 'smalltalk' ? 'smalltalk' : 'default';
const VISUAL = process.env.VISUAL ?? '';
const VISUAL_THEME = process.env.VISUAL_THEME === 'smalltalk' ? 'smalltalk' : 'default';
const VISUAL_MAX_PIXELS = Number(process.env.VISUAL_MAX_PIXELS ?? 0);
const BASELINE_DIR = new URL('../tests/visual/baseline/', import.meta.url).pathname;

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9335;

const outDir = mkdtempSync(join(tmpdir(), 'chrono-ui-build-'));
const profile = mkdtempSync(join(tmpdir(), 'chrono-ui-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'chrono-ui-downloads-'));
let server;
let chrome;
let failed = false;

// CHECK_ONLY=<text> runs only the steps whose name contains it (to repeat one scenario in seconds); text1|text2 runs the steps with either.
const step = async (name, fn) => {
  if (process.env.CHECK_ONLY && !process.env.CHECK_ONLY.split('|').some(part => name.includes(part))) return; // "a|b" runs both
  if (process.env.CHECK_SKIP && name.includes(process.env.CHECK_SKIP)) return; // e.g. CHECK_SKIP="IndexedDB missing"
  const t0 = Date.now();
  const detail = await fn();
  console.log(`✓ ${name} (${Date.now() - t0} ms)${detail ? `: ${detail}` : ''}`);
};

async function screenshot(page, name) {
  if (!process.env.SCREENSHOT_DIR) return;
  const metrics = await page.send('Page.getLayoutMetrics');
  const height = Math.ceil(metrics.result.cssContentSize.height);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height, deviceScaleFactor: 1, mobile: false });
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync(join(process.env.SCREENSHOT_DIR, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
  await page.send('Emulation.clearDeviceMetricsOverride');
  console.log(`  screenshot ${name}.png (${height}px)`);
}

/** Screenshot of one element at 1500 px width (SCREENSHOT_DIR only). */
async function screenshotOf(page, selector, name) {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  const h = pageHelpers(page);
  const rect = await h.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } });
  writeFileSync(join(process.env.SCREENSHOT_DIR, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
  await page.send('Emulation.clearDeviceMetricsOverride');
  console.log(`  screenshot ${name}.png (${selector})`);
}

// Real key presses (CDP Input), so keyboard behavior is tested, not el.click().
const press = async (page, key) => {
  const codes = { Enter: 13, ' ': 32 };
  const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(key === 'Enter' ? { text: '\r' } : key === ' ' ? { text: ' ' } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
};
/**
 * An image of the real agent, at step 3, that carries `makeModule(frozenWasm, helpers)` as its module instead of the frozen one.
 * Built in Node with the same vite the build uses, so the TypeScript sources are the ones under test. Returns the file's path.
 */
async function buildForeignImage(fileName, makeModule) {
  const frozen = readFileSync(new URL('../public/agent.wasm', import.meta.url));
  const vite = await createServer({ root: new URL('..', import.meta.url).pathname, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
  try {
    const { Runtime } = await vite.ssrLoadModule('/src/runtime/runtime.ts');
    const { EffectRouter, RecordedExecutor } = await vite.ssrLoadModule('/src/runtime/effects.ts');
    const { exportImage } = await vite.ssrLoadModule('/src/runtime/image.ts');
    const builders = await vite.ssrLoadModule('/src/runtime/wasmBuilder.ts');
    const fixtures = JSON.parse(readFileSync(new URL('../public/fixtures/recorded.json', import.meta.url), 'utf8'));
    const run = await Runtime.create({
      module: await WebAssembly.compile(frozen), router: new EffectRouter(await RecordedExecutor.fromFixtureSet(fixtures), null), workFactor: 500,
    });
    for (let i = 0; i < 3; i++) await run.advance();
    const module = makeModule(new Uint8Array(frozen), builders);
    if (!WebAssembly.validate(module)) throw new Error(`${fileName}: the module does not validate`);
    const { bytes } = await exportImage({
      store: run.chunkStore, snapshot: run.snapshot(3), log: run.effectLog, moduleSha256: createHash('sha256').update(module).digest('hex'),
      strategy: 0, workFactor: 500, module,
    });
    const path = join(downloads, fileName);
    writeFileSync(path, bytes);
    return path;
  } finally {
    await vite.close();
  }
}
const COLLAPSIBLE = ['inspector-panel', 'memory-panel', 'image-section', 'transcript-panel'];
const effectOf = h => h.evaluate(`(() => { const q = id => document.getElementById(id); return q('fork-effect') && {
  control: q('fork-control').dataset.matches, differ: Number(q('fork-top').dataset.differ), chunks: Number(q('fork-chunks').dataset.chunks),
  noEffect: !!q('fork-no-effect'), edit: q('fork-edit').textContent, only: document.querySelectorAll('#fork [data-only]').length }; })()`);
const forkAndRun = async (h, label) => {
  await h.waitFor(`${label}: fork enabled`, "!document.getElementById('coverage-checking') && !document.getElementById('fork-button').disabled", 60_000);
  await h.click('#fork-button');
  await h.waitFor(`${label}: two branch columns`, "document.querySelectorAll('#fork [data-branch]').length === 2 && !document.getElementById('fork-effect') && !document.getElementById('run-branches').disabled");
  await h.click('#run-branches');
  await h.waitFor(`${label}: effect panel`, "!!document.getElementById('fork-effect')", 120_000);
  return effectOf(h);
};

const raceRows = h => h.evaluate(`[...document.querySelectorAll('#race-results tr[data-strategy]')].map(r => [r.dataset.strategy, ...[...r.querySelectorAll('td')].slice(1, 5).map(td => td.textContent.trim())].join(' | '))`);
const assertRaceHashes = (rows, n) => { for (const row of rows) if (!row.includes(`${n}/${n} match`)) throw new Error(`hash check failed: ${row}`); };

try {
  await build({ logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  server = await preview({ preview: { port: 0 }, build: { outDir }, logLevel: 'warn' });
  const url = server.resolvedUrls.local[0];

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1500,1000', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 100 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); } catch { await sleep(200); }
  }
  const browser = await connect(version.webSocketDebuggerUrl, 'browser');
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  if (VISUAL === 'baseline' || VISUAL === 'compare') {
    const out = VISUAL === 'baseline' ? BASELINE_DIR : (process.env.VISUAL_OUT ?? mkdtempSync(join(tmpdir(), `chrono-visual-${VISUAL_THEME}-`)));
    const theme = VISUAL === 'baseline' ? 'default' : VISUAL_THEME;
    const contrastFailures = [];
    // The consent notice exists only while a file waits, so the pass opens one: the frozen agent plus a custom section (valid, never confirmed).
    const foreignImage = await buildForeignImage('consent-visual.chrono', (wasm, { withCustomSection }) => withCustomSection(wasm));
    for (const width of VISUAL_WIDTHS) {
      await step(`visual ${VISUAL} (${theme} theme, ${width} px)`, async () => {
        const { saved, contrast } = await visualPass({ browser, cdpPort: CDP_PORT, url, theme, width, outDir: out, foreignImage });
        const checked = contrast.reduce((n, c) => n + c.checked, 0);
        const failing = contrast.flatMap(c => c.failures.map(f => `${c.state}-${width} ${f.label} ${f.ratio}:1 (needs ${f.need}:1)`));
        const onPattern = contrast.flatMap(c => c.patterned.map(l => `${c.state}-${width} ${l}`));
        contrastFailures.push(...failing, ...onPattern.map(l => `${l} sits on a pattern`));
        return `${saved.join(', ')}; contrast: ${checked} text elements checked, ${failing.length} below WCAG AA, ${onPattern.length} on a pattern`;
      });
    }
    writeFileSync(join(out, `contrast-${theme}.txt`), `${contrastFailures.join('\n')}\n`);
    if (contrastFailures.length) {
      const unique = [...new Set(contrastFailures.map(f => f.replace(/^\S+ /, '')))];
      console.log(`  contrast findings (${theme} theme, ${contrastFailures.length} total, ${unique.length} distinct; full list in ${join(out, `contrast-${theme}.txt`)}):\n    ${unique.slice(0, 12).join('\n    ')}`);
    }
    if (contrastFailures.length) throw new Error(`${theme} theme: ${contrastFailures.length} contrast findings`);
    if (VISUAL === 'compare' && VISUAL_THEME === 'default') {
      const rows = [];
      let worst = 0;
      let styleFailures = 0;
      for (const width of VISUAL_WIDTHS) {
        for (const state of VISUAL_STATES) {
          const name = `${state}-${width}`;
          const base = JSON.parse(readFileSync(join(BASELINE_DIR, `${name}.styles.json`), 'utf8'));
          const now = JSON.parse(readFileSync(join(out, `${name}.styles.json`), 'utf8'));
          const keys = new Set([...Object.keys(base), ...Object.keys(now)]);
          const styleDiffs = [];
          for (const key of keys) {
            if (!base[key] || !now[key]) { styleDiffs.push(`${key}: element ${base[key] ? 'missing' : 'added'}`); continue; }
            for (const prop of Object.keys(base[key])) {
              if (base[key][prop] !== now[key][prop]) styleDiffs.push(`${key} ${prop}: ${base[key][prop]} -> ${now[key][prop]}`);
            }
          }
          styleFailures += styleDiffs.length;
          const diff = diffPng(decodePng(readFileSync(join(BASELINE_DIR, `${name}.png`))), decodePng(readFileSync(join(out, `${name}.png`))));
          if (diff.image) writeFileSync(join(out, `${name}.diff.png`), encodePng(diff.image));
          const pixels = diff.sameSize ? diff.differing : Infinity;
          worst = Math.max(worst, pixels);
          rows.push(`${name.padEnd(16)} elements ${String(keys.size).padStart(5)}  style diffs ${String(styleDiffs.length).padStart(4)}  ` +
            (diff.sameSize ? `pixels ${diff.differing}/${diff.total} (max channel delta ${diff.maxDelta})` : `SIZE ${diff.size.join('x')}`));
          for (const line of styleDiffs.slice(0, 5)) rows.push(`    ${line}`);
        }
      }
      console.log(`  visual compare vs baseline (output in ${out}):\n  ${rows.join('\n  ')}`);
      if (styleFailures > 0) throw new Error(`${styleFailures} computed-style differences from the baseline`);
      if (worst > VISUAL_MAX_PIXELS) throw new Error(`an image differs in ${worst} pixels (limit VISUAL_MAX_PIXELS=${VISUAL_MAX_PIXELS})`);
      console.log(`✓ default theme matches the baseline: 0 computed-style differences, at most ${worst} differing pixels per image`);
    }
  }

  if (process.env.VISUAL_ONLY !== '1') {
  const pageTarget = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find(t => t.type === 'page');
  const page = await connect(pageTarget.webSocketDebuggerUrl, 'page');
  const h = pageHelpers(page);
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  // The page starts in the simple view on a first visit (U4); the scenarios below were written for the full page, so they ask for it.
  const appUrl = CHECK_THEME === 'smalltalk' ? `${url}?theme=smalltalk&view=full` : `${url}?view=full`;
  const firstVisitUrl = CHECK_THEME === 'smalltalk' ? `${url}?theme=smalltalk` : url; // no `view` parameter: what a person who just arrived gets
  const simpleUrl = `${firstVisitUrl}${firstVisitUrl.includes('?') ? '&' : '?'}view=simple`;
  await page.send('Page.navigate', { url: appUrl });

  await step(`boots in Recorded mode with Live off and disabled (${CHECK_THEME} theme)`, async () => {
    await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    const label = await h.text('#run-label');
    if (label !== 'RECORDED') throw new Error(`run label ${label}`);
    if (await h.text('#needs-live')) throw new Error('unexpected needs-Live notice at the default work factor');
    if (!(await h.evaluate("document.getElementById('live-toggle').disabled"))) throw new Error('Live toggle enabled without a proxy');
    if (await h.evaluate("document.getElementById('live-toggle').checked")) throw new Error('Live is on by default');
    for (const id of ['guided-demo', 'transcript', 'image-panel', 'credit']) if (!(await h.evaluate(`!!document.getElementById('${id}')`))) throw new Error(`missing #${id}`);
    return `${label}; ${(await h.text('#live-unavailable'))?.slice(0, 70)}`;
  });

  await screenshot(page, `ui-${CHECK_THEME}-initial`);

  await step('no auto-translation: <html lang="en" translate="no"> and the notranslate meta', async () => {
    const html = await h.evaluate("[document.documentElement.lang, document.documentElement.getAttribute('translate'), document.querySelector('meta[name=google]')?.content].join(' ')");
    if (html !== 'en no notranslate') throw new Error(`got: ${html}`);
    return html;
  });

  await step('secondary panels start collapsed; the story panels are always visible; a summary opens with Enter', async () => {
    const closed = await h.evaluate(`${JSON.stringify(COLLAPSIBLE)}.map(id => document.querySelector('#' + id + ' > details')?.open === false)`);
    if (!closed.every(Boolean)) throw new Error(`not all collapsed: ${closed}`);
    for (const id of ['guided-demo', 'run-panel', 'recover-panel', 'fork-panel']) {
      if (await h.evaluate(`!!document.getElementById('${id}').closest('details')`)) throw new Error(`#${id} is inside a <details>`);
    }
    await h.evaluate("document.querySelector('#transcript-panel summary').focus()");
    await press(page, 'Enter');
    await h.waitFor('transcript opened by keyboard', "document.querySelector('#transcript-panel > details').open");
    await press(page, 'Enter');
    await h.waitFor('transcript closed by keyboard', "!document.querySelector('#transcript-panel > details').open");
    return `${COLLAPSIBLE.length} collapsed; Enter toggles a summary`;
  });

  await step('tooltips: a "?" button per term, described by its tooltip, opens on focus, Escape closes', async () => {
    const info = await h.evaluate(`[...document.querySelectorAll('button[data-help]')].map(b => { const tip = document.getElementById(b.getAttribute('aria-describedby')); return { term: b.dataset.help, label: b.getAttribute('aria-label'), len: tip?.textContent.length ?? -1, role: tip?.getAttribute('role') }; })`);
    const bad = info.filter(i => i.len < 1 || i.len > 140 || i.role !== 'tooltip' || !i.label);
    if (bad.length) throw new Error(`bad tooltips: ${JSON.stringify(bad)}`);
    await h.evaluate("document.querySelector('button[data-help=\"mode\"]').focus()");
    await h.waitFor('tooltip visible on focus', "(() => { const b = document.querySelector('button[data-help=\"mode\"]'); return document.getElementById(b.getAttribute('aria-describedby')).checkVisibility(); })()");
    // Escape as a DOM event: an Escape sent through CDP Input slows this headless
    // Chrome's Worker about 5x for the rest of the session (measured), which would
    // distort every later timing.
    await h.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await h.waitFor('tooltip hidden on Escape', "(() => { const b = document.querySelector('button[data-help=\"mode\"]'); return !document.getElementById(b.getAttribute('aria-describedby')).checkVisibility(); })()");
    await h.evaluate('document.activeElement.blur()');
    return `${info.length} on the first screen, longest ${Math.max(...info.map(i => i.len))} characters`;
  });

  await step('language control: ENG by default, ESP translates the interface, ENG restores it exactly', async () => {
    const before = await h.evaluate('document.getElementById("root").innerText');
    if (!(await h.evaluate("document.getElementById('lang-en').getAttribute('aria-pressed') === 'true'"))) throw new Error('English is not the default');
    await h.click('#lang-es');
    await h.waitFor('spanish', "document.documentElement.lang === 'es' && document.getElementById('run').textContent === 'Ejecutar'");
    const es = {
      label: await h.text('#run-label'),
      locked: (await h.text('#fork-locked'))?.trim(),
      tip: await h.evaluate("(() => { const b = document.querySelector('button[data-help=\"snapshot\"]'); return b.getAttribute('aria-label') + ' ' + document.getElementById(b.getAttribute('aria-describedby')).textContent; })()"),
      url: await h.evaluate('location.search'),
    };
    if (es.label !== 'GRABADO' || es.locked !== 'Ejecuta hasta el paso 6 o más para habilitar la edición.' || !es.tip.startsWith('¿Qué es un snapshot?') || !es.url.includes('lang=es')) throw new Error(JSON.stringify(es));
    await h.click('#lang-en');
    await h.waitFor('english', "document.documentElement.lang === 'en' && document.getElementById('run').textContent === 'Run'");
    const after = await h.evaluate('document.getElementById("root").innerText');
    if (after !== before) throw new Error('English text differs after switching back');
    if (await h.evaluate("location.search.includes('lang=')")) throw new Error('lang left in the URL');
    return `${es.label}; "${es.locked}"`;
  });

  await step('before any run the Fork editor is visible but disabled, with the reason', async () => {
    const visible = await h.evaluate("document.getElementById('fork-editor').checkVisibility()");
    const disabled = await h.evaluate("['fork-step', 'edit-strategy', 'edit-work-factor', 'fork-button'].map(id => document.getElementById(id).disabled)");
    const reason = (await h.text('#fork-locked'))?.trim();
    if (!visible || !disabled.every(Boolean)) throw new Error(`editor visible ${visible}, disabled ${disabled}`);
    if (reason !== 'Run to step 6 or later to enable editing.') throw new Error(`reason: ${reason}`);
    return reason;
  });

  /** The narrator's current sentence and the panel it points to; "Look at it here" must scroll there and frame it (spec 3, U1). */
  const narrated = async who => ({ text: await who.text('#narrator-text'), panel: await who.evaluate("document.getElementById('narrator').dataset.panel") });
  const lookAtIt = async who => {
    const { panel } = await narrated(who);
    await who.evaluate("window.scrollTo(0, 0)");
    await who.evaluate("document.getElementById('narrator-look').click()");
    await who.waitFor(`the narrator frames #${panel}`, `document.getElementById('${panel}')?.classList.contains('ci-emphasis') && (() => { const r = document.getElementById('${panel}').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; })()`, 10_000);
    return panel;
  };
  /**
   * WCAG AA contrast of every visible text element inside `selector`, in the theme this run uses (closing review, P5): the measure the visual
   * pass uses. A failure, or text on a pattern, stops the scenario with the elements named.
   */
  const contrastOf = async (who, selector, where) => {
    const r = await who.evaluate(`(${CONTRAST})(${JSON.stringify(selector)})`);
    if (r.failures.length || r.patterned.length) throw new Error(`contrast at ${where} (${CHECK_THEME} theme): ${JSON.stringify(r.failures.slice(0, 6))}${r.patterned.length ? ` on a pattern: ${r.patterned.slice(0, 4).join('; ')}` : ''}`);
    if (r.checked < 3) throw new Error(`contrast at ${where}: only ${r.checked} text elements were measured, so the selector probably missed`);
    return r.checked;
  };
  await step('crash at step 9: notifier with surviving storage', async () => {
    await h.click('#crash');
    await h.waitFor('notifier', "!!document.getElementById('notifier')");
    // The narrator says it with the number of copies the engine holds, and points to the recovery panel.
    await h.waitFor('the narrator on the crash', "document.getElementById('narrator-text')?.textContent.startsWith('The agent fell at step 9.')");
    const crashed = await narrated(h);
    if (crashed.text !== 'The agent fell at step 9. Its live memory was lost; its 9 copies were not. Now compare three ways to get back.' || crashed.panel !== 'recover-panel') throw new Error(`narrator on the crash: ${JSON.stringify(crashed)}`);
    const framed = await lookAtIt(h);
    return `${(await h.text('#crashed')).slice(0, 110)} | narrator: "${crashed.text.slice(0, 60)}…" → frames #${framed}`;
  });

  await step('race all three, 5 repetitions', async () => {
    await h.click('#race');
    await h.waitFor('race results', "!!document.getElementById('race-results')", 120_000);
    const rows = await raceRows(h);
    assertRaceHashes(rows, 5);
    // Spec 3, U1: the narrator repeats the table's sentence word for word, and points to the results.
    await h.waitFor('the race conclusion and the narrator', "!!document.getElementById('race-conclusion') && document.getElementById('narrator-text')?.textContent === document.getElementById('race-conclusion').textContent", 15_000);
    const said = await narrated(h);
    if (said.text !== (await h.text('#race-conclusion')) || said.panel !== 'race-results') throw new Error(`narrator on the race: ${JSON.stringify(said)}`);
    // Spec 3, N3: names that explain themselves, and one sentence above the table made of this run's own medians.
    const names = await h.evaluate("[...document.querySelectorAll('#race-results tr[data-strategy]')].map(r => r.dataset.strategy + '=' + r.querySelector('td div').firstChild.textContent.trim())");
    const wantNames = ['cold=Start from zero', 'replay=Replay with the saved answers', 'restore=Paste the copy'];
    if (JSON.stringify(names) !== JSON.stringify(wantNames)) throw new Error(`race names: ${JSON.stringify(names)}`);
    // The sentence is drawn with the results; under load the first read can come before it, so wait for it.
    await h.waitFor('the race conclusion', "!!document.getElementById('race-conclusion')", 15_000);
    const conclusion = await h.text('#race-conclusion');
    const m = /^All three reach the same state \(equal fingerprints\)\. Replaying takes ([\d.]+ (?:ms|s)); pasting the copy takes ([\d.]+ (?:ms|s))\. Starting from zero would also wait ([\d.]+ (?:ms|s)) for the AI(?: and cost (\$[\d.]+))? \(derived from the recorded answers\)\.$/.exec(conclusion ?? '');
    if (!m) throw new Error(`race conclusion: ${conclusion}`);
    // Every figure in the sentence is one the table or the derived box shows, with the sentence's rounding (whole ms from 10 ms, one decimal below).
    const medians = await h.evaluate("['replay', 'restore'].map(k => document.querySelector('#race-results tr[data-strategy=\"' + k + '\"] td:nth-child(2)').textContent.trim())");
    const rounded = text => { const [value, unit] = text.split(' '); const v = Number(value); return unit === 'ms' ? `${v >= 10 ? Math.round(v) : v.toFixed(1)} ms` : text; };
    if (rounded(medians[0]) !== m[1] || rounded(medians[1]) !== m[2]) throw new Error(`the sentence (${m[1]}, ${m[2]}) does not match the table (${medians.join(', ')}) under the rounding rule`);
    if (!/^\d+ ms$/.test(m[1]) || !/^\d\.\d ms$/.test(m[2])) throw new Error(`rounding rule: ${m[1]} / ${m[2]}`);
    const table = await h.text('#derived-cold');
    if (!table.includes(m[3])) throw new Error(`the LLM wait in the sentence (${m[3]}) is not in the derived box`);
    const size = await h.evaluate("getComputedStyle(document.querySelector('#derived-cold p')).fontSize");
    if (parseFloat(size) < 14) throw new Error(`the cost box text is small: ${size}`);
    return `\n    ${rows.join('\n    ')}\n    "${conclusion}"`;
  });

  await step('pause stops a running run after the current step', async () => {
    await h.click('#abandon');
    await h.waitFor('fresh run', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    await h.click('#run');
    await h.waitFor('running', "!document.getElementById('pause').disabled");
    await h.click('#pause');
    await h.waitFor('paused', "document.getElementById('status')?.textContent.includes('Main run: ready, step')");
    const stepNow = Number((await h.status()).match(/step (\d+)/)[1]);
    if (!(stepNow >= 1 && stepNow < 13)) throw new Error(`pause did not stop the run at step ${stepNow}`);
    await h.click('#crash');
    await h.waitFor('crashed again', "!!document.getElementById('notifier')");
    return `paused at step ${stepNow}, then crashed at 9`;
  });

  await step('proceed from snapshot 9 and run to the final answer', async () => {
    await h.click('#resume');
    await h.waitFor('ready at 9', "document.getElementById('status')?.textContent.includes('ready, step 9')");
    await h.click('#run');
    await h.waitFor('done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 60_000);
    return await h.text('#status');
  });

  await step('B2: with nothing selected the view follows the current step (final), not step 6', async () => {
    await h.waitFor('inspector at the final answer', "document.getElementById('inspector-panel')?.textContent.includes('snapshot after the final answer')");
    const current = await h.evaluate("[...document.querySelectorAll('button[data-step][aria-current=\"step\"]')].map(b => b.dataset.step)");
    const selected = await h.evaluate("[...document.querySelectorAll('button[data-step].ci-selected')].map(b => b.dataset.step)");
    if (JSON.stringify(current) !== '["13"]' || JSON.stringify(selected) !== '["13"]') throw new Error(`current ${current}, selected ${selected}`);
    if (await h.evaluate("document.getElementById('fork-step').value") !== '6') throw new Error('fork selector default is not 6');
    return 'current and selected: final; fork selector still defaults to 6';
  });

  await step('inspector shows state and config blocks of a selected step', async () => {
    await h.click('button[data-step="6"]');
    await h.waitFor('inspector at 6', "document.getElementById('inspector-panel')?.textContent.includes('snapshot after step 6') && document.getElementById('inspector')?.textContent.includes('Step 6, measured')");
    if (!(await h.evaluate("document.querySelector('button[data-step=\"13\"]').getAttribute('aria-current') === 'step' && document.querySelector('button[data-step=\"6\"]').classList.contains('ci-selected')"))) throw new Error('current and selected markers are not separate');
    if ((await h.evaluate("document.querySelectorAll('#inspector tbody tr').length")) !== 10) throw new Error('top 10 missing');
    const config = await h.text('#config-block');
    if (!config.includes('strategy (in snapshot)') || !config.includes('500')) throw new Error(`config block: ${config}`);
    // No control that writes to the memory (the live editor). The search field is allowed: it only reads the saved copies (spec 3, N8).
    if (await h.evaluate("!!document.querySelector('#inspector #live-editor, #inspector select, #inspector input:not(#term-search)')")) throw new Error('the Inspector has an editable control');
    if (!(await h.evaluate("!!document.getElementById('term-search') && !document.querySelector('#term-search-panel #live-apply')"))) throw new Error('the search must exist and must not carry a write control');
    if (!(await h.text('#config-read-only'))?.includes('edit it in the Fork panel')) throw new Error('read-only note missing');
    if (await h.evaluate("!!document.getElementById('live-editor')")) throw new Error('a finished run offers a live edit');
    if (!(await h.text('#live-unavailable-note'))?.includes('history')) throw new Error('history note missing');
    await h.click('button[data-step="13"]');
    await h.waitFor('final answer', "/final answer delivered/i.test(document.getElementById('inspector')?.textContent ?? '')");
    const info = await h.text('#inspector');
    for (const needle of ['changed chunks', 'changed bytes', 'qwen/qwen3.8-flash', 'Alibaba']) if (!info.includes(needle)) throw new Error(`inspector lacks ${needle}`);
    const timelineFinal = await h.text('button[data-step="13"]');
    if (!timelineFinal.startsWith('final')) throw new Error(`last timeline cell: ${timelineFinal}`);
    return 'state block, config block, final answer, model and provider';
  });

  await step('heatmap marks changed chunks and animates them', async () => {
    const cells = await h.evaluate("document.querySelectorAll('#heatmap [data-kind]').length");
    const changed = await h.evaluate("document.querySelectorAll('#heatmap [data-kind=\"changed\"].cell-flash').length");
    if (cells !== 2048 || changed === 0) throw new Error(`${cells} cells, ${changed} flashing`);
    return `${cells} cells, ${changed} changed and flashing at the final answer`;
  });

  await step('edit and see the effect: identical edit has no effect, control check true', async () => {
    await h.setSelect('#fork-step', 6);
    await h.setSelect('#edit-strategy', 0);
    await h.waitFor('same as A', "!!document.getElementById('edit-same') && !document.querySelector('#fork-editor [data-modified]')");
    const e = await forkAndRun(h, 'identical edit');
    if (e.control !== 'true') throw new Error(`control check: ${e.control}`);
    if (!e.noEffect || e.differ !== 0 || e.chunks !== 0) throw new Error(`identical edit: ${JSON.stringify(e)}`);
    // Spec 3, N6: the fork in plain words. Not only written: what the page says about each strategy is compared with the agent's own code.
    const plain = await h.text('#fork-plain');
    if (!plain.startsWith('Like a saved game: from step 6 the run is played twice. A is the same as before (the control) and B uses another strategy.')) throw new Error(`fork intro: ${plain}`);
    const guest = readFileSync(new URL('../../guest/src/lib.rs', import.meta.url), 'utf8');
    const rankKey = /fn rank_key\(term: &Term, strategy: u32\) -> i64 \{\s*if strategy == 0 \{ term\.degree as i64 \} else \{ term\.score as i64 \}/.test(guest);
    const templates = guest.includes('b"Segment analysis. Key terms: "') && guest.includes('b"Thematic focus. Central concepts: "');
    if (!rankKey || !templates) throw new Error('the agent no longer ranks strategy 0 by degree and 1 by score with these two questions: the page text must be revised');
    if (!/Strategy 0 ranks .* by how many other words they are connected to \(their degree\) and asks the AI "Segment analysis\. Key terms"/.test(plain) || !/Strategy 1 ranks them by score, .* and asks the AI "Thematic focus\. Central concepts"/.test(plain)) throw new Error(`strategy sentences: ${plain}`);
    // The control line is the first thing in the effect panel, before every other row.
    const order = await h.evaluate("(() => { const p = document.getElementById('fork-effect'); const ids = [...p.querySelectorAll('#fork-control, #fork-edit, #fork-top, #fork-stopped, #fork-no-effect')].map(el => el.id); return ids; })()");
    if (order[0] !== 'fork-control') throw new Error(`the control line is not first in the effect panel: ${order.join(', ')}`);
    const controlText = await h.text('#fork-control');
    if (!/^Check that the copy is exact: Yes: branch A ends identical to the main run \(same fingerprint, SHA-256 [0-9a-f…]+\)/.test(controlText)) throw new Error(`control line: ${controlText}`);
    return `control ${e.control}; "${(await h.text('#fork-no-effect')).trim()}"; the control line is first and the two strategies match the agent's code (rank_key and the two question templates)`;
  });

  await step('edit and see the effect: strategy edit (marked Modified) gives nonzero differences; uncovered edits need Live', async () => {
    await h.setSelect('#edit-strategy', 1);
    await h.waitFor('modified', "!!document.querySelector('#fork-editor [data-modified]')");
    await h.waitFor('coverage known', "!document.getElementById('coverage-checking')", 60_000);
    const gated = await h.evaluate("[...document.querySelectorAll('#edit-work-factor option')].map(o => `${o.value}${o.disabled ? ':needs Live' : ''}`).join(' ')");
    if (/needs Live/.test(gated) && !(await h.text('#needs-live-edits'))) throw new Error('disabled options without a reason');
    const e = await forkAndRun(h, 'strategy edit');
    if (e.control !== 'true') throw new Error(`control check: ${e.control}`);
    if (e.noEffect || e.differ === 0 || e.chunks === 0 || e.only === 0) throw new Error(`strategy edit: ${JSON.stringify(e)}`);
    if (!e.edit.includes('strategy 0 → 1')) throw new Error(`edit: ${e.edit}`);
    if (!(await h.text('#fork [data-branch="fork-b"]')).includes('Modified')) throw new Error('branch B not marked Modified');
    const b = await h.text('#fork [data-branch="fork-b"]');
    if (!b.includes('Thematic focus.')) throw new Error('branch B prompts missing');
    return `work factors for strategy 1: ${gated}; top 10 differ in ${e.differ} steps, ${e.chunks} chunks differ, ${e.only} terms marked as only in one list`;
  });

  await step('live edit (Smalltalk-style): write a score into branch B\'s running memory, it continues from there', async () => {
    await h.waitFor('fork enabled', "!document.getElementById('fork-button').disabled", 60_000);
    await h.click('#fork-button');
    await h.waitFor('forked, B selected', "document.querySelectorAll('#fork [data-branch]').length === 2 && !document.getElementById('run-branches').disabled");
    await h.evaluate("document.querySelector('#inspector-panel > details').open = true");
    await h.waitFor('live editor on B', "!!document.getElementById('live-editor') && document.getElementById('inspector-panel').textContent.includes('Branch B, snapshot after step 6')");
    const term = await h.evaluate("(() => { const s = document.getElementById('live-term'); s.value = s.options[9].value; s.dispatchEvent(new Event('change', { bubbles: true })); return s.options[9].textContent; })()");
    await h.evaluate(`(() => { const el = document.getElementById('live-score'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '1000000000'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await screenshotOf(page, '#inspector-panel', `ui-${CHECK_THEME}-live-edit`);
    await h.click('#live-apply');
    await h.waitFor('edit in the transcript', `[...document.querySelectorAll('#transcript li')].some(li => li.textContent.includes('live edit on B at step 6: "${term}" score'))`);
    // Spec 3, N7-A: the Inspector's own table and the editor show the new score, not only the Transcript (the Transcript alone hid a stale Inspector).
    await h.waitFor('the Inspector table shows the new score', `[...document.querySelectorAll('#inspector table tbody tr')].some(tr => tr.textContent.includes('${term}') && tr.textContent.includes('1,000,000,000'))`, 15_000);
    await h.waitFor('the editor lists the edit', `document.getElementById('live-edits')?.textContent.includes('${term}') && document.getElementById('live-edits').textContent.includes('1000000000')`, 15_000);
    await h.waitFor('the editor field shows the new score', "(() => { const s = document.getElementById('live-term'); const t = [...s.options].find(o => o.textContent === '" + term + "'); return !!t; })()", 15_000);
    // N7-D: the editor says which edits change the next question (here strategy 0: a score does not; a name does).
    const hint = await h.text('#live-editor');
    const byScore = /ranks by score \(strategy 1\).*A new score moves the word in the ranking, and so changes the question; so does a new name for a word in the top 10/s.test(hint);
    const byDegree = /ranks by degree \(strategy 0\).*A new score is kept but does not move the word.*A new name for a word in the top 10 does change the question/s.test(hint);
    const branchStrategy = await h.evaluate("document.querySelector('#fork [data-branch=\"fork-b\"]')?.textContent.match(/strategy (\\d)/)?.[1] ?? null");
    if (!(branchStrategy === '1' ? byScore && !byDegree : branchStrategy === '0' ? byDegree && !byScore : false)) throw new Error(`editor hint for the strategy of branch B (${branchStrategy}): ${hint}`);
    // N7-B: the branch's next question is shown; a score edit under strategy 0 does not put the word in it yet.
    const question = await h.text('#next-question');
    if (!question.includes('Next question to the AI') || !/Key terms: /.test(question)) throw new Error(`next question: ${question}`);
    await h.click('#run-branches');
    await h.waitFor('effect panel after B stops', "!!document.getElementById('fork-effect') && !!document.getElementById('fork-stopped')", 120_000);
    const edit = await h.text('#fork-edit');
    if (!edit.includes(`score of "${term}"`)) throw new Error(`effect edit: ${edit}`);
    // The same stop opens the dialog on branch B (spec 3, N7-B): it names the score edit, and there is no red banner on the branch's column.
    const bDialog = JSON.parse(await h.evaluate("JSON.stringify(document.getElementById('edit-dialog') ? { open: document.getElementById('edit-dialog').open, edit: document.getElementById('edit-dialog-edit').textContent, branch: document.getElementById('edit-dialog-branch')?.textContent ?? null, alerts: document.querySelectorAll('[role=\"alert\"]').length } : null)"));
    if (!bDialog || !bDialog.open || !new RegExp(`^You changed the score of «${term}» from [\\d,]+ to 1,000,000,000 in the agent's memory, at step 6\\.$`).test(bDialog.edit) || bDialog.branch !== 'Branch B' || bDialog.alerts !== 0) throw new Error(`the dialog on branch B: ${JSON.stringify(bDialog)}`);
    await h.evaluate("document.getElementById('edit-dialog-close').click()");
    await h.waitFor('dialog closed', "!document.getElementById('edit-dialog')", 10_000);
    const stopped = (await h.text('#fork-stopped')).trim();
    // N7-B: not "LiveRequired: ... <hash>" but plain words, with the fingerprint in a folded detail.
    if (!stopped.includes('there is no recorded answer') && !stopped.includes('There is no recorded answer')) throw new Error(`B stopped (plain): ${stopped}`);
    const rawVisible = await h.evaluate("(() => { const p = document.getElementById('fork-stopped'); const c = p.cloneNode(true); c.querySelectorAll('details').forEach(d => d.remove()); return c.textContent; })()");
    if (/LiveRequired|[0-9a-f]{16,}/.test(rawVisible)) throw new Error(`the raw error is visible outside the detail: ${rawVisible}`);
    const detail = await h.evaluate("(() => { const d = document.querySelector('#fork-stopped details'); return d ? { open: d.open, text: d.textContent } : null; })()");
    if (!detail || detail.open || !/LiveRequired: request fingerprint \(SHA-256\) [0-9a-f]{16,}/.test(detail.text)) throw new Error(`the technical detail: ${JSON.stringify(detail)}`);
    return `"${term}" score → 1,000,000,000 shown in the table and the editor; ${stopped.slice(0, 110)}…`;
  });

  await step('heatmap distinguishes shared and diverged chunks', async () => {
    await h.click('#memory-panel summary');
    await h.click('[data-branch-tab="fork-b"]');
    await h.waitFor('comparison legend', "document.getElementById('heatmap')?.textContent.includes('differs between branches')");
    const kinds = await h.evaluate("Object.fromEntries(['shared','diverged','diverged-changed','changed'].map(k => [k, document.querySelectorAll('#heatmap [data-kind=\"' + k + '\"]').length]))");
    if (kinds.shared === 0 || kinds.diverged + kinds['diverged-changed'] === 0) throw new Error(JSON.stringify(kinds));
    return JSON.stringify(kinds);
  });

  await screenshot(page, `ui-${CHECK_THEME}-after-fork`);
  await screenshotOf(page, '#fork-panel', `ui-${CHECK_THEME}-effect`);

  let imagePath = null;
  await step('save the main run at step 9 as an image and download it', async () => {
    await h.click('[data-branch-tab="main"]');
    await h.click('button[data-step="9"]');
    await h.waitFor('step 9 selected', "document.getElementById('export')?.textContent.includes('step 9')");
    await h.click('#export');
    await h.waitFor('download link', "!!document.getElementById('download')");
    // B1: after selecting something else, the panel still describes the saved image.
    await h.click('[data-branch-tab="fork-b"]');
    await h.waitFor('B selected', "document.getElementById('export')?.textContent.includes('branch B')");
    const saved = await h.text('#image-saved');
    const deltaLabel = await h.evaluate("[...document.querySelectorAll('#image-panel div')].map(d => d.textContent).find(t => t.startsWith('delta of')) ?? ''");
    if (saved !== 'Saved: main · step 9' || !deltaLabel.startsWith('delta of main · step 9')) throw new Error(`saved "${saved}", delta "${deltaLabel}"`);
    await h.click('[data-branch-tab="main"]');
    await h.click('button[data-step="9"]');
    await h.click('#download');
    await h.waitFor('download started', "document.getElementById('download-started')?.textContent.startsWith('Download started: chronoimage-main-step9')");
    for (let i = 0; i < 100 && !imagePath; i++) {
      const file = readdirSync(downloads).find(f => f.endsWith('.chrono'));
      if (file && existsSync(join(downloads, file))) imagePath = join(downloads, file);
      else await sleep(100);
    }
    if (!imagePath) throw new Error('no .chrono downloaded');
    const panel = await h.text('#image-panel');
    return `${imagePath.split('/').pop()}, ${readFileSync(imagePath).length} bytes on disk; panel: ${panel.match(/portable image[^]*?(?=chunks in the image)/)?.[0]}`;
  });

  await step('a fresh browser context resumes the image with its measured restore time', async () => {
    const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
    const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find(t => t.id === targetId);
    const fresh = await connect(target.webSocketDebuggerUrl, 'fresh');
    const f = pageHelpers(fresh);
    await fresh.send('Runtime.enable');
    await fresh.send('Log.enable');
    await fresh.send('Page.navigate', { url: appUrl });
    await f.waitFor('fresh ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");

    // A corrupted copy is rejected with a typed error and nothing changes.
    const bytes = readFileSync(imagePath);
    const bad = Buffer.from(bytes);
    bad[Math.floor(bad.length / 2)] ^= 0x40;
    const badPath = join(downloads, 'corrupted.chrono');
    writeFileSync(badPath, bad);
    await f.setFile('#image-file', badPath);
    await f.waitFor('rejected', "/IntegrityError|ImageFormat/.test(document.getElementById('error')?.textContent ?? '')");
    const rejected = (await f.text('#error')).slice(0, 90);
    if (!(await f.status()).includes('Main run: ready, step 0')) throw new Error(`state changed after a rejected image: ${await f.status()}`);
    // The real one resumes at step 9.
    await f.setFile('#image-file', imagePath);
    await f.waitFor('imported', "!!document.getElementById('imported')", 60_000);
    await f.waitFor('ready at 9', "document.getElementById('status')?.textContent.includes('ready, step 9')");
    const gap = await f.text('#timeline-not-in-image');
    if (gap !== 'Steps 1–8 are not in the image') throw new Error(`timeline after import: ${gap}`);
    // The restore time moved from the Image panel to the narrator (spec 3, U1); the panel keeps one short line.
    const short = await f.text('#imported');
    if (!/^Resumed from an image of step 9 \(saved .* UTC, [\d.]+ KiB\)\. What it did is in "What just happened"\.$/.test(short)) throw new Error(`short line: ${short}`);
    const imported = (await f.text('#narrator-text')).match(/came back at step 9 in [\d.]+ ms/)?.[0];
    if (!imported) throw new Error(`narrator after opening an image: ${await f.text('#narrator-text')}`);
    await f.click('#run');
    await f.waitFor('fresh done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 60_000);
    if ((await f.text('#run-label')) !== 'RECORDED') throw new Error('label');
    fresh.ws.close();
    await browser.send('Target.disposeBrowserContext', { browserContextId });
    return `corrupted copy: "${rejected}…"; real image ${imported}, then ran to the final answer`;
  });

  await step('work factor 10: notice names the step that needs Live', async () => {
    await h.setSelect('#work-factor', 10);
    await h.waitFor('needs-live notice', "document.getElementById('needs-live')?.textContent.includes('step 8')", 60_000);
    await h.waitFor('new run ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    return (await h.text('#needs-live')).slice(0, 160);
  });

  for (const wf of [250, 1000]) {
    await step(`work factor ${wf}: crash at 9, race x5, proceed, fork, both branches, all offline`, async () => {
      await h.setSelect('#work-factor', wf);
      await h.waitFor('new run ready', `document.getElementById('status')?.textContent.includes('Main run: ready, step 0') && document.getElementById('work-factor').value === '${wf}'`, 60_000);
      if (await h.text('#needs-live')) throw new Error(`needs-Live notice at wf ${wf}: ${await h.text('#needs-live')}`);
      await h.click('#crash');
      await h.waitFor('crashed', "!!document.getElementById('notifier')", 60_000);
      await h.click('#race');
      await h.waitFor('race results', "!!document.getElementById('race-results')", 180_000);
      const rows = await raceRows(h);
      assertRaceHashes(rows, 5);
      await h.click('#resume');
      await h.waitFor('resumed', "document.getElementById('status')?.textContent.includes('ready, step 9')");
      await h.click('#run');
      await h.waitFor('done', "document.getElementById('status')?.textContent.includes('Main run: done')", 120_000);
      const e = await forkAndRun(h, `wf ${wf}`);
      if (e.control !== 'true') throw new Error(`control check at wf ${wf}: ${e.control}`);
      if ((await h.text('#run-label')) !== 'RECORDED') throw new Error('label');
      if (await h.text('#error')) throw new Error(`error banner: ${await h.text('#error')}`);
      return `\n    ${rows.join('\n    ')}`;
    });
  }

  await step('guided demo performs the real operations in order', async () => {
    await h.setSelect('#work-factor', 500);
    await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0') && document.getElementById('work-factor').value === '500'", 60_000);
    await h.evaluate(`document.querySelectorAll('details').forEach(d => { d.open = false; })`);
    const done = [];
    const target = { run: 'run-panel', crash: 'recover-panel', race: 'race-results', proceed: 'run-panel', review: 'inspector-panel', fork: 'fork-effect', save: 'image-section' };
    // Spec 3, N2: seven steps with plain titles, in this order, each answering an audit question.
    const titles = await h.evaluate("[...document.querySelectorAll('#guided-demo [data-demo-step]')].map(li => li.querySelector('div').textContent.replace(/^[✓\\d]+/, '').trim())");
    const wanted = ['The agent works', 'Something goes wrong (it falls at step 9)', 'Recover it without repeating anything', 'Continue from the copy', 'Review its memory', 'Correct and test what would have happened', 'Hand the image to someone else'];
    if (JSON.stringify(titles) !== JSON.stringify(wanted)) throw new Error(`demo titles: ${JSON.stringify(titles)}`);
    const questions = await h.evaluate("[...document.querySelectorAll('#guided-demo [data-demo-step] p:first-of-type')].map(p => p.textContent.includes('?'))");
    if (questions.some(q => !q)) throw new Error(`a demo step has no audit question: ${JSON.stringify(questions)}`);
    const details = await h.evaluate("Object.fromEntries([...document.querySelectorAll('#guided-demo [data-demo-step]')].map(li => [li.dataset.demoStep, li.querySelector('p').textContent]))");
    if (!details.proceed.includes('Does it end exactly as if it had never crashed?')) throw new Error(`step 4 question: ${details.proceed}`);
    if (!/What would it have done differently\?/.test(details.fork) || !/you can correct a word of B in the Inspector/.test(details.fork)) throw new Error(`step 6 text: ${details.fork}`);
    // Step 5 reads, step 6 corrects: the review step must not promise an edit that the finished run would refuse.
    if (/correct|fix a value/i.test(details.review)) throw new Error(`step 5 promises an edit: ${details.review}`);
    for (const id of ['run', 'crash', 'race', 'proceed', 'review', 'fork', 'save']) {
      await h.waitFor(`demo ${id} button`, `!!document.getElementById('demo-${id}') && !document.getElementById('demo-${id}').disabled`, 60_000);
      if (id === 'fork') {
        // B3: two visible actions. First "Fork": branches ready, not run.
        if ((await h.text('#demo-fork')) !== 'Fork') throw new Error(`fork action: ${await h.text('#demo-fork')}`);
        await h.click('#demo-fork');
        await h.waitFor('forked, ready', "document.getElementById('demo-fork')?.textContent === 'Run both' && !document.getElementById('demo-fork').disabled", 60_000);
        const ready = await h.evaluate("[...document.querySelectorAll('#fork [data-branch]')].map(c => c.textContent.includes('step 6 · ready'))");
        if (ready.join() !== 'true,true') throw new Error('branches not shown ready at step 6 before running');
        if (await h.evaluate("!!document.getElementById('fork-effect')")) throw new Error('effect panel before the branches ran');
      }
      // The sticky bar offers the same next action while the panel is off screen.
      if (!(await h.evaluate(`!!document.getElementById('demo-bar-${id}')`))) throw new Error(`demo bar lacks ${id}`);
      await h.click(`#demo-${id}`);
      await h.waitFor(`demo ${id} done`, `document.querySelector('[data-demo-step="${id}"]')?.textContent.includes('✓')`, 180_000);
      await h.waitFor(`demo ${id} emphasizes #${target[id]}`, `document.getElementById('${target[id]}')?.classList.contains('ci-emphasis')`, 10_000);
      await h.waitFor(`demo ${id} scrolled to #${target[id]}`, `(() => { const r = document.getElementById('${target[id]}').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; })()`, 5_000);
      if (id === 'proceed' && !(await h.text('#race-stale'))?.startsWith('Previous measurement (crash at step 9)')) throw new Error('B4: race not marked as a previous measurement');
      done.push(id);
    }
    if (!(await h.evaluate("document.querySelector('#image-section > details').open"))) throw new Error('save did not open the Image panel');
    // B1: after steps 1-6 the Image panel says main · step 9 everywhere.
    const image = { button: await h.text('#export'), saved: await h.text('#image-saved'), inspector: await h.text('#inspector-panel summary') };
    if (image.button !== 'Save image of main · step 9' || image.saved !== 'Saved: main · step 9' || !image.inspector.includes('Main run, snapshot after step 9')) throw new Error(`B1: ${JSON.stringify(image)}`);
    // The review step may promise a search through time only if the search field exists (spec 3, N8). Both directions.
    const reviewText = await h.evaluate("document.querySelector('[data-demo-step=\"review\"] p').textContent");
    const promisesSearch = /search a word/i.test(reviewText);
    const hasSearchField = await h.evaluate("!!document.getElementById('term-search')");
    if (promisesSearch && !hasSearchField) throw new Error('the demo promises a search through time but the Inspector has no search field');
    // The Run panel in plain words, with its numbers from the agent and the engine, not typed.
    // The subtitle without the "?" buttons (each one carries its tooltip text inside the page).
    const runText = await h.evaluate("(() => { const p = document.querySelector('#run-panel h2').parentElement.querySelector('p').cloneNode(true); p.querySelectorAll('button, [role=\"tooltip\"], [id^=\"help-\"]').forEach(n => n.remove()); return p.textContent.replace(/\\s+/g, ' ').trim(); })()");
    if (!/^The agent reads Frankenstein in \d+ parts\. After each one it asks an AI what it is about, using its \d+ most important words from everything read so far\. After every step a copy of all its memory \(\d+(\.\d+)? MiB\) is saved\.$/.test(runText)) throw new Error(`run panel text: ${runText.slice(0, 400)}`);
    if (await h.evaluate("document.getElementById('fork-panel').textContent.includes('Two branches from the same snapshot')")) throw new Error('the old fork line is still there');
    if (!(await h.text('#demo-save-manual'))?.startsWith('Manual step')) throw new Error('B5: handing over the image has no explanation');
    const subtitles = await h.evaluate("['inspector-panel', 'image-section', 'transcript-panel'].map(id => document.getElementById(id).querySelector('summary').textContent)");
    if (!/held in memory/.test(subtitles[0]) || !/verifiable copy \(not signed\)/.test(subtitles[1]) || !/record of this session/.test(subtitles[2])) throw new Error(`panel subtitles: ${JSON.stringify(subtitles)}`);
    if (!(await h.evaluate("!!document.getElementById('demo-bar') && getComputedStyle(document.getElementById('demo-bar')).position === 'sticky'"))) throw new Error('no sticky demo bar');
    const e = await effectOf(h);
    if (e.control !== 'true' || e.differ === 0) throw new Error(`demo fork effect: ${JSON.stringify(e)}`);
    const transcript = await h.evaluate("document.querySelectorAll('#transcript li').length");
    return `${done.join(' → ')} done, each scrolled to and emphasized its result panel; transcript has ${transcript - 1} lines`;
  });

  await screenshot(page, `ui-${CHECK_THEME}-guided-demo`);

  await step('every term has a tooltip on the page', async () => {
    const terms = await h.evaluate("[...new Set([...document.querySelectorAll('button[data-help]')].map(b => b.dataset.help))].sort()");
    if (terms.length < 14) throw new Error(`only ${terms.length} terms: ${terms.join(', ')}`);
    return terms.join(', ');
  });

  await step('limits and credit are stated; no "kilobyte" wording', async () => {
    const limits = await h.text('#limits');
    for (const needle of ['step boundaries', 'same agent module', "after a reload only the main branch's latest step survives", 'forks are not autosaved', 'Smalltalk-80']) if (!limits.includes(needle)) throw new Error(`missing: ${needle}`);
    if (/lost on reload/i.test(limits)) throw new Error('the footer still says the state is lost on reload');
    if (/kilobyte/i.test(await h.evaluate('document.body.innerText'))) throw new Error('page says "kilobyte"');
  });

  await step('Spanish interface after the demo: the agent\'s data stay as they are', async () => {
    const data = () => h.evaluate("[...document.querySelectorAll('#fork [data-branch] ol li p')].map(p => p.textContent).join('|')");
    const en = await data();
    await h.click('#lang-es');
    await h.waitFor('spanish', "document.documentElement.lang === 'es'");
    const es = await data();
    if (!en || es !== en) throw new Error('prompts or answers changed with the language');
    if (!(await h.text('#fork-effect')).includes('Efecto de tu edición')) throw new Error('effect panel not translated');
    await screenshot(page, `ui-${CHECK_THEME}-es-guided-demo`);
    await screenshotOf(page, '#fork-panel', `ui-${CHECK_THEME}-es-effect`);
    await h.click('#lang-en');
    await h.waitFor('english', "document.documentElement.lang === 'en'");
    return `${en.split('|').length} prompts and answers identical in both languages`;
  });

  // ---- Autosave (spec 2): real reloads, real IndexedDB, one fresh browser context per scenario ----
  const openFresh = async (label, beforeLoad, onNewDocument, address = appUrl) => {
    const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
    const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find(t => t.id === targetId);
    const pg = await connect(target.webSocketDebuggerUrl, label);
    const hh = pageHelpers(pg);
    await pg.send('Runtime.enable');
    await pg.send('Log.enable');
    if (beforeLoad) {
      // The Worker bundle is answered with a prelude in front of the real code, so the Worker keeps its own
      // URL (and so its origin and relative fetches) and the app is not changed at all.
      await pg.send('Fetch.enable', { patterns: [{ urlPattern: '*runtime.worker-*.js', requestStage: 'Response' }] });
      pg.ws.addEventListener('message', async ({ data }) => {
        const msg = JSON.parse(data);
        if (msg.method !== 'Fetch.requestPaused') return;
        const { requestId } = msg.params;
        const body = await pg.send('Fetch.getResponseBody', { requestId });
        const original = body.result.base64Encoded ? Buffer.from(body.result.body, 'base64').toString('utf8') : body.result.body;
        await pg.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }],
          body: Buffer.from(`${beforeLoad}\n${original}`).toString('base64'),
        });
      });
    }
    if (onNewDocument) {
      // A script that runs before the app, to wrap window.Worker and collect what the Worker reports.
      await pg.send('Page.enable');
      await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: onNewDocument });
    }
    await pg.send('Page.navigate', { url: address });
    await hh.waitFor(`${label}: ready`, "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    return { pg, h: hh, close: async () => { pg.ws.close(); await browser.send('Target.disposeBrowserContext', { browserContextId }); } };
  };
  const reloadFresh = async s => {
    await s.pg.send('Page.reload');
    await s.h.waitFor('ready after a reload', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
  };
  const stepTo = async (h, n) => {
    for (let i = 1; i <= n; i++) {
      await h.click('#step');
      await h.waitFor(`step ${i}`, `document.getElementById('status')?.textContent.includes('ready, step ${i}')`);
    }
  };
  const waitSaved = (h, n) => h.waitFor(`autosaved step ${n}`, `/saved step ${n} at/.test(document.getElementById('autosave-status')?.textContent ?? '') && !/saving/.test(document.getElementById('autosave-status')?.textContent ?? '')`, 30_000);
  // The final memory, from a real exported image: SHA-256 over the manifest (one hash per 4 KiB chunk) determines every byte.
  const finalMemory = async h => {
    await h.evaluate("document.querySelector('#image-section > details').open = true"); // the Image panel starts collapsed
    await h.click('button[data-step="13"]'); // the final memory: select the final step explicitly
    const exportState = "JSON.stringify({ text: document.getElementById('export')?.textContent, disabled: document.getElementById('export')?.disabled, status: document.getElementById('status')?.textContent })";
    try {
      await h.waitFor('export enabled at the final step', "!document.getElementById('export').disabled && document.getElementById('export').textContent.endsWith('step 13')", 15_000);
    } catch (error) {
      throw new Error(`${error.message}\n  export button: ${await h.evaluate(exportState)}`);
    }
    await h.click('#export');
    await h.waitFor('image saved', "document.getElementById('image-saved')?.textContent === 'Saved: main · step 13'");
    const b64 = await h.evaluate("(async () => { const r = await fetch(document.getElementById('download').href); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); })()");
    const body = gunzipSync(Buffer.from(b64, 'base64'));
    const header = JSON.parse(body.subarray(4, 4 + body.readUInt32LE(0)).toString('utf8'));
    return { step: header.step, cursor: header.effectLogCursor, chunks: header.manifest.length, hash: createHash('sha256').update(header.manifest.join('')).digest('hex') };
  };
  const idbRecord = (h, mutate) => h.evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('chronoimage'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction('autosave', 'readwrite'); const store = tx.objectStore('autosave');
    const value = await new Promise((res, rej) => { const q = store.get('autosave'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    ${mutate}
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    db.close();
    return true;
  })()`);

  await step('memory cell preview shows bytes on hover and keyboard focus, says what lives there, and speaks both languages', async () => {
    const s = await openFresh('memory-preview');
    try {
      await s.h.click('#step');
      await s.h.waitFor('first snapshot', "document.getElementById('status')?.textContent.includes('Main run: ready, step 1')");
      await s.h.click('#memory-panel summary');
      await s.h.waitFor('memory cells', "document.querySelectorAll('#heatmap [data-cell-index]').length === 2048");
      const index = await s.h.evaluate("Number(document.querySelector('#heatmap [data-kind=\"data\"]')?.dataset.cellIndex)");
      if (!Number.isInteger(index)) throw new Error('no populated memory cell on the first snapshot');
      const point = JSON.parse(await s.h.evaluate(`JSON.stringify((() => { const cell = document.querySelector('#heatmap [data-cell-index=\"${index}\"]'); cell.scrollIntoView({ block: 'center' }); const r = cell.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })())`));
      await s.pg.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await s.h.waitFor('hover preview', "document.getElementById('memory-cell-preview')?.textContent.includes('bytes in hex')");
      const hover = await s.h.text('#memory-cell-preview');
      if (!hover.includes(`Chunk ${index}`) || !hover.includes('non-zero')) throw new Error(`incomplete hover preview: ${hover}`);
      await s.h.evaluate("document.querySelector('#heatmap .ci-cell-grid').focus()");
      await s.h.evaluate("document.querySelector('#heatmap .ci-cell-grid').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
      await s.h.waitFor('keyboard focus reaches the next cell', "document.activeElement?.dataset.cellIndex === '1'");
      await s.h.waitFor('keyboard preview', "document.getElementById('memory-cell-preview')?.textContent.includes('Chunk 1')");

      // What lives in a chunk. The chunk numbers are those of the bundled agent: its state block (state_ptr 3,114,256) and its config
      // block (config_ptr 1,472,676) from its exports, and the term table (starts at byte 1,538,220) from TERM_TABLE.
      const focusCell = async (cell, expect) => {
        await s.h.evaluate(`document.querySelector('#heatmap [data-cell-index="${cell + 1}"]').focus()`); // leave the cell first so focusing it reads again
        await s.h.evaluate(`document.querySelector('#heatmap [data-cell-index="${cell}"]').focus()`);
        await s.h.waitFor(`card of cell ${cell}`, `(() => { const t = document.getElementById('memory-cell-preview')?.textContent ?? ''; return t.includes(${JSON.stringify(expect)}) && !t.includes('Reading') && !t.includes('Leyendo'); })()`);
        return s.h.text('#memory-cell-preview');
      };
      const table = await s.h.evaluate("[...document.querySelectorAll('#heatmap [data-kind=\"data\"]')].map(c => Number(c.dataset.cellIndex)).find(i => i >= 375 && i <= 567) ?? -1");
      if (table < 0) throw new Error('no populated chunk inside the term table range');
      const tableCard = await focusCell(table, 'term table');
      if (!/rows \(slots\) [\d,]+ to [\d,]+\./.test(tableCard)) throw new Error(`term table rows missing: ${tableCard}`);
      const stateCard = await focusCell(760, 'state block');
      await contrastOf(s.h, '#memory-cell-preview', 'the memory cell card of the state block');
      if (!stateCard.includes('Chunk 760 · byte 3,112,960') || !stateCard.includes('around the first readable text')) throw new Error(`state chunk card: ${stateCard}`);
      if (!/\(memory bytes [\d,]+ to [\d,]+\)/.test(stateCard)) throw new Error(`position in memory missing: ${stateCard}`);
      const configCard = await focusCell(359, 'config block');
      if (!configCard.includes('Chunk 359')) throw new Error(`config chunk card: ${configCard}`);
      const emptyCard = await focusCell(10, 'No known structure.');
      if (!emptyCard.includes('0 of 4,096 bytes are non-zero') || !emptyCard.includes('No readable ASCII text found.')) throw new Error(`empty chunk card: ${emptyCard}`);

      // Language: the cell labels and the card follow the page; the numbers keep the page's one format (English separator) in both languages.
      const label = () => s.h.evaluate("document.querySelector('#heatmap [data-cell-index=\"760\"]').getAttribute('aria-label')");
      const labelEn = await label();
      if (labelEn !== 'Chunk 760, byte 3,112,960: with data') throw new Error(`English label: ${labelEn}`);
      await s.h.click('#lang-es');
      const labelEs = await label();
      if (labelEs !== 'Trozo (chunk) 760, byte 3,112,960: con datos') throw new Error(`Spanish label: ${labelEs}`);
      const stateEs = await focusCell(760, 'bloque de estado');
      await contrastOf(s.h, '#memory-cell-preview', 'the memory cell card in Spanish');
      if (!stateEs.includes('Trozo (chunk) 760 · byte 3,112,960') || !stateEs.includes('alrededor del primer texto legible')) throw new Error(`Spanish state card: ${stateEs}`);
      const emptyEs = await focusCell(10, 'Sin estructura conocida.');
      if (!emptyEs.includes('0 de 4,096 bytes') || !emptyEs.includes('No se encontró texto ASCII legible.')) throw new Error(`Spanish empty card: ${emptyEs}`);
      await s.h.click('#lang-en');
      if ((await label()) !== labelEn) throw new Error('the cell label did not come back to English');
      return `hover on chunk ${index} and ArrowRight showed the card; chunk ${table} names the term table rows, 760 the state block, 359 the config block, 10 no known structure; labels and cards in English and Spanish`;
    } finally {
      await s.close();
    }
  });

  await step('autosave: run to step 9, reload, see the notice, nothing resumes by itself, a new run does not overwrite it', async () => {
    const s = await openFresh('autosave-1');
    await stepTo(s.h, 9);
    await waitSaved(s.h, 9);
    const strip = await s.h.text('#autosave-status');
    if (!/export [\d.]+ ms \+ write [\d.]+ ms \(measured\)/.test(strip)) throw new Error(`save times not shown: ${strip}`);
    await reloadFresh(s);
    await s.h.waitFor('notice', "!!document.getElementById('autosave-notice')");
    const meta = await s.h.text('#autosave-notice-meta');
    if (!/^Step 9 · saved .+ · .+ KiB · work factor 500 · Recorded$/.test(meta)) throw new Error(`notice: ${meta}`);
    if (!(await s.h.text('#status')).includes('Main run: ready, step 0')) throw new Error('the run resumed by itself');
    if (await s.h.evaluate("!!document.getElementById('autosave-strip')")) throw new Error('the strip shows while the notice is open');
    // A new run while the notice is open is not saved over it.
    await s.h.click('#step');
    await s.h.waitFor('step 1', "document.getElementById('status')?.textContent.includes('ready, step 1')");
    await sleep(500);
    await reloadFresh(s);
    await s.h.waitFor('notice again', "!!document.getElementById('autosave-notice')");
    const again = await s.h.text('#autosave-notice-meta');
    if (!again.startsWith('Step 9 ·')) throw new Error(`the saved run was overwritten: ${again}`);
    await s.close();
    return meta;
  });

  await step('autosave: Resume continues at step 9 with measured times and ends on the same final memory as an uninterrupted run', async () => {
    const reference = await openFresh('autosave-reference');
    await reference.h.click('#run');
    await reference.h.waitFor('uninterrupted run done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    const expected = await finalMemory(reference.h);
    await reference.close();

    const s = await openFresh('autosave-2');
    await stepTo(s.h, 9);
    await waitSaved(s.h, 9);
    await reloadFresh(s);
    await s.h.waitFor('notice', "!!document.getElementById('autosave-notice')");
    await s.h.click('#autosave-resume');
    await s.h.waitFor('resumed at 9', "document.getElementById('status')?.textContent.includes('ready, step 9') && !!document.getElementById('autosave-resumed')");
    const resumed = await s.h.text('#autosave-resumed');
    if (!/^Resumed step 9: verified in [\d.]+ ms, restored in [\d.]+ ms \(measured\)\.$/.test(resumed)) throw new Error(`resume times: ${resumed}`);
    if ((await s.h.text('#run-label')) !== 'RECORDED') throw new Error('label');
    // Spec 3, N5: right after a Resume the strip says something true. The slot holds the resumed run, so it must not say that nothing is saved.
    const strip = await s.h.text('#autosave-status');
    if (/nothing saved yet/.test(strip)) throw new Error(`the strip says nothing is saved right after a Resume: "${strip}"`);
    if (!strip.includes('The next step will be saved automatically')) throw new Error(`the strip does not say what happens next: "${strip}"`);
    // Spec 3, N4: the only snapshot of the session has no earlier step; the map must not call every chunk changed.
    await s.h.evaluate("document.querySelector('#memory-panel > details').open = true");
    await s.h.waitFor('the map says there is no earlier step', "!!document.getElementById('heatmap-no-previous')");
    const kinds = JSON.parse(await s.h.evaluate("JSON.stringify(Object.fromEntries(['changed','unchanged','data','empty'].map(k => [k, document.querySelectorAll('#heatmap [data-kind=\"' + k + '\"]').length])))"));
    if (kinds.changed !== 0 || kinds.unchanged !== 0 || kinds.data < 1 || kinds.empty < 1 || kinds.data + kinds.empty !== 2048) throw new Error(`the map after a Resume: ${JSON.stringify(kinds)}`);
    const legend = await s.h.text('#heatmap');
    if (!legend.includes('with data') || !legend.includes('empty (zeros)') || /changed in step/.test(legend)) throw new Error(`legend after a Resume: ${legend}`);
    const afterResume = `${kinds.data} cells with data, ${kinds.empty} empty, 0 changed (no earlier step)`;
    await s.h.click('#run');
    await s.h.waitFor('done after resume', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    const actual = await finalMemory(s.h);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`final memory differs: resumed ${JSON.stringify(actual)} vs uninterrupted ${JSON.stringify(expected)}`);
    // After the resume, autosave carries on from the next step: the slot now holds the final step.
    await waitSaved(s.h, 13);
    await s.close();
    return `${resumed} Map right after the Resume: ${afterResume}. Final memory ${actual.hash.slice(0, 16)}… (${actual.chunks} chunks, cursor ${actual.cursor}) equals the uninterrupted run's`;
  });

  await step('autosave: Discard and "Clear saved state" empty the slot; a new run saves again', async () => {
    const s = await openFresh('autosave-3');
    await stepTo(s.h, 3);
    await waitSaved(s.h, 3);
    await reloadFresh(s);
    await s.h.waitFor('notice', "!!document.getElementById('autosave-notice')");
    await s.h.click('#autosave-discard');
    await s.h.waitFor('strip after Discard', "!!document.getElementById('autosave-strip') && document.getElementById('autosave-clear').disabled && document.getElementById('autosave-status').textContent.startsWith('nothing saved yet')");
    await reloadFresh(s);
    if (await s.h.evaluate("!!document.getElementById('autosave-notice')")) throw new Error('Discard left a record behind');
    await s.h.click('#step');
    await waitSaved(s.h, 1);
    await s.h.click('#autosave-clear');
    await s.h.waitFor('cleared', "document.getElementById('autosave-clear').disabled && document.getElementById('autosave-status').textContent.startsWith('nothing saved yet')");
    await reloadFresh(s);
    if (await s.h.evaluate("!!document.getElementById('autosave-notice')")) throw new Error('Clear saved state left a record behind');
    await s.h.click('#step');
    await waitSaved(s.h, 1);
    await reloadFresh(s);
    await s.h.waitFor('notice again', "document.getElementById('autosave-notice-meta')?.textContent.startsWith('Step 1 ·')");
    await s.close();
    return 'Discard, Clear saved state, then a new run saved again';
  });

  await step('autosave: a damaged saved image is refused with its typed error, nothing changes, Discard clears it', async () => {
    const s = await openFresh('autosave-4');
    await stepTo(s.h, 4);
    await waitSaved(s.h, 4);
    await idbRecord(s.h, "value.image[Math.floor(value.image.length / 2)] ^= 0x40; store.put(value, 'autosave');");
    await reloadFresh(s);
    await s.h.waitFor('notice', "!!document.getElementById('autosave-notice')");
    await s.h.click('#step'); // something is running when the user resumes
    await s.h.waitFor('step 1', "document.getElementById('status')?.textContent.includes('ready, step 1')");
    await s.h.click('#autosave-resume');
    await s.h.waitFor('refused', "!!document.getElementById('autosave-corrupt')");
    const reason = await s.h.text('#autosave-corrupt');
    if (!reason.startsWith('IntegrityError:') || !reason.includes('The run in memory was not changed')) throw new Error(`reason: ${reason}`);
    if (!(await s.h.text('#status')).includes('ready, step 1')) throw new Error('the run changed after a refused resume');
    if (await s.h.evaluate("!!document.getElementById('autosave-resume')")) throw new Error('Resume is still offered for an image that cannot be resumed');
    await s.h.click('#autosave-discard');
    await s.h.waitFor('strip', "!!document.getElementById('autosave-strip')");
    await s.close();
    return reason.slice(0, 120);
  });

  await step('autosave: a record that is not a record is reported as corrupt and can be discarded', async () => {
    const s = await openFresh('autosave-5');
    await stepTo(s.h, 2);
    await waitSaved(s.h, 2);
    await idbRecord(s.h, "store.put({ meta: { recordVersion: 99 } }, 'autosave');");
    await reloadFresh(s);
    await s.h.waitFor('corrupt', "!!document.getElementById('autosave-corrupt')");
    const reason = await s.h.text('#autosave-corrupt');
    if (!reason.startsWith('AutosaveCorrupt:')) throw new Error(`reason: ${reason}`);
    await s.h.click('#autosave-discard');
    await s.h.waitFor('strip', "!!document.getElementById('autosave-strip')");
    await s.close();
    return reason.slice(0, 100);
  });

  await step('autosave: IndexedDB missing in the Worker, then IndexedDB refusing to open: a neutral notice, the app keeps working', async () => {
    // The Worker's global has no indexedDB (the page's own Worker constructor is wrapped before the app loads).
    // Runs first inside the Worker: indexedDB is gone from its global, as in a browser that lacks it.
    const withoutIdb = "Object.defineProperty(self, 'indexedDB', { value: undefined, configurable: true });";
    const a = await openFresh('autosave-6', withoutIdb);
    try {
      await a.h.waitFor('unavailable', "!!document.getElementById('autosave-unavailable')", 10_000);
    } catch (error) {
      throw new Error(`${error.message}\n  autosave UI: ${await a.h.evaluate("JSON.stringify({ strip: document.getElementById('autosave-status')?.textContent, notice: document.getElementById('autosave-notice')?.textContent, unavailable: document.getElementById('autosave-unavailable')?.textContent, workerWrapped: String(window.Worker).slice(0, 60) })")}`);
    }
    const reasonA = await a.h.text('#autosave-unavailable');
    if (!reasonA.startsWith('Autosave unavailable: IndexedDB is not available in this browser')) throw new Error(`reason: ${reasonA}`);
    if (await a.h.evaluate("!!document.getElementById('autosave-clear')")) throw new Error('a Clear button without a store');
    await a.h.click('#run');
    await a.h.waitFor('a full run still completes', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    await a.close();

    // A database of a newer version already exists: opening version 1 fails with a real VersionError.
    const b = await openFresh('autosave-7');
    await b.h.evaluate("new Promise((res, rej) => { const r = indexedDB.open('chronoimage', 9); r.onsuccess = () => { r.result.close(); res(true); }; r.onerror = () => rej(r.error); })");
    await reloadFresh(b);
    await b.h.waitFor('unavailable', "!!document.getElementById('autosave-unavailable')");
    const reasonB = await b.h.text('#autosave-unavailable');
    if (!/^Autosave unavailable: IndexedDB could not be opened: VersionError/.test(reasonB)) throw new Error(`reason: ${reasonB}`);
    await b.h.click('#run');
    await b.h.waitFor('a full run still completes', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    await b.close();
    return `${reasonA.slice(0, 90)} | ${reasonB.slice(0, 110)}`;
  });

  // ---- Closing review, P1.1: a refused edit or search says why, in both languages ----
  await step('the editor and the search explain their refusals (a word that already exists, a bad shape, a search of two words), in English and Spanish', async () => {
    const s = await openFresh('edit-refusals');
    try {
      await stepTo(s.h, 6);
      await s.h.evaluate("document.querySelector('#inspector-panel > details').open = true");
      await s.h.waitFor('live editor', "!!document.getElementById('live-editor')");
      const type = (id, value) => s.h.evaluate(`(() => { const el = document.getElementById('${id}'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await s.h.evaluate(`(() => { const s = document.getElementById('live-term'); const o = [...s.options].find(x => x.textContent === 'father'); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      // "life" is a word the agent already has at step 6.
      await type('live-name', 'life');
      await s.h.click('#live-apply');
      await s.h.waitFor('the refusal', "!!document.getElementById('live-error')");
      const en = await s.h.text('#live-error');
      if (en !== '«life» is already a word in this memory: pick one the agent has not seen.') throw new Error(`English refusal: ${en}`);
      await contrastOf(s.h, '#inspector-panel', 'the Inspector with a refusal under the editor');
      await s.h.click('#lang-es');
      await s.h.waitFor('Spanish refusal', "document.getElementById('live-error')?.textContent === '«life» ya es una palabra de esta memoria: elige una que el agente no haya visto.'");
      // The technical text is one click away, not in a tooltip.
      const detail = await s.h.evaluate("document.querySelector('#live-error').parentElement.querySelector('details > div').textContent");
      if (!detail.startsWith('InvalidAction: "life" is already a term')) throw new Error(`technical detail: ${detail}`);
      await type('live-name', 'ab');
      await s.h.click('#live-apply');
      await s.h.waitFor('shape refusal', "document.getElementById('live-error')?.textContent.startsWith('Una palabra son de 3 a 31 letras minúsculas')");
      await s.h.click('#lang-en');
      await s.h.waitFor('English shape refusal', "document.getElementById('live-error')?.textContent.startsWith('A word is 3 to 31 lowercase letters')");
      // The search: two words is not a word.
      await type('term-search', 'two words');
      await s.h.click('#term-search-go');
      await s.h.waitFor('search refusal', "!!document.getElementById('term-search-error')");
      const search = await s.h.text('#term-search-error');
      if (search !== 'Search for one word, lowercase letters a–z only.') throw new Error(`search refusal: ${search}`);
      for (const id of ['live-error', 'term-search-error']) {
        if (/cannot be done right now|no se puede hacer ahora/.test(await s.h.text(`#${id}`))) throw new Error(`#${id} is the generic sentence`);
      }
      return `"life": "${en}"; Spanish and English follow the language; "ab" and "two words" each have their own sentence; the technical text is in a folded detail`;
    } finally {
      await s.close();
    }
  });
  // ---- Spec 3, N7: a name edit on the main run, followed through the Inspector, the question and the plain error ----
  await step('live edit of a name (father to zebrafish): the table and the editor show it, the next question carries it, and the run stops with one dialog', async () => {
    const s = await openFresh('name-edit');
    await stepTo(s.h, 6);
    await s.h.evaluate("document.querySelector('#inspector-panel > details').open = true");
    await s.h.waitFor('live editor', "!!document.getElementById('live-editor') && !!document.getElementById('next-question')");
    // Before any edit: the question is shown as it is, nothing marked.
    const before = await s.h.text('#next-question-text');
    if (!/^Segment analysis\. Key terms: /.test(before) || before.includes('◆')) throw new Error(`question before the edit: ${before}`);
    await s.h.evaluate(`(() => { const s = document.getElementById('live-term'); const o = [...s.options].find(x => x.textContent === 'father'); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await s.h.evaluate(`(() => { const el = document.getElementById('live-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zebrafish'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.h.click('#live-apply');
    // A: the Inspector's own table and the editor, not the Transcript, show the new name (the old row is gone).
    await s.h.waitFor('the table shows zebrafish', "[...document.querySelectorAll('#inspector table tbody tr')].some(tr => tr.textContent.includes('zebrafish'))", 15_000);
    if (await s.h.evaluate("[...document.querySelectorAll('#inspector table tbody tr')].some(tr => tr.textContent.includes('father'))")) throw new Error('the table still lists father after the rename');
    await s.h.waitFor('the editor lists the edit', "document.getElementById('live-edits')?.textContent.includes('father') && document.getElementById('live-edits').textContent.includes('zebrafish')", 15_000);
    const options = await s.h.evaluate("[...document.getElementById('live-term').options].map(o => o.textContent)");
    if (!options.includes('zebrafish') || options.includes('father')) throw new Error(`the editor's term list: ${options.join(', ')}`);
    // Spec 3, U1: right after the edit the narrator says what changed, with the pieces rewritten (the same count the map paints in red).
    const editedCells = await s.h.evaluate("document.querySelectorAll('#heatmap [data-kind=\"edited\"]').length");
    await s.h.waitFor('the narrator on the edit', "/^You changed «father» to «zebrafish»\\./.test(document.getElementById('narrator-text')?.textContent ?? '')", 15_000);
    const said = await narrated(s.h);
    const expectedSaid = `You changed «father» to «zebrafish». ${editedCells} ${editedCells === 1 ? 'piece was' : 'pieces were'} rewritten (in red in Memory). At the next step the agent will use «zebrafish» in its question.`;
    if (said.text !== expectedSaid || said.panel !== 'memory-panel') throw new Error(`narrator on the edit: ${JSON.stringify(said)} (expected ${expectedSaid})`);
    await s.h.click('#lang-es');
    await s.h.waitFor('Spanish narrator', "document.getElementById('narrator-text')?.textContent.startsWith('Cambiaste «father» por «zebrafish».')", 10_000);
    if ((await s.h.text('#narrator-look')) !== 'Míralo aquí →') throw new Error('the look button in Spanish');
    await s.h.click('#lang-en');
    await s.h.waitFor('English narrator', "document.getElementById('narrator-text')?.textContent === " + JSON.stringify(expectedSaid), 10_000);
    if (await s.h.evaluate("document.querySelectorAll('#narrator').length") !== 1) throw new Error('more than one narrator');
    // N7-C: the Memory map paints the chunks the edit changed (from the manifest diff), with its own legend entry. The renamed row is 48 bytes,
    // so at least one chunk, and every painted cell has the 'edited' kind, not 'changed'.
    await s.h.evaluate("document.querySelector('#memory-panel > details').open = true");
    await s.h.waitFor('edited cells on the map', "document.querySelectorAll('#heatmap [data-kind=\"edited\"]').length >= 1", 15_000);
    const edited = await s.h.evaluate("document.querySelectorAll('#heatmap [data-kind=\"edited\"]').length");
    const legend = await s.h.text('#heatmap');
    if (!new RegExp(`changed by your edit: ${edited}\\b`).test(legend)) throw new Error(`legend: ${legend} (cells: ${edited})`);
    if (edited > 2) throw new Error(`a rename of one row should change one or two chunks, the map paints ${edited}`);
    // B: the question already asked was made before the edit, so it says so; after one Step the question is built from the edited memory.
    const note = await s.h.text('#next-question-note');
    if (!/None of your edits is in this question yet/.test(note)) throw new Error(`note before Step: ${note}`);
    await s.h.click('#step');
    await s.h.waitFor('step 7', "document.getElementById('status')?.textContent.includes('ready, step 7')");
    await s.h.waitFor('the question carries the edit', "document.querySelectorAll('#next-question-text mark[data-edited-word]').length === 1", 15_000);
    const marked = await s.h.evaluate("document.querySelector('#next-question-text mark[data-edited-word]').textContent");
    if (marked !== '◆zebrafish') throw new Error(`marked word: ${marked}`);
    // P2.a (closing review): the Memory card of the chunk that holds the start of the agent's I/O buffer names the buffer (and the config block
    // that lies right before it), and shows the whole question, which now carries the edited word. Chunk 359 is that chunk for the bundled agent.
    await s.h.evaluate("document.querySelector('#memory-panel > details').open = true");
    await s.h.waitFor('memory cells', "document.querySelectorAll('#heatmap [data-cell-index]').length === 2048");
    await s.h.evaluate("document.querySelector('#heatmap [data-cell-index=\"360\"]').focus()");
    await s.h.evaluate("document.querySelector('#heatmap [data-cell-index=\"359\"]').focus()");
    await s.h.waitFor('the I/O buffer card', "document.getElementById('memory-cell-question') !== null", 15_000);
    const ioCard = await s.h.text('#memory-cell-preview');
    if (!ioCard.includes('config block lives here') || !ioCard.includes("input/output buffer lives here: the question the agent sends to the AI and its answer")) throw new Error(`the card of chunk 359 names one structure only: ${ioCard}`);
    await contrastOf(s.h, '#memory-cell-preview', 'the memory cell card with the question');
    const shownQuestion = await s.h.text('#memory-cell-question');
    const askedQuestion = (await s.h.text('#next-question-text')).replace(/◆/g, '');
    if (!shownQuestion.includes('zebrafish') || !shownQuestion.endsWith(askedQuestion.trim())) throw new Error(`the card's question: ${shownQuestion} / the page's: ${askedQuestion}`);
    await s.h.evaluate("document.querySelector('#heatmap [data-cell-index=\"360\"]').focus()");
    await s.h.waitFor('the card of chunk 360', "document.getElementById('memory-cell-preview')?.textContent.includes('Chunk 360') && !document.getElementById('memory-cell-preview').textContent.includes('Reading')");
    if (await s.h.evaluate("!!document.getElementById('memory-cell-question')")) throw new Error('a chunk that does not hold the start of the buffer shows the question');
    if (!(await s.h.text('#memory-cell-preview')).includes('input/output buffer lives here')) throw new Error('chunk 360 does not name the buffer');
    const note2 = await s.h.text('#next-question-note');
    if (!note2.includes('It uses your edit (zebrafish).')) throw new Error(`note after Step: ${note2}`);
    // Pressing Step again: the question has no recorded answer. ONE dialog explains it (spec 3, N7-B), made of the run's own values.
    await s.h.click('#step');
    await s.h.waitFor('the edit dialog', "document.querySelectorAll('dialog#edit-dialog').length === 1 && document.getElementById('edit-dialog').open", 30_000);
    const dlg = JSON.parse(await s.h.evaluate(`JSON.stringify({
      dialogs: document.querySelectorAll('dialog').length,
      modal: document.getElementById('edit-dialog').matches(':modal'),
      labelled: document.getElementById('edit-dialog').getAttribute('aria-labelledby'),
      focusInside: document.getElementById('edit-dialog').contains(document.activeElement),
      focused: document.activeElement?.id ?? null,
      title: document.getElementById('edit-dialog-title').textContent,
      edit: document.getElementById('edit-dialog-edit').textContent,
      read: document.getElementById('edit-dialog-read').textContent,
      question: document.getElementById('edit-dialog-question').textContent,
      marked: [...document.querySelectorAll('#edit-dialog-question mark')].map(m => m.textContent),
      stopped: document.getElementById('edit-dialog-stopped').textContent,
      liveDisabled: document.getElementById('edit-dialog-live').disabled,
      liveNote: document.getElementById('edit-dialog-live-note').textContent,
      detailOpen: document.querySelector('#edit-dialog-detail').open,
      detail: document.querySelector('#edit-dialog-detail').textContent,
      redBanners: document.querySelectorAll('[role="alert"]').length,
      plainErrors: document.querySelectorAll('[data-plain-error]').length,
      status: document.getElementById('status').textContent,
    })`));
    if (dlg.dialogs !== 1) throw new Error(`expected one dialog, found ${dlg.dialogs}`);
    if (!dlg.modal || dlg.labelled !== 'edit-dialog-title' || !dlg.focusInside) throw new Error(`dialog accessibility: ${JSON.stringify({ modal: dlg.modal, labelled: dlg.labelled, focusInside: dlg.focusInside })}`);
    if (dlg.title !== "Your edit changed the agent's question") throw new Error(`title: ${dlg.title}`);
    // The values are the run's: the rename, the step of the edit (6), the step at which the question was written (7), the number of words.
    if (dlg.edit !== "You renamed «father» → «zebrafish» in the agent's memory, at step 6.") throw new Error(`edit line: ${dlg.edit}`);
    // The number in that sentence is the number of words in the question shown right below it, read from the page.
    const shownWords = (dlg.question.match(/Key terms: (.*)\. Describe/)?.[1] ?? '').split(', ').length;
    if (dlg.read !== `At step 7, the agent read its own table, chose its ${shownWords} words and wrote the question for the AI including «zebrafish»:`) throw new Error(`read line: ${dlg.read} (the question has ${shownWords} words)`);
    if (!/^Segment analysis\. Key terms: .*◆zebrafish.*\. Describe theme in max 25 words\.$/.test(dlg.question) || dlg.marked.join() !== '◆zebrafish') throw new Error(`question: ${dlg.question} / ${dlg.marked}`);
    if (dlg.stopped !== 'You are in Recorded mode and there is no recorded answer for this question, so the agent stopped. That shows the edit changed what the agent thinks.') throw new Error(`stopped: ${dlg.stopped}`);
    // Without a key (no proxy here) the Live button says why, with the real reason; the cost note is not shown in its place.
    if (!dlg.liveDisabled || !/^Not available: Live proxy unavailable \(HTTP \d+\)$/.test(dlg.liveNote)) throw new Error(`Live button: ${dlg.liveDisabled} / ${dlg.liveNote}`);
    if (dlg.detailOpen || !/LiveRequired: question fingerprint \(SHA-256\) [0-9a-f]{16,}/.test(dlg.detail)) throw new Error(`technical detail: ${dlg.detailOpen} / ${dlg.detail}`);
    // The page behind it is inert while it is open: the browser's modal dialog keeps the focus inside, so a real click at the Step button's
    // position lands on the dialog's backdrop, not on the button (checked with the element at that point, not with a key press).
    const behind = await s.h.evaluate("(() => { const r = document.getElementById('step').getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { reachesStep: hit === document.getElementById('step') || document.getElementById('step').contains(hit), hit: hit?.id || hit?.tagName }; })()");
    if (behind.reachesStep) throw new Error(`the page behind the dialog is reachable: ${JSON.stringify(behind)}`);
    // No red banner anywhere, and no second plain message: the dialog is the only explanation.
    if (dlg.redBanners !== 0 || dlg.plainErrors !== 0) throw new Error(`duplicate banners: alerts ${dlg.redBanners}, plain errors ${dlg.plainErrors}`);
    // Spanish, with the same values; back to English identical.
    await s.h.click('#lang-es');
    await s.h.waitFor('Spanish dialog', "document.getElementById('edit-dialog-title')?.textContent === 'Tu edición cambió la pregunta del agente'", 10_000);
    const es = JSON.parse(await s.h.evaluate("JSON.stringify({ edit: document.getElementById('edit-dialog-edit').textContent, read: document.getElementById('edit-dialog-read').textContent, stopped: document.getElementById('edit-dialog-stopped').textContent, note: document.getElementById('edit-dialog-live-note').textContent, ask: document.getElementById('edit-dialog-live').textContent, close: document.getElementById('edit-dialog-close').textContent })"));
    if (es.edit !== 'Renombraste «father» → «zebrafish» en la memoria del agente, en el paso 6.') throw new Error(`Spanish edit line: ${es.edit}`);
    if (es.read !== `En el paso 7, el agente leyó su propia tabla, eligió sus ${shownWords} palabras y escribió la pregunta para la IA incluyendo «zebrafish»:`) throw new Error(`Spanish read line: ${es.read}`);
    if (!es.stopped.startsWith('Estás en modo Grabado y no hay respuesta grabada para esta pregunta') || es.ask !== 'Preguntarle a la IA en vivo' || es.close !== 'Cerrar' || !es.note.startsWith('No disponible: ')) throw new Error(`Spanish dialog: ${JSON.stringify(es)}`);
    await s.h.click('#lang-en');
    await s.h.waitFor('English again', "document.getElementById('edit-dialog-title')?.textContent === \"Your edit changed the agent's question\"", 10_000);
    // Close: the dialog goes, the branch stays stopped (as before), there is still no red banner, and the reason can be reopened.
    await s.h.evaluate("document.getElementById('edit-dialog-close').click()");
    await s.h.waitFor('dialog closed', "!document.getElementById('edit-dialog')", 10_000);
    const after = JSON.parse(await s.h.evaluate("JSON.stringify({ status: document.getElementById('status').textContent, alerts: document.querySelectorAll('[role=\"alert\"]').length, note: document.getElementById('edit-stop-note')?.textContent ?? null })"));
    if (!/blocked|stopped|step 7/.test(after.status) || after.alerts !== 0 || !/This branch is stopped by your edit\. Why\?/.test(after.note ?? '')) throw new Error(`after Close: ${JSON.stringify(after)}`);
    // It does not open again by itself for the same stop (a re-render must not bring it back)...
    await sleep(700);
    if (await s.h.evaluate("!!document.getElementById('edit-dialog')")) throw new Error('the dialog came back for the same stop');
    // ...and "Why?" opens the same one again (still one dialog).
    await s.h.evaluate("document.getElementById('edit-stop-why').click()");
    await s.h.waitFor('dialog again', "document.querySelectorAll('dialog#edit-dialog').length === 1 && document.getElementById('edit-dialog').open", 10_000);
    await s.h.evaluate("document.getElementById('edit-dialog-close').click()");
    await s.h.waitFor('closed again', "!document.getElementById('edit-dialog')", 10_000);
    await s.close();
    return `renamed father to zebrafish at step 6: the table and the editor show it; after one Step the question marks "${marked}"; the next Step stops with ONE dialog (values from the run, no red banner, Live explained by the real reason), in both languages; Close leaves the branch stopped`;
  });
  // ---- Spec 3, N7-B: the dialog's "Ask the AI live" button, against a test proxy in the Worker ----
  await step('the edit dialog\'s "Ask the AI live" turns Live on and continues from the stopped question (test proxy)', async () => {
    // TEST DATA ONLY: a fake /api/llm inside the Worker that says it is live and answers every question with a fixed sentence.
    // It stands in for a provider; nothing it says is a result of the app.
    const fakeProxy = `(() => {
      const realFetch = self.fetch.bind(self);
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      self.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, self.location.href);
        if (url.pathname === '/api/llm') {
          if (((init && init.method) || 'GET') === 'GET') return json({ live: true });
          return json({ text: 'test answer', model: 'test-model', provider: null, finishReason: 'stop', usage: null, cost: null, reasoningTokens: null });
        }
        return realFetch(input, init);
      };
    })();`;
    const s = await openFresh('ask-live', fakeProxy);
    await stepTo(s.h, 6);
    await s.h.evaluate("document.querySelector('#inspector-panel > details').open = true");
    await s.h.waitFor('live editor', "!!document.getElementById('live-editor')");
    await s.h.evaluate(`(() => { const sel = document.getElementById('live-term'); const o = [...sel.options].find(x => x.textContent === 'father'); sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); const el = document.getElementById('live-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zebrafish'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.h.click('#live-apply');
    await s.h.waitFor('edited', "document.getElementById('live-edits')?.textContent.includes('zebrafish')");
    await s.h.click('#step');
    await s.h.waitFor('step 7', "document.getElementById('status')?.textContent.includes('ready, step 7')");
    await s.h.click('#step');
    await s.h.waitFor('the dialog', "!!document.getElementById('edit-dialog')?.open", 30_000);
    // Live is available here: the button is enabled and the note says what it costs.
    const before = JSON.parse(await s.h.evaluate("JSON.stringify({ disabled: document.getElementById('edit-dialog-live').disabled, note: document.getElementById('edit-dialog-live-note').textContent, live: document.getElementById('live-toggle').checked })"));
    if (before.disabled || before.note !== 'Sends this question to the model provider and spends credit.' || before.live) throw new Error(`before asking: ${JSON.stringify(before)}`);
    await s.h.evaluate("document.getElementById('edit-dialog-live').click()");
    await s.h.waitFor('Live on and the run continued', "document.getElementById('live-toggle').checked === true && /ready, step 8/.test(document.getElementById('status').textContent) && !document.getElementById('edit-dialog')", 30_000);
    const after = JSON.parse(await s.h.evaluate("JSON.stringify({ status: document.getElementById('status').textContent, alerts: document.querySelectorAll('[role=\"alert\"]').length, transcript: [...document.querySelectorAll('#transcript li')].some(li => /answer \\d+ live/.test(li.textContent)) })"));
    if (after.alerts !== 0 || !after.transcript) throw new Error(`after asking: ${JSON.stringify(after)}`);
    await s.close();
    return `with a test proxy the button turned Live on and the branch went from the stopped step 7 to step 8 with a live answer; no dialog, no red banner left`;
  });
  // ---- Spec 3, N8: search one word through every snapshot (read-only) ----
  await step('search the memory over time: "felix" step by step, and "father" after renaming it (the search follows the row)', async () => {
    const s = await openFresh('term-search');
    await stepTo(s.h, 9);
    await s.h.evaluate("document.querySelector('#inspector-panel > details').open = true");
    await s.h.waitFor('the search field', "!!document.getElementById('term-search')");
    const hashBefore = await s.h.evaluate("document.querySelector('#status').textContent");
    const search = async word => {
      await s.h.evaluate(`(() => { const el = document.getElementById('term-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(word)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await s.h.click('#term-search-go');
      // The previous result stays on screen until the new one arrives, so wait for the one that belongs to this word.
      await s.h.waitFor(`result for ${word}`, `document.getElementById('term-search-result')?.dataset.word === ${JSON.stringify(word)} || document.getElementById('term-search-absent')?.dataset.word === ${JSON.stringify(word)}`, 15_000);
    };
    // felix: one row per snapshot, a place in the top 10, entry and exit marked, the chunk of its row.
    await search('felix');
    const felix = JSON.parse(await s.h.evaluate("JSON.stringify({ rows: [...document.querySelectorAll('#term-search-result tbody tr')].map(tr => ({ step: Number(tr.dataset.step), found: tr.dataset.found === 'true', rank: tr.dataset.rank === '' ? null : Number(tr.dataset.rank), text: tr.children[1].textContent })), entered: !!document.querySelector('#term-search-result [data-mark=\"entered\"]'), row: document.getElementById('term-search-row').textContent, slot: Number(document.getElementById('term-search-result').dataset.slot), chunk: Number(document.getElementById('term-search-result').dataset.chunk) })"));
    if (felix.rows.map(r => r.step).join() !== '1,2,3,4,5,6,7,8,9') throw new Error(`felix rows: ${JSON.stringify(felix.rows)}`);
    if (!felix.rows.some(r => r.found) || felix.rows.some(r => r.found && r.text !== 'felix')) throw new Error(`felix: ${JSON.stringify(felix.rows)}`);
    const placed = felix.rows.filter(r => r.rank !== null);
    if (felix.entered !== (placed.length > 0)) throw new Error(`the entry mark does not match the places: ${JSON.stringify(felix)}`);
    if (!new RegExp(`slot ${felix.slot}, byte [\\d,]+, in chunk ${felix.chunk}\\.`).test(felix.row) || felix.chunk !== Math.floor((1538220 + felix.slot * 48) / 4096)) throw new Error(`felix row text: ${felix.row} (slot ${felix.slot}, chunk ${felix.chunk})`);
    // The result agrees with the Inspector's own top 10 at the last step.
    const topNow = await s.h.evaluate("[...document.querySelectorAll('#inspector table')[0].querySelectorAll('tbody tr')].map(tr => tr.children[1].textContent)");
    if ((felix.rows.at(-1).rank !== null) !== topNow.includes('felix')) throw new Error(`felix in the table at step 9: ${topNow.join(',')} against rank ${felix.rows.at(-1).rank}`);
    // Read-only: nothing moved.
    if ((await s.h.evaluate("document.querySelector('#status').textContent")) !== hashBefore) throw new Error('the status changed after searching');
    // P2.f (closing review): the narrator says what the search found, with the steps and the chunk read from the result table on the page.
    const enteredAt = felix.rows.find(r => r.rank !== null)?.step ?? null;
    const leftAt = enteredAt === null ? null : felix.rows.find(r => r.step > enteredAt && r.rank === null)?.step ?? null;
    const saidSearch = enteredAt === null ? `«felix» was never in the top 10 in the ${felix.rows.length} saved copies; its row lives in chunk ${felix.chunk}.`
      : leftAt === null ? `«felix» entered the top 10 at step ${enteredAt} and is still in it at step ${felix.rows.at(-1).step}; its row lives in chunk ${felix.chunk}.`
        : `«felix» entered the top 10 at step ${enteredAt} and left it at step ${leftAt}; its row lives in chunk ${felix.chunk}.`;
    await s.h.waitFor('the narrator on the search', `document.getElementById('narrator-text')?.textContent === ${JSON.stringify(saidSearch)}`, 10_000);
    if ((await narrated(s.h)).panel !== 'inspector-panel') throw new Error('the narrator on the search points elsewhere');
    await s.h.click('#lang-es');
    await s.h.waitFor('Spanish search narration', "document.getElementById('narrator-text')?.textContent.startsWith('«felix» ent') && document.getElementById('narrator-text').textContent.includes('su fila vive en el chunk')", 10_000);
    await s.h.click('#lang-en');
    await s.h.waitFor('English search narration', `document.getElementById('narrator-text')?.textContent === ${JSON.stringify(saidSearch)}`, 10_000);
    // father: rename it, take one step, search again. The search follows the row and says so.
    await s.h.evaluate(`(() => { const sel = document.getElementById('live-term'); const o = [...sel.options].find(x => x.textContent === 'father'); sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await s.h.evaluate(`(() => { const el = document.getElementById('live-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zebrafish'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.h.click('#live-apply');
    await s.h.waitFor('renamed in the table', "[...document.querySelectorAll('#inspector table tbody tr')].some(tr => tr.textContent.includes('zebrafish'))", 15_000);
    await search('father');
    const father = JSON.parse(await s.h.evaluate("JSON.stringify({ rows: [...document.querySelectorAll('#term-search-result tbody tr')].map(tr => ({ step: Number(tr.dataset.step), text: tr.children[1].textContent })), renamed: document.getElementById('term-search-renamed')?.textContent ?? null })"));
    const last = father.rows.at(-1);
    if (father.rows.length !== 9 || last.step !== 9 || last.text !== 'zebrafish') throw new Error(`father after the rename: ${JSON.stringify(father.rows)}`);
    if (!father.rows.slice(0, 5).every(r => r.text === 'father')) throw new Error(`father before the rename: ${JSON.stringify(father.rows)}`);
    if (!father.renamed || !/renamed \(father → zebrafish, step 9\)/.test(father.renamed) || !/Followed by its row, not by its text/.test(father.renamed)) throw new Error(`rename note: ${father.renamed}`);
    // The Spanish page says the same, and English comes back identical.
    await s.h.click('#lang-es');
    await s.h.waitFor('Spanish', "document.getElementById('term-search-renamed')?.textContent.includes('Se siguió por su fila, no por su texto')", 10_000);
    await s.h.click('#lang-en');
    await s.h.waitFor('English', "document.documentElement.lang === 'en'", 10_000);
    // The review step of the demo may promise the search only because it exists.
    await s.close();
    return `felix: 9 snapshots, ${placed.length} in the top 10, row ${felix.slot} in chunk ${felix.chunk}; father followed by its row to "${last.text}" (renamed at step 9); nothing written`;
  });
  // ---- Spec 3, U2: an error in plain words, once, with the button that resolves it ----
  await step('after opening an image of step 6, a crash at step 3 is an error in plain words: shown once, a button to start over, and no "InvalidAction:" on the page', async () => {
    const source = await openFresh('u2-source');
    await stepTo(source.h, 6);
    await source.h.evaluate("document.querySelector('#image-section > details').open = true");
    await source.h.click('button[data-step="6"]');
    await source.h.waitFor('export enabled', "!document.getElementById('export').disabled && document.getElementById('export').textContent.endsWith('step 6')", 15_000);
    await source.h.click('#export');
    await source.h.waitFor('image saved', "document.getElementById('image-saved')?.textContent === 'Saved: main · step 6'");
    const b64 = await source.h.evaluate("(async () => { const r = await fetch(document.getElementById('download').href); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); })()");
    await source.close();
    const path = join(downloads, 'u2-step6.chrono');
    writeFileSync(path, Buffer.from(b64, 'base64'));
    const s = await openFresh('u2-fresh');
    await s.h.setFile('#image-file', path);
    await s.h.waitFor('the image is open', "document.getElementById('status')?.textContent.includes('ready, step 6')", 60_000);
    // The crash selector offers step 3 although this run begins at step 6: the way to meet the real error from the page.
    await s.h.setSelect('#crash-step', 3);
    await s.h.click('#crash');
    await s.h.waitFor('the error', "!!document.getElementById('error')", 15_000);
    const seen = JSON.parse(await s.h.evaluate(`JSON.stringify({
      visible: document.body.innerText,
      alerts: document.querySelectorAll('[role="alert"]').length,
      errors: document.querySelectorAll('#error').length,
      text: document.querySelector('#error .error-text')?.textContent ?? null,
      action: document.getElementById('error-action')?.textContent ?? null,
      detailOpen: document.querySelector('#error details')?.open,
      detail: document.querySelector('#error details')?.textContent ?? null,
    })`));
    if (/InvalidAction:|InvalidAction\b/.test(seen.visible)) throw new Error('the technical name is visible on the page');
    if (seen.text !== 'There is no saved copy of step 3 to go back to. If this run came from an image, it begins at a later step; otherwise run the agent that far first.') throw new Error(`plain text: ${seen.text}`);
    if (seen.action !== 'Start from zero' || seen.detailOpen !== false || seen.detail !== 'Technical detailInvalidAction: No snapshot for step 3') throw new Error(`action / detail: ${JSON.stringify({ action: seen.action, open: seen.detailOpen, detail: seen.detail })}`);
    if (seen.alerts !== 1 || seen.errors !== 1) throw new Error(`the error is shown ${seen.alerts} times (alerts) / ${seen.errors} (#error)`);
    // Spanish: the same, in Spanish, with the same button meaning.
    await s.h.click('#lang-es');
    await s.h.waitFor('Spanish error', "document.querySelector('#error .error-text')?.textContent.startsWith('No hay una copia guardada del paso 3')", 10_000);
    if ((await s.h.text('#error-action')) !== 'Empezar desde cero') throw new Error('the Spanish button');
    await s.h.click('#lang-en');
    // The button resolves it: a new run, no error left.
    await s.h.click('#error-action');
    await s.h.waitFor('a new run', "document.getElementById('status')?.textContent.includes('ready, step 0') && !document.getElementById('error')", 30_000);
    await s.close();
    return `opened an image of step 6, asked to crash at step 3: "${seen.text.slice(0, 60)}…", button "${seen.action}", technical name folded, one alert; the button started a new run`;
  });
  // ---- Spec 3, U3: a run that comes from an image gets a short demo in which no step offers an action that would fail ----
  await step('opening an image of step 6 turns the demo into a short path, and the four steps run with no error', async () => {
    const image = join(downloads, 'u2-step6.chrono'); // written by the U2 scenario above
    if (!existsSync(image)) throw new Error('the step 6 image from the U2 scenario is missing');
    const s = await openFresh('u3');
    // Before opening an image the demo is the long one.
    const longTitles = await s.h.evaluate("[...document.querySelectorAll('#guided-demo [data-demo-step]')].map(li => li.dataset.demoStep)");
    if (longTitles.join() !== 'run,crash,race,proceed,review,fork,save') throw new Error(`the normal demo: ${longTitles.join()}`);
    await s.h.setFile('#image-file', image);
    await s.h.waitFor('the image is open', "document.getElementById('status')?.textContent.includes('ready, step 6') && !!document.getElementById('demo-from-image')", 60_000);
    const shape = JSON.parse(await s.h.evaluate(`JSON.stringify({
      ids: [...document.querySelectorAll('#guided-demo [data-demo-step]')].map(li => li.dataset.demoStep),
      titles: [...document.querySelectorAll('#guided-demo [data-demo-step]')].map(li => li.querySelector('div').textContent.replace(/^[✓\\d]+/, '').trim()),
      note: document.querySelector('#demo-from-image span').textContent,
      noRace: document.getElementById('demo-no-race').textContent,
      zero: document.getElementById('demo-from-zero').textContent,
      bar: [...document.querySelectorAll('#demo-bar [data-bar-step]')].map(li => li.dataset.barStep),
    })`));
    if (shape.ids.join() !== 'continue,review,fork,save') throw new Error(`short demo steps: ${shape.ids.join()}`);
    if (shape.titles.join('|') !== 'Continue from the image|Review its memory|Try another strategy|Save it again') throw new Error(`titles: ${shape.titles.join('|')}`);
    if (shape.note !== 'This run comes from an image of step 6.' || shape.zero !== 'Start the demo from zero') throw new Error(`note: ${shape.note} / ${shape.zero}`);
    if (!/^The race is not offered here: this run begins at step 6 and an image does not carry the steps before it/.test(shape.noRace)) throw new Error(`race sentence: ${shape.noRace}`);
    if (shape.bar.join() !== 'continue,review,fork,save') throw new Error(`the sticky bar: ${shape.bar.join()}`);
    // The four steps, in order, no error at any point, each one scrolled to and framed.
    const target = { continue: 'run-panel', review: 'inspector-panel', fork: 'fork-effect', save: 'image-section' };
    for (const id of ['continue', 'review', 'fork', 'save']) {
      await s.h.waitFor(`demo ${id} button`, `!!document.getElementById('demo-${id}') && !document.getElementById('demo-${id}').disabled`, 60_000);
      if (id === 'fork') {
        // The fork starts at the image's step or later, and its first action is "Fork", then "Run both".
        const from = await s.h.evaluate("document.getElementById('fork-step').value");
        if (Number(from) < 6) throw new Error(`the fork starts at step ${from}, before the image`);
        await s.h.click('#demo-fork');
        await s.h.waitFor('forked', "document.getElementById('demo-fork')?.textContent === 'Run both' && !document.getElementById('demo-fork').disabled", 60_000);
      }
      await s.h.click(`#demo-${id}`);
      await s.h.waitFor(`demo ${id} done`, `document.querySelector('[data-demo-step="${id}"]')?.textContent.includes('✓')`, 180_000);
      await s.h.waitFor(`demo ${id} frames #${target[id]}`, `document.getElementById('${target[id]}')?.classList.contains('ci-emphasis')`, 10_000);
      const trouble = await s.h.evaluate("({ alerts: document.querySelectorAll('[role=\"alert\"]').length, name: /InvalidAction|Error:/.test(document.body.innerText) })");
      if (trouble.alerts !== 0 || trouble.name) throw new Error(`after ${id}: ${JSON.stringify(trouble)}`);
    }
    const effect = await effectOf(s.h);
    if (effect.control !== 'true') throw new Error(`the control check of the short demo: ${effect.control}`);
    // "Start the demo from zero" gives the long demo back.
    await s.h.click('#demo-from-zero');
    await s.h.waitFor('the long demo is back', "!document.getElementById('demo-from-image') && document.querySelectorAll('#guided-demo [data-demo-step]').length === 7 && document.getElementById('status').textContent.includes('ready, step 0')", 30_000);
    await s.close();
    return `image of step 6: the demo became 4 steps (continue, review, fork from step ${6}+, save), each ran with no alert and no technical name; the control line is true; "Start the demo from zero" brought the 7-step demo back`;
  });
  // ---- Spec 3, U4: the simple view (the default on a first visit) and the button that shows the whole page ----
  const PANELS = ['run-panel', 'recover-panel', 'fork-panel', 'inspector-panel', 'memory-panel', 'image-section', 'transcript-panel'];
  /** The panels the simple view must show for each demo step. Written here on purpose, not read from the page: it is the oracle. */
  const OWN_PANELS = { run: ['run-panel'], crash: ['recover-panel'], race: ['recover-panel'], proceed: ['run-panel'], review: ['inspector-panel', 'memory-panel'], fork: ['fork-panel', 'inspector-panel'], save: ['image-section'], continue: ['run-panel'] };
  /** The place each step's button scrolls to, and the panel that holds it (the race results are in the recovery panel, the fork effect in the fork panel). */
  const LOOK_AT = { run: ['run-panel', 'run-panel'], crash: ['recover-panel', 'recover-panel'], race: ['race-results', 'recover-panel'], proceed: ['run-panel', 'run-panel'], review: ['inspector-panel', 'inspector-panel'], fork: ['fork-effect', 'fork-panel'], save: ['image-section', 'image-section'], continue: ['run-panel', 'run-panel'] };
  const shownPanels = h => h.evaluate(`${JSON.stringify(PANELS)}.filter(id => { const el = document.getElementById(id); return !!el && !el.closest('[hidden]'); })`);
  /** Walk a demo in the simple view: at each step the big card is the step, and the panels shown are its own plus the one the last button took the user to. */
  /** The whole milliseconds the narrator says (from 10 ms; one decimal below), from a figure the page shows with two decimals. */
  const sentenceMs = ms => (ms >= 10 ? String(Math.round(ms)) : ms.toFixed(1));
  /** Assertions on what the narrator says after a step's button, with every figure compared with the one the page shows elsewhere (closing review, P2.d). */
  const dataCells = h => h.evaluate("[...document.querySelectorAll('#run-panel [data-step]')].filter(b => / ms/.test(b.textContent)).length"); // a cell with a measured time holds a saved copy
  const cellText = (h, n) => h.evaluate(`document.querySelector('#run-panel [data-step="${n}"]')?.textContent ?? ''`);
  const NARRATOR_AFTER = {
    // Step 1: the step the button ran to, its compute and capture times and the pieces that changed, against the Timeline's own cell, and the copies held.
    run: async s => {
      const t = (await narrated(s.h)).text;
      const m = /^The agent took step (\d+) in ([\d.]+) ms, and a copy of its memory was saved in ([\d.]+) ms: ([\d,]+) pieces changed\. You now have (\d+) saved copies of its memory, one per step\.$/.exec(t);
      if (!m) throw new Error(`narrator after step 1: ${t}`);
      const cell = await cellText(s.h, m[1]);
      const cellMs = Number(/([\d.]+) ms/.exec(cell)?.[1]);
      const cellPieces = /([\d,]+) ch/.exec(cell)?.[1];
      if (Math.abs(cellMs - Number(m[2])) > 0.6 || cellPieces !== m[4]) throw new Error(`the narrator says ${m[2]} ms and ${m[4]} pieces for step ${m[1]}; the Timeline cell says "${cell}"`);
      if (Number(m[5]) !== (await dataCells(s.h)) || m[1] !== m[5]) throw new Error(`the narrator says ${m[5]} copies; the Timeline holds ${await dataCells(s.h)}`);
    },
    // Step 2: the crash step and the copies that survived, against the notifier's own words.
    crash: async s => {
      const t = (await narrated(s.h)).text;
      const m = /^The agent fell at step (\d+)\. Its live memory was lost; its (\d+) copies were not\. Now compare three ways to get back\.$/.exec(t);
      if (!m) throw new Error(`narrator after the crash: ${t}`);
      const notice = await s.h.evaluate("document.getElementById('notifier')?.textContent ?? ''");
      const stored = /(\d+) snapshots/.exec(notice)?.[1];
      if (!notice.includes(`discarded at step ${m[1]}`) || stored !== m[2]) throw new Error(`the narrator says step ${m[1]} and ${m[2]} copies; the notifier says: ${notice.slice(0, 200)}`);
    },
    // Step 3: the race headline is the table's conclusion, word for word, and it points to the results.
    race: async s => {
      const n = await narrated(s.h);
      const conclusion = await s.h.evaluate("document.getElementById('race-conclusion')?.textContent ?? ''");
      if (!conclusion || n.text !== conclusion || n.panel !== 'race-results') throw new Error(`narrator after the race: "${n.text}" / table: "${conclusion}"`);
    },
    // Step 4: the restore time from the Transcript, the steps that were not repeated against the Timeline, and the background fingerprint check.
    proceed: async s => {
      const shown = await s.h.evaluate("(() => { const li = [...document.querySelectorAll('#transcript li')].find(x => /restored snapshot 9 into a fresh instance in/.test(x.textContent)); return li ? li.textContent.match(/in ([\\d.]+) ms/)?.[1] ?? null : null; })()");
      if (!shown) throw new Error('the Transcript has no restore line to read the time from');
      const more = (await dataCells(s.h)) - 9; // steps 10 to the end, from the Timeline
      const expected = `You pasted the copy of step 9 in ${sentenceMs(Number(shown))} ms and the agent went on to the end (${more} more steps) without repeating any.`;
      await s.h.waitFor('the narrator answers step 4', `document.getElementById('narrator-text')?.textContent.startsWith(${JSON.stringify(expected)})`, 15_000);
      await s.h.waitFor('the narrator says the end is identical', "/ It ended identical to a run without a crash: same fingerprint \\([0-9a-f]{12}…\\)\\.$/.test(document.getElementById('narrator-text')?.textContent ?? '')", 60_000);
      if ((await narrated(s.h)).panel !== 'run-panel') throw new Error('the narrator points elsewhere');
    },
    // Step 5 reads the memory and changes nothing, so the narrator keeps the last thing that happened.
    review: async s => {
      if (!(await narrated(s.h)).text.startsWith('You pasted the copy of step 9')) throw new Error(`narrator after reviewing: ${(await narrated(s.h)).text}`);
    },
    // Step 6, after "Run both": the branch that stopped last finished at the Timeline's last step.
    fork: async s => {
      const t = (await narrated(s.h)).text;
      const m = /^The agent finished: its final answer arrived at step (\d+)\. You now have (\d+) saved copies of its memory, one per step\.$/.exec(t);
      if (!m) throw new Error(`narrator after running both branches: ${t}`);
      if (Number(m[2]) !== (await dataCells(s.h)) || m[1] !== m[2]) throw new Error(`the narrator says step ${m[1]} and ${m[2]} copies; the Timeline holds ${await dataCells(s.h)}`);
    },
    // Step 7: the step saved and the size, against the Image panel's own words.
    save: async s => {
      const t = (await narrated(s.h)).text;
      const m = /^You saved a copy of step (\d+): ([\d.]+ (?:B|KiB|MiB)), written in ([\d.]+) ms\. It is a \.chrono file, a verifiable copy \(not signed\)\. Open it in another window to hand it over\.$/.exec(t);
      if (!m) throw new Error(`narrator after saving: ${t}`);
      const panel = await s.h.evaluate("document.getElementById('image-panel')?.textContent ?? ''");
      const saved = await s.h.evaluate("document.getElementById('image-saved')?.textContent ?? ''");
      if (saved !== `Saved: main · step ${m[1]}` || !panel.includes(m[2])) throw new Error(`the narrator says step ${m[1]} and ${m[2]}; the Image panel says "${saved}" and ${panel.slice(0, 300)}`);
    },
  };
  /** Between the two clicks of step 6: "Fork" is done, "Run both" is not. */
  const NARRATOR_BETWEEN = {
    fork: async s => {
      const t = (await narrated(s.h)).text;
      const [a, b] = await Promise.all(['fork-a', 'fork-b'].map(id => s.h.evaluate(`/strategy (\\d)/.exec(document.querySelector('#fork [data-branch="${id}"]')?.textContent ?? '')?.[1] ?? null`)));
      const from = await s.h.evaluate("document.getElementById('fork-step')?.value");
      if (t !== `You forked at step ${from}: A keeps strategy ${a} (the control) and B tries strategy ${b}. Run both to see what changes.`) throw new Error(`narrator after forking: ${t} (page: step ${from}, A ${a}, B ${b})`);
    },
  };
  /** The collapsible panels that must already be open when the demo arrives at a step in the simple view (closing review, P2.b). */
  const OPEN_ON_ARRIVAL = { review: ['inspector-panel', 'memory-panel'], fork: ['inspector-panel'], save: ['image-section'] };
  const walkSimple = async (s, ids, total = ids.length) => {
    let previous = null;
    for (const [i, id] of ids.entries()) {
      await s.h.waitFor(`the big card is step ${id}`, `document.getElementById('demo-current')?.dataset.currentStep === '${id}'`, 60_000);
      const count = await s.h.text('#demo-current-count');
      if (count !== `Step ${i + 1} of ${total}`) throw new Error(`step counter at ${id}: ${count}`);
      await s.h.waitFor(`demo ${id} button`, `!!document.getElementById('demo-${id}') && !document.getElementById('demo-${id}').disabled`, 60_000);
      const expected = [...new Set([...OWN_PANELS[id], ...(previous ? [LOOK_AT[previous][1]] : [])])].sort();
      const shown = (await shownPanels(s.h)).sort();
      if (shown.join() !== expected.join()) throw new Error(`at ${id} the page shows ${shown.join()}; expected ${expected.join()}`);
      if (await s.h.evaluate("!!document.getElementById('guided-demo')")) throw new Error('the simple view still draws the grid of seven steps');
      if (await s.h.evaluate("!!document.getElementById('demo-complete')")) throw new Error(`the "demo complete" block is there at step ${id}, before the demo is done`);
      if (id === 'run' || id === 'review' || id === 'save') await screenshot(s.pg, `ui-${CHECK_THEME}-simple-${id}`);
      await contrastOf(s.h, 'html', `the simple view at step ${id}`);
      for (const panel of OPEN_ON_ARRIVAL[id] ?? []) {
        if (!(await s.h.evaluate(`document.querySelector('#${panel} > details')?.open === true`))) throw new Error(`on arriving at ${id}, #${panel} is closed`);
      }
      if (id === 'fork') {
        await s.h.click('#demo-fork');
        await s.h.waitFor('forked, ready', "document.getElementById('demo-fork')?.textContent === 'Run both' && !document.getElementById('demo-fork').disabled", 60_000);
        if (ids.length === 7) await NARRATOR_BETWEEN.fork(s);
      }
      await s.h.click(`#demo-${id}`);
      await s.h.waitFor(`demo ${id} done`, `document.querySelector('[data-bar-step="${id}"]')?.textContent.includes('✓')`, 180_000);
      const [target, holder] = LOOK_AT[id];
      await s.h.waitFor(`demo ${id} frames #${target}, which is shown`, `(() => { const el = document.getElementById('${target}'); return !!el && !el.closest('[hidden]') && el.classList.contains('ci-emphasis'); })()`, 15_000);
      await s.h.waitFor(`demo ${id} scrolled to #${target}`, `(() => { const r = document.getElementById('${target}').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; })()`, 8_000);
      if (!(await shownPanels(s.h)).includes(holder)) throw new Error(`after ${id}, #${holder} is not shown`);
      if (total === 7 || ids.length === 7) await NARRATOR_AFTER[id]?.(s);
      previous = id;
    }
  };
  await step('simple view: a first visit starts simple, the button shows the whole page and the choice is remembered, in both languages', async () => {
    const s = await openFresh('view-toggle', undefined, undefined, firstVisitUrl);
    try {
      const view = () => s.h.evaluate("document.querySelector('[data-view]').dataset.view");
      if ((await view()) !== 'simple') throw new Error(`a first visit starts in the ${await view()} view`);
      for (const id of ['how-it-works', 'demo-bar', 'demo-current', 'view-toggle']) if (!(await s.h.evaluate(`!!document.getElementById('${id}') && !document.getElementById('${id}').closest('[hidden]')`))) throw new Error(`#${id} is not shown in the simple view`);
      if ((await s.h.evaluate("!!document.querySelector('header')")) !== true) throw new Error('no header');
      const first = await shownPanels(s.h);
      if (first.join() !== 'run-panel') throw new Error(`the simple view starts with ${first.join()}`);
      if ((await s.h.text('#view-toggle')) !== 'View the whole page') throw new Error(`toggle text: ${await s.h.text('#view-toggle')}`);
      // The panels that are not shown stay in the page with their ids (hidden, not removed).
      if ((await s.h.evaluate(`${JSON.stringify(PANELS)}.every(id => !!document.getElementById(id))`)) !== true) throw new Error('a hidden panel left the page');
      await s.h.click('#view-toggle');
      await s.h.waitFor('the whole page', "document.querySelector('[data-view]').dataset.view === 'full' && document.querySelectorAll('#guided-demo [data-demo-step]').length === 7");
      if ((await shownPanels(s.h)).length !== PANELS.length) throw new Error('the whole page does not show every panel');
      if ((await s.h.text('#view-toggle')) !== 'Simple view') throw new Error(`toggle text in the full view: ${await s.h.text('#view-toggle')}`);
      if ((await s.h.evaluate("localStorage.getItem('chronoimage-view')")) !== 'full') throw new Error('the choice was not kept');
      await reloadFresh(s);
      if ((await view()) !== 'full') throw new Error('a reload forgot the choice (full)');
      await s.h.click('#lang-es');
      await s.h.waitFor('Spanish toggle', "document.getElementById('view-toggle')?.textContent === 'Vista simple'");
      await s.h.click('#view-toggle');
      await s.h.waitFor('Spanish simple view', "document.querySelector('[data-view]').dataset.view === 'simple' && document.getElementById('view-toggle')?.textContent === 'Ver toda la página'");
      const card = await s.h.text('#demo-current');
      if (!/^1Paso 1 de 7/.test(card) || !card.includes('El agente trabaja') || !card.includes('Los otros pasos son las píldoras de arriba.')) throw new Error(`Spanish big card: ${card}`);
      await s.h.click('#lang-en');
      await s.h.waitFor('English again', "document.getElementById('view-toggle')?.textContent === 'View the whole page'");
      await reloadFresh(s);
      if ((await view()) !== 'simple') throw new Error('a reload forgot the choice (simple)');
      // The address parameter overrides the stored choice.
      await s.pg.send('Page.navigate', { url: appUrl });
      await s.h.waitFor('full by address', "document.querySelector('[data-view]')?.dataset.view === 'full' && document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
      return 'a first visit: simple, only the Run panel; the button shows 7 panels and 7 steps, survives a reload, flips back; Spanish button and card; ?view=full overrides the stored simple';
    } finally {
      await s.close();
    }
  });
  await step('simple view: the 7 steps one at a time, each with its panel shown and the rest hidden', async () => {
    const s = await openFresh('simple-walk', undefined, undefined, simpleUrl);
    try {
      const wanted = ['The agent works', 'Something goes wrong (it falls at step 9)', 'Recover it without repeating anything', 'Continue from the copy', 'Review its memory', 'Correct and test what would have happened', 'Hand the image to someone else'];
      const ids = ['run', 'crash', 'race', 'proceed', 'review', 'fork', 'save'];
      // Before anything is done: the big card has the first step's title, a sentence with its audit question, and the button; no other step's button.
      const title = await s.h.text('#demo-current-title');
      if (title !== wanted[0]) throw new Error(`first title: ${title}`);
      if (!(await s.h.text('#demo-current-detail')).includes('What was it holding at each step?')) throw new Error('the first step has no question');
      const pills = await s.h.evaluate("[...document.querySelectorAll('#demo-bar [data-bar-step]')].map(li => li.dataset.barStep)");
      if (pills.join() !== ids.join()) throw new Error(`pills: ${pills.join()}`);
      await walkSimple(s, ids);
      const last = await s.h.evaluate("({ id: document.getElementById('demo-current').dataset.currentStep, done: document.getElementById('demo-current').textContent.startsWith('✓'), note: document.getElementById('demo-save-manual')?.textContent.startsWith('Manual step') })");
      if (last.id !== 'save' || !last.done || !last.note) throw new Error(`after the last step: ${JSON.stringify(last)}`);
      // P2.f (closing review): when every step is done the large card says so and says what to try next, with the button for the whole page.
      const complete = await s.h.evaluate("({ title: document.getElementById('demo-complete-title')?.textContent ?? null, items: [...document.querySelectorAll('#demo-complete li')].map(li => li.textContent), button: document.getElementById('demo-view-whole')?.textContent ?? null })");
      if (complete.title !== 'Demo complete' || complete.items.length < 3 || complete.button !== 'View the whole page') throw new Error(`the demo complete block: ${JSON.stringify(complete)}`);
      await contrastOf(s.h, '#demo-current', 'the large card when the demo is complete');
      await contrastOf(s.h, '#narrator', 'the narrator after the last step');
      await s.h.click('#lang-es');
      await s.h.waitFor('Spanish complete block', "document.getElementById('demo-complete-title')?.textContent === 'Demo completa' && document.getElementById('demo-view-whole')?.textContent === 'Ver toda la página'");
      await s.h.click('#lang-en');
      await s.h.click('#demo-view-whole');
      await s.h.waitFor('the whole page', "document.querySelector('[data-view]').dataset.view === 'full' && document.querySelectorAll('#guided-demo [data-demo-step]').length === 7");
      const trouble = await s.h.evaluate("({ alerts: document.querySelectorAll('[role=\"alert\"]').length })");
      if (trouble.alerts !== 0) throw new Error(`alerts after the demo: ${trouble.alerts}`);
      return 'run → crash → race → proceed → review → fork → save: at every step the page showed exactly its panels (plus the one the last button took you to); the last card keeps the manual note';
    } finally {
      await s.close();
    }
  });
  await step('simple view, step 6: after Fork the Inspector is on branch B with its editor; renaming a top word and running both opens the edit dialog, Close removes it, and the step still counts as done', async () => {
    const s = await openFresh('simple-fork-edit', undefined, undefined, simpleUrl);
    try {
      await walkSimple(s, ['run', 'crash', 'race', 'proceed', 'review'], 7);
      await s.h.waitFor('the big card is the fork step', "document.getElementById('demo-current')?.dataset.currentStep === 'fork'");
      const card = await s.h.text('#demo-current');
      if (!card.includes('Correct and test what would have happened') || !card.includes('you can correct a word of B in the Inspector') || !card.includes('What would it have done differently?')) throw new Error(`step 6 card: ${card}`);
      // Arriving at the step opens the Inspector, so the editor is not behind a click.
      if (!(await s.h.evaluate("document.querySelector('#inspector-panel > details').open"))) throw new Error('the Inspector is closed on arrival at step 6');
      await s.h.click('#demo-fork');
      await s.h.waitFor('forked, ready', "document.getElementById('demo-fork')?.textContent === 'Run both' && !document.getElementById('demo-fork').disabled", 60_000);
      await s.h.waitFor('the editor of branch B', "!!document.getElementById('live-editor') && document.getElementById('live-editor').checkVisibility()", 15_000);
      const heading = await s.h.text('#inspector-panel summary');
      if (!heading.includes('Branch B')) throw new Error(`the Inspector is not on branch B: ${heading}`);
      const word = await s.h.evaluate("(() => { const sel = document.getElementById('live-term'); const o = sel.options[0]; sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); return o.textContent; })()");
      await s.h.evaluate(`(() => { const el = document.getElementById('live-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zebrafish'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await s.h.click('#live-apply');
      await s.h.waitFor('the edit is listed', "document.getElementById('live-edits')?.textContent.includes('zebrafish')", 15_000);
      await s.h.click('#demo-fork'); // Run both
      await s.h.waitFor('the edit dialog on branch B', "document.getElementById('edit-dialog')?.open === true", 120_000);
      await contrastOf(s.h, '#edit-dialog', 'the edit dialog');
      const dialog = await s.h.text('#edit-dialog-edit');
      if (!dialog.includes(`«${word}»`) || !dialog.includes('«zebrafish»')) throw new Error(`the dialog does not name the edit: ${dialog}`);
      if ((await s.h.text('#edit-dialog-branch')) !== 'Branch B') throw new Error('the dialog is not about branch B');
      await s.h.evaluate("document.getElementById('edit-dialog-close').click()");
      await s.h.waitFor('dialog closed', "!document.getElementById('edit-dialog')", 10_000);
      // The edit stopped branch B, and the step counts as done all the same.
      await s.h.waitFor('step 6 done', "document.querySelector('[data-bar-step=\"fork\"]')?.textContent.includes('✓')", 15_000);
      return `after Fork the Inspector showed branch B with its editor; «${word}» → «zebrafish» and Run both opened the dialog (Branch B); Close removed it; step 6 shows ✓`;
    } finally {
      await s.close();
    }
  });
  // ---- Closing review, P2.d: the short demo from an image of step 9, and after resuming the autosave ----
  await step('short demo from an image of step 9: the fork starts at 9 with strategy 1 and work factor 500 and runs with no network, and the four steps run with no error', async () => {
    const source = await openFresh('u3-step9-source');
    await stepTo(source.h, 9);
    await source.h.evaluate("document.querySelector('#image-section > details').open = true");
    await source.h.click('button[data-step="9"]');
    await source.h.waitFor('export enabled', "!document.getElementById('export').disabled && document.getElementById('export').textContent.endsWith('step 9')", 15_000);
    await source.h.click('#export');
    await source.h.waitFor('image saved', "document.getElementById('image-saved')?.textContent === 'Saved: main · step 9'");
    const b64 = await source.h.evaluate("(async () => { const r = await fetch(document.getElementById('download').href); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); })()");
    await source.close();
    const image = join(downloads, 'u3-step9.chrono');
    writeFileSync(image, Buffer.from(b64, 'base64'));
    const s = await openFresh('u3-step9', undefined, undefined, simpleUrl);
    try {
      await s.h.setFile('#image-file', image);
      await s.h.waitFor('the image is open', "document.getElementById('status')?.textContent.includes('ready, step 9') && !!document.getElementById('demo-from-image')", 60_000);
      const note = await s.h.text('#demo-from-image span');
      if (note !== 'This run comes from an image of step 9.') throw new Error(`note: ${note}`);
      await walkSimple(s, ['continue', 'review', 'fork', 'save']);
      // The fork of the short demo started where the image does (9), with the other strategy and the same work factor, answered by the recording.
      const fork = await s.h.evaluate("({ step: document.getElementById('fork-step')?.value, b: document.querySelector('#fork [data-branch=\"fork-b\"]')?.textContent ?? '', a: document.querySelector('#fork [data-branch=\"fork-a\"]')?.textContent ?? '' })");
      if (fork.step !== '9' || !/strategy 1, work_factor 500/.test(fork.b) || !/strategy 0, work_factor 500/.test(fork.a)) throw new Error(`fork: ${JSON.stringify(fork)}`);
      if (!/done · recorded/.test(fork.b) || !/done · recorded/.test(fork.a)) throw new Error(`the branches did not both finish on recorded answers: ${fork.a} / ${fork.b}`);
      const effect = await effectOf(s.h);
      if (effect.control !== 'true') throw new Error(`the control check: ${effect.control}`);
      const trouble = await s.h.evaluate("({ alerts: document.querySelectorAll('[role=\"alert\"]').length, name: /InvalidAction|Error:|LiveRequired/.test(document.body.innerText) })");
      if (trouble.alerts !== 0 || trouble.name) throw new Error(`after the demo: ${JSON.stringify(trouble)}`);
      return 'image of step 9: continue → review → fork (from step 9, A strategy 0, B strategy 1, work factor 500, both done on recorded answers, control true) → save, with no alert and no technical name';
    } finally {
      await s.close();
    }
  });
  await step('short demo after reloading and pressing Resume on the autosave: the same four steps, each with its panel, and no error', async () => {
    const s = await openFresh('u3-resume', undefined, undefined, simpleUrl);
    try {
      await stepTo(s.h, 9);
      await waitSaved(s.h, 9);
      await reloadFresh(s);
      await s.h.waitFor('the notice', "!!document.getElementById('autosave-notice')");
      await s.h.click('#autosave-resume');
      await s.h.waitFor('resumed at step 9', "document.getElementById('status')?.textContent.includes('ready, step 9') && !!document.getElementById('demo-from-image')", 60_000);
      const note = await s.h.text('#demo-from-image span');
      if (note !== 'This run comes from an image of step 9.') throw new Error(`note after Resume: ${note}`);
      const pills = await s.h.evaluate("[...document.querySelectorAll('#demo-bar [data-bar-step]')].map(li => li.dataset.barStep)");
      if (pills.join() !== 'continue,review,fork,save') throw new Error(`the steps after Resume: ${pills.join()}`);
      await walkSimple(s, ['continue', 'review', 'fork', 'save']);
      const effect = await effectOf(s.h);
      if (effect.control !== 'true') throw new Error(`the control check after Resume: ${effect.control}`);
      const trouble = await s.h.evaluate("({ alerts: document.querySelectorAll('[role=\"alert\"]').length, name: /InvalidAction|Error:|LiveRequired/.test(document.body.innerText) })");
      if (trouble.alerts !== 0 || trouble.name) throw new Error(`after the demo: ${JSON.stringify(trouble)}`);
      return 'step 9 autosaved, reloaded, Resume: the demo is the four steps and each ran with no alert; the control line is true';
    } finally {
      await s.close();
    }
  });
  await step('simple view: the autosave strip shows only when there is something to resume or after the first save, and then in one line', async () => {
    const s = await openFresh('simple-autosave', undefined, undefined, simpleUrl);
    try {
      const strip = () => s.h.evaluate("!!document.getElementById('autosave-strip')");
      if (await strip()) throw new Error('the strip shows before anything is saved');
      if (await s.h.evaluate("!!document.getElementById('autosave-notice')")) throw new Error('a notice with nothing to resume');
      await s.h.click('#step');
      await s.h.waitFor('first step', "document.getElementById('status')?.textContent.includes('ready, step 1')");
      await waitSaved(s.h, 1);
      if (!(await strip())) throw new Error('the strip does not show after the first save');
      const line = await s.h.evaluate("(() => { const el = document.getElementById('autosave-strip'); const centers = [...el.children].map(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2; }); return { text: el.textContent, scope: !!document.getElementById('autosave-scope'), clear: !!document.getElementById('autosave-clear'), rows: Math.max(...centers) - Math.min(...centers) }; })()");
      if (line.scope) throw new Error('the long scope paragraph is still in the simple view');
      if (!/saved step 1 at .* \(measured\)/.test(line.text) || !line.clear) throw new Error(`the strip: ${JSON.stringify(line)}`);
      if (line.rows > 8) throw new Error(`the strip is not one line: its parts are ${line.rows} px apart vertically`);
      await contrastOf(s.h, '#autosave-strip', 'the autosave strip');
      // Something to resume: after a reload the notice is there, with Resume, in the simple view too.
      await reloadFresh(s);
      await s.h.waitFor('the notice', "!!document.getElementById('autosave-notice')");
      if (!(await s.h.evaluate("!!document.getElementById('autosave-resume') && !document.getElementById('autosave-notice').closest('[hidden]')"))) throw new Error('no Resume in the simple view');
      if (await strip()) throw new Error('the strip shows while the notice is open');
      // The whole page keeps what it always had: the strip with its scope, even with nothing saved yet.
      const fresh = await openFresh('full-autosave');
      try {
        await fresh.h.waitFor('the strip', "!!document.getElementById('autosave-strip')");
        const full = await fresh.h.evaluate("({ status: document.getElementById('autosave-status').textContent, scope: !!document.getElementById('autosave-scope') })");
        if (full.status !== 'nothing saved yet' || !full.scope) throw new Error(`the whole page's strip: ${JSON.stringify(full)}`);
      } finally {
        await fresh.close();
      }
      return 'simple: no strip with nothing to say; after the first save one line with the measured times and Clear; the notice with Resume after a reload; the whole page keeps its strip with the scope';
    } finally {
      await s.close();
    }
  });
  await step('simple view: the short demo of an opened image, four steps, each with its panel', async () => {
    const image = join(downloads, 'u2-step6.chrono'); // written by the U2 scenario above
    if (!existsSync(image)) throw new Error('the step 6 image from the U2 scenario is missing');
    const s = await openFresh('simple-short', undefined, undefined, simpleUrl);
    try {
      await s.h.setFile('#image-file', image);
      await s.h.waitFor('the image is open', "document.getElementById('status')?.textContent.includes('ready, step 6') && !!document.getElementById('demo-from-image')", 60_000);
      const ids = ['continue', 'review', 'fork', 'save'];
      const pills = await s.h.evaluate("[...document.querySelectorAll('#demo-bar [data-bar-step]')].map(li => li.dataset.barStep)");
      if (pills.join() !== ids.join()) throw new Error(`pills of the short demo: ${pills.join()}`);
      await walkSimple(s, ids);
      return 'continue → review → fork → save from an image of step 6, each with its panel';
    } finally {
      await s.close();
    }
  });
  await step('simple view: "Look at it here" shows the panel it points to even when the step does not use it, Memory included', async () => {
    const s = await openFresh('simple-look');
    try {
      // The whole page (the scenario's address): run to step 6 and rename a word in the Inspector. The narrator then points to Memory.
      await stepTo(s.h, 6);
      await s.h.evaluate("document.querySelector('#inspector-panel > details').open = true");
      await s.h.waitFor('live editor', "!!document.getElementById('live-editor') && !!document.getElementById('next-question')");
    await s.h.evaluate(`(() => { const s = document.getElementById('live-term'); const o = [...s.options].find(x => x.textContent === 'father'); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await s.h.evaluate(`(() => { const el = document.getElementById('live-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'zebrafish'); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.h.click('#live-apply');
      await s.h.waitFor('the narrator on the edit', "/^You changed «father» to «zebrafish»\\./.test(document.getElementById('narrator-text')?.textContent ?? '')", 15_000);
      if ((await narrated(s.h)).panel !== 'memory-panel') throw new Error(`the narrator points to ${(await narrated(s.h)).panel}`);
      // Switch to the simple view: the demo is at its crash step, so Memory is not shown.
      await s.h.click('#view-toggle');
      await s.h.waitFor('simple view', "document.querySelector('[data-view]').dataset.view === 'simple'");
      const before = await shownPanels(s.h);
      if (before.includes('memory-panel') || before.join() !== 'recover-panel') throw new Error(`before looking: ${before.join()}`);
      const target = await lookAtIt(s.h);
      if (target !== 'memory-panel') throw new Error(`looked at ${target}`);
      const after = (await shownPanels(s.h)).sort();
      if (after.join() !== 'memory-panel,recover-panel') throw new Error(`after looking: ${after.join()}`);
      const painted = await s.h.evaluate("document.querySelectorAll('#heatmap [data-kind=\"edited\"]').length");
      if (!(painted >= 1)) throw new Error('Memory is shown but the edited cells are not');
      return `the narrator pointed to Memory while the demo was at its crash step: the button showed it with ${painted} red cell(s), scrolled and framed it`;
    } finally {
      await s.close();
    }
  });
  // ---- A module that comes inside an image (spec 2, Phase B, Requirements 21, 22 and 23.2) ----
  // The page under test bundles the frozen agent plus a custom section: the same code under another SHA-256, so an image of
  // the frozen agent is "foreign" to it. Three pieces of scaffolding are injected; none is shown as a result:
  //  - in the Worker, fetch('/agent.wasm') gets the extra section, and /api/llm is a fake proxy that replays the recorded
  //    answers from the effect position the image stopped at (a foreign module has no fixtures of its own, so it needs Live);
  //  - in the Worker, every WebAssembly.compile and instantiate is reported to the page, which is how "nothing runs before
  //    Confirm" is observed instead of assumed.
  const frozenWasm = readFileSync(new URL('../public/agent.wasm', import.meta.url));
  const frozenSha = createHash('sha256').update(frozenWasm).digest('hex');
  const extraSection = (() => { const name = Buffer.from('variant'); const body = [name.length, ...name, 1, 2, 3, 4]; return [0, body.length, ...body]; })();
  const bundledBytes = frozenWasm.length + extraSection.length;
  const workerPrelude = startSeq => `(() => {
  const note = (kind, bytes) => { try { self.postMessage({ __trace: { kind, bytes } }); } catch { /* tracing only */ } };
  const compile = WebAssembly.compile.bind(WebAssembly);
  WebAssembly.compile = (source, ...rest) => { note('compile', source.byteLength); return compile(source, ...rest); };
  const instantiate = WebAssembly.instantiate.bind(WebAssembly);
  WebAssembly.instantiate = (source, ...rest) => { note('instantiate', source instanceof WebAssembly.Module ? null : source.byteLength); return instantiate(source, ...rest); };
  const EXTRA = new Uint8Array(${JSON.stringify(extraSection)});
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const realFetch = self.fetch.bind(self);
  let fixtures = null;
  let seq = ${startSeq};
  self.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, self.location.href);
    if (url.pathname.endsWith('/agent.wasm')) {
      const bytes = new Uint8Array(await (await realFetch(input, init)).arrayBuffer());
      const out = new Uint8Array(bytes.length + EXTRA.length);
      out.set(bytes);
      out.set(EXTRA, bytes.length);
      return new Response(out, { status: 200, headers: { 'content-type': 'application/wasm' } });
    }
    if (url.pathname === '/api/llm') {
      if (((init && init.method) || 'GET') === 'GET') return json({ live: true });
      fixtures ??= await (await realFetch('/fixtures/recorded.json')).json();
      const { prompt } = JSON.parse(init.body);
      const entry = fixtures.entries.find(e => e.seq === seq && e.prompt === prompt);
      if (!entry) return json({ error: { code: 'prompt_not_allowed', message: 'test proxy has no recorded answer at position ' + seq } }, 400);
      seq++;
      return json({ text: entry.response, model: entry.model, provider: entry.provider ?? null, finishReason: entry.finishReason ?? null, usage: entry.usage ?? null, cost: entry.cost ?? null, reasoningTokens: entry.reasoningTokens ?? null });
    }
    return realFetch(input, init);
  };
})();`;
  const pageTrace = `(() => {
  const Native = window.Worker;
  window.__workerTrace = [];
  window.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', e => { if (e.data && e.data.__trace) window.__workerTrace.push(e.data.__trace); });
    }
  };
})();`;
  const readTrace = async h => JSON.parse(await h.evaluate('JSON.stringify(window.__workerTrace ?? [])'));
  const headerOf = file => { const body = gunzipSync(file); return JSON.parse(body.subarray(4, 4 + body.readUInt32LE(0)).toString('utf8')); };
  const exportBytesAt = async (h, n) => {
    await h.evaluate("document.querySelector('#image-section > details').open = true");
    await h.click(`button[data-step="${n}"]`);
    await h.waitFor(`export enabled at step ${n}`, `!document.getElementById('export').disabled && document.getElementById('export').textContent.endsWith('step ${n}')`, 15_000);
    await h.click('#export');
    await h.waitFor('image saved', `document.getElementById('image-saved')?.textContent === 'Saved: main · step ${n}'`);
    const b64 = await h.evaluate("(async () => { const r = await fetch(document.getElementById('download').href); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); })()");
    return Buffer.from(b64, 'base64');
  };
  // One real image of the frozen agent at step 9, taken in its own page (manual saves carry the module: format version 2).
  let foreignImage = null;
  const foreignImageOnce = async () => {
    if (foreignImage) return foreignImage;
    const source = await openFresh('foreign-source');
    await stepTo(source.h, 9);
    const file = await exportBytesAt(source.h, 9);
    await source.close();
    const header = headerOf(file);
    if (header.version !== 2 || header.module?.bytes !== frozenWasm.length || header.step !== 9) throw new Error(`the saved image is not a version 2 image of the frozen module at step 9: ${JSON.stringify({ version: header.version, module: header.module, step: header.step })}`);
    const path = join(downloads, 'foreign-source-step9.chrono');
    writeFileSync(path, file);
    foreignImage = { path, cursor: header.effectLogCursor, bytes: file.length };
    return foreignImage;
  };
  const foreignPage = (label, image) => openFresh(label, workerPrelude(image.cursor), pageTrace);
  const consentGone = "!document.getElementById('module-consent')";
  await step('a module from an image: the notice comes first, nothing runs before Confirm, and the run ends on the same final memory as an uninterrupted run', async () => {
    const image = await foreignImageOnce();
    const reference = await openFresh('foreign-reference');
    await reference.h.click('#run');
    await reference.h.waitFor('uninterrupted run done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    const expected = await finalMemory(reference.h);
    await reference.close();

    const s = await foreignPage('foreign-page', image);
    await sleep(300);
    const booted = await readTrace(s.h);
    const bootCompiles = booted.filter(e => e.kind === 'compile');
    if (bootCompiles.length !== 1 || bootCompiles[0].bytes !== bundledBytes) throw new Error(`the page did not load the variant module: ${JSON.stringify(booted)}`);
    await s.h.setFile('#image-file', image.path);
    await s.h.waitFor('the consent notice', "!!document.getElementById('module-consent')");
    await sleep(600); // a run that started by itself would show up in this window
    const during = await readTrace(s.h);
    if (during.length !== booted.length) throw new Error(`the Worker compiled or instantiated something before Confirm: ${JSON.stringify(during.slice(booted.length))}`);
    if (!(await s.h.status()).includes('Main run: ready, step 0')) throw new Error(`the run changed before Confirm: ${await s.h.status()}`);
    if (await s.h.evaluate("!!document.getElementById('module-foreign') || !!document.getElementById('imported')")) throw new Error('the module was announced as running before Confirm');
    const notice = await s.h.text('#module-consent');
    const sizeText = `${(frozenWasm.length / 1024).toFixed(1)} KiB`;
    const shownHash = await s.h.text('#module-consent-hash');
    const shownSize = await s.h.text('#module-consent-size');
    if (shownHash !== frozenSha || shownSize !== sizeText) throw new Error(`notice shows ${shownHash} / ${shownSize}, expected ${frozenSha} / ${sizeText}`);
    for (const needle of ['no imports, so it cannot reach the network, the page, storage or the API key', 'without limit', 'close it', 'not signed', 'Confirm and run this module', 'Cancel']) {
      if (!notice.includes(needle)) throw new Error(`consent notice lacks: ${needle}`);
    }
    if (!(await s.h.text('#autosave-status')).includes("paused until a file's module is confirmed or cancelled")) throw new Error(`autosave not paused while the consent waits: ${await s.h.text('#autosave-status')}`);
    await s.h.click('#lang-es');
    await s.h.waitFor('spanish notice', "document.getElementById('module-consent')?.textContent.includes('Esta imagen trae su propio módulo del agente')");
    if ((await s.h.text('#module-consent-hash')) !== frozenSha) throw new Error('the hash changed in Spanish');
    const esNotice = await s.h.text('#module-consent');
    for (const needle of ['no tiene imports', 'sin límite', 'no están firmadas', 'Confirmar y ejecutar este módulo', 'Cancelar']) if (!esNotice.includes(needle)) throw new Error(`Spanish notice lacks: ${needle}`);
    await s.h.click('#lang-en');
    await s.h.waitFor('english notice', "document.getElementById('module-consent')?.textContent.includes('This image carries its own agent module')");

    await s.h.click('#module-confirm');
    await s.h.waitFor('imported', "!!document.getElementById('imported')", 60_000);
    await s.h.waitFor('ready at 9', "document.getElementById('status')?.textContent.includes('ready, step 9')");
    await s.h.waitFor('notice closed', consentGone);
    const after = await readTrace(s.h);
    const added = after.slice(during.length);
    const compiles = added.filter(e => e.kind === 'compile');
    if (compiles.length !== 1 || compiles[0].bytes !== frozenWasm.length) throw new Error(`after Confirm expected one compile of ${frozenWasm.length} bytes, got ${JSON.stringify(added)}`);
    if (!added.some(e => e.kind === 'instantiate')) throw new Error('no instance was created after Confirm');
    const foreignLabel = await s.h.text('#module-foreign');
    const hashTitle = await s.h.evaluate("document.querySelector('[title^=\"Guest module SHA-256\"]')?.getAttribute('title') ?? ''");
    if (!foreignLabel?.includes('from an image') || !hashTitle.includes(frozenSha)) throw new Error(`header: "${foreignLabel}" / "${hashTitle}"`);
    if (!(await s.h.evaluate("document.body.innerText.includes('Recorded responses are not used for a module loaded from an image')"))) throw new Error('the page does not say the recorded answers do not apply');
    // The recorded answers are for the bundled agent: this module cannot use them even though the same questions are recorded.
    await s.h.click('#run');
    await s.h.waitFor('LiveRequired', "/LiveRequired/.test(document.getElementById('error')?.textContent ?? '')", 60_000);
    // Live on (answered by the fake proxy), then the run goes to the end.
    await s.h.click('#live-toggle');
    await s.h.waitFor('live on', "document.getElementById('live-toggle')?.checked === true");
    await s.h.click('#run');
    await s.h.waitFor('done after confirm', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    if (!(await s.h.evaluate("/answer \\d+ live/.test(document.getElementById('transcript-panel').textContent)"))) throw new Error('no step used a live answer');
    const actual = await finalMemory(s.h);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`final memory differs: foreign module ${JSON.stringify(actual)} vs original run ${JSON.stringify(expected)}`);
    await s.close();
    return `notice for ${frozenSha.slice(0, 16)}… (${sizeText}) in both languages; Worker calls: ${booted.length} at boot, +0 during the notice, +${added.length} after Confirm (one compile of ${frozenWasm.length} bytes); LiveRequired before Live; final memory ${actual.hash.slice(0, 16)}… (${actual.chunks} chunks, cursor ${actual.cursor}) equals the original run's. Live answers came from a test proxy that replays the recorded ones`;
  });
  await step('a module from an image: Cancel and New run change nothing, and a file over 16 MiB is refused before it is read', async () => {
    const image = await foreignImageOnce();
    const s = await foreignPage('foreign-cancel', image);
    await sleep(300);
    const booted = await readTrace(s.h);
    const unchanged = async what => {
      if (!(await s.h.status()).includes('Main run: ready, step 0')) throw new Error(`${what}: the run changed: ${await s.h.status()}`);
      if (await s.h.evaluate("!!document.getElementById('module-foreign') || !!document.getElementById('imported')")) throw new Error(`${what}: a module is running`);
      const trace = await readTrace(s.h);
      if (trace.length !== booted.length) throw new Error(`${what}: the Worker compiled or instantiated: ${JSON.stringify(trace.slice(booted.length))}`);
    };
    // Cancel
    await s.h.setFile('#image-file', image.path);
    await s.h.waitFor('notice', "!!document.getElementById('module-consent')");
    await s.h.click('#module-cancel');
    await s.h.waitFor('notice gone', consentGone);
    await sleep(300);
    await unchanged('after Cancel');
    if (!(await s.h.evaluate("document.getElementById('transcript-panel').textContent.includes('module from an image declined')"))) throw new Error('the Transcript does not record the declined module');
    if ((await s.h.text('#autosave-status')).includes('paused')) throw new Error('autosave is still paused after Cancel');
    // The same file again, then New run: the waiting module is dropped (a second look is not remembered consent either).
    await s.h.setFile('#image-file', image.path);
    await s.h.waitFor('notice again', "!!document.getElementById('module-consent')");
    await s.h.click('#new-run');
    await s.h.waitFor('notice dropped by New run', consentGone);
    await s.h.waitFor('new run ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    await sleep(300);
    const afterNewRun = await readTrace(s.h);
    if (afterNewRun.some(e => e.kind === 'compile' && e.bytes === frozenWasm.length)) throw new Error('the foreign module was compiled without consent');
    // A file over the cap is refused on its size, before it is read.
    const big = join(downloads, 'too-big.chrono');
    writeFileSync(big, Buffer.alloc(17 * 1024 * 1024));
    await s.h.setFile('#image-file', big);
    await s.h.waitFor('size refusal', "document.querySelector('#error .error-text')?.textContent.startsWith('That file is too big to be an image.')");
    const refusal = await s.h.text('#error');
    // The sentence is plain (spec 3, U2); the real figures stay in the folded technical detail.
    const refusalText = await s.h.text('#error .error-text');
    const refusalDetail = await s.h.text('#error details div');
    if (refusalText !== 'That file is too big to be an image. Nothing was read and nothing was changed.' || refusalDetail !== 'ImageFormat: The file is 17.00 MiB; an image is at most 16.00 MiB. Nothing was read.') throw new Error(`refusal: ${refusalText} | ${refusalDetail}`);
    if (/ImageFormat/.test(await s.h.evaluate("document.getElementById('error').innerText"))) throw new Error('the technical name is visible in the oversize refusal');
    if (await s.h.evaluate("!!document.getElementById('module-consent')")) throw new Error('a notice appeared for a file that is too big');
    await s.h.click('#lang-es');
    await s.h.waitFor('spanish refusal', "document.querySelector('#error .error-text')?.textContent === 'Ese archivo es demasiado grande para ser una imagen. No se leyó nada y no se cambió nada.'");
    await s.h.click('#lang-en');
    await s.h.waitFor('english', "document.documentElement.lang === 'en'");
    await s.close();
    return `Cancel and New run left the run at step 0 with ${booted.length} Worker calls, none after; refusal: "${refusal.slice(0, 80)}…"`;
  });
  // ---- A module that never returns (README, Limits): what really happens, observed ----
  // The image is built in Node from the real agent with its `step` function replaced by `loop { br 0 }` (it passes the static
  // inspection, compiles and restores). The TypeScript modules are loaded with the same vite the build uses.
  const hostileImageFile = () => buildForeignImage('never-returns.chrono', (wasm, { replaceFunctionBody, loopsForever }) => replaceFunctionBody(wasm, 'step', loopsForever));
  await step('a module from an image that never returns: the page stays responsive, nothing in the page can stop it, and a reload recovers', async () => {
    const path = await hostileImageFile();
    const s = await openFresh('hostile');
    await stepTo(s.h, 2);
    await waitSaved(s.h, 2);
    await s.h.setFile('#image-file', path);
    await s.h.waitFor('the consent notice (the module passed the static inspection)', "!!document.getElementById('module-consent')");
    await s.h.click('#module-confirm');
    await sleep(6000); // a Worker that answered would be long done: confirming a normal module takes well under a second
    const observed = JSON.parse(await s.h.evaluate(`JSON.stringify({
      noticeStillThere: !!document.getElementById('module-consent'),
      imported: !!document.getElementById('imported'),
      disabled: ['module-confirm', 'module-cancel', 'new-run', 'run', 'step'].filter(id => document.getElementById(id)?.disabled),
      status: document.getElementById('status')?.textContent ?? null,
    })`));
    if (!observed.noticeStillThere || observed.imported) throw new Error(`the Worker did not hang as expected: ${JSON.stringify(observed)}`);
    // The main thread is not blocked: the page still reacts, it just cannot get an answer from the Worker.
    await s.h.click('#lang-es');
    await s.h.waitFor('the interface answers while the Worker is stuck', "document.documentElement.lang === 'es'", 5000);
    await s.h.click('#lang-en');
    await s.h.waitFor('english', "document.documentElement.lang === 'en'", 5000);
    // A reload ends the Worker with the page. The run that was autosaved before the file was opened is still there.
    await s.pg.send('Page.reload');
    await s.h.waitFor('ready after the reload', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')", 30_000);
    await s.h.waitFor('the saved run is offered', "!!document.getElementById('autosave-notice')", 30_000);
    const offered = await s.h.text('#autosave-notice-meta');
    if (!offered.startsWith('Step 2 ')) throw new Error(`the saved run after the reload: ${offered}`);
    await s.close();
    return `after Confirm and 6 s: notice still shown, nothing resumed, disabled in the page: ${observed.disabled.join(', ')} (Cancel and New run among them, so nothing in the page can stop it); the interface still switched language; a reload recovered, offering "${offered.slice(0, 40)}…"`;
  });
  page.ws.close();
  }
  browser.ws.close();
  if (problems.length) {
    failed = true;
    console.error(`✗ console problems:\n  ${problems.join('\n  ')}`);
  } else {
    console.log('✓ no console errors, warnings or exceptions');
  }
} catch (error) {
  failed = true;
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  if (problems.length) console.error(`  console:\n  ${problems.join('\n  ')}`);
} finally {
  chrome?.kill();
  await server?.close();
  await sleep(300);
  for (const dir of [outDir, profile, downloads]) rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
