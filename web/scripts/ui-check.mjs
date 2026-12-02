// End-to-end UI check (npm run check:ui): production build, vite preview,
// headless Chrome over the DevTools protocol, clean profile. Walks the demo
// path by clicking the real UI and fails on any console error or exception.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9335;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const outDir = mkdtempSync(join(tmpdir(), 'chrono-ui-build-'));
const profile = mkdtempSync(join(tmpdir(), 'chrono-ui-profile-'));
let server;
let chrome;
let failed = false;
const problems = [];

try {
  await build({ logLevel: 'warn', build: { outDir, emptyOutDir: true } });
  server = await preview({ preview: { port: 0 }, build: { outDir }, logLevel: 'warn' });
  const url = server.resolvedUrls.local[0];

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1400,1000', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let targets = [];
  for (let i = 0; i < 100 && targets.length === 0; i++) {
    try { targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).filter(t => t.type === 'page'); } catch { /* not up */ }
    if (targets.length === 0) await sleep(200);
  }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve));
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      problems.push(`console.${msg.params.type}: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`log: ${msg.params.entry.text}`);
  });
  const send = (method, params = {}) => new Promise(resolve => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.result?.exceptionDetails) throw new Error(`evaluate failed: ${res.result.exceptionDetails.text} in ${expression}`);
    return res.result?.result?.value;
  };
  const waitFor = async (description, expression, timeoutMs = 60_000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evaluate(expression)) return Date.now() - start;
      await sleep(100);
    }
    throw new Error(`timed out waiting for: ${description}\n  status: ${await evaluate("document.getElementById('status')?.textContent")}\n  error: ${await evaluate("document.getElementById('error')?.textContent ?? ''")}`);
  };
  const click = selector => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); if (el.disabled) throw new Error('disabled ${selector}'); el.click(); return true; })()`);
  const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const setSelect = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const step = async (name, fn) => {
    const t0 = Date.now();
    const detail = await fn();
    console.log(`✓ ${name} (${Date.now() - t0} ms)${detail ? `: ${detail}` : ''}`);
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.navigate', { url });

  await step('boots in Recorded mode at step 0', async () => {
    await waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    const label = await text('#run-label');
    if (label !== 'RECORDED') throw new Error(`run label ${label}`);
    if (await text('#needs-live')) throw new Error('unexpected needs-Live notice at the default work factor');
    if (!(await evaluate("document.getElementById('live-toggle').disabled"))) throw new Error('Live toggle enabled without a proxy');
    if (await evaluate("document.getElementById('live-toggle').checked")) throw new Error('Live is on by default');
    return `label ${label}; Live off and disabled: ${(await text('#live-unavailable'))?.slice(0, 80)}`;
  });

  await step('crash at step 9 (runs to 9 first)', async () => {
    await click('#crash');
    await waitFor('crashed notice', "!!document.getElementById('crashed')");
    return (await text('#crashed')).slice(0, 140);
  });

  await step('race all three, 5 repetitions', async () => {
    await click('#race');
    await waitFor('race results', "!!document.getElementById('race-results')", 120_000);
    const rows = await evaluate(`[...document.querySelectorAll('#race-results tr[data-strategy]')].map(r => [...r.querySelectorAll('td')].slice(0, 5).map(td => td.textContent.trim()).join(' | '))`);
    for (const row of rows) if (!row.includes('5/5 match')) throw new Error(`hash check failed: ${row}`);
    return `\n    ${rows.join('\n    ')}\n    derived: ${(await text('#derived-cold')).slice(0, 220)}`;
  });

  await step('pause stops a running run after the current step', async () => {
    await click('#new-run');
    await waitFor('fresh run', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    await click('#run');
    await waitFor('running', "!document.getElementById('pause').disabled");
    await click('#pause');
    await waitFor('paused', "document.getElementById('status')?.textContent.includes('Main run: ready, step')");
    const status = await text('#status');
    const stepNow = Number(status.match(/step (\d+)/)[1]);
    if (!(stepNow >= 1 && stepNow < 13)) throw new Error(`pause did not stop the run: ${status}`);
    await click('#crash');
    await waitFor('crashed again', "!!document.getElementById('crashed')");
    return `paused at step ${stepNow}, then crashed at 9`;
  });

  await step('resume from snapshot 9 and run to the end', async () => {
    await click('#resume');
    await waitFor('ready at 9', "document.getElementById('status')?.textContent.includes('ready, step 9')");
    await click('#run');
    await waitFor('done', "document.getElementById('status')?.textContent.includes('done, step 13')", 60_000);
    return await text('#run-label');
  });

  await step('inspector shows the state block and recorded answer of step 13', async () => {
    await click('button[data-step="13"]');
    await waitFor('inspector answer', "document.getElementById('inspector')?.textContent.includes('Answer delivered')");
    const terms = await evaluate("document.querySelectorAll('#inspector tbody tr').length");
    if (terms !== 10) throw new Error(`${terms} top terms`);
    const info = await text('#inspector');
    for (const needle of ['changed chunks', 'changed bytes', 'qwen/qwen3.8-flash', 'Alibaba']) if (!info.includes(needle)) throw new Error(`inspector lacks ${needle}`);
    return 'top 10 terms, delta, model and provider present';
  });

  await step('heatmap: 2048 cells, changed chunks marked', async () => {
    const cells = await evaluate("document.querySelectorAll('#heatmap [data-kind]').length");
    const changed = await evaluate("document.querySelectorAll('#heatmap [data-kind=\"changed\"]').length");
    if (cells !== 2048 || changed === 0) throw new Error(`${cells} cells, ${changed} changed`);
    return `${cells} cells, ${changed} changed in step 13`;
  });

  await step('fork at step 6 and run both branches', async () => {
    await click('#fork-button');
    await waitFor('two branch columns', "document.querySelectorAll('#fork [data-branch]').length === 2");
    await click('#run-branches');
    await waitFor('both done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 60_000);
    const s1 = await text('#fork [data-branch="fork-s1"]');
    if (!s1.includes('Thematic focus.')) throw new Error('strategy 1 prompts missing');
    if (s1.includes('not answered yet')) throw new Error('unanswered effect in strategy 1 branch');
    return 'both branches done, strategy 1 asked thematic questions';
  });

  await step('heatmap distinguishes shared and diverged chunks', async () => {
    await click('[data-branch-tab="fork-s1"]');
    await waitFor('comparison legend', "document.getElementById('heatmap')?.textContent.includes('differs between branches')");
    const kinds = await evaluate("Object.fromEntries(['shared','diverged','diverged-changed','changed'].map(k => [k, document.querySelectorAll('#heatmap [data-kind=\"' + k + '\"]').length]))");
    if (kinds.shared === 0 || kinds.diverged + kinds['diverged-changed'] === 0) throw new Error(JSON.stringify(kinds));
    return JSON.stringify(kinds);
  });

  await step('work factor 10: notice names the step that needs Live', async () => {
    await setSelect('#work-factor', 10);
    await waitFor('needs-live notice', "document.getElementById('needs-live')?.textContent.includes('step 8')", 60_000);
    await waitFor('new run ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    return (await text('#needs-live')).slice(0, 200);
  });

  for (const wf of [250, 1000]) {
    await step(`work factor ${wf}: crash at 9, race x5, resume, fork, both branches, all offline`, async () => {
      await setSelect('#work-factor', wf);
      await waitFor('new run ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0') && document.getElementById('work-factor').value === '" + wf + "'", 60_000);
      if (await text('#needs-live')) throw new Error(`needs-Live notice at wf ${wf}: ${await text('#needs-live')}`);
      await click('#crash');
      await waitFor('crashed', "!!document.getElementById('crashed')", 60_000);
      await click('#race');
      await waitFor('race results', "!!document.getElementById('race-results')", 180_000);
      const rows = await evaluate(`[...document.querySelectorAll('#race-results tr[data-strategy]')].map(r => [...r.querySelectorAll('td')].slice(0, 5).map(td => td.textContent.trim()).join(' | '))`);
      for (const row of rows) if (!row.includes('5/5 match')) throw new Error(`hash check failed: ${row}`);
      await click('#resume');
      await waitFor('resumed', "document.getElementById('status')?.textContent.includes('ready, step 9')");
      await click('#run');
      await waitFor('done', "document.getElementById('status')?.textContent.includes('Main run: done')", 120_000);
      await click('#fork-button');
      await waitFor('forked', "document.querySelectorAll('#fork [data-branch]').length === 2");
      await click('#run-branches');
      await waitFor('branches done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 120_000);
      const label = await text('#run-label');
      if (label !== 'RECORDED') throw new Error(`label ${label}`);
      if (await text('#error')) throw new Error(`error banner: ${await text('#error')}`);
      return `\n    ${rows.join('\n    ')}`;
    });
  }

  await step('limits are stated on the page', async () => {
    const limits = await text('#limits');
    for (const needle of ['step boundaries', 'same agent module', 'lost on reload']) if (!limits.includes(needle)) throw new Error(`missing limit: ${needle}`);
    const body = await evaluate('document.body.innerText');
    if (/kilobyte/i.test(body)) throw new Error('page says "kilobyte"');
  });

  if (process.env.SCREENSHOT_DIR) {
    const { writeFileSync } = await import('node:fs');
    await setSelect('#work-factor', 500);
    await waitFor('ready again', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    await click('#crash');
    await waitFor('crashed', "!!document.getElementById('crashed')");
    await click('#race');
    await waitFor('race results', "!!document.getElementById('race-results')", 120_000);
    await click('#resume');
    await waitFor('resumed', "document.getElementById('status')?.textContent.includes('ready, step 9')");
    await click('#run');
    await waitFor('done', "document.getElementById('status')?.textContent.includes('done, step 13')", 60_000);
    await click('#fork-button');
    await waitFor('forked', "document.querySelectorAll('#fork [data-branch]').length === 2");
    await click('#run-branches');
    await waitFor('branches done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 60_000);
    await click('[data-branch-tab="fork-s1"]');
    await sleep(300);
    const metrics = await send('Page.getLayoutMetrics');
    const height = Math.ceil(metrics.result.cssContentSize.height);
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height, deviceScaleFactor: 1, mobile: false });
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(`${process.env.SCREENSHOT_DIR}/ui-full.png`, Buffer.from(shot.result.data, 'base64'));
    console.log(`✓ screenshot ${process.env.SCREENSHOT_DIR}/ui-full.png (${height}px tall)`);
  }

  ws.close();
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
  rmSync(outDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
