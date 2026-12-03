// Gate A1 (spec 2, design.md): does autosave slow a full run, measured in Chrome?
//
// The user's own paths, production build in headless Chrome, 13 steps, a fresh
// browser context per run, timed inside the page with performance.now():
//   run    click "Run" and wait for the final answer (steps back to back; this is
//          the PRIMARY metric, fixed before the first measurement: it is the whole
//          run and it has no idle gap that starts the fork-coverage check)
//   click  one click on "Step" per step (SECONDARY: the UI goes idle after step 6,
//          which starts the offline fork-coverage check, and the next click waits
//          for it, about 1.7 s at step 7, with autosave on or off)
// Two conditions, interleaved ABAB so drift in the machine hits both the same way:
//   on   autosave as shipped (IndexedDB in the Worker)
//   off  the Worker's indexedDB is hidden before it starts (the same prelude
//        check:ui uses for its "IndexedDB missing" scenario), so autosave is
//        "unavailable" and never saves. The app is not modified.
// One warm-up run per condition is discarded. Prints what it measured; nothing
// is estimated and nothing is written to a file.
//
//   node scripts/gate-a1.mjs            n = 12 runs per condition, both paths, work factor 500
//   GATE_RUNS=20 node scripts/gate-a1.mjs
//   GATE_WF=1000 GATE_PATHS=run node scripts/gate-a1.mjs
//        a Run at work factor 1000 lasts longer than AUTOSAVE_MAX_WAIT_MS (1 s), so the cap
//        actually fires; at 500 a Run lasts about 540 ms and it cannot (measured Dec 3).
//
// Decision rule for the cap, fixed before measuring (Dec 3, author's review): overhead =
// (median on - median off) / median off, on the Run path. More than about 2 %, at either
// work factor: report it and decide together; the rule is not changed after the numbers.
//
// After the timed runs, a separate probe (3 runs, autosave on) records WHICH steps were
// saved during a Run. It runs apart so its observer cannot disturb the timings above.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';
import { connect, pageHelpers, sleep } from './cdp.mjs';

const RUNS = Number(process.env.GATE_RUNS ?? 12);
const WF = Number(process.env.GATE_WF ?? 500);
const PATHS = (process.env.GATE_PATHS ?? 'run,click').split(',');
// GATE_CLICK_GAP_MS: how long the user "thinks" between two clicks on Step (click path only). 0 is the original method: the next
// click comes in the same animation frame. With the idle grace of the fork-coverage check (Dec 3), 0 never lets that check start between
// clicks, so a gap is what exercises a click that lands while the check is running. The gap is not part of the measured latency.
const CLICK_GAP_MS = Number(process.env.GATE_CLICK_GAP_MS ?? 0);
// GATE_CAP_MS replaces the default cap (1000) in the copy of the Worker bundle that Chrome receives, for
// this measurement only; the app is not changed. It exists to exercise the cap, because a 13-step Run
// (about 540 ms at work factor 500, about 960 ms at 1000) is shorter than the shipped 1 s cap.
const CAP_MS = process.env.GATE_CAP_MS ? Number(process.env.GATE_CAP_MS) : null;
const CAP_DEFAULT = 'r=250,i=1e3){this.quietMs=r,this.maxWaitMs=i';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9351;
const WITHOUT_IDB = "Object.defineProperty(self, 'indexedDB', { value: undefined, configurable: true });";

const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const fmt = v => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const stats = a => `median ${fmt(median(a))} ms (min ${fmt(Math.min(...a))}, max ${fmt(Math.max(...a))})`;

