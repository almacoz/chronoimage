import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, BranchId, ExportedImage } from '../runtime/api.js';
import { bytes, ms } from './format.js';
import type { ReactNode } from 'react';
import { Help } from './Help.js';
import { useCopy } from './i18n.js';
import { Button, Notice, Stat } from './Panel.js';

const en = {
  branch: { main: 'main', 'fork-a': 'branch A', 'fork-b': 'branch B' } as Record<BranchId, string>,
  save: (branch: string, step: string) => `Save image of ${branch} · step ${step}`,
  saved: (branch: string, step: number) => `Saved: ${branch} · step ${step}`,
  started: (name: string) => `Download started: ${name}`,
  reload: "After a reload only the main branch's latest step survives (autosaved in this browser); earlier snapshots, forks, the Transcript and race results are lost. Save an image to keep more or to move it.",
  download: (name: string) => `Download ${name}`,
  resume: 'Resume from an image…',
  dropBefore: 'or drop a .chrono file',
  dropAfter: ' anywhere on this page, also in a private window.',
  imageLabel: 'portable image (gzip, measured)',
  imageHint: 'everything needed to resume: manifest, every non-zero chunk, effect-log prefix, and the agent module itself',
  deltaLabel: (branch: string, step: string, size: number) => `delta of ${branch} · step ${step} (changed chunks × ${size} B)`,
  deltaHint: 'what one step adds to the in-memory store; not the same thing as the image',
  chunksLabel: 'chunks in the image',
  chunks: (payload: number, zero: number) => `${payload} + ${zero} zero`,
  saveTime: 'save time',
  imported: (date: string, step: number, size: string, restore: ReactNode): ReactNode => (
    <>Resumed from an image saved {date} UTC at step {step}: {size}, every chunk and the module hash verified, then a fresh instance written and resumed in {restore} (measured here). Steps before {step} are not in the image.</>
  ),
  format: 'A .chrono file is one gzip stream: header (format version, agent module SHA-256, step, cursor, manifest), the agent module itself (format 2), every distinct non-zero 4 KiB chunk with its hash, the effect log up to the cursor, and a SHA-256 of all of it. Any changed byte or another format version is rejected and nothing changes. A module this page has not loaded is inspected and then waits for your confirmation; nothing from it runs before that. Files are signed by nothing: only open ones you trust.',
};
const es: typeof en = {
  branch: { main: 'principal', 'fork-a': 'rama A', 'fork-b': 'rama B' },
  save: (branch: string, step: string) => `Guardar imagen de ${branch} · paso ${step}`,
  saved: (branch: string, step: number) => `Guardada: ${branch} · paso ${step}`,
  started: (name: string) => `Descarga iniciada: ${name}`,
  reload: 'Tras recargar solo sobrevive el último paso de la rama principal (autoguardado en este navegador); los snapshots anteriores, las bifurcaciones, el Transcript y los resultados de la carrera se pierden. Guarda una imagen para conservar más o para moverla.',
  download: (name: string) => `Descargar ${name}`,
  resume: 'Reanudar desde una imagen…',
  dropBefore: 'o suelta un archivo .chrono',
  dropAfter: ' en cualquier parte de esta página, también en una ventana privada.',
  imageLabel: 'imagen portable (gzip, medida)',
  imageHint: 'todo lo necesario para reanudar: manifiesto, cada chunk no nulo, prefijo del registro de efectos y el propio módulo del agente',
  deltaLabel: (branch: string, step: string, size: number) => `delta de ${branch} · paso ${step} (chunks cambiados × ${size} B)`,
  deltaHint: 'lo que un paso agrega al almacén en memoria; no es lo mismo que la imagen',
  chunksLabel: 'chunks en la imagen',
  chunks: (payload: number, zero: number) => `${payload} + ${zero} nulos`,
  saveTime: 'tiempo de guardado',
  imported: (date: string, step: number, size: string, restore: ReactNode): ReactNode => (
    <>Reanudado desde una imagen guardada el {date} UTC en el paso {step}: {size}, con cada chunk y el hash del módulo verificados; luego se escribió una instancia nueva y se reanudó en {restore} (medido aquí). Los pasos anteriores al {step} no están en la imagen.</>
  ),
  format: 'Un archivo .chrono es un solo flujo gzip: encabezado (versión de formato, SHA-256 del módulo del agente, paso, cursor, manifiesto), el propio módulo del agente (formato 2), cada chunk no nulo distinto de 4 KiB con su hash, el registro de efectos hasta el cursor y un SHA-256 de todo. Cualquier byte cambiado u otra versión de formato se rechaza y nada cambia. Un módulo que esta página no ha cargado se inspecciona y espera tu confirmación; nada de él se ejecuta antes. Nada firma los archivos: abre solo los que sean de confianza.',
};
const COPY = { en, es };

/**
 * Save the selected snapshot as a portable .chrono image, or resume from one
 * (also by dropping the file anywhere on the page). Image size and per-step
 * delta are different numbers and are shown separately (Requirement 7.4).
 * The button saves the selected snapshot; everything else describes the
 * image actually saved (its branch and step), whatever is selected now.
 */
export type SavedImage = ExportedImage & { branch: BranchId };

export function ImagePanel({ state, branch, step, busy, exported, onExport, onImport }: {
  state: AppState;
  /** The selected snapshot, which the button would save. */
  branch: BranchId;
  step: number | null;
  busy: boolean;
  exported: SavedImage | null;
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
  // Which saved image's download was started (a new save clears it).
  const [startedFor, setStartedFor] = useState<SavedImage | null>(null);
  // Stats describe the saved image when there is one, otherwise the selection.
  const shownBranch = exported?.branch ?? branch;
  const shownStep = exported ? exported.step : step;
  const record = state.branches.find(b => b.id === shownBranch)?.records.filter(r => r.step === shownStep).at(-1) ?? null;
  const delta = record ? record.capture.dirtyChunkCount * state.chunkSize : null;

  return (
    <div className="space-y-4" id="image-panel">
      <div className="flex flex-wrap items-center gap-3">
        <Button id="export" variant="primary" disabled={busy || step === null} onClick={onExport}>{c.save(c.branch[branch], String(step ?? '—'))}</Button>
        {exported && href && (
          <>
            <span id="image-saved" className="text-sm text-body">{c.saved(c.branch[exported.branch], exported.step)}</span>
            <a id="download" href={href} download={exported.fileName} className="text-sm text-accent-300 underline" onClick={() => setStartedFor(exported)}>
              {c.download(exported.fileName)}
            </a>
            {startedFor === exported && <span id="download-started" role="status" className="text-xs text-ok-300">{c.started(exported.fileName)}</span>}
          </>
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
      <p id="reload-warning" className="ci-tone ci-tone-warn rounded-md border border-warn-600/50 bg-warn-950/40 px-3 py-2 text-xs text-warn-200">{c.reload}</p>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={c.imageLabel} value={exported ? bytes(exported.telemetry.imageBytes) : '—'} hint={c.imageHint} />
        <Stat label={c.deltaLabel(c.branch[shownBranch], String(shownStep ?? '—'), state.chunkSize)} value={bytes(delta)} hint={c.deltaHint} />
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
