import { useEffect, useMemo, useRef } from 'react';
import type { AppState, BranchId, ExportedImage } from '../runtime/api.js';
import { bytes, ms } from './format.js';
import type { ReactNode } from 'react';
import { Help } from './Help.js';
import { useCopy } from './i18n.js';
import { Button, Notice, Stat } from './Panel.js';

const en = {
  save: (step: string) => `Save image of step ${step}`,
  download: (name: string) => `Download ${name}`,
  resume: 'Resume from an image…',
  dropBefore: 'or drop a .chrono file',
  dropAfter: ' anywhere on this page, also in a private window.',
  imageLabel: 'portable image (gzip, measured)',
  imageHint: 'everything needed to resume: manifest, every non-zero chunk, effect-log prefix, module hash',
  deltaLabel: (step: string, size: number) => `delta of step ${step} (changed chunks × ${size} B)`,
  deltaHint: 'what one step adds to the in-memory store; not the same thing as the image',
  chunksLabel: 'chunks in the image',
  chunks: (payload: number, zero: number) => `${payload} + ${zero} zero`,
  saveTime: 'save time',
  imported: (date: string, step: number, size: string, restore: ReactNode): ReactNode => (
    <>Resumed from an image saved {date} UTC at step {step}: {size}, every chunk and the module hash verified, then a fresh instance written and resumed in {restore} (measured here). Steps before {step} are not in the image.</>
  ),
  format: 'A .chrono file is one gzip stream: header (format version, agent module SHA-256, step, cursor, manifest), every distinct non-zero 4 KiB chunk with its hash, the effect log up to the cursor, and a SHA-256 of all of it. Any changed byte, a different agent module or another format version is rejected and nothing changes.',
};
const es: typeof en = {
  save: (step: string) => `Guardar imagen del paso ${step}`,
  download: (name: string) => `Descargar ${name}`,
  resume: 'Reanudar desde una imagen…',
  dropBefore: 'o suelta un archivo .chrono',
  dropAfter: ' en cualquier parte de esta página, también en una ventana privada.',
  imageLabel: 'imagen portable (gzip, medida)',
  imageHint: 'todo lo necesario para reanudar: manifiesto, cada chunk no nulo, prefijo del registro de efectos, hash del módulo',
  deltaLabel: (step: string, size: number) => `delta del paso ${step} (chunks cambiados × ${size} B)`,
  deltaHint: 'lo que un paso agrega al almacén en memoria; no es lo mismo que la imagen',
  chunksLabel: 'chunks en la imagen',
  chunks: (payload: number, zero: number) => `${payload} + ${zero} nulos`,
  saveTime: 'tiempo de guardado',
  imported: (date: string, step: number, size: string, restore: ReactNode): ReactNode => (
    <>Reanudado desde una imagen guardada el {date} UTC en el paso {step}: {size}, con cada chunk y el hash del módulo verificados; luego se escribió una instancia nueva y se reanudó en {restore} (medido aquí). Los pasos anteriores al {step} no están en la imagen.</>
  ),
  format: 'Un archivo .chrono es un solo flujo gzip: encabezado (versión de formato, SHA-256 del módulo del agente, paso, cursor, manifiesto), cada chunk no nulo distinto de 4 KiB con su hash, el registro de efectos hasta el cursor y un SHA-256 de todo. Cualquier byte cambiado, otro módulo del agente u otra versión de formato se rechaza y nada cambia.',
};
const COPY = { en, es };

/**
 * Save the selected snapshot as a portable .chrono image, or resume from one
 * (also by dropping the file anywhere on the page). Image size and per-step
 * delta are different numbers and are shown separately (Requirement 7.4).
 */
export function ImagePanel({ state, branch, step, busy, exported, onExport, onImport }: {
  state: AppState;
  branch: BranchId;
  step: number | null;
  busy: boolean;
  exported: ExportedImage | null;
  onExport: () => void;
  onImport: (file: File) => void;
}) {
  const c = useCopy(COPY);
  const input = useRef<HTMLInputElement | null>(null);
  const href = useMemo(
    () => (exported ? URL.createObjectURL(new Blob([exported.bytes.slice().buffer], { type: 'application/octet-stream' })) : null),
    [exported],
  );
  useEffect(() => () => {
    if (href) URL.revokeObjectURL(href);
  }, [href]);
  const record = state.branches.find(b => b.id === branch)?.records.filter(r => r.step === step).at(-1) ?? null;
  const delta = record ? record.capture.dirtyChunkCount * state.chunkSize : null;

  return (
    <div className="space-y-4" id="image-panel">
      <div className="flex flex-wrap items-center gap-3">
        <Button id="export" variant="primary" disabled={busy || step === null} onClick={onExport}>{c.save(String(step ?? '—'))}</Button>
        {exported && href && (
          <a id="download" href={href} download={exported.fileName} className="text-sm text-accent-300 underline">
            {c.download(exported.fileName)}
          </a>
        )}
        <Button id="import" disabled={busy} onClick={() => input.current?.click()}>{c.resume}</Button>
        <input
          ref={input}
          id="image-file"
          type="file"
          accept=".chrono,application/octet-stream"
          className="hidden"
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) onImport(file);
            e.target.value = '';
          }}
        />
        <span className="text-xs text-faint">{c.dropBefore}<Help term="image" />{c.dropAfter}</span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={c.imageLabel} value={exported ? bytes(exported.telemetry.imageBytes) : '—'} hint={c.imageHint} />
        <Stat label={c.deltaLabel(String(step ?? '—'), state.chunkSize)} value={bytes(delta)} hint={c.deltaHint} />
        <Stat label={c.chunksLabel} value={exported ? c.chunks(exported.telemetry.payloadChunks, exported.telemetry.zeroChunks) : '—'} />
        <Stat label={c.saveTime} value={exported ? ms(exported.telemetry.timeMs) : '—'} />
      </div>

      {state.imported && (
        <Notice id="imported">
          {c.imported(state.imported.createdAt.slice(0, 19).replace('T', ' '), state.imported.step, bytes(state.imported.imageBytes), <strong>{ms(state.imported.restoreMs, 2)}</strong>)}
        </Notice>
      )}
      <p className="text-xs text-faint">{c.format}</p>
    </div>
  );
}
