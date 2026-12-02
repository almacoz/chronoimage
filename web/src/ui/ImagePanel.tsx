import { useEffect, useMemo, useRef } from 'react';
import type { AppState, BranchId, ExportedImage } from '../runtime/api.js';
import { bytes, ms } from './format.js';
import { Help } from './Help.js';
import { Button, Notice, Stat } from './Panel.js';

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
        <Button id="export" variant="primary" disabled={busy || step === null} onClick={onExport}>Save image of step {step ?? '—'}</Button>
        {exported && href && (
          <a id="download" href={href} download={exported.fileName} className="text-sm text-accent-300 underline">
            Download {exported.fileName}
          </a>
        )}
        <Button id="import" disabled={busy} onClick={() => input.current?.click()}>Resume from an image…</Button>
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
        <span className="text-xs text-faint">or drop a .chrono file<Help term="image" label="a .chrono image" /> anywhere on this page, also in a private window.</span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="portable image (gzip, measured)" value={exported ? bytes(exported.telemetry.imageBytes) : '—'} hint="everything needed to resume: manifest, every non-zero chunk, effect-log prefix, module hash" />
        <Stat label={`delta of step ${step ?? '—'} (changed chunks × ${state.chunkSize} B)`} value={bytes(delta)} hint="what one step adds to the in-memory store; not the same thing as the image" />
        <Stat label="chunks in the image" value={exported ? `${exported.telemetry.payloadChunks} + ${exported.telemetry.zeroChunks} zero` : '—'} />
        <Stat label="save time" value={exported ? ms(exported.telemetry.timeMs) : '—'} />
      </div>

      {state.imported && (
        <Notice id="imported">
          Resumed from an image saved {state.imported.createdAt.slice(0, 19).replace('T', ' ')} UTC at step {state.imported.step}: {bytes(state.imported.imageBytes)}, every chunk and the module hash verified, then
          {' '}a fresh instance written and resumed in <strong>{ms(state.imported.restoreMs, 2)}</strong> (measured here). Steps before {state.imported.step} are not in the image.
        </Notice>
      )}
      <p className="text-xs text-faint">
        A .chrono file is one gzip stream: header (format version, agent module SHA-256, step, cursor, manifest), every distinct non-zero 4 KiB chunk with its hash, the effect log up to the cursor,
        and a SHA-256 of all of it. Any changed byte, a different agent module or another format version is rejected and nothing changes.
      </p>
    </div>
  );
}
