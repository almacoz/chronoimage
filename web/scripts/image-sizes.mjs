// Image sizes, format version 1 against version 2 (spec 2, Task 14), measured in Chrome.
//
// The same snapshot is taken twice inside one browser run, so the only difference is the module:
//   v1  the autosave record of the bundled agent (autosave embeds the module only for a foreign one),
//       read from IndexedDB, size = the record's bytes
//   v2  a manual save through the page's "Save image" button (it always carries the module),
//       size = the file's bytes
// Each file is gunzipped here and its header read, so "version 1, no module" and "version 2, module of N bytes"
// are checked on the files themselves and are not assumed. Production build, headless Chrome, a fresh browser
// context per run, work factor 500, Recorded mode. Prints what it measured; nothing is estimated and nothing is
// written to a file.
//   node scripts/image-sizes.mjs          SIZE_RUNS (default 3) runs per step
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { build, preview } from 'vite';
import { connect, pageHelpers, sleep } from './cdp.mjs';
const RUNS = Number(process.env.SIZE_RUNS ?? 3);
const STEPS = [1, 9, 13];
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9352;
const outDir = mkdtempSync(join(tmpdir(), 'image-sizes-build-'));
const profile = mkdtempSync(join(tmpdir(), 'image-sizes-profile-'));
const kib = bytes => `${(bytes / 1024).toFixed(1)} KiB`;
const headerOf = file => { const body = gunzipSync(file); return JSON.parse(body.subarray(4, 4 + body.readUInt32LE(0)).toString('utf8')); };
const range = values => (Math.min(...values) === Math.max(...values) ? `${Math.min(...values)}` : `${Math.min(...values)} to ${Math.max(...values)}`);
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
  const moduleBytes = readFileSync(new URL('../public/agent.wasm', import.meta.url));
  async function measure(n) {
    const { result: { browserContextId } } = await browser.send('Target.createBrowserContext', {});
    const { result: { targetId } } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find(t => t.id === targetId);
    const pg = await connect(target.webSocketDebuggerUrl, `size-${n}`);
    const h = pageHelpers(pg);
    await pg.send('Runtime.enable');
    await pg.send('Page.navigate', { url });
    await h.waitFor('ready', "document.getElementById('status')?.textContent.includes('Main run: ready, step 0')");
    if (n === 13) {
      await h.click('#run');
      await h.waitFor('done', "document.getElementById('status')?.textContent.includes('done, final answer stored')", 120_000);
    } else {
      for (let i = 1; i <= n; i++) {
        await h.click('#step');
        await h.waitFor(`step ${i}`, `document.getElementById('status')?.textContent.includes('ready, step ${i}')`);
      }
    }
    await h.waitFor(`autosaved step ${n}`, `/saved step ${n} at/.test(document.getElementById('autosave-status')?.textContent ?? '') && !/saving/.test(document.getElementById('autosave-status')?.textContent ?? '')`, 30_000);
    const idbB64 = await h.evaluate(`(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('chronoimage'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const value = await new Promise((res, rej) => { const q = db.transaction('autosave').objectStore('autosave').get('autosave'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      db.close();
      let s = ''; for (const x of value.image) s += String.fromCharCode(x);
      return btoa(s);
    })()`);
    const v1 = Buffer.from(idbB64, 'base64');
    await h.evaluate("document.querySelector('#image-section > details').open = true");
    await h.click(`button[data-step="${n}"]`);
    await h.waitFor(`export enabled at step ${n}`, `!document.getElementById('export').disabled && document.getElementById('export').textContent.endsWith('step ${n}')`, 15_000);
    await h.click('#export');
    await h.waitFor('image saved', `document.getElementById('image-saved')?.textContent === 'Saved: main · step ${n}'`);
    const v2b64 = await h.evaluate("(async () => { const r = await fetch(document.getElementById('download').href); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); })()");
    const v2 = Buffer.from(v2b64, 'base64');
    const h1 = headerOf(v1);
    const h2 = headerOf(v2);
    if (h1.step !== n || h2.step !== n) throw new Error(`step mismatch: ${h1.step} / ${h2.step} / ${n}`);
    if (h1.version !== 1 || h1.module) throw new Error(`the autosave record is not a version 1 image without a module: ${JSON.stringify({ version: h1.version, module: h1.module })}`);
    if (h2.version !== 2 || h2.module?.bytes !== moduleBytes.length) throw new Error(`the manual save is not a version 2 image with the module: ${JSON.stringify({ version: h2.version, module: h2.module })}`);
    pg.ws.close();
    await browser.send('Target.disposeBrowserContext', { browserContextId });
    return { v1: v1.length, v2: v2.length };
  }
  console.log(`Image sizes in Chrome (${version.Browser}), production build, work factor 500, Recorded, n = ${RUNS} fresh runs per step.`);
  const rows = [];
  for (const n of STEPS) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await measure(n));
    rows.push({ n, v1: runs.map(r => r.v1), v2: runs.map(r => r.v2), diff: runs.map(r => r.v2 - r.v1) });
  }
  console.log('step | version 1 (no module), bytes | version 2 (with module), bytes | difference, bytes');
  for (const r of rows) console.log(`${String(r.n).padStart(4)} | ${range(r.v1)} (${kib(Math.min(...r.v1))}) | ${range(r.v2)} (${kib(Math.min(...r.v2))}) | ${range(r.diff)}`);
  console.log(`agent.wasm: ${moduleBytes.length} bytes raw (${kib(moduleBytes.length)}); gzip of the module on its own with Node's zlib: ${gzipSync(moduleBytes).length} bytes (${kib(gzipSync(moduleBytes).length)}), which is not the same as its share inside the image's stream.`);
  console.log('Each file was gunzipped and its header read: every v1 above has version 1 and no module, every v2 has version 2 and a module of the size above.');
} finally {
  chrome?.kill();
  await server?.close();
  await sleep(300);
  for (const dir of [outDir, profile]) rmSync(dir, { recursive: true, force: true });
}
