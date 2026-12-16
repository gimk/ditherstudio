/**
 * The chain model: the Level 2 view of a link (rework-plan.md §6).
 *
 * A chain is a VIEW of an expression tree, not a second storage format. The document
 * always stores `Expr`; `toChain` / `fromChain` (chain.ts) convert both ways. A formula
 * that has no chain shape reads as `{ custom: Expr }` and is shown as one
 * "Custom formula" card.
 *
 * Expression shapes each step maps to (the evaluator and the formula printer rely on
 * these; keep them exact):
 *
 *   invert    call invert   args [X]
 *   remap     call map      args [X, inLo, inHi, outLo, outHi]      (args are Expr: num or knob)
 *   curve     call curve    args [X]  params { points: [x, y][] }   (0–1, monotone spline)
 *   contrast  call contrast args [X]  params { amount }             (−1..1, 0 = neutral)
 *   gamma     call gamma    args [X]  params { g }                  (0.1..10, 1 = neutral)
 *   steps     call steps    args [X]  params { n }
 *   dither    call dither   args [X]  params { algorithm, levels, ...DitherParams }
 *   smooth    call smooth   args [X]  params { radius }             (cells)
 *   clamp     call clamp    args [X, lo, hi]                        (args are Expr)
 *   combine   multiply → binary '*'   add → binary '+'   subtract → binary '-'
 *             average → call avg [X, Y]   max → call max [X, Y]   min → call min [X, Y]
 *             blend → call mix [X, Y, amount]
 *             where X is the chain so far and Y is the step's `other` chain.
 *   output    range    → call map [X, 0, 1, lo, hi]  (the LAST node of a number link)
 *             gradient → call gradient [X] params { stops: { pos, color }[] }
 *             palette  → call palette [X] params { colors: Color[] }   (2..32 colours)
 *             direct   → nothing (X itself)
 *
 * Any numeric step parameter (params values and the Expr args above) may be a knob:
 * in params as `{ op: 'knob', id }`, in args as the Expr `{ op: 'knob', id }`.
 * A disabled step keeps its settings and passes X through: `disabled: true` on the
 * call node, or on the binary node for multiply / add / subtract.
 */

import type { Color, ChannelId, Expr } from '../document/types';
import type { DitherAlgorithm, DitherParams } from '../dither/types';

/** A number parameter, or a reference to a knob that supplies it. */
export type ParamValue = number | { op: 'knob'; id: string };

export type ChainSource =
  | { kind: 'channel'; id: ChannelId }
  | { kind: 'derived'; id: string }
  | { kind: 'knob'; id: string }
  | { kind: 'number'; value: number };

export type CombineMode = 'multiply' | 'add' | 'subtract' | 'average' | 'max' | 'min' | 'blend';

interface StepBase {
  /** Stable id for React keys and drag and drop. Not stored in the document. */
  uid: string;
  disabled?: boolean;
}

export type Step =
  | (StepBase & { kind: 'invert' })
  | (StepBase & { kind: 'remap'; inLo: ParamValue; inHi: ParamValue; outLo: ParamValue; outHi: ParamValue })
  | (StepBase & { kind: 'curve'; points: [number, number][] })
  | (StepBase & { kind: 'contrast'; amount: ParamValue })
  | (StepBase & { kind: 'gamma'; g: ParamValue })
  | (StepBase & { kind: 'steps'; n: ParamValue })
  | (StepBase & { kind: 'dither'; algorithm: DitherAlgorithm; levels: ParamValue; params: DitherParams })
  | (StepBase & { kind: 'smooth'; radius: ParamValue })
  | (StepBase & { kind: 'clamp'; lo: ParamValue; hi: ParamValue })
  | (StepBase & { kind: 'combine'; mode: CombineMode; amount?: ParamValue; other: Chain });

export type StepKind = Step['kind'];

export type ChainOutput =
  /** Number property: map(X, 0, 1, lo, hi). */
  | { kind: 'range'; lo: ParamValue; hi: ParamValue }
  /** Color property from a number: gradient(X, stops). */
  | { kind: 'gradient'; stops: { pos: number; color: Color }[] }
  /** Color property from a number, stepped: palette(X, colors). No blending. */
  | { kind: 'palette'; colors: Color[] }
  /** No output mapping: color ← color, a derived channel body, a sub-chain. */
  | { kind: 'direct' };

export interface Chain {
  source: ChainSource;
  steps: Step[];
  output: ChainOutput;
}

/** A link whose expression has no chain shape. Still editable as a formula. */
export interface CustomLink {
  custom: Expr;
}

export type ChainView = Chain | CustomLink;

export function isCustomLink(view: ChainView): view is CustomLink {
  return 'custom' in view;
}
