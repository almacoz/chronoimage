import type { PendingModule } from '../runtime/api.js';
import { WASM_PAGE_BYTES } from '../runtime/moduleInspect.js';
import { bytes } from './format.js';
import { useCopy } from './i18n.js';
import { Button, Notice } from './Panel.js';
const en = {
  title: 'This image carries its own agent module',
  intro: 'The file holds a WebAssembly module that is not the one this page loaded. Nothing has been run. Confirm to run it, or cancel and nothing changes.',
  fromAutosave: 'It belongs to the run autosaved in this browser.',
  hashLabel: 'module SHA-256',
  sizeLabel: 'module size',
  memoryLabel: 'memory it declares',
  memoryValue: (pages: number, size: string) => `${size} fixed (${pages} pages)`,
  imageLabel: 'image',
  imageValue: (step: number, date: string, size: string) => `step ${step} · saved ${date} UTC · ${size}`,
  checked: 'It was inspected before this notice: it has no imports, so it cannot reach the network, the page, storage or the API key, and no start function, so it runs nothing until you confirm.',
  cpu: 'It can still use the CPU without limit. If the tab stops responding, close it.',
  unsigned: 'Images are not signed. Open only files from a source you trust.',
  live: 'Recorded answers belong to the bundled agent, so this module runs only with Live on, and the proxy forwards only the questions the bundled agent asks.',
  confirm: 'Confirm and run this module',
  cancel: 'Cancel',
};
const es: typeof en = {
  title: 'Esta imagen trae su propio módulo del agente',
  intro: 'El archivo contiene un módulo WebAssembly que no es el que cargó esta página. No se ha ejecutado nada. Confirma para ejecutarlo, o cancela y nada cambia.',
  fromAutosave: 'Pertenece a la ejecución autoguardada en este navegador.',
  hashLabel: 'SHA-256 del módulo',
  sizeLabel: 'tamaño del módulo',
  memoryLabel: 'memoria que declara',
  memoryValue: (pages: number, size: string) => `${size} fija (${pages} páginas)`,
  imageLabel: 'imagen',
  imageValue: (step: number, date: string, size: string) => `paso ${step} · guardada ${date} UTC · ${size}`,
  checked: 'Se inspeccionó antes de este aviso: no tiene imports, así que no puede alcanzar la red, la página, el almacenamiento ni la clave de la API, y no tiene función de inicio, así que no ejecuta nada hasta que confirmes.',
  cpu: 'Aun así puede usar la CPU sin límite. Si la pestaña deja de responder, ciérrala.',
  unsigned: 'Las imágenes no están firmadas. Abre solo archivos de una fuente de confianza.',
  live: 'Las respuestas grabadas son del agente incluido, así que este módulo solo corre con el modo en vivo activado, y el proxy solo reenvía las preguntas que hace el agente incluido.',
  confirm: 'Confirmar y ejecutar este módulo',
  cancel: 'Cancelar',
};
const COPY = { en, es };
/**
 * Consent for running a WebAssembly module that came inside a file. It is the only place a module
 * from a file is announced, and nothing about it has run when it is shown: the Worker has read and
 * statically inspected it, nothing more. The numbers are what the file declares (the memory size is
 * derived from the module's own memory declaration); none is measured here.
 */
export function ModuleConsent({ pending, busy, onConfirm, onCancel }: {
  pending: PendingModule;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const c = useCopy(COPY);
  return (
    <Notice id="module-consent" tone="warn">
      <div className="space-y-3">
        <div className="font-semibold text-strong">{c.title}</div>
        <p className="text-xs">{c.intro}{pending.source === 'autosave' && ` ${c.fromAutosave}`}</p>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-faint">{c.hashLabel}</dt>
          <dd id="module-consent-hash" className="font-mono text-strong [overflow-wrap:anywhere]">{pending.moduleSha256}</dd>
          <dt className="text-faint">{c.sizeLabel}</dt>
          <dd id="module-consent-size" className="font-mono text-strong">{bytes(pending.moduleBytes)}</dd>
          <dt className="text-faint">{c.memoryLabel}</dt>
          <dd className="font-mono text-strong">{c.memoryValue(pending.memoryPages, bytes(pending.memoryPages * WASM_PAGE_BYTES))}</dd>
          <dt className="text-faint">{c.imageLabel}</dt>
          <dd className="font-mono text-strong">{c.imageValue(pending.step, pending.createdAt.slice(0, 19).replace('T', ' '), bytes(pending.imageBytes))}</dd>
        </dl>
        <p className="text-xs">{c.checked}</p>
        <p className="text-xs">{c.cpu}</p>
        <p className="text-xs">{c.unsigned}</p>
        <p className="text-xs">{c.live}</p>
        <div className="flex flex-wrap gap-2">
          <Button id="module-confirm" variant="primary" disabled={busy} onClick={onConfirm}>{c.confirm}</Button>
          <Button id="module-cancel" disabled={busy} onClick={onCancel}>{c.cancel}</Button>
        </div>
      </div>
    </Notice>
  );
}
