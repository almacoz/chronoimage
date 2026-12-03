import { describe, expect, it } from 'vitest';
import { ALL_PANELS, currentStepIndex, panelOf, STEP_PANELS, visiblePanels } from './simpleView.js';

describe('the panels of each demo step', () => {
  it('every step of the long demo and of the short demo has panels, and each is a real panel', () => {
    for (const id of ['run', 'crash', 'race', 'proceed', 'review', 'fork', 'save', 'continue']) {
      expect(STEP_PANELS[id]?.length, id).toBeGreaterThan(0);
      for (const panel of STEP_PANELS[id]) expect(ALL_PANELS).toContain(panel);
    }
  });
  it('the review step shows the Inspector and the Memory map, where the edited cells are', () => {
    expect([...visiblePanels('review', null)].sort()).toEqual(['inspector-panel', 'memory-panel']);
  });
  it('the fork step shows the Inspector with the Fork panel: the word of branch B is corrected there before both branches run', () => {
    expect([...visiblePanels('fork', null)].sort()).toEqual(['fork-panel', 'inspector-panel']);
  });
  it('a step shows its own panels and no other', () => {
    expect([...visiblePanels('save', null)]).toEqual(['image-section']);
    expect([...visiblePanels('race', null)]).toEqual(['recover-panel']);
    expect([...visiblePanels('continue', null)]).toEqual(['run-panel']);
  });
  it('the panel the user was taken to is added to the step\'s panels, Memory included', () => {
    expect([...visiblePanels('proceed', 'memory-panel')].sort()).toEqual(['memory-panel', 'run-panel']);
    expect([...visiblePanels('proceed', 'run-panel')]).toEqual(['run-panel']);
  });
  it('a step the table does not know shows every panel instead of none', () => {
    expect(visiblePanels('something-new', null).size).toBe(ALL_PANELS.length);
    expect(visiblePanels(null, null).size).toBe(ALL_PANELS.length);
    expect(visiblePanels('constructor', null).size).toBe(ALL_PANELS.length); // not a step, though the object has a property of that name
  });
});

describe('where a place on the page lives', () => {
  it('panels are themselves, and the places inside panels name their panel', () => {
    expect(panelOf('memory-panel')).toBe('memory-panel');
    expect(panelOf('race-results')).toBe('recover-panel');
    expect(panelOf('fork-effect')).toBe('fork-panel');
  });
  it('the module consent is not in a panel, and an unknown id is not either', () => {
    expect(panelOf('module-consent')).toBeNull();
    expect(panelOf('nothing')).toBeNull();
    expect(panelOf('constructor')).toBeNull();
  });
});

describe('the current step', () => {
  it('is the first one not done', () => {
    expect(currentStepIndex([{ done: true }, { done: false }, { done: false }])).toBe(1);
  });
  it('is the last one when all are done, and -1 when there are none', () => {
    expect(currentStepIndex([{ done: true }, { done: true }])).toBe(1);
    expect(currentStepIndex([])).toBe(-1);
  });
  it('a later step that is already done does not move it back (the demo is in order)', () => {
    expect(currentStepIndex([{ done: false }, { done: true }])).toBe(0);
  });
});
