import { describe, expect, it } from 'vitest';

import type { Chain } from './chainTypes';
import { keepUids } from './chain';

const base = (steps: Chain['steps']): Chain => ({
  source: { kind: 'channel', id: 'brightness' },
  steps,
  output: { kind: 'range', lo: 0, hi: 1 },
});

describe('keepUids', () => {
  it('keeps the uid of a step of the same kind at the same place', () => {
    const prev = base([{ uid: 'a', kind: 'curve', points: [] }, { uid: 'b', kind: 'invert' }]);
    const next = base([{ uid: 'x', kind: 'curve', points: [[0.5, 0.7]] }, { uid: 'y', kind: 'invert' }]);
    const out = keepUids(prev, next);
    expect(out.steps.map((step) => step.uid)).toEqual(['a', 'b']);
    // The values come from the new chain.
    expect(out.steps[0]).toMatchObject({ kind: 'curve', points: [[0.5, 0.7]] });
  });

  it('keeps the new uid where the kind changed or the step is new', () => {
    const prev = base([{ uid: 'a', kind: 'invert' }]);
    const next = base([{ uid: 'x', kind: 'gamma', g: 2 }, { uid: 'y', kind: 'invert' }]);
    expect(keepUids(prev, next).steps.map((step) => step.uid)).toEqual(['x', 'y']);
  });
});
