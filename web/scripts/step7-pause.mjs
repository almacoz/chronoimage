// The pause at step 7 (spec 2 side finding, Dec 3), measured in Chrome against how long the page sat idle before the click.
//
// After step 6 the page starts, by itself, an offline check of the fork configurations (the "fork coverage" check). Before
// Dec 3 12:48 a click on Step waited for that whole check (a median 1,716 ms at step 7, clicks back to back). The change (the
// check gives way to the user and starts only after 250 ms without an action) was already present
// when this measurement was run; this script does not modify it.
//
// Method: production build, headless Chrome, a fresh browser context per run. Steps 1 to 6 are clicked back to back; then the
// page waits GAP ms and Step is clicked for step 7, then step 8 right after. Latency is timed inside the page with
// performance.now() from the click to the status line showing the step (the same timing gate-a1.mjs uses). One warm-up run per
// gap is discarded. Prints what it measured; nothing is estimated and nothing is written to a file.
//   node scripts/step7-pause.mjs                 gaps 0,100,300,400,1000,2500 ms, n = 12 per gap
//   PAUSE_GAPS=0,400 PAUSE_RUNS=6 node scripts/step7-pause.mjs
//
// Also measures how long the check itself takes when nothing interrupts it (PAUSE_CHECK_RUNS, default 12; 0 skips it): after
// step 6 the page is left alone and the duration the Fork panel reports for the check ("each config was run offline, X in total")
// is read. It was 1.65 to 1.69 s before the check learned to give way, so a fix must not make it much slower.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { connect, pageHelpers, sleep } from './cdp.mjs';
const GAPS = (process.env.PAUSE_GAPS ?? '0,100,300,400,1000,2500').split(',').map(Number);
const RUNS = Number(process.env.PAUSE_RUNS ?? 12);
const CHECK_RUNS = Number(process.env.PAUSE_CHECK_RUNS ?? 12);
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9353;
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const fmt = v => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const outDir = mkdtempSync(join(tmpdir(), 'step7-build-'));
const profile = mkdtempSync(join(tmpdir(), 'step7-profile-'));
let server;
let chrome;
try {
  await build({ logLevel: 'error', build: { outDir, emptyOutDir: true } });
  server = await preview({ preview: { port: 0 }, build: { outDir }, logLevel: 'error' });
  const url = server.resolvedUrls.local[0];
  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1500,1000', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let version = null;
  for (let i = 0; i < 100 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); } catch { await sleep(200); }
  }
  const browser = await connect(version.webSocketDebuggerUrl, 'browser');
  async function oneRun(gap) {
    const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
    const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.id === targetId);
    const page = await connect(target.webSocketDebuggerUrl, 'step7');
    const h = pageHelpers(page);
    try {
      await page.send('Runtime.enable');
      await page.send('Page.navigate', { url });
      await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
      return await h.evaluate(`(async () => {
        const status = document.getElementById('status');
        const until = (want, click) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('did not reach: ' + want)), 90000);
          const check = () => { if (status.textContent.includes(want)) { clearTimeout(timer); observer.disconnect(); resolve(); } };
          const observer = new MutationObserver(check);
          observer.observe(status, { childList: true, characterData: true, subtree: true });
          click();
          check();
        });
        const latency = [];
        for (let i = 1; i <= 8; i++) {
          if (i === 7) await new Promise(r => setTimeout(r, ${gap}));
          const t0 = performance.now();
          await until('ready, step ' + i, () => document.getElementById('step').click());
          latency.push(performance.now() - t0);
          await new Promise(r => requestAnimationFrame(() => r()));
        }
        return latency;
      })()`);
    } finally {
      page.ws.close();
      await browser.send('Target.disposeBrowserContext', { browserContextId });
    }
  }
  console.log(`Step 7 pause against idle time before the click (Chrome ${version.Browser}, production build, work factor 500, Recorded, n = ${RUNS} per gap, 1 warm-up discarded)`);
  console.log('gap before step 7 | step 7 latency: median (min to max) | step 8 latency: median (min to max)');
  for (const gap of GAPS) {
    await oneRun(gap);
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await oneRun(gap));
    const s7 = runs.map(r => r[6]);
    const s8 = runs.map(r => r[7]);
    console.log(`${String(gap).padStart(6)} ms | ${fmt(median(s7))} ms (${fmt(Math.min(...s7))} to ${fmt(Math.max(...s7))}) | ${fmt(median(s8))} ms (${fmt(Math.min(...s8))} to ${fmt(Math.max(...s8))})`);
  }
  if (CHECK_RUNS > 0) {
    const times = [];
    for (let i = 0; i < CHECK_RUNS + 1; i++) {
      const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
      const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
      const target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.id === targetId);
      const page = await connect(target.webSocketDebuggerUrl, 'check');
      const h = pageHelpers(page);
      try {
        await page.send('Runtime.enable');
        await page.send('Page.navigate', { url });
        await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
        for (let n = 1; n <= 6; n++) {
          await h.click('#step');
          await h.waitFor(`step ${n}`, `document.getElementById('status')?.textContent.includes('ready, step ${n}')`);
        }
        // Left alone from here: the check starts by itself after its grace and nothing interrupts it.
        await h.waitFor('the check reported its time', "/each config was run offline, [\\d.]+ (s|ms) in total/.test(document.getElementById('fork')?.textContent ?? '')", 60_000);
        const text = await h.evaluate("document.getElementById('fork').textContent.match(/each config was run offline, ([\\d.]+) (s|ms) in total/).slice(1, 3).join(' ')");
        const [value, unit] = text.split(' ');
        if (i > 0) times.push(unit === 's' ? Number(value) * 1000 : Number(value)); // the first run is a warm-up
      } finally {
        page.ws.close();
        await browser.send('Target.disposeBrowserContext', { browserContextId });
      }
    }
    console.log(`\nCheck duration with nothing interrupting it, as the Fork panel reports it (n = ${times.length}, 1 warm-up discarded; the panel rounds to 10 ms): median ${fmt(median(times))} ms (min ${fmt(Math.min(...times))}, max ${fmt(Math.max(...times))})`);
  }
  browser.ws.close();
} finally {
  chrome?.kill();
  await server?.close();
  await sleep(300);
  for (const dir of [outDir, profile]) rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