const outDir = mkdtempSync(join(tmpdir(), 'gate-a1-build-'));
const profile = mkdtempSync(join(tmpdir(), 'gate-a1-profile-'));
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

  async function oneRun(autosaveOn, mode, probeSaves = false) {
    const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
    const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.id === targetId);
    const page = await connect(target.webSocketDebuggerUrl, 'gate');
    const h = pageHelpers(page);
    try {
      await page.send('Runtime.enable');
      if (!autosaveOn || CAP_MS !== null) {
        await page.send('Fetch.enable', { patterns: [{ urlPattern: '*runtime.worker-*.js', requestStage: 'Response' }] });
        page.ws.addEventListener('message', async ({ data }) => {
          const msg = JSON.parse(data);
          if (msg.method !== 'Fetch.requestPaused') return;
          const body = await page.send('Fetch.getResponseBody', { requestId: msg.params.requestId });
          let code = body.result.base64Encoded ? Buffer.from(body.result.body, 'base64').toString('utf8') : body.result.body;
          if (CAP_MS !== null) {
            if (!code.includes(CAP_DEFAULT)) throw new Error('GATE_CAP_MS: the cap constant was not found in the Worker bundle, so the measurement would use the wrong value');
            code = code.replace(CAP_DEFAULT, `r=250,i=${CAP_MS}){this.quietMs=r,this.maxWaitMs=i`);
          }
          await page.send('Fetch.fulfillRequest', {
            requestId: msg.params.requestId, responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }],
            body: Buffer.from(`${autosaveOn ? '' : `${WITHOUT_IDB}\n`}${code}`).toString('base64'),
          });
        });
      }
      await page.send('Page.navigate', { url });
      await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
      const state = await h.evaluate("document.getElementById('autosave-strip') ? 'on' : document.getElementById('autosave-unavailable') ? 'off' : 'unknown'");
      if (state !== (autosaveOn ? 'on' : 'off')) throw new Error(`autosave is "${state}" but the condition is ${autosaveOn ? 'on' : 'off'}`);
      if (WF !== 500) {
        await h.setSelect('#work-factor', WF);
        await h.waitFor('work factor applied', `document.getElementById('work-factor').value === '${WF}' && document.getElementById('status')?.textContent.includes('Main run: ready, step 0')`, 30_000);
      }
      await h.evaluate("document.querySelector('#transcript-panel > details').open = true");
      if (probeSaves) {
        // Only in the separate probe: which steps does the strip report as saved, in order?
        await h.evaluate(`(() => { window.__saved = []; const strip = document.getElementById('autosave-strip');
          new MutationObserver(() => { const m = /saved step (\\d+) at/.exec(document.getElementById('autosave-status')?.textContent ?? ''); if (m && window.__saved.at(-1) !== Number(m[1])) window.__saved.push(Number(m[1])); })
            .observe(strip, { subtree: true, childList: true, characterData: true }); return true; })()`);
      }
      // Timed inside the page (performance.now). Polling from outside (every 100 ms) would quantize each
      // step to about 100 ms and hide a difference of a few ms.
      const stepMs = await h.evaluate(`(async () => {
        const status = document.getElementById('status');
        const until = (want, click) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('did not reach: ' + want)), 90000);
          const check = () => { if (status.textContent.includes(want)) { clearTimeout(timer); observer.disconnect(); resolve(); } };
          const observer = new MutationObserver(check);
          observer.observe(status, { childList: true, characterData: true, subtree: true });
          click();
          check();
        });
        if (${JSON.stringify(mode)} === 'run') {
          const t0 = performance.now();
          await until('done, final answer stored', () => document.getElementById('run').click());
          return [performance.now() - t0];
        }
        const out = [];
        for (let i = 1; i <= 13; i++) {
          const t0 = performance.now();
          await until(i === 13 ? 'done, final answer stored' : 'ready, step ' + i, () => document.getElementById('step').click());
          out.push(performance.now() - t0);
          await new Promise(r => requestAnimationFrame(() => r()));
          if (${CLICK_GAP_MS} > 0) await new Promise(r => setTimeout(r, ${CLICK_GAP_MS}));
        }
        return out;
      })()`);
      const wall = stepMs.reduce((a, b) => a + b, 0);
      let saves = null;
      if (autosaveOn) {
        await h.waitFor('last save settled', "/saved step 13 at/.test(document.getElementById('autosave-status')?.textContent ?? '') && !/saving/.test(document.getElementById('autosave-status')?.textContent ?? '')", 30_000);
        saves = await h.evaluate("document.getElementById('autosave-status').textContent");
      }
      const lines = await h.evaluate("[...document.querySelectorAll('#transcript li')].map(l => l.textContent)");
      const perStep = lines.filter(l => /main (step|final answer)/.test(l)).map(l => ({ compute: Number(l.match(/compute ([\d.]+) ms/)?.[1] ?? NaN), capture: Number(l.match(/capture ([\d.]+) ms/)?.[1] ?? NaN) }));
      const exportWrite = saves?.match(/export ([\d.]+) ms \+ write ([\d.]+) ms/);
      const savedSteps = probeSaves ? await h.evaluate('window.__saved') : null;
      return { savedSteps, wall, stepMs, compute: perStep.map(s => s.compute), capture: perStep.map(s => s.capture), exportMs: exportWrite ? Number(exportWrite[1]) : null, writeMs: exportWrite ? Number(exportWrite[2]) : null, steps: perStep.length };
    } finally {
      page.ws.close();
      await browser.send('Target.disposeBrowserContext', { browserContextId });
    }
  }

  // Warm-up (discarded), then ABAB, for each path.
  const results = {};
  for (const mode of PATHS) {
    await oneRun(true, mode);
    await oneRun(false, mode);
    const runs = { on: [], off: [] };
    for (let i = 0; i < RUNS; i++) {
      const order = i % 2 === 0 ? [true, false] : [false, true];
      for (const on of order) runs[on ? 'on' : 'off'].push(await oneRun(on, mode));
    }
    results[mode] = runs;
  }

  console.log(`GATE A1 (Chrome headless ${version.Browser}; click gap ${CLICK_GAP_MS} ms; work factor ${WF}; cap ${CAP_MS ?? 1000} ms${CAP_MS === null ? '' : ' (OVERRIDDEN for this measurement only)'}; 13 steps per run; n = ${RUNS} per condition and path, interleaved; 1 warm-up run per condition discarded)`);
  for (const mode of PATHS) {
    const runs = results[mode];
    const on = runs.on.map(r => r.wall);
    const off = runs.off.map(r => r.wall);
    const compute = list => list.flatMap(r => r.compute.slice(1));
    const capture = list => list.flatMap(r => r.capture.slice(1));
    console.log(`\n[${mode === 'run' ? 'PRIMARY: Run, steps back to back' : 'secondary: one click per step'}]`);
    console.log(`  autosave on : ${stats(on)} | per-step compute p50 ${fmt(median(compute(runs.on)))} ms, capture p50 ${fmt(median(capture(runs.on)))} ms`);
    console.log(`  autosave off: ${stats(off)} | per-step compute p50 ${fmt(median(compute(runs.off)))} ms, capture p50 ${fmt(median(capture(runs.off)))} ms`);
    console.log(`  difference of medians (on - off): ${fmt(median(on) - median(off))} ms (${((median(on) / median(off) - 1) * 100).toFixed(1)} %)`);
    console.log(`  median of "on" is ${median(on) >= Math.min(...off) && median(on) <= Math.max(...off) ? 'INSIDE' : 'OUTSIDE'} the range of "off" (${fmt(Math.min(...off))} to ${fmt(Math.max(...off))} ms)`);
    console.log(`  all totals, on : ${on.map(v => fmt(v)).join(' ')}`);
    console.log(`  all totals, off: ${off.map(v => fmt(v)).join(' ')}`);
    if (mode === 'click') {
      const perStep = list => Array.from({ length: 13 }, (_, i) => median(list.map(r => r.stepMs[i])));
      console.log(`  per-step latency median, on : ${perStep(runs.on).map(v => fmt(v)).join(' ')}`);
      console.log(`  per-step latency median, off: ${perStep(runs.off).map(v => fmt(v)).join(' ')}`);
    }
  }
  const runs = results[PATHS[0]];
  if (PATHS.includes('run')) {
    const probe = [];
    for (let i = 0; i < 3; i++) probe.push((await oneRun(true, 'run', true)).savedSteps);
    console.log(`\nsteps reported as saved during a Run, 3 separate runs with autosave on: ${probe.map(p => `[${p.join(', ')}]`).join(' ')}`);
  }
  const exp = runs.on.map(r => r.exportMs).filter(v => v !== null);
  const wr = runs.on.map(r => r.writeMs).filter(v => v !== null);
  console.log(`\nlast save of each "on" Run (step 13): export ${stats(exp)}; IndexedDB write ${stats(wr)}`);
  browser.ws.close();
} finally {
  chrome?.kill();
  await server?.close();
  await sleep(300);
  for (const dir of [outDir, profile]) rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
