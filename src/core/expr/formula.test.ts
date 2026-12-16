import { describe, expect, it } from 'vitest';

import type { Color, Expr } from '../document/types';
import type { NameContext } from './formula';
import { checkFormula, completions, parseFormula, printFormula } from './formula';

/* -------------------------------------------------------------------------- */
/* A name context with the awkward cases                                      */
/* -------------------------------------------------------------------------- */

const BLACK: Color = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

const NAMES: NameContext = {
  derived: [
    { id: 'ch_ink', name: 'ink', expr: { op: 'channel', id: 'darkness' } },
    { id: 'ch_hot', name: 'hotSpot', expr: { op: 'channel', id: 'saturation' } },
    // A name that is also a channel id has to be quoted to stay unambiguous.
    { id: 'ch_bright', name: 'brightness', expr: { op: 'channel', id: 'brightness' } },
  ],
  knobs: [
    { id: 'k_gain', name: 'gain', value: 1, min: 0, max: 2 },
    { id: 'k_dot', name: 'dot gain', value: 1, min: 0, max: 2 },
  ],
};

function num(value: number): Expr {
  return { op: 'num', value };
}

function channel(id: Extract<Expr, { op: 'channel' }>['id']): Expr {
  return { op: 'channel', id };
}

function call(
  fn: Extract<Expr, { op: 'call' }>['fn'],
  args: Expr[],
  params?: Record<string, unknown>,
): Expr {
  const node: Extract<Expr, { op: 'call' }> = { op: 'call', fn, args };
  if (params) node.params = params;
  return node;
}

function binary(
  operator: Extract<Expr, { op: 'binary' }>['operator'],
  a: Expr,
  b: Expr,
): Expr {
  return { op: 'binary', operator, a, b };
}

function parse(text: string): Expr {
  const result = parseFormula(text, NAMES);
  if ('error' in result) throw new Error(`unexpected parse error in "${text}": ${result.error.message}`);
  return result.expr;
}

function print(expr: Expr): string {
  return printFormula(expr, NAMES);
}

/** The same node with the step switched off (the eye toggle of §6). */
function off(expr: Expr): Expr {
  if (expr.op !== 'call' && expr.op !== 'binary') throw new Error('this node cannot be disabled');
  return { ...expr, disabled: true };
}

/* -------------------------------------------------------------------------- */
/* The expression set every test walks                                        */
/* -------------------------------------------------------------------------- */

