import type { BranchId, TranscriptEntry } from '../runtime/api.js';
import { bytes, ms } from './format.js';
import { runtimeText, type Lang } from './i18n.js';

const BRANCH: Record<Lang, Record<BranchId, string>> = {
  en: { main: 'main', 'fork-a': 'A', 'fork-b': 'B' },
  es: { main: 'principal', 'fork-a': 'A', 'fork-b': 'B' },
};

type Tone = 'plain' | 'event' | 'error';

/** One Transcript line. Numbers are as measured; only the wording is translated. */
export function describeEntry(entry: TranscriptEntry, lang: Lang = 'en'): { text: string; tone: Tone } {
  const es = lang === 'es';
  const b = BRANCH[lang];
  switch (entry.kind) {
    case 'boot':
      return { text: es ? `nueva ejecución · work factor ${entry.workFactor} · ${entry.mode === 'live' ? 'en vivo' : 'grabado'}` : `new run · work factor ${entry.workFactor} · ${entry.mode}`, tone: 'event' };
    case 'step': {
      const source = entry.effect ? (entry.effect.source === 'log' ? (es ? 'repetida' : 'replayed') : es ? (entry.effect.origin === 'live' ? 'en vivo' : 'grabada') : entry.effect.origin) : '';
      const effect = entry.effect ? (es ? ` · respuesta ${entry.effect.seq} ${source}` : ` · answer ${entry.effect.seq} ${source}`) : '';
      const label = entry.final ? (es ? 'respuesta final' : 'final answer') : es ? `paso ${entry.step}` : `step ${entry.step}`;
      return {
        text: es
          ? `${b[entry.branch]} ${label} · cómputo ${ms(entry.computeMs)} · captura ${ms(entry.captureMs)} · ${entry.changedChunks} chunks (${bytes(entry.changedBytes)}) cambiados${effect}`
          : `${b[entry.branch]} ${label} · compute ${ms(entry.computeMs)} · capture ${ms(entry.captureMs)} · ${entry.changedChunks} chunks (${bytes(entry.changedBytes)}) changed${effect}`,
        tone: 'plain',
      };
    }
    case 'crash':
      return { text: es ? `fallo: instancia viva descartada en el paso ${entry.step}` : `crash: live instance discarded at step ${entry.step}`, tone: 'error' };
    case 'race': {
      const m = entry.medians;
      return {
        text: es
          ? `carrera al paso ${entry.step} (n=${entry.repetitions}): frío ${ms(m.cold)}, repetición ${ms(m.replay)}, restauración ${ms(m.restore, 2)} · ${entry.hashFailures} hashes distintos`
          : `race to step ${entry.step} (n=${entry.repetitions}): cold ${ms(m.cold)}, replay ${ms(m.replay)}, restore ${ms(m.restore, 2)} · ${entry.hashFailures} hash mismatches`,
        tone: 'event',
      };
    }
    case 'restore':
      return { text: es ? `snapshot ${entry.step} restaurado en una instancia nueva en ${ms(entry.restoreMs, 2)}` : `restored snapshot ${entry.step} into a fresh instance in ${ms(entry.restoreMs, 2)}`, tone: 'event' };
    case 'fork':
      return {
        text: es
          ? `bifurcación en el paso ${entry.step}: A strategy ${entry.strategies[0]}, work factor ${entry.workFactors[0]}; B strategy ${entry.strategies[1]}, work factor ${entry.workFactors[1]}`
          : `fork at step ${entry.step}: A strategy ${entry.strategies[0]}, work factor ${entry.workFactors[0]}; B strategy ${entry.strategies[1]}, work factor ${entry.workFactors[1]}`,
        tone: 'event',
      };
    case 'export':
      return { text: es ? `imagen guardada de ${b[entry.branch]} paso ${entry.step}: ${bytes(entry.imageBytes)} en ${ms(entry.timeMs)}` : `saved image of ${b[entry.branch]} step ${entry.step}: ${bytes(entry.imageBytes)} in ${ms(entry.timeMs)}`, tone: 'event' };
    case 'import':
      return { text: es ? `reanudado desde una imagen en el paso ${entry.step}: ${bytes(entry.imageBytes)}, verificada y restaurada en ${ms(entry.restoreMs, 2)}` : `resumed from image at step ${entry.step}: ${bytes(entry.imageBytes)}, verified and restored in ${ms(entry.restoreMs, 2)}`, tone: 'event' };
    case 'mode': {
      const mode = es ? (entry.mode === 'live' ? 'en vivo' : 'grabado') : entry.mode;
      return { text: `${es ? 'modo' : 'mode'} ${mode}${entry.reason ? `: ${runtimeText(lang, entry.reason)}` : ''}`, tone: entry.reason ? 'error' : 'event' };
    }
    case 'edit': {
      const chunks = es ? `${entry.changedChunks} chunk${entry.changedChunks === 1 ? '' : 's'} cambiado${entry.changedChunks === 1 ? '' : 's'}` : `${entry.changedChunks} chunk${entry.changedChunks === 1 ? '' : 's'} changed`;
      return {
        text: es
          ? `edición en vivo en ${b[entry.branch]} en el paso ${entry.step}: "${entry.term}" ${entry.field} ${entry.from} → ${entry.to} · recapturado en ${ms(entry.captureMs)}, ${chunks}`
          : `live edit on ${b[entry.branch]} at step ${entry.step}: "${entry.term}" ${entry.field} ${entry.from} → ${entry.to} · re-captured in ${ms(entry.captureMs)}, ${chunks}`,
        tone: 'event',
      };
    }
    case 'module': {
      const hash = `sha256 ${entry.sha256.slice(0, 12)}`;
      const action = {
        found: es ? 'módulo encontrado en una imagen' : 'module found in an image',
        confirmed: es ? 'módulo de una imagen aceptado' : 'module from an image accepted',
        cancelled: es ? 'módulo de una imagen rechazado' : 'module from an image declined',
      }[entry.action];
      return { text: `${action}: ${hash} (${bytes(entry.bytes)})`, tone: entry.action === 'cancelled' ? 'plain' : 'event' };
    }
    case 'error':
      return { text: `${entry.name}: ${entry.message}`, tone: 'error' };
  }
}
