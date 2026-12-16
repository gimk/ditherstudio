/**
 * A 64-bin sparkline of the values coming out of a card (§6): full card width, 22 px
 * tall. Bar heights use the square root of the count, so a few rare tones next to a
 * huge spike still show.
 */

import React from 'react';

import type { FieldSummary } from '../../../engine/inspectTypes';
import { formatNumber } from './linkModel';

const HEIGHT = 22;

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

export const MiniHistogram: React.FC<{
  summary?: FieldSummary;
  dim?: boolean;
  /** Labels for the two ends: what 0 and 1 stand for. */
  axis?: [string, string];
}> = ({ summary, dim = false, axis }) => {
  const bars = summary ? histogramBars(summary.histogram) : [];
  const count = bars.length || 64;
  const path = bars
    .map((bar, i) => {
      if (bar <= 0) return '';
      const h = Math.max(1, bar * (HEIGHT - 1));
      return `M${i} ${HEIGHT}h1v${-h.toFixed(2)}h-1z`;
    })
    .join('');
  const title = summary
    ? `${summary.kind === 'color' ? 'Brightness of the colors' : 'Values'}: ${formatNumber(summary.min)} to ${formatNumber(summary.max)}, mean ${formatNumber(summary.mean)}`
    : 'Waiting for values';

  const chart = (
    <svg
      className={`rl-hist${dim ? ' is-dim' : ''}${summary ? '' : ' is-empty'}`}
      viewBox={`0 0 ${count} ${HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <line className="rl-hist-base" x1="0" y1={HEIGHT - 0.5} x2={count} y2={HEIGHT - 0.5} />
      <path className="rl-hist-bars" d={path} />
    </svg>
  );
  if (!axis) return chart;
  return (
    <div className="rl-hist-wrap">
      {chart}
      <div className="rl-hist-axis" aria-hidden>
        <span>{axis[0]}</span>
        <span>{axis[1]}</span>
      </div>
    </div>
  );
};
