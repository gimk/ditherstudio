import { describe, expect, it } from 'vitest';

import { compositePremul } from './composite';

describe('compositePremul', () => {
  const white: [number, number, number, number] = [1, 1, 1, 1];
  const yellow: [number, number, number, number] = [1, 1, 0, 1];
  const magenta: [number, number, number, number] = [1, 0, 1, 1];
  const cyan: [number, number, number, number] = [0, 1, 1, 1];

  it('normal blends with opacity', () => {
    const out = compositePremul([1, 0, 0, 1], [0, 0, 1, 1], 0.5, 'normal');
    expect(out[0]).toBeCloseTo(0.5);
    expect(out[1]).toBeCloseTo(0);
    expect(out[2]).toBeCloseTo(0.5);
    expect(out[3]).toBeCloseTo(1);
  });

  it('multiply produces CMY subtractive mixing on white', () => {
    const step1 = compositePremul(white, yellow, 1, 'multiply');
    expect(step1).toEqual([1, 1, 0, 1]);
    const step2 = compositePremul(step1, magenta, 1, 'multiply');
    expect(step2).toEqual([1, 0, 0, 1]);
    const step3 = compositePremul(step2, cyan, 1, 'multiply');
    expect(step3).toEqual([0, 0, 0, 1]);
  });

  it('screen brightens towards white', () => {
    const out = compositePremul([0.5, 0, 0, 1], [0, 0.5, 0, 1], 1, 'screen');
    expect(out).toEqual([0.5, 0.5, 0, 1]);
  });

  it('add sums channels and clamps to 1', () => {
    const out = compositePremul([0.7, 0.2, 0, 1], [0.6, 0.3, 0.1, 1], 1, 'add');
    expect(out[0]).toBeCloseTo(1);
    expect(out[1]).toBeCloseTo(0.5);
    expect(out[2]).toBeCloseTo(0.1);
  });

  it('overlay darkens darks and lightens lights', () => {
    const dark = compositePremul([0.25, 0.25, 0.25, 1], [0.5, 0.5, 0.5, 1], 1, 'overlay');
    expect(dark[0]).toBeCloseTo(0.25);
    const light = compositePremul([0.75, 0.75, 0.75, 1], [0.5, 0.5, 0.5, 1], 1, 'overlay');
    expect(light[0]).toBeCloseTo(0.75);
  });

  it('difference computes absolute difference', () => {
    const out = compositePremul([0.8, 0.2, 0.5, 1], [0.3, 0.7, 0.5, 1], 1, 'difference');
    expect(out[0]).toBeCloseTo(0.5);
    expect(out[1]).toBeCloseTo(0.5);
    expect(out[2]).toBeCloseTo(0);
  });
});
