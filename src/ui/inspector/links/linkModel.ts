/**
 * The non-visual logic of the link editor (rework-plan.md §6): the one-line summary
 * of a chain, knob creation and removal, source changes that keep the output
 * mapping valid, and the list of expressions the engine is asked to inspect.
 *
 * Everything here is pure, so the components stay thin and the rules are tested.
 */

import type { Color, DerivedChannel, Expr, Knob, Project, PropertyId } from '../../../core/document/types';
import type { Chain, ChainSource, ParamValue, Step } from '../../../core/expr/chainTypes';
import { chainPrefixes, defaultChainFor, newUid } from '../../../core/expr/chain';
import { COMBINE_MODES, sourceInfo, stepInfo } from '../../../core/expr/catalog';
import { newId } from '../../../core/document/defaults';
import { findContent } from '../../../core/document/layers';

/** Names the editor needs to turn ids into words. */
export interface NameLookup {
  derived: DerivedChannel[];
  knobs: Knob[];
}

/** How a number property is written in its own units (size × cell, rotation °, …). */
export interface OutputSpec {
  label: string;
  unit: string;
  /** What the number fields accept. */
  min: number;
  max: number;
  step: number;
  /** The range a knob made from this field starts with. */
  knobMin: number;
  knobMax: number;
}

/* -------------------------------------------------------------------------- */
/* Numbers and names                                                          */
/* -------------------------------------------------------------------------- */

/** At most three decimals, no trailing zeros: 0.5, 1.2, 4, 0.125. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Number(value.toFixed(3)));
}

/** The plain name of a source: "Darkness", a channel name, a knob name, a number. */
export function sourceName(source: ChainSource, names: NameLookup): string {
  switch (source.kind) {
    case 'channel': {
      const info = sourceInfo(source.id);
      return info ? info.name : source.id;
    }
    case 'derived':
      return names.derived.find((channel) => channel.id === source.id)?.name ?? 'Missing channel';
    case 'knob':
      return names.knobs.find((knob) => knob.id === source.id)?.name ?? 'Missing knob';
    case 'number':
      return formatNumber(source.value);
  }
}

/** Plain words for the two ends (0 and 1) of each image channel. */
const CHANNEL_ENDS: Partial<Record<string, [string, string]>> = {
  brightness: ['Dark', 'Light'],
  darkness: ['Light', 'Dark'],
  red: ['No red', 'Full red'],
  green: ['No green', 'Full green'],
  blue: ['No blue', 'Full blue'],
  alpha: ['Clear', 'Solid'],
  saturation: ['Grey', 'Vivid'],
  chroma: ['Grey', 'Vivid'],
  coverage: ['Empty', 'Full'],
  x: ['Left', 'Right'],
  y: ['Top', 'Bottom'],
  row: ['First row', 'Last row'],
  col: ['First column', 'Last column'],
  index: ['First cell', 'Last cell'],
  distanceToCenter: ['Center', 'Edge'],
};

/**
 * What 0 and 1 mean for a source, in words a person reads: "Dark" and "Light" for
 * Brightness. Sources with no natural words (knobs, your channels, hue, random)
 * give "Low" and "High".
 */
export function sourceEnds(source: ChainSource): [string, string] {
  if (source.kind === 'channel') return CHANNEL_ENDS[source.id] ?? ['Low', 'High'];
  return ['Low', 'High'];
}

/** The value of a parameter now: a number, or the current value of its knob. */
export function resolveParam(value: ParamValue, knobs: readonly Knob[]): number {
  if (typeof value === 'number') return value;
  return knobs.find((knob) => knob.id === value.id)?.value ?? 0;
}

/** The knob id a parameter points at, or null for a plain number. */
export function knobIdOf(value: ParamValue | undefined): string | null {
  return value !== undefined && typeof value === 'object' ? value.id : null;
}

/** A parameter as words: "0.4", or the knob's name. */
export function paramText(value: ParamValue, knobs: readonly Knob[]): string {
  if (typeof value === 'number') return formatNumber(value);
  return knobs.find((knob) => knob.id === value.id)?.name ?? 'knob';
}

/* -------------------------------------------------------------------------- */
/* One-line summary                                                           */
/* -------------------------------------------------------------------------- */

