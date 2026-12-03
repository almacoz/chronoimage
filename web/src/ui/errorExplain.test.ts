import { describe, expect, it } from 'vitest';
import { explainError } from './errorExplain.js';
// The messages are the real ones the runtime raised after opening an image of step 6 (measured), not invented ones.
const FORK = 'This run starts at step 6 (resumed from an image), so there is no snapshot at step 3 to fork from; use step 6 or later.';
const CHECK = 'This run starts at step 6 (resumed from an image), so there is no snapshot at step 3 to check a fork from; use step 6 or later.';
describe('errors in plain words', () => {
  it('never puts the technical name in the sentence or the button, and keeps it in the detail', () => {
    for (const lang of ['en', 'es'] as const) {
      for (const [name, message] of [['InvalidAction', 'No snapshot for step 3'], ['InvalidAction', FORK], ['IntegrityError', 'Compressed data hash does not match'], ['ImageFormat', 'x'], ['VersionMismatch', 'x'], ['ModuleMismatch', 'x'], ['ModuleRejected', 'x'], ['LiveUnavailable', 'x'], ['PromptNotAllowed', 'x'], ['NonDeterminismDetected', 'x'], ['GuestError', 'x'], ['SomethingNew', 'whatever']] as const) {
        const e = explainError({ name, message }, lang);
        expect(e.text, `${lang} ${name}`).not.toContain(name);
        expect(e.text).not.toMatch(/InvalidAction|IntegrityError|ModuleRejected|LiveRequired|[A-Za-z]+Error\b/);
        expect(e.action?.label ?? '').not.toContain(name);
        expect(e.detail).toBe(`${name}: ${message}`);
        expect(e.text.length).toBeGreaterThan(20);
      }
    }
  });
  it('a step with no copy after opening an image: says why and offers to start from zero', () => {
    const e = explainError({ name: 'InvalidAction', message: 'No snapshot for step 3' }, 'en');
    expect(e.text).toContain('There is no saved copy of step 3 to go back to.');
    expect(e.action).toEqual({ id: 'new-run', label: 'Start from zero' });
    expect(explainError({ name: 'InvalidAction', message: 'No snapshot for step 3' }, 'es').action).toEqual({ id: 'new-run', label: 'Empezar desde cero' });
  });
  it('a fork before the image\'s step: the steps and the way out, from the real message', () => {
    const e = explainError({ name: 'InvalidAction', message: FORK }, 'en');
    expect(e.text).toBe('You cannot fork at step 3: this run begins at step 6 because it came from an image, and an image does not carry the steps before it. Pick step 6 or later, or start from zero.');
    expect(explainError({ name: 'InvalidAction', message: CHECK }, 'en').text).toContain('You cannot check a fork at step 3');
    expect(explainError({ name: 'InvalidAction', message: FORK }, 'es').text).toBe('No se puede bifurcar en el paso 3: esta ejecución empieza en el paso 6 porque viene de una imagen, y una imagen no trae los pasos anteriores. Elige el paso 6 o posterior, o empieza desde cero.');
  });
  it('an error not on the list still gets a plain sentence and its name in the detail', () => {
    const e = explainError({ name: 'SomethingNew', message: 'whatever' }, 'en');
    expect(e.text).toBe('Something did not work as expected. Nothing was changed.');
    expect(e.detail).toBe('SomethingNew: whatever');
    expect(e.action).toBeNull();
  });
  it('a file that is not a valid image says nothing was changed', () => {
    for (const name of ['IntegrityError', 'ImageFormat', 'VersionMismatch', 'ModuleMismatch', 'ModuleRejected']) {
      expect(explainError({ name, message: 'x' }, 'en').text).toMatch(/Nothing was (changed|read)/);
      expect(explainError({ name, message: 'x' }, 'es').text).toMatch(/No se (cambió|leyó) nada/);
    }
  });
});

// P1.1 (closing review): the editor and the search used to show "That cannot be done right now." for every refusal. One case per rule, with
// the text the runtime raises (checked against api.ts and runtime.ts), in both languages.
describe('edit and search refusals say what to do', () => {
  const invalid = (message: string) => ({ name: 'InvalidAction', message });
  const cases: Array<[string, string, string, string]> = [
    ['a word that already exists', '"life" is already a term in this memory; pick a word the agent has not seen', '«life» is already a word in this memory: pick one the agent has not seen.', '«life» ya es una palabra de esta memoria: elige una que el agente no haya visto.'],
    ['a word with the wrong shape', 'A term is 3 to 31 lowercase letters a-z, as the agent stores them', 'A word is 3 to 31 lowercase letters without accents (a–z), as the agent stores them.', 'Una palabra son de 3 a 31 letras minúsculas sin tildes (a–z), como las guarda el agente.'],
    ['a score out of range', 'Score must be an integer from 0 to 2147483647', 'The score is a whole number from 0 to 2,147,483,647.', 'El score es un número entero de 0 a 2,147,483,647.'],
    ['a search that is not one word', 'Search for one word of 1 to 31 lowercase letters', 'Search for one word, lowercase letters a–z only.', 'Busca una sola palabra, solo letras minúsculas a–z.'],
    ['a branch that already finished', 'The run has finished; there is no next step to use the edit', 'This branch has already finished: there is no step left that would use the edit. Fork at an earlier step and fix the value in branch B.', 'Esta rama ya terminó: no queda un paso que use la edición. Bifurca en un paso anterior y corrige el valor en la rama B.'],
    ['an edit that changes nothing', 'Nothing to change', 'You changed nothing: type another name or another score.', 'No cambiaste nada: escribe otro nombre u otro score.'],
    ['a row that has no word any more', 'No term in slot 99 at step 6', 'That word is no longer in that row of the memory.', 'Esa palabra ya no está en esa fila de la memoria.'],
    ['live editing off', 'Live editing is unavailable: layout check failed: boom', 'Live editing is not available: layout check failed: boom.', 'La edición en vivo no está disponible: falló la comprobación de la disposición: boom.'],
    ['the search off', 'The memory search is unavailable: layout check failed: boom', 'The memory search is not available: layout check failed: boom.', 'La búsqueda en la memoria no está disponible: falló la comprobación de la disposición: boom.'],
  ];
  for (const [what, message, en, es] of cases) {
    it(`${what}: the sentence in English and in Spanish, the technical text in the detail`, () => {
      expect(explainError(invalid(message), 'en').text).toBe(en);
      expect(explainError(invalid(message), 'es').text).toBe(es);
      expect(explainError(invalid(message), 'es').detail).toBe(`InvalidAction: ${message}`);
    });
  }
  it('a refusal that is not on the list is never just "cannot be done": it says where the reason is, and uses the translated runtime text when there is one', () => {
    const unknown = explainError(invalid('Something the runtime says that nobody listed'), 'es');
    expect(unknown.text).not.toBe('Eso no se puede hacer ahora.');
    expect(unknown.text).toContain('detalle técnico');
    expect(unknown.detail).toBe('InvalidAction: Something the runtime says that nobody listed');
    expect(explainError(invalid('Something the runtime says that nobody listed'), 'en').text).toContain('technical detail');
    // A message that RUNTIME_ES translates is shown translated.
    expect(explainError(invalid('Live is unavailable'), 'es').text).toBe('El modo en vivo no está disponible');
  });
});

