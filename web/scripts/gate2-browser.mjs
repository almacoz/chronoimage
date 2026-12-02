// Gate 2, browser half: npm run gate2:browser [-- compute|restore] (default compute).
// Builds bench/gate2.html with the production config into a temp dir, serves
// it with `vite preview`, opens it in headless Chrome over the DevTools
// protocol and prints the measured table. Set CHROME to override the binary.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';

const TASK = process.argv[2] === 'restore' ? 'restore' : 'compute';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9334;
const TIMEOUT_MS = 15 * 60_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const outDir = mkdtempSync(join(tmpdir(), 'chrono-gate2-build-'));
const profile = mkdtempSync(join(tmpdir(), 'chrono-gate2-profile-'));
let server;
let chrome;
try {
  await build({ logLevel: 'warn', build: { outDir, emptyOutDir: true, rollupOptions: { input: 'bench/gate2.html' } } });
  server = await preview({ preview: { port: 0, strictPort: false }, build: { outDir }, logLevel: 'warn' });
  const base = server.resolvedUrls.local[0];
  const url = new URL(`bench/gate2.html?task=${TASK}`, base).href;

  chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let targets = [];
  for (let i = 0; i < 100 && targets.length === 0; i++) {
    try { targets = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).filter(t => t.type === 'page'); } catch { /* not up yet */ }
    if (targets.length === 0) await sleep(200);
  }
  if (targets.length === 0) throw new Error('Chrome did not expose a page target');

  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  const send = (method, params = {}) => new Promise(resolve => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const read = async () => (await send('Runtime.evaluate', { expression: "document.getElementById('out')?.textContent ?? ''", returnByValue: true })).result?.result?.value ?? '';

  await send('Runtime.enable');
  await send('Page.navigate', { url });
  const started = Date.now();
  let text = '';
  let lastProgress = '';
  while (Date.now() - started < TIMEOUT_MS) {
    await sleep(1000);
    text = await read();
    if (text.startsWith('DONE') || text.startsWith('ERROR')) break;
    if (text !== lastProgress) { process.stderr.write(`\r${text}   `); lastProgress = text; }
  }
  process.stderr.write('\n');
  ws.close();
  if (!text.startsWith('DONE')) throw new Error(text || 'timed out');

  const result = JSON.parse(text.slice('DONE\n'.length));
  const rawPath = join(tmpdir(), `gate2_browser_${TASK}.json`);
  writeFileSync(rawPath, JSON.stringify(result));
  console.log(`${result.env.userAgent}`);
  console.log(`cores=${result.env.hardwareConcurrency} crossOriginIsolated=${result.env.crossOriginIsolated} timer resolution observed=${result.env.timerResolutionMs} ms`);
  console.log(`production build, module Worker, ${result.header}`);
  console.log(result.table);
  console.log(`raw samples: ${rawPath}`);
} finally {
  chrome?.kill();
  await server?.close();
  await sleep(300);
  rmSync(outDir, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}
