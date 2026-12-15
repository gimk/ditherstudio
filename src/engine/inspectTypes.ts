/**
 * Link inspection: what the chain editor asks the engine while the user edits a link
 * (rework-plan.md §6, "Each card shows a mini histogram" and "Hovering a card previews
 * its output on the canvas").
 *
 * The UI sends the chain's intermediate expressions in order (the source alone, then
 * the source plus step 1, …, then the whole link). The engine evaluates them on the
 * current cells of the given layer — re-using its sampling and channel caches, never
 * re-sampling — and answers with one summary per expression. When `heatmapIndex` is a
 * number, the engine also publishes an overlay frame that draws every cell as a grey
 * square whose brightness is that expression's value (colors via their brightness),
 * mapped from [min, max] of that field to [0, 1]. `heatmapIndex: null` removes it.
 */

import type { Expr } from '../core/document/types';

export const INSPECT_BINS = 64;

export interface InspectRequest {
  /** Increasing per client. Only the newest answer is used. */
  requestId: number;
  layerIndex: number;
  exprs: Expr[];
  heatmapIndex: number | null;
}

export interface FieldSummary {
  kind: 'number' | 'color';
  /** Over the drawn cells. For colors: of their brightness. */
  min: number;
  max: number;
  mean: number;
  /** INSPECT_BINS bins over [0, 1]; values outside are counted in the first / last bin. */
  histogram: Uint32Array;
}

export interface InspectResult {
  requestId: number;
  /** One entry per request expression; `null` where that expression failed. */
  summaries: (FieldSummary | null)[];
  /** Plain-language error per expression (§5.3), `null` where it succeeded. */
  errors: (string | null)[];
}
