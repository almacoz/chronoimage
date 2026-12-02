// Shared Chrome DevTools Protocol helpers for scripts/ui-check.mjs and scripts/visual.mjs.
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Collects console errors, warnings and exceptions from every connected target. */
export const problems = [];

export async function connect(wsUrl, label) {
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

export function pageHelpers({ send }) {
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