/** Expressions the printer writes exactly: all values have 4 decimals or fewer. */
const EXACT: Expr[] = [
  num(0),
  num(0.5),
  num(-2.25),
  num(360),
  num(0.0001),
  { op: 'color', value: { r: 1, g: 128 / 255, b: 0, a: 1 } },
  { op: 'color', value: BLACK },
  { op: 'color', value: WHITE },
  channel('brightness'),
  channel('color'),
  channel('distanceToCenter'),
  channel('angleToCenter'),
  { op: 'derived', id: 'ch_ink' },
  { op: 'derived', id: 'ch_hot' },
  { op: 'derived', id: 'ch_bright' },
  { op: 'knob', id: 'k_gain' },
  { op: 'knob', id: 'k_dot' },

  // Every step of the chain contract.
  call('invert', [channel('brightness')]),
  call('map', [channel('brightness'), num(0), num(1), num(0), num(1.2)]),
  call('map', [channel('brightness'), num(0.2), num(0.8), num(0), num(1)]),
  call('curve', [channel('brightness')], { points: [[0, 0], [0.5, 0.7], [1, 1]] }),
  call('contrast', [channel('brightness')], { amount: 0.35 }),
  call('gamma', [channel('brightness')], { g: 2.2 }),
  call('steps', [channel('brightness')], { n: 4 }),
  call('dither', [channel('brightness')], { algorithm: 'atkinson', levels: 4 }),
  call('dither', [channel('brightness')], {
    algorithm: 'floyd-steinberg',
    levels: 4,
    intensity: 1.25,
    serpentine: true,
  }),
  call('smooth', [channel('brightness')], { radius: 2 }),
  call('clamp', [channel('brightness'), num(0.1), num(0.9)]),

  // Knobs in arguments and in settings.
  call('map', [channel('x'), num(0), num(1), { op: 'knob', id: 'k_gain' }, num(2)]),
  call('steps', [channel('brightness')], { n: { op: 'knob', id: 'k_gain' } }),

  // Combination, every mode.
  binary('*', channel('brightness'), channel('saturation')),
  binary('+', channel('brightness'), num(0.5)),
  binary('-', channel('brightness'), channel('darkness')),
  call('avg', [channel('brightness'), channel('saturation')]),
  call('max', [channel('brightness'), channel('saturation')]),
  call('min', [channel('brightness'), channel('saturation')]),
  call('mix', [channel('brightness'), channel('saturation'), num(0.3)]),

  // Output mappings.
  call('gradient', [channel('brightness')], { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] }),
  call('gradient', [channel('brightness')], {
    stops: [
      { pos: 0, color: BLACK },
      { pos: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } },
      { pos: 1, color: WHITE },
    ],
  }),
  call('gradient', [channel('brightness')], {
    stops: [
      { pos: 1, color: WHITE },
      { pos: 0.25, color: { r: 0, g: 1, b: 0, a: 1 } },
      { pos: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } },
      { pos: 0, color: BLACK },
    ],
  }),
  call('palette', [channel('brightness')], { colors: [BLACK, { r: 1, g: 0, b: 0, a: 1 }, WHITE] }),
  call('palette', [channel('brightness')], { colors: [BLACK, WHITE] }),

  // Disabled steps keep their settings.
  off(call('invert', [channel('brightness')])),
  off(call('steps', [channel('brightness')], { n: 8 })),
  { op: 'binary', operator: '*', disabled: true, a: channel('brightness'), b: channel('saturation') },

  // Formulas with no chain shape.
  { op: 'if', cond: binary('>', channel('brightness'), num(0.5)), then: num(1), else: num(0) },
  {
    op: 'if',
    cond: binary('>', channel('brightness'), num(0.5)),
    then: { op: 'color', value: WHITE },
    else: call('gradient', [channel('darkness')], { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] }),
  },
  {
    op: 'if',
    cond: num(1),
    then: num(1),
    else: { op: 'if', cond: num(0), then: num(2), else: num(3) },
  },
  {
    op: 'if',
    cond: { op: 'if', cond: num(1), then: num(1), else: num(0) },
    then: num(1),
    else: num(0),
  },
  binary('<', channel('brightness'), num(0.2)),
  binary('and', binary('>', channel('brightness'), num(0.2)), binary('<', channel('x'), num(0.8))),
  binary('or', binary('>', channel('brightness'), num(0.8)), binary('<', channel('brightness'), num(0.2))),
  call('pow', [channel('brightness'), num(2)]),
  call('abs', [binary('-', channel('x'), num(0.5))]),
  call('rgb', [num(0.1), num(0.2), num(0.3)]),
  call('hsl', [num(0.5), num(0.5), num(0.5)]),
  call('brightnessOf', [channel('color')]),
  call('palette', [channel('color')]),
  call('mix', [channel('color'), { op: 'color', value: WHITE }, num(0.5)]),
];

/** Expressions with values the printer shortens, so only the text is stable. */
const APPROXIMATE: Expr[] = [
  num(1 / 3),
  num(0.123456789),
  num(1e8),
  num(1e-7),
  call('dither', [channel('brightness')], { algorithm: 'atkinson', levels: 4, seed: 7, angle: 45 }),
];

