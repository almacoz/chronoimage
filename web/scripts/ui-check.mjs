// End-to-end UI check (npm run check:ui): production build, vite preview,
// headless Chrome over the DevTools protocol, clean profile. Walks the demo
// path by clicking the real UI, moves a saved image into a fresh browser
// context, and fails on any console error or exception.
// SCREENSHOT_DIR=/path also saves full-page screenshots.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9335;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const outDir = mkdtempSync(join(tmpdir(), 'chrono-ui-build-'));
const profile = mkdtempSync(join(tmpdir(), 'chrono-ui-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'chrono-ui-downloads-'));
let server;
let chrome;
let failed = false;
const problems = [];

async function connect(wsUrl, label) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') problems.push(`${label} exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      problems.push(`${label} console.${msg.params.type}: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`${label} log: ${msg.params.entry.text}`);
  });
  const send = (method, params = {}) => new Promise(resolve => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  return { ws, send };
}

function pageHelpers({ send }) {
  const evaluate = async expression => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.result?.exceptionDetails) throw new Error(`evaluate failed: ${res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text}`);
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
  const setSelect = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const setFile = async (selector, path) => {
    const { result: { root } } = await send('DOM.getDocument', { depth: -1 });
    const { result: { nodeId } } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) throw new Error(`missing ${selector}`);
    await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  };
  const status = () => text('#status');
  return { evaluate, waitFor, click, text, setSelect, setFile, status };
}