export interface SummarySegment {
  text: string;
  /** What the segment is: the input, a step, or what the link produces. */
  role: 'source' | 'step' | 'output';
  disabled?: boolean;
  /** A range that runs high to low: drawn with an arrow so it is not missed. */
  reversed?: boolean;
  /** For a gradient or palette output: the first and last colours, drawn as swatches. */
  colors?: [Color, Color];
}

const COMBINE_SHORT: Record<string, string> = {
  multiply: '×',
  add: '+',
  subtract: '−',
  average: 'Avg',
  max: 'Max',
  min: 'Min',
  blend: 'Blend',
};

function stepSegment(step: Step, names: NameLookup): SummarySegment {
  const info = stepInfo(step.kind);
  const name = info ? info.name : step.kind;
  let text = name;
  switch (step.kind) {
    case 'dither':
      text = `${name} ${paramText(step.levels, names.knobs)}`;
      break;
    case 'steps':
      text = `${name} ${paramText(step.n, names.knobs)}`;
      break;
    case 'combine': {
      const mode = COMBINE_SHORT[step.mode] ?? step.mode;
      const amount =
        step.mode === 'blend' && step.amount !== undefined
          ? ` ${paramText(step.amount, names.knobs)}`
          : '';
      text = `${mode}${amount} ${sourceName(step.other.source, names)}`;
      break;
    }
    default:
      break;
  }
  return step.disabled ? { text, role: 'step', disabled: true } : { text, role: 'step' };
}

/**
 * An output range in the property's units. Low to high reads `0–1.2×` (with
 * spaces around the dash when a bound is negative, so `−180 – 180°` is not read as
 * a subtraction); high to low reads `1.2 → 0×` and is flagged `reversed`. A bound
 * set by a knob shows the knob's current value: the row reads as a value.
 */
export function rangeText(
  lo: ParamValue,
  hi: ParamValue,
  unit: string,
  knobs: readonly Knob[],
): { text: string; reversed: boolean } {
  const loValue = resolveParam(lo, knobs);
  const hiValue = resolveParam(hi, knobs);
  const loText = formatNumber(loValue).replace(/^-/, '−');
  const hiText = formatNumber(hiValue).replace(/^-/, '−');
  const reversed = hiValue < loValue;
  if (reversed) return { text: `${loText} → ${hiText}${unit}`, reversed };
  const spaced = loText.startsWith('−') || hiText.startsWith('−');
  return { text: `${loText}${spaced ? ' – ' : '–'}${hiText}${unit}`, reversed };
}

/**
 * The chain read left to right in plain words: the source, the steps, then what
 * the property gets — `Darkness · Invert · Dither 4 · 0–1.2×`.
 */
export function chainSummary(chain: Chain, names: NameLookup, unit = ''): SummarySegment[] {
  const out: SummarySegment[] = [{ text: sourceName(chain.source, names), role: 'source' }];
  for (const step of chain.steps) out.push(stepSegment(step, names));
  if (chain.output.kind === 'range') {
    const range = rangeText(chain.output.lo, chain.output.hi, unit, names.knobs);
    out.push(
      range.reversed
        ? { text: range.text, role: 'output', reversed: true }
        : { text: range.text, role: 'output' },
    );
  } else if (chain.output.kind === 'gradient') {
    const stops = chain.output.stops;
    if (stops.length >= 2) {
      out.push({
        text: 'gradient',
        role: 'output',
        colors: [stops[0].color, stops[stops.length - 1].color],
      });
    }
  } else if (chain.output.kind === 'palette') {
    const colors = chain.output.colors;
    out.push({
      text: `palette ${colors.length}`,
      role: 'output',
      colors: [colors[0], colors[colors.length - 1]],
    });
  }
  return out;
}

/** The summary as one string, for a tooltip. */
export function summaryText(segments: readonly SummarySegment[]): string {
  return segments.map((segment) => segment.text).join(' · ');
}

/**
 * What a formula reads, in order of first use and without repeats: channel,
 * custom channel and knob names. A custom formula's summary shows these instead
 * of the bare words "Custom formula".
 */
