// Page side of the Gate 2 browser harness: starts the Worker with the task
// from ?task=compute|restore and exposes the result in #out for
// scripts/gate2-browser.mjs to read.
const out = document.getElementById('out')!;
const task = new URLSearchParams(location.search).get('task') === 'restore' ? 'restore' : 'compute';
const worker = new Worker(new URL('./gate2.worker.ts', import.meta.url), { type: 'module' });
worker.onmessage = ({ data }) => {
  if (data.type === 'progress') out.textContent = `progress ${data.done}/${data.total}`;
  else if (data.type === 'done') out.textContent = `DONE\n${JSON.stringify(data)}`;
  else out.textContent = `ERROR ${data.message}`;
};
worker.onerror = event => {
  out.textContent = `ERROR ${event.message}`;
};
worker.postMessage({ task });