const step = async (name, fn) => {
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
  const pageTarget = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).find(t => t.type === 'page');
  const page = await connect(pageTarget.webSocketDebuggerUrl, 'page');
  const h = pageHelpers(page);
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Page.navigate', { url });

  await step('boots in Recorded mode with Live off and disabled', async () => {
    await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    const label = await h.text('#run-label');
    if (label !== 'RECORDED') throw new Error(`run label ${label}`);
    if (await h.text('#needs-live')) throw new Error('unexpected needs-Live notice at the default work factor');
    if (!(await h.evaluate("document.getElementById('live-toggle').disabled"))) throw new Error('Live toggle enabled without a proxy');
    if (await h.evaluate("document.getElementById('live-toggle').checked")) throw new Error('Live is on by default');
    for (const id of ['guided-demo', 'transcript', 'image-panel', 'credit']) if (!(await h.evaluate(`!!document.getElementById('${id}')`))) throw new Error(`missing #${id}`);
    return `${label}; ${(await h.text('#live-unavailable'))?.slice(0, 70)}`;
  });

  await step('crash at step 9: notifier with surviving storage', async () => {
    await h.click('#crash');
    await h.waitFor('notifier', "!!document.getElementById('notifier')");
    return (await h.text('#crashed')).slice(0, 150);
  });

  await step('race all three, 5 repetitions', async () => {
    await h.click('#race');
    await h.waitFor('race results', "!!document.getElementById('race-results')", 120_000);
    const rows = await raceRows(h);
    assertRaceHashes(rows, 5);
    return `\n    ${rows.join('\n    ')}`;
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

  await step('inspector defaults to step 6 and shows state and config blocks', async () => {
    await h.waitFor('inspector at 6', "document.getElementById('inspector-panel')?.textContent.includes('snapshot after step 6')");
    if ((await h.evaluate("document.querySelectorAll('#inspector tbody tr').length")) !== 10) throw new Error('top 10 missing');
    const config = await h.text('#config-block');
    if (!config.includes('strategy (in snapshot)') || !config.includes('500')) throw new Error(`config block: ${config}`);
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

  await step('edit branch B strategy in the inspector (marked modified), fork, run both', async () => {
    await h.click('button[data-step="6"]');
    await h.waitFor('editor', "!!document.getElementById('edit-strategy')");
    await h.setSelect('#edit-strategy', 0);
    await h.waitFor('same', "document.getElementById('config-modified')?.textContent.startsWith('Same as the snapshot')");
    await h.setSelect('#edit-strategy', 1);
    await h.waitFor('modified', "document.getElementById('config-modified')?.textContent.startsWith('Modified')");
    await h.click('#fork-button');
    await h.waitFor('two branch columns', "document.querySelectorAll('#fork [data-branch]').length === 2");
    await h.click('#run-branches');
    await h.waitFor('both done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 60_000);
    await h.waitFor('sharing line', "!!document.getElementById('fork-sharing')");
    const b = await h.text('#fork [data-branch="fork-b"]');
    if (!b.includes('Thematic focus.')) throw new Error('branch B prompts missing');
    if ((await h.evaluate("document.querySelectorAll('#fork [data-branch] ol li').length")) < 20) throw new Error('top-10 lists or answers missing');
    return (await h.text('#fork-sharing')).trim();
  });

  await step('heatmap distinguishes shared and diverged chunks', async () => {
    await h.click('[data-branch-tab="fork-b"]');
    await h.waitFor('comparison legend', "document.getElementById('heatmap')?.textContent.includes('differs between branches')");
    const kinds = await h.evaluate("Object.fromEntries(['shared','diverged','diverged-changed','changed'].map(k => [k, document.querySelectorAll('#heatmap [data-kind=\"' + k + '\"]').length]))");
    if (kinds.shared === 0 || kinds.diverged + kinds['diverged-changed'] === 0) throw new Error(JSON.stringify(kinds));
    return JSON.stringify(kinds);
  });

  await screenshot(page, 'ui-after-fork');

  let imagePath = null;
  await step('save the main run at step 9 as an image and download it', async () => {
    await h.click('[data-branch-tab="main"]');
    await h.click('button[data-step="9"]');
    await h.waitFor('step 9 selected', "document.getElementById('export')?.textContent.includes('step 9')");
    await h.click('#export');
    await h.waitFor('download link', "!!document.getElementById('download')");
    await h.click('#download');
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
    await fresh.send('Page.navigate', { url });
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
    const imported = (await f.text('#imported')).match(/resumed in [^(]+/)?.[0];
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
      await h.click('#fork-button');
      await h.waitFor('forked', "document.querySelectorAll('#fork [data-branch]').length === 2");
      await h.click('#run-branches');
      await h.waitFor('branches done', "[...document.querySelectorAll('#fork [data-branch]')].every(c => c.textContent.includes('· done ·'))", 120_000);
      if ((await h.text('#run-label')) !== 'RECORDED') throw new Error('label');
      if (await h.text('#error')) throw new Error(`error banner: ${await h.text('#error')}`);
      return `\n    ${rows.join('\n    ')}`;
    });
  }

  await step('guided demo performs the real operations in order', async () => {
    await h.setSelect('#work-factor', 500);
    await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0') && document.getElementById('work-factor').value === '500'", 60_000);
    const done = [];
    for (const id of ['run', 'crash', 'race', 'proceed', 'fork', 'save']) {
      await h.waitFor(`demo ${id} button`, `!!document.getElementById('demo-${id}') && !document.getElementById('demo-${id}').disabled`, 60_000);
      await h.click(`#demo-${id}`);
      await h.waitFor(`demo ${id} done`, `document.querySelector('[data-demo-step="${id}"]')?.textContent.includes('✓')`, 180_000);
      done.push(id);
    }
    const transcript = await h.evaluate("document.querySelectorAll('#transcript li').length");
    return `${done.join(' → ')} done; transcript has ${transcript - 1} lines`;
  });

  await screenshot(page, 'ui-guided-demo');

  await step('limits and credit are stated; no "kilobyte" wording', async () => {
    const limits = await h.text('#limits');
    for (const needle of ['step boundaries', 'same agent module', 'lost on reload', 'Smalltalk-80']) if (!limits.includes(needle)) throw new Error(`missing: ${needle}`);
    if (/kilobyte/i.test(await h.evaluate('document.body.innerText'))) throw new Error('page says "kilobyte"');
  });

  page.ws.close();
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