describe('printFormula → parseFormula → printFormula', () => {
  it('is stable for every step, mode, setting and formula shape', () => {
    for (const expr of [...EXACT, ...APPROXIMATE]) {
      const text = print(expr);
      const again = print(parse(text));
      expect(again, `text was "${text}"`).toBe(text);
    }
  });

  it('parses back to the same tree for exactly printable values', () => {
    for (const expr of EXACT) {
      const text = print(expr);
      expect(parse(text), `text was "${text}"`).toEqual(expr);
    }
  });

  it('writes the shapes §6 shows in its examples', () => {
    expect(print(call('steps', [channel('brightness')], { n: 4 }))).toBe('steps(brightness, n: 4)');
    expect(
      print(call('dither', [channel('brightness')], { algorithm: 'atkinson', levels: 4, serpentine: true })),
    ).toBe('dither(brightness, algorithm: atkinson, levels: 4, serpentine: true)');
    expect(print(call('curve', [channel('brightness')], { points: [[0, 0], [0.5, 0.7], [1, 1]] }))).toBe(
      'curve(brightness, points: [[0,0], [0.5,0.7], [1,1]])',
    );
    expect(
      print(call('gradient', [channel('brightness')], { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] })),
    ).toBe('gradient(brightness, stops: [#000000 0, #ffffff 1])');
    expect(
      print(call('palette', [channel('brightness')], { colors: [BLACK, { r: 1, g: 0, b: 0, a: 1 }, WHITE] })),
    ).toBe('palette(brightness, colors: [#000000, #ff0000, #ffffff])');
    expect(parse('palette(brightness, colors: [#000000, #ffffff])')).toEqual(
      call('palette', [channel('brightness')], { colors: [BLACK, WHITE] }),
    );
    expect(print(off(call('invert', [channel('brightness')])))).toBe('invert:off(brightness)');
    expect(
      print({ op: 'binary', operator: '*', disabled: true, a: channel('brightness'), b: channel('saturation') }),
    ).toBe('off(brightness * saturation)');
  });

  it('prints channels by id, derived channels by name and knobs with the knob prefix', () => {
    expect(print(channel('distanceToCenter'))).toBe('distanceToCenter');
    expect(print({ op: 'derived', id: 'ch_ink' })).toBe('ink');
    expect(print({ op: 'derived', id: 'ch_bright' })).toBe('"brightness"');
    expect(print({ op: 'knob', id: 'k_gain' })).toBe('knob.gain');
    expect(print({ op: 'knob', id: 'k_dot' })).toBe('knob."dot gain"');
  });

  it('prints short numbers and hex colours', () => {
    expect(print(num(0.5))).toBe('0.5');
    expect(print(num(1 / 3))).toBe('0.3333');
    expect(print(num(0.30000000000000004))).toBe('0.3');
    expect(print(num(-0.00001))).toBe('-0.00001');
    expect(print(num(1e-7))).toBe('1e-7');
    expect(print({ op: 'color', value: { r: 1, g: 128 / 255, b: 0, a: 1 } })).toBe('#ff8000');
    expect(print({ op: 'color', value: { r: 0, g: 0, b: 0, a: 128 / 255 } })).toBe('#00000080');
  });
});

/* -------------------------------------------------------------------------- */
/* Precedence                                                                 */
/* -------------------------------------------------------------------------- */

describe('precedence and minimal parentheses', () => {
  const a = channel('brightness');
  const b = channel('saturation');
  const c = channel('darkness');

  it('parenthesizes only where the tree needs it', () => {
    expect(print(binary('*', binary('+', a, b), c))).toBe('(brightness + saturation) * darkness');
    expect(print(binary('+', a, binary('*', b, c)))).toBe('brightness + saturation * darkness');
    expect(print(binary('-', a, binary('+', b, c)))).toBe('brightness - (saturation + darkness)');
    expect(print(binary('-', binary('-', a, b), c))).toBe('brightness - saturation - darkness');
    expect(print(binary('-', a, binary('-', b, c)))).toBe('brightness - (saturation - darkness)');
    expect(print(binary('/', binary('*', a, b), c))).toBe('brightness * saturation / darkness');
    expect(print(binary('>', binary('+', a, b), c))).toBe('brightness + saturation > darkness');
    expect(print(binary('and', binary('>', a, num(0.2)), binary('<', b, num(0.8))))).toBe(
      'brightness > 0.2 and saturation < 0.8',
    );
    expect(print(binary('and', binary('or', a, b), c))).toBe('(brightness or saturation) and darkness');
    expect(print(binary('or', a, binary('and', b, c)))).toBe('brightness or saturation and darkness');
  });

  it('parenthesizes an if where it is not the whole formula', () => {
    const condition = { op: 'if', cond: num(1), then: a, else: b } as Expr;
    expect(print(binary('*', condition, c))).toBe('(if 1 then brightness else saturation) * darkness');
    expect(print({ op: 'if', cond: condition, then: a, else: b })).toBe(
      'if (if 1 then brightness else saturation) then brightness else saturation',
    );
  });

  it('parses the same tree from either spelling', () => {
    expect(parse('(brightness + saturation) * darkness')).toEqual(binary('*', binary('+', a, b), c));
    expect(parse('brightness + saturation * darkness')).toEqual(binary('+', a, binary('*', b, c)));
    expect(parse('brightness - saturation - darkness')).toEqual(binary('-', binary('-', a, b), c));
    expect(parse('brightness - (saturation - darkness)')).toEqual(binary('-', a, binary('-', b, c)));
  });

  it('accepts a leading minus on a value and on an expression', () => {
    expect(parse('-2')).toEqual(num(-2));
    expect(parse('-2.5')).toEqual(num(-2.5));
    expect(parse('-brightness')).toEqual(binary('-', num(0), channel('brightness')));
  });
});

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

