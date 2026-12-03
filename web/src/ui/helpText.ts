import { CHUNK_SIZE } from '../engine/chunk.js';
import { DEFAULT_WORK_FACTOR } from '../runtime/defaults.js';
import type { Lang } from './i18n.js';

const KIB = `${CHUNK_SIZE / 1024} KiB`;

const en = {
  text: 'Frankenstein by Mary Shelley (1831 edition, public domain), split into 12 segments and compiled into the agent. One segment per step.',
  snapshot: `The agent's whole memory after a step, kept as one SHA-256 per ${KIB} chunk. Only chunks not already stored add bytes.`,
  chunk: `A ${KIB} slice of the agent's memory, named by its SHA-256. Identical chunks are stored once and shared by snapshots and branches.`,
  heatmap: `One cell per ${KIB} chunk, read from snapshot manifests. The legend says which cells changed in the step or differ between branches.`,
  cold: 'Redo steps 1..N on a fresh instance. The race serves the answers this run already got; a real restart would ask the LLM again.',
  replay: 'Redo steps 1..N on a fresh instance, feeding back each logged LLM answer after checking its request hash. No LLM call.',
  restore: 'Write every chunk of snapshot N into a fresh instance and continue from there. No step is re-run and no LLM call is made.',
  fork: 'Two new instances restored from one snapshot. They share chunks until they write different bytes; B can get an edited config.',
  config: "Two numbers in the agent's memory: strategy and work_factor. The agent reads them at every step, so an edit changes what follows.",
  workFactor: `Propagation rounds per step: more rounds, more compute. Answers were recorded at ${DEFAULT_WORK_FACTOR}; other values may ask unrecorded questions.`,
  mode: 'Recorded serves real LLM answers captured once from the provider, with no network. Live asks the provider via /api/llm and spends credit.',
  image: 'One gzip file: snapshot, chunks, effect log and the agent module, sealed by a SHA-256. A changed byte is rejected. Not signed.',
  module: 'SHA-256 of the module the main run executes: agent.wasm, or one from an image you confirmed. A snapshot restores only into its own module.',
  liveEdit: "As in Smalltalk-80's Inspector: write a new value into the running agent's memory between steps. It continues from there, no restart.",
  derived: 'Computed from values stored with each recorded answer (latency, tokens, cost), not measured in this browser now.',
};

export type HelpTerm = keyof typeof en;

const es: Record<HelpTerm, string> = {
  text: 'Frankenstein de Mary Shelley (edición de 1831, dominio público), en 12 segmentos compilados en el agente. Un segmento por paso.',
  snapshot: `Toda la memoria del agente tras un paso, guardada como un SHA-256 por chunk de ${KIB}. Solo suman bytes los chunks nuevos.`,
  chunk: `Un trozo de ${KIB} de la memoria, nombrado por su SHA-256. Los chunks idénticos se guardan una vez; snapshots y ramas los comparten.`,
  heatmap: `Una celda por chunk de ${KIB}, leída de los manifiestos. La leyenda indica qué celdas cambiaron en el paso o difieren entre ramas.`,
  cold: 'Rehace los pasos 1..N en una instancia nueva. La carrera usa las respuestas ya obtenidas; un reinicio real volvería a preguntar al LLM.',
  replay: 'Rehace los pasos 1..N en una instancia nueva y devuelve cada respuesta del registro tras verificar el hash de la petición. Sin LLM.',
  restore: 'Escribe todos los chunks del snapshot N en una instancia nueva y sigue desde ahí. No repite ningún paso ni llama al LLM.',
  fork: 'Dos instancias nuevas restauradas desde un snapshot. Comparten chunks hasta que escriben bytes distintos; B puede recibir otra config.',
  config: 'Dos números en la memoria del agente: strategy y work_factor. El agente los lee en cada paso, así que editarlos cambia lo que sigue.',
  workFactor: `Rondas de propagación por paso: más rondas, más cómputo. Se grabó con ${DEFAULT_WORK_FACTOR}; otros valores pueden hacer preguntas no grabadas.`,
  mode: 'Grabado sirve respuestas reales del LLM capturadas una vez, sin red. En vivo pregunta al proveedor vía /api/llm y gasta crédito.',
  image: 'Un archivo gzip: snapshot, chunks, registro de efectos y módulo del agente, sellado con SHA-256. Un byte cambiado se rechaza. No va firmado.',
  module: 'SHA-256 del módulo de la corrida principal: agent.wasm, o uno de una imagen que confirmaste. Un snapshot solo se restaura en su módulo.',
  liveEdit: 'Como en el Inspector de Smalltalk-80: escribe un valor nuevo en la memoria del agente entre pasos. Sigue desde ahí, sin reiniciar.',
  derived: 'Calculado con los valores guardados con cada respuesta grabada (latencia, tokens, costo), no medido ahora en este navegador.',
};

/**
 * Tooltip texts, at most 140 characters each in both languages
 * (helpText.test.ts). Each one states only what the code does or what was
 * measured; no numbers beyond fixed constants of the module.
 */
export const HELP: Record<Lang, Record<HelpTerm, string>> = { en, es };

/** What the "?" button explains, for its accessible name ("What is …?"). */
export const HELP_LABEL: Record<Lang, Record<HelpTerm, string>> = {
  en: {
    text: 'the text the agent reads', snapshot: 'a snapshot', chunk: 'a chunk', heatmap: 'the memory heatmap', cold: 'cold restart',
    replay: 'journal replay', restore: 'chronoimage restore', fork: 'a fork', config: 'the config block', workFactor: 'the work factor',
    mode: 'Recorded versus Live', image: 'a .chrono image', module: 'the module hash', liveEdit: 'a live edit', derived: 'derived from recorded values',
  },
  es: {
    text: 'el texto que lee el agente', snapshot: 'un snapshot', chunk: 'un chunk', heatmap: 'el mapa de memoria', cold: 'el reinicio en frío',
    replay: 'la repetición del registro', restore: 'la restauración ChronoImage', fork: 'una bifurcación', config: 'el config block', workFactor: 'el work factor',
    mode: 'Grabado frente a En vivo', image: 'una imagen .chrono', module: 'el hash del módulo', liveEdit: 'una edición en vivo', derived: 'derivado de valores grabados',
  },
};
