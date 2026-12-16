/**
 * A 64-bin chart of the values coming out of a card (§6): how many cells have each
 * value, from 0 on the left to 1 on the right.
 *
 * Bar heights use the square root of the count, so a few rare tones next to a huge
 * spike still show. A single bin far above all the others (a flat background, for
 * example) is cut at the top and marked, instead of flattening every other bar.
 * Under the chart, the two ends are named in words ("Dark", "Light") and a caption
 * says what the chart counts.
 */

import React from 'react';

import type { FieldSummary } from '../../../engine/inspectTypes';
import { formatNumber } from './linkModel';

const HEIGHT = 32;
/** A bin this many times taller than the next tallest is cut. */
const SPIKE_RATIO = 4;
/** Where the scale tops out when a spike is cut: this many times the next tallest. */
const SPIKE_HEADROOM = 1.6;

/** Bar heights 0–1 for a histogram, tallest bin = 1. Empty input gives all zeros. */
export function histogramBars(histogram: ArrayLike<number>): number[] {
  let max = 0;
  for (let i = 0; i < histogram.length; i += 1) max = Math.max(max, histogram[i]);
  const out: number[] = [];
  for (let i = 0; i < histogram.length; i += 1) {
    out.push(max > 0 ? Math.sqrt(histogram[i] / max) : 0);
  }
  return out;
}

/**
 * Bar heights 0–1 like {@link histogramBars}, but a lone spike is cut: the scale
 * then tops out a little above the second tallest bin, and the cut bins are listed.
 */
export function clippedBars(histogram: ArrayLike<number>): { bars: number[]; clipped: Set<number> } {
  let first = 0;
  let second = 0;
  for (let i = 0; i < histogram.length; i += 1) {
    const value = histogram[i];
    if (value > first) {
      second = first;
      first = value;
    } else if (value > second) {
      second = value;
    }
  }
  const clipped = new Set<number>();
  if (first === 0) return { bars: Array.from({ length: histogram.length }, () => 0), clipped };
  const top = second > 0 && first > second * SPIKE_RATIO ? second * SPIKE_HEADROOM : first;
  const bars: number[] = [];
  for (let i = 0; i < histogram.length; i += 1) {
    const value = histogram[i];
    if (value > top) clipped.add(i);
    bars.push(Math.sqrt(Math.min(value, top) / top));
  }
  return { bars, clipped };
}

export const MiniHistogram: React.FC<{
  summary?: FieldSummary;
  dim?: boolean;
  /** Labels for the two ends: what 0 and 1 stand for. */
  axis?: [string, string];
  /** What the chart counts, shown between the two end labels. */
  caption?: string;
}> = ({ summary, dim = false, axis, caption }) => {
  const { bars, clipped } = summary ? clippedBars(summary.histogram) : { bars: [], clipped: new Set<number>() };
  const count = bars.length || 64;
  const barPath = (keep: (index: number) => boolean): string =>
    bars
      .map((bar, i) => {
        if (bar <= 0 || !keep(i)) return '';
        const h = Math.max(1, bar * (HEIGHT - 1));
        return `M${i + 0.1} ${HEIGHT}h0.8v${-h.toFixed(2)}h-0.8z`;
      })
      .join('');
  const title = summary
    ? `${summary.kind === 'color' ? 'Brightness of the colors' : 'Values'}: ${formatNumber(summary.min)} to ${formatNumber(summary.max)}, mean ${formatNumber(summary.mean)}`
    : 'Waiting for values';

  return (
    <div className={`rl-hist-wrap${dim ? ' is-dim' : ''}`}>
      <svg
        className={`rl-hist${summary ? '' : ' is-empty'}`}
        viewBox={`0 0 ${count} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={title}
      >
        <title>{title}</title>
        <line className="rl-hist-base" x1="0" y1={HEIGHT - 0.5} x2={count} y2={HEIGHT - 0.5} />
        <path className="rl-hist-bars" d={barPath((i) => !clipped.has(i))} />
        {clipped.size > 0 && <path className="rl-hist-bars is-clipped" d={barPath((i) => clipped.has(i))} />}
      </svg>
      {(axis || caption) && (
        <div className="rl-hist-axis" aria-hidden>
          <span>{axis?.[0] ?? ''}</span>
          {caption && <span className="rl-hist-caption">{caption}</span>}
          <span>{axis?.[1] ?? ''}</span>
        </div>
      )}
    </div>
  );
};