describe('parseFormula errors', () => {
  function errorOf(text: string): { message: string; start: number; end: number; suggestion?: string } {
    const result = parseFormula(text, NAMES);
    if (!('error' in result)) throw new Error(`expected an error for "${text}"`);
    return result.error;
  }

  it('suggests the closest channel and gives the exact span', () => {
    const error = errorOf('brigtness');
    expect(error.suggestion).toBe('brightness');
    expect(error.message).toContain('Did you mean *brightness*?');
    expect(error.start).toBe(0);
    expect(error.end).toBe('brigtness'.length);
  });

  it('suggests the closest function, derived name and knob', () => {
    expect(errorOf('inverrt(brightness)').suggestion).toBe('invert');
    expect(errorOf('hotspott').suggestion).toBe('hotSpot');
    expect(errorOf('knob.gian').suggestion).toBe('gain');
  });

  it('reports the span of the token that is wrong, not of the whole text', () => {
    const error = errorOf('steps(brightness, n: 4) + ghost');
    expect(error.start).toBe('steps(brightness, n: 4) + '.length);
    expect(error.end).toBe('steps(brightness, n: 4) + ghost'.length);
  });

  it('names a name with no close candidate without inventing one', () => {
    const error = errorOf('zzzzzzzz');
    expect(error.suggestion).toBeUndefined();
    expect(error.message).toContain('There is no name *zzzzzzzz*.');
  });

  it('reports broken structure', () => {
    expect(errorOf('steps(brightness').message).toContain('*)* belongs here.');
    expect(errorOf('steps(brightness,)').message).toContain('A value belongs here.');
    expect(errorOf('if brightness then 1').message).toContain('*else* belongs here.');
    expect(errorOf('#ff88').message).toContain('#ff8800');
    expect(errorOf('invert(brightness) brightness').message).toContain('After the end of the formula');
    expect(errorOf('steps(brightness, n:)').message).toContain('needs a value');
    expect(errorOf('"nothing"').message).toContain('There is no channel called *nothing*');
  });

  it('says why not, instead of silently ignoring a word', () => {
    expect(errorOf('invert brightness').message).toContain('needs its values in brackets');
    expect(errorOf('not brightness').message).toContain('There is no *not*');
    expect(errorOf('off(brightness)').message).toContain('*off* needs a step or an operator');
  });
});

/* -------------------------------------------------------------------------- */
/* checkFormula                                                               */
/* -------------------------------------------------------------------------- */

