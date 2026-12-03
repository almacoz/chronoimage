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