export function formulaInputs(expr: Expr, names: NameLookup): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  const walk = (node: Expr): void => {
    switch (node.op) {
      case 'channel':
        add(sourceName({ kind: 'channel', id: node.id }, names));
        return;
      case 'derived':
        add(sourceName({ kind: 'derived', id: node.id }, names));
        return;
      case 'knob':
        add(sourceName({ kind: 'knob', id: node.id }, names));
        return;
      case 'call':
        node.args.forEach(walk);
        return;
      case 'binary':
        walk(node.a);
        walk(node.b);
        return;
      case 'if':
        walk(node.cond);
        walk(node.then);
        walk(node.else);
        return;
      default:
        return;
    }
  };
  walk(expr);
  return out;
}

/* -------------------------------------------------------------------------- */
/* Knobs                                                                      */
/* -------------------------------------------------------------------------- */

/** `base`, or `base 2`, `base 3` … the first name no other knob uses. */
export function uniqueKnobName(knobs: readonly Knob[], base: string): string {
  const clean = base.trim() || 'Knob';
  const taken = new Set(knobs.map((knob) => knob.name.toLowerCase()));
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let n = 2; ; n += 1) {
    const candidate = `${clean} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export interface KnobRange {
  min: number;
  max: number;
}

/** A knob named after the parameter, starting at its current value. */
export function makeKnob(
  knobs: readonly Knob[],
  label: string,
  value: number,
  range: KnobRange,
): Knob {
  const lo = Math.min(range.min, value);
  const hi = Math.max(range.max, value);
  return { id: newId(), name: uniqueKnobName(knobs, label), value, min: lo, max: hi };
}

/** Replace every reference to a knob by its value (plain number, or `num` node). */
export function substituteKnob(expr: Expr, id: string, value: number): Expr {
  switch (expr.op) {
    case 'knob':
      return expr.id === id ? { op: 'num', value } : expr;
    case 'call': {
      const args = expr.args.map((arg) => substituteKnob(arg, id, value));
      let params = expr.params;
      if (params) {
        const next: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(params)) {
          const isRef =
            typeof entry === 'object' &&
            entry !== null &&
            (entry as { op?: unknown }).op === 'knob' &&
            (entry as { id?: unknown }).id === id;
          next[key] = isRef ? value : entry;
        }
        params = next;
      }
      return params ? { ...expr, args, params } : { ...expr, args };
    }
    case 'binary':
      return {
        ...expr,
        a: substituteKnob(expr.a, id, value),
        b: substituteKnob(expr.b, id, value),
      };
    case 'if':
      return {
        ...expr,
        cond: substituteKnob(expr.cond, id, value),
        then: substituteKnob(expr.then, id, value),
        else: substituteKnob(expr.else, id, value),
      };
    default:
      return expr;
  }
}

/**
 * Delete a knob. Links and channels that read it keep working: the knob's current
 * value is written into them, so the picture does not change.
 */
export function deleteKnob(project: Project, id: string): Project {
  const knob = project.knobs.find((entry) => entry.id === id);
  if (!knob) return project;
  const sub = (expr: Expr): Expr => substituteKnob(expr, id, knob.value);
  return {
    ...project,
    knobs: project.knobs.filter((entry) => entry.id !== id),
    channels: project.channels.map((channel) => ({ ...channel, expr: sub(channel.expr) })),
    grids: project.grids.map((grid) => ({
      ...grid,
      contents: grid.contents.map((layer) => {
        const props = { ...layer.props };
        for (const key of Object.keys(props) as PropertyId[]) {
          const value = props[key];
          if (value && value.kind === 'link') props[key] = { ...value, expr: sub(value.expr) };
        }
        return { ...layer, props };
      }),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Sources                                                                    */
/* -------------------------------------------------------------------------- */

/** Colour is the one channel a number cannot read directly. */
export function sourceIsColor(source: ChainSource): boolean {
  return source.kind === 'channel' && source.id === 'color';
}

/**
 * A new source for a chain, with the output mapping fixed so the link stays valid:
 * a colour property reading a colour is direct; reading a number needs a gradient.
 * A number property keeps its range.
 */
export function changeSource(
  target: PropertyId | 'derived',
  chain: Chain,
  source: ChainSource,
): Chain {
  const next: Chain = { ...chain, source };
  if (target === 'derived') return next;
  const fresh = defaultChainFor(target, source).output;
  if (target === 'color') {
    const wantsDirect = sourceIsColor(source);
    if (wantsDirect && chain.output.kind !== 'direct') return { ...next, output: fresh };
    // A number source keeps a gradient or a palette: only the kind of colour output may change.
    if (!wantsDirect && chain.output.kind !== 'gradient' && chain.output.kind !== 'palette') {
      return { ...next, output: fresh };
    }
    return next;
  }
  if (chain.output.kind !== 'range') return { ...next, output: fresh };
  return next;
}

/* -------------------------------------------------------------------------- */
/* Inspection plan                                                            */
/* -------------------------------------------------------------------------- */

export const SOURCE_KEY = 'src';
export const OUTPUT_KEY = 'out';

export interface InspectionPlan {
  exprs: Expr[];
  /** Card key of each expression: 'src', a step uid, 'out', `<combine uid>:src`. */
  keys: string[];
  index: Map<string, number>;
}

/**
 * Every expression the cards need histograms for: the top chain (source, each step,
 * the finished link), then the sub-chain of every combine step.
 */
export function planInspection(chain: Chain): InspectionPlan {
  const exprs: Expr[] = [];
  const keys: string[] = [];

  const add = (key: string, expr: Expr): void => {
    keys.push(key);
    exprs.push(expr);
  };

  const walk = (current: Chain, sourceKey: string, outputKey: string | null): void => {
    const prefixes = chainPrefixes(current);
    add(sourceKey, prefixes[0]);
    current.steps.forEach((step, i) => add(step.uid, prefixes[i + 1]));
    if (outputKey !== null) add(outputKey, prefixes[prefixes.length - 1]);
    for (const step of current.steps) {
      if (step.kind === 'combine') walk(step.other, `${step.uid}:src`, null);
    }
  };

  walk(chain, SOURCE_KEY, OUTPUT_KEY);
  const index = new Map<string, number>();
  keys.forEach((key, i) => index.set(key, i));
  return { exprs, keys, index };
}

/** The error to show under card `i`: only where it first appears, not on every card after. */
export function errorForCard(errors: readonly (string | null)[], i: number): string | null {
  const here = errors[i] ?? null;
  if (here === null) return null;
  return i > 0 && errors[i - 1] === here ? null : here;
}

/* -------------------------------------------------------------------------- */
/* Step helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Read a numeric parameter of a step by its catalog key. */
export function stepParam(step: Step, key: string): ParamValue | undefined {
  const value = (step as unknown as Record<string, unknown>)[key];
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && value !== null && (value as { op?: unknown }).op === 'knob') {
    return value as ParamValue;
  }
  return undefined;
}

/** The text of a combine mode in the select. */
export function combineModeName(mode: string): string {
  return COMBINE_MODES.find((entry) => entry.mode === mode)?.name ?? mode;
}

/** A new blank id for things the editor creates outside the catalog. */
export function freshUid(): string {
  return newUid();
}

/* -------------------------------------------------------------------------- */
/* Where things are used                                                      */
/* -------------------------------------------------------------------------- */

/** True when `node` (an Expr, or step params inside one) refers to the knob anywhere. */
export function refersToKnob(node: unknown, id: string): boolean {
  if (Array.isArray(node)) return node.some((item) => refersToKnob(item, id));
  if (node === null || typeof node !== 'object') return false;
  const record = node as Record<string, unknown>;
  if (record.op === 'knob' && record.id === id) return true;
  return Object.values(record).some((value) => refersToKnob(value, id));
}

/**
 * What reads a knob: the linked properties of the first layer (by id) and the
 * custom channels (by name), so the knob row can say what moving it changes.
 */
export function knobUsage(
  project: Project,
  id: string,
  contentId?: string,
): { props: PropertyId[]; channels: string[] } {
  const props: PropertyId[] = [];
  const layer =
    (contentId ? findContent(project, contentId)?.content : null) ??
    project.grids[0]?.contents[0];
  if (layer) {
    for (const key of Object.keys(layer.props) as PropertyId[]) {
      const value = layer.props[key];
      if (value && value.kind === 'link' && refersToKnob(value.expr, id)) props.push(key);
    }
  }
  const channels = project.channels.filter((channel) => refersToKnob(channel.expr, id)).map((c) => c.name);
  return { props, channels };
}

/** How many properties of the content follow a link. */
export function linkedCount(project: Project, contentId?: string): number {
  const layer =
    (contentId ? findContent(project, contentId)?.content : null) ??
    project.grids[0]?.contents[0];
  if (!layer) return 0;
  return Object.values(layer.props).filter((value) => value?.kind === 'link').length;
}