describe('checkFormula', () => {
  function messages(expr: Expr, expected: 'number' | 'color' | 'bool'): string[] {
    return checkFormula(expr, NAMES, expected).map((error) => error.message);
  }

  it('accepts the shapes of the chain contract', () => {
    expect(messages(channel('brightness'), 'number')).toEqual([]);
    expect(messages(call('steps', [channel('brightness')], { n: 4 }), 'number')).toEqual([]);
    expect(
      messages(
        call('dither', [channel('brightness')], { algorithm: 'atkinson', levels: 4, serotonin: undefined }),
        'number',
      ),
    ).toEqual(['*Dither* has no setting *serotonin*.']);
    expect(messages(channel('color'), 'color')).toEqual([]);
    expect(
      messages(
        call('gradient', [channel('brightness')], { stops: [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }] }),
        'color',
      ),
    ).toEqual([]);
    expect(messages(binary('>', channel('brightness'), num(0.5)), 'bool')).toEqual([]);
    expect(messages({ op: 'derived', id: 'ch_ink' }, 'number')).toEqual([]);
    expect(messages({ op: 'knob', id: 'k_gain' }, 'number')).toEqual([]);
    expect(messages(call('mix', [channel('brightness'), channel('saturation'), num(0.5)], undefined), 'number')).toEqual([]);
  });

  it('explains a colour where a number belongs, and the way out', () => {
    expect(messages(channel('color'), 'number')).toEqual([
      "*Color* can't be used here, this needs a number. Use *brightnessOf* to convert it.",
    ]);
    expect(messages(binary('+', channel('color'), num(1)), 'number')).toEqual([
      "*Color* can't be used here, this needs a number. Use *brightnessOf* to convert it.",
    ]);
  });

  it('explains a number where a colour belongs', () => {
    expect(messages(channel('brightness'), 'color')).toEqual([
      "*Number* can't be used here, this needs a color. Use *gradient* to convert it.",
    ]);
  });

  it('asks for a test where a yes-or-no answer belongs', () => {
    expect(messages(channel('color'), 'bool')).toEqual([
      'This needs a yes-or-no test here, like *brightness > 0.5*.',
    ]);
  });

  it('checks the number of values', () => {
    expect(messages(call('invert', [channel('brightness'), num(1)]), 'number')).toEqual([
      '*Invert* takes 1 value, it got 2.',
    ]);
    expect(messages(call('clamp', [channel('brightness')]), 'number')).toEqual([
      '*Clamp* takes 2 to 3 values, it got 1.',
    ]);
    expect(messages(call('random', []), 'number')).toEqual([]);
  });

  it('checks the settings each function needs', () => {
    expect(messages(call('steps', [channel('brightness')]), 'number')).toEqual([
      '*Steps* needs *n*. Add n: … inside the brackets.',
    ]);
    expect(messages(call('dither', [channel('brightness')], { algorithm: 'atkinson' }), 'number')).toEqual([
      '*Dither* needs *levels*. Add levels: … inside the brackets.',
    ]);
    expect(messages(call('gradient', [channel('brightness')]), 'color')).toEqual([
      '*Gradient* needs *stops*. Add stops: … inside the brackets.',
    ]);
    expect(messages(call('steps', [channel('brightness')], { n: 'four' }), 'number')).toEqual([
      '*Steps* needs a number for *n*.',
    ]);
  });

  it('checks palette and gradient colour lists', () => {
    const red: Color = { r: 1, g: 0, b: 0, a: 1 };
    expect(messages(call('palette', [channel('brightness')], { colors: [BLACK, WHITE] }), 'color')).toEqual([]);
    expect(messages(call('palette', [channel('brightness')], { colors: [BLACK] }), 'color')).toEqual([
      '*Palette* needs at least 2 colours.',
    ]);
    expect(messages(call('palette', [channel('brightness')], { colors: [] }), 'color')).toEqual([
      '*Palette* needs *colors* like [#000000, #ffffff].',
    ]);
    expect(messages(call('palette', [channel('brightness')]), 'color')).toEqual([
      '*Palette* needs *colors*. Add colors: … inside the brackets.',
    ]);
    expect(
      messages(call('palette', [channel('brightness')], { colors: Array.from({ length: 33 }, () => red) }), 'color'),
    ).toEqual(['*Palette* takes at most 32 colours.']);
    expect(messages(call('palette', [channel('brightness'), num(1)], { colors: [BLACK, WHITE] }), 'color')).toEqual([
      '*Palette* takes 1 value, it got 2.',
    ]);
    expect(
      messages(
        call('gradient', [channel('brightness')], {
          stops: Array.from({ length: 17 }, (_, i) => ({ pos: i / 16, color: BLACK })),
        }),
        'color',
      ),
    ).toEqual(['*Gradient* takes at most 16 stops.']);
  });

  it('suggests a dither algorithm name', () => {
    const errors = checkFormula(
      call('dither', [channel('brightness')], { algorithm: 'atknson', levels: 4 }),
      NAMES,
      'number',
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.suggestion).toBe('atkinson');
    expect(errors[0]?.message).toContain('There is no dither called *atknson*.');
  });

  it('names an unknown derived channel, knob or setting', () => {
    expect(messages({ op: 'derived', id: 'ghost' }, 'number')).toEqual(['There is no channel called *ghost*.']);
    expect(messages({ op: 'knob', id: 'ghost' }, 'number')).toEqual(['There is no knob called *ghost*.']);
    expect(
      messages(call('invert', [channel('brightness')], { spread: 2 }), 'number'),
    ).toEqual(['*Invert* has no setting *spread*.']);
  });

  it('checks both answers of an if', () => {
    const mixed: Expr = {
      op: 'if',
      cond: binary('>', channel('brightness'), num(0.5)),
      then: channel('color'),
      else: num(1),
    };
    expect(messages(mixed, 'color')).toEqual([
      'The two answers of *if* must both be colors or both be numbers.',
    ]);
    expect(
      messages({ op: 'if', cond: channel('color'), then: num(1), else: num(0) }, 'number'),
    ).toEqual(['This needs a yes-or-no test here, like *brightness > 0.5*.']);
  });
});

