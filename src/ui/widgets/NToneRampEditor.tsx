import React from 'react';
import { DeferredColorInput, NumberInput } from './controlPrimitives';
import {
  ArrowLeftRight,
  Wand2,
  Plus,
  Minus,
  AlignHorizontalDistributeCenter,
} from 'lucide-react';
import { toneBandShares, TONE_WEIGHT_NEUTRAL } from '../../core/adjust/toneBands';

function parseHex(hex: string): { r: number; g: number; b: number } {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  const num = parseInt(clean, 16);
  if (isNaN(num) || clean.length < 6) return { r: 128, g: 128, b: 128 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [clamp(r), clamp(g), clamp(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function interpolateStops(stops: string[], newCount: number): string[] {
  if (newCount < 2) return stops.slice(0, 1);
  if (stops.length === 0) return ['#000000', '#ffffff'];
  if (stops.length === 1) return [stops[0], stops[0]];

  const parsed = stops.map(parseHex);
  const result: string[] = [];

  for (let i = 0; i < newCount; i++) {
    const t = i / (newCount - 1);
    const p = t * (parsed.length - 1);
    const lowIdx = Math.floor(p);
    const highIdx = Math.min(parsed.length - 1, Math.ceil(p));
    const subT = p - lowIdx;

    const c1 = parsed[lowIdx];
    const c2 = parsed[highIdx];

    const r = c1.r + (c2.r - c1.r) * subT;
    const g = c1.g + (c2.g - c1.g) * subT;
    const b = c1.b + (c2.b - c1.b) * subT;

    result.push(rgbToHex(r, g, b));
  }
  return result;
}

/**
 * Neutral band weight. Weights are relative, so all-equal is an even split.
 *
 * Taken from the engine rather than restated: neutral is the value at which
 * `buildToneBandLut` returns null and the ramp behaves exactly as it did before
 * weights existed. A UI that disagreed would leave the warp quietly on after a
 * reset.
 */
export const NEUTRAL_STOP_WEIGHT = TONE_WEIGHT_NEUTRAL;

/** Most stops the engine and this editor will carry. */
export const MAX_TONE_STOPS = 256;

/**
 * Resample a ramp to a new stop count, keeping colours and weights aligned.
 *
 * Shared by both editors on purpose. Colours and weights are matched by array
 * length -- `resolveToneStops` falls back to neutral the moment they disagree --
 * so any code path that changes the count and forgets the weights silently
 * wipes them. One helper means that can only be got wrong once.
 *
 * Weights carry over by position and pad with neutral. Any mapping is arguable
 * once the stops themselves have moved, but truncate-and-pad at least leaves
 * the shadow end -- the one people actually tune -- where they put it.
 *
 * `maxStops` is a layout limit for the caller, not an engine one. The ceiling
 * is that limit or the current length, whichever is larger, so a ramp that
 * arrived longer than a panel wants to show shortens one step at a time rather
 * than collapsing to the cap on the first press.
 */
export function resampleRamp(
  colors: string[],
  weights: number[],
  nextCount: number,
  maxStops: number = MAX_TONE_STOPS
): { colors: string[]; weights: number[] } {
  const ceiling = Math.max(maxStops, colors.length);
  const clamped = Math.max(2, Math.min(ceiling, nextCount));
  if (clamped === colors.length) return { colors, weights };
  return {
    colors: interpolateStops(colors, clamped),
    weights: Array.from({ length: clamped }, (_, i) => weights[i] ?? NEUTRAL_STOP_WEIGHT),
  };
}

export interface NToneRampEditorProps {
  stops?: string[];
  /**
   * Share of the tonal range each stop covers. One per stop; the engine treats
   * a length mismatch as neutral.
   */
  weights?: number[];
  /**
   * Colours and weights always travel together -- count, reverse and presets
   * all change both, and a caller able to update one alone could desynchronise
   * their lengths.
   */
  onChangeRamp: (newStops: string[], newWeights: number[]) => void;
}

const TONE_COUNT_PRESETS = [2, 3, 4, 8, 16];

export const NToneRampEditor: React.FC<NToneRampEditorProps> = ({
  stops = ['#0a0a0a', '#00a848', '#00ff66'],
  weights,
  onChangeRamp,
}) => {
  const currentStops = stops && stops.length >= 2 ? stops : ['#000000', '#ffffff'];
  const count = currentStops.length;
  const currentWeights =
    weights && weights.length === count
      ? weights
      : currentStops.map(() => NEUTRAL_STOP_WEIGHT);

  const handleSetCount = (newCount: number) => {
    const next = resampleRamp(currentStops, currentWeights, newCount);
    if (next.colors === currentStops) return;
    onChangeRamp(next.colors, next.weights);
  };

  const handleUpdateStop = (index: number, newColor: string) => {
    const updated = [...currentStops];
    updated[index] = newColor;
    onChangeRamp(updated, currentWeights);
  };

  const handleSetWeight = (index: number, value: number) => {
    const updated = [...currentWeights];
    updated[index] = value;
    onChangeRamp(currentStops, updated);
  };

  /* Reversing the ramp reverses its shape too, or the widths stay behind. */
  const handleReverse = () => {
    onChangeRamp([...currentStops].reverse(), [...currentWeights].reverse());
  };

  const handleInterpolate = () => {
    if (currentStops.length <= 2) return;
    const first = currentStops[0];
    const last = currentStops[currentStops.length - 1];
    onChangeRamp(interpolateStops([first, last], count), currentWeights);
  };

  const isEvenWeighting = currentWeights.every((w) => w === currentWeights[0]);

  const handleEvenWeights = () => {
    onChangeRamp(currentStops, currentStops.map(() => NEUTRAL_STOP_WEIGHT));
  };

  /*
   * Band shares and boundaries come from the engine's toneBandShares calculation.
   *
   * Boundaries represent the actual transition points where each color band
   * begins and ends across the luminance spectrum (0..1).
   */
  const shares = toneBandShares(currentWeights, count);
  const boundaries: number[] = [];
  let cum = 0;
  for (let i = 0; i < count - 1; i++) {
    cum += shares[i];
    boundaries.push(cum);
  }

  /*
   * Centers of each band, used to position the color stops in the linear gradient.
   */
  const gradientCss = `linear-gradient(to right, ${currentStops
    .map((c, i) => {
      const start = i === 0 ? 0 : boundaries[i - 1] * 100;
      const end = i === count - 1 ? 100 : boundaries[i] * 100;
      const center = (start + end) / 2;
      return `${c} ${center.toFixed(1)}%`;
    })
    .join(', ')})`;

  const isLargeCount = count > 12;

  return (
    <div className="ntone-editor-container">
      {/* 1. Live Gradient Preview Bar with Color Band Boundary Lines */}
      <div className="ntone-gradient-preview" style={{ background: gradientCss }} title="Live N-Tone Color Ramp">
        <div className="ntone-gradient-stops-overlay">
          {count <= 32 &&
            boundaries.map((b, idx) => {
              const bPct = b * 100;
              const leftRole = idx === 0 ? 'Shadow' : `Tone ${idx + 1}`;
              const rightRole = idx === count - 2 ? 'Highlight' : `Tone ${idx + 2}`;
              return (
                <div
                  key={idx}
                  className="ntone-gradient-boundary-tick"
                  style={{ left: `calc(${bPct.toFixed(2)}% - 1px)` }}
                  title={`Boundary between ${leftRole} and ${rightRole}: ${Math.round(bPct)}%`}
                />
              );
            })}
        </div>
      </div>

      {/* 2. Tone Count Header with Quick Preset Chips & Stepper */}
      <div className="ntone-count-row">
        <span className="control-label">Tones</span>
        <div className="ntone-count-controls">
          <div className="ntone-chip-group">
            {TONE_COUNT_PRESETS.map((num) => (
              <button
                key={num}
                type="button"
                className={`ntone-count-chip ${count === num ? 'active' : ''}`}
                onClick={() => handleSetCount(num)}
                title={`Set to ${num} tones`}
              >
                {num}
              </button>
            ))}
          </div>

          <div className="ntone-stepper">
            <button
              type="button"
              className="slider-nudge-btn"
              disabled={count <= 2}
              onClick={() => handleSetCount(count - 1)}
              title="Decrease tones count"
            >
              <Minus size={11} />
            </button>
            <NumberInput
              value={count}
              min={2}
              max={256}
              step={1}
              onChange={handleSetCount}
            />
            <button
              type="button"
              className="slider-nudge-btn"
              disabled={count >= 256}
              onClick={() => handleSetCount(count + 1)}
              title="Increase tones count"
            >
              <Plus size={11} />
            </button>
          </div>
        </div>
      </div>

      {/* 3. Utility Actions Toolbar */}
      <div className="ntone-toolbar">
        <div className="btn-group-inline">
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleReverse}
            title="Reverse Ramp (Invert Highlight & Shadow order)"
          >
            <ArrowLeftRight size={11} className="header-btn-icon" />
            REV
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleInterpolate}
            disabled={count <= 2}
            title="Auto-interpolate intermediate colors between first and last stop"
          >
            <Wand2 size={11} className="header-btn-icon" />
            Blend
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleEvenWeights}
            disabled={isEvenWeighting}
            title="Give every stop an equal share of the tonal range"
          >
            <AlignHorizontalDistributeCenter size={11} className="header-btn-icon" />
            Even
          </button>
        </div>
      </div>

      {/* 4. Color Stops List */}
      <div
        className="ntone-stops-list"
        style={isLargeCount ? { maxHeight: '280px', overflowY: 'auto', paddingRight: '2px' } : undefined}
      >
        {currentStops.map((stopColor, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === count - 1;
          const roleLabel = isFirst ? 'Shadow' : isLast ? 'Highlight' : `Tone ${idx + 1}`;
          const startPct = Math.round((isFirst ? 0 : boundaries[idx - 1]) * 100);
          const endPct = Math.round((isLast ? 1 : boundaries[idx]) * 100);
          const sharePct = Math.round(shares[idx] * 100);

          return (
            <div key={idx} className="ntone-stop-card">
              <div className="ntone-stop-header">
                <div className="ntone-stop-info">
                  <span className="ntone-stop-badge">{idx + 1}</span>
                  <span className="ntone-stop-label">{roleLabel}</span>
                  <span className="ntone-stop-pct" title={`Luminance range: ${startPct}% to ${endPct}% (${sharePct}% share)`}>
                    {startPct}%–{endPct}%
                  </span>
                </div>
                <DeferredColorInput
                  value={stopColor}
                  fallback="#ffffff"
                  hexFieldWidth="74px"
                  onChange={(c) => handleUpdateStop(idx, c)}
                />
              </div>

              {count <= 32 && (
                <div className="ntone-stop-weight-row">
                  <span className="ntone-weight-label">Width</span>
                  <input
                    type="range"
                    className="range-slider ntone-stop-weight"
                    min={0}
                    max={100}
                    step={1}
                    value={currentWeights[idx]}
                    onChange={(e) => handleSetWeight(idx, parseInt(e.target.value, 10))}
                    onDoubleClick={() => handleSetWeight(idx, NEUTRAL_STOP_WEIGHT)}
                    title={`Band width for ${roleLabel.toLowerCase()} (${sharePct}% share). Double-click to reset.`}
                  />
                  <span className="ntone-weight-value">{currentWeights[idx]}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