/* -------------------------------------------------------------------------- */
/* completions                                                                */
/* -------------------------------------------------------------------------- */

describe('completions', () => {
  function labels(text: string, cursor = text.length): string[] {
    return completions(text, cursor, NAMES).map((entry) => entry.label);
  }

  it('offers every kind of name in an empty formula', () => {
    const entries = completions('', 0, NAMES);
    expect(entries.map((entry) => entry.kind)).toContain('channel');
    expect(entries.map((entry) => entry.kind)).toContain('derived');
    expect(entries.map((entry) => entry.kind)).toContain('knob');
    expect(entries.map((entry) => entry.kind)).toContain('function');
    expect(entries.find((entry) => entry.label === 'invert')?.insert).toBe('invert(');
    expect(labels('', 0)).toContain('distanceToCenter');
  });

  it('filters on the word being typed', () => {
    // The test context has a derived channel *named* brightness, so both show up:
    // one channel and one of the user's channels, which is honest.
    const brig = completions('brig', 4, NAMES);
    expect(brig.map((entry) => entry.label)).toEqual(['brightness', 'brightness', 'brightnessOf']);
    expect(brig.map((entry) => entry.kind)).toEqual(['channel', 'derived', 'function']);
    expect(labels('brightness + satu')).toEqual(['saturation', 'saturationOf']);
    expect(labels('ste')).toEqual(['steps']);
  });

  it('offers knobs after the knob prefix only', () => {
    const entries = completions('knob.', 5, NAMES);
    expect(entries.map((entry) => entry.kind)).toEqual(['knob', 'knob']);
    expect(entries.map((entry) => entry.insert)).toEqual(['knob.gain', 'knob."dot gain"']);
    expect(labels('knob.ga')).toEqual(['knob.gain']);
  });

  it('offers the settings of the function being called', () => {
    expect(labels('steps(brightness, ')).toEqual(['n']);
    expect(labels('dither(brightness, ')).toEqual([
      'algorithm',
      'levels',
      'intensity',
      'scale',
      'angle',
      'frequency',
      'seed',
      'serpentine',
    ]);
    expect(labels('curve(brightness, ')).toEqual(['points']);
    expect(labels('invert(brightness, ')).toEqual([]);
    const entries = completions('dither(brightness, ', 18, NAMES);
    expect(entries[0]?.insert).toBe('algorithm: ');
    expect(entries[0]?.kind).toBe('param');
  });

  it('offers the dither algorithms after the algorithm setting', () => {
    const entries = completions('dither(brightness, algorithm: atk', 32, NAMES);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.label).toBe('atkinson');
    expect(entries[0]?.kind).toBe('value');
    expect(entries[0]?.detail).toContain('Atkinson');

    const all = completions('dither(brightness, algorithm: ', 30, NAMES);
    expect(all.length).toBeGreaterThan(40);
    expect(all.map((entry) => entry.kind).every((kind) => kind === 'value')).toBe(true);
  });

  it('offers the flags of a yes-or-no setting', () => {
    expect(labels('dither(brightness, serpentine: ')).toEqual(['true', 'false']);
  });

  it('offers derived channels by name', () => {
    const entries = completions('hot', 3, NAMES);
    expect(entries.map((entry) => entry.label)).toEqual(['hotSpot']);
    expect(entries[0]?.kind).toBe('derived');
  });

  it('clamps a cursor outside the text', () => {
    expect(new Set(labels('brig', 999))).toEqual(new Set(['brightness', 'brightnessOf']));
    expect(labels('brig', -5).length).toBeGreaterThan(0);
  });
});
