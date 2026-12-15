/**
 * The last card of a link, pinned: what 0 and 1 become in the property's own units
 * (size × cell, rotation °, opacity 0–1), or the gradient stops of a colour.
 * Derived channels have no output card.
 */

import React from 'react';
import { ArrowRightToLine } from 'lucide-react';

import type { Color } from '../../../core/document/types';
import type { Chain, ChainOutput } from '../../../core/expr/chainTypes';
import { DeferredColorInput, NumberInput } from '../../widgets/controlPrimitives';
import { colorToHex, hexToColor } from '../colorHex';
import { CardFrame } from './CardFrame';
import { OUTPUT_KEY } from './linkModel';
import { useChainEditor, type ChainChange } from './chainContext';
import { ParamControl } from './ParamControl';

type Stop = { pos: number; color: Color };

/** A new stop halfway into the largest gap, colored between its neighbours. */
export function addStop(stops: readonly Stop[]): Stop[] {
  if (stops.length < 2) return [...stops];
  const sorted = [...stops].sort((a, b) => a.pos - b.pos);
  let at = 0;
  let widest = -1;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gap = sorted[i + 1].pos - sorted[i].pos;
    if (gap > widest) {
      widest = gap;
      at = i;
    }
  }
  const a = sorted[at];
  const b = sorted[at + 1];
  const mix = (x: number, y: number): number => (x + y) / 2;
  const added: Stop = {
    pos: Number(mix(a.pos, b.pos).toFixed(3)),
    color: {
      r: mix(a.color.r, b.color.r),
      g: mix(a.color.g, b.color.g),
      b: mix(a.color.b, b.color.b),
      a: mix(a.color.a, b.color.a),
    },
  };
  return [...sorted, added].sort((x, y) => x.pos - y.pos);
}

export const OutputCard: React.FC<{ chain: Chain; onChange: ChainChange }> = ({
  chain,
  onChange,
}) => {
  const editor = useChainEditor();
  const output: ChainOutput = chain.output;
  const spec = editor.spec;

  const setOutput = (next: ChainOutput, coalesceKey?: string): void =>
    onChange({ ...chain, output: next }, coalesceKey ? { coalesceKey } : undefined);

  if (output.kind === 'range' && spec) {
    const common = {
      min: spec.min,
      max: spec.max,
      step: spec.step,
      knobbable: true,
      knobMin: spec.knobMin,
      knobMax: spec.knobMax,
      knobs: editor.knobs,
      slider: false,
      bare: true,
    } as const;
    return (
      <CardFrame
        cardKey={OUTPUT_KEY}
        className="rl-output"
        icon={<ArrowRightToLine size={13} aria-hidden />}
        title={`Output ${spec.label.toLowerCase()}`}
      >
        <div className="rl-pair">
          <span className="rl-param-label">0 →</span>
          <ParamControl
            {...common}
            label={`${spec.label} at 0`}
            value={output.lo}
            coalesceKey="chain.out.lo"
            onSet={(lo, opts) => onChange({ ...chain, output: { ...output, lo } }, opts)}
          />
          <span className="rl-arrow">1 →</span>
          <ParamControl
            {...common}
            label={`${spec.label} at 1`}
            value={output.hi}
            coalesceKey="chain.out.hi"
            onSet={(hi, opts) => onChange({ ...chain, output: { ...output, hi } }, opts)}
          />
          {spec.unit && <span className="rl-unit">{spec.unit}</span>}
        </div>
      </CardFrame>
    );
  }

  if (output.kind === 'gradient') {
    const stops = output.stops;
    const writeStop = (index: number, patch: Partial<Stop>, coalesceKey?: string): void =>
      setOutput(
        { kind: 'gradient', stops: stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)) },
        coalesceKey,
      );
    return (
      <CardFrame
        cardKey={OUTPUT_KEY}
        className="rl-output"
        icon={<ArrowRightToLine size={13} aria-hidden />}
        title="Output gradient"
      >
        <div
          className="rl-gradient-bar"
          style={{
            background: `linear-gradient(90deg, ${[...stops]
              .sort((a, b) => a.pos - b.pos)
              .map((stop) => `${colorToHex(stop.color)} ${stop.pos * 100}%`)
              .join(', ')})`,
          }}
        />
        {stops.map((stop, index) => (
          <div className="rl-pair" key={index}>
            <span className="rl-param-label">{index === 0 ? 'From' : index === stops.length - 1 ? 'To' : 'Stop'}</span>
            <NumberInput
              value={stop.pos}
              min={0}
              max={1}
              step={0.01}
              onChange={(pos) => writeStop(index, { pos }, `chain.out.stop${index}.pos`)}
            />
            <DeferredColorInput
              value={colorToHex(stop.color)}
              showHexField={false}
              title="Color at this position"
              onChange={(hex) => writeStop(index, { color: hexToColor(hex, stop.color.a) })}
            />
            {stops.length > 2 && (
              <button
                type="button"
                className="rl-tool"
                title="Remove this stop"
                aria-label="Remove stop"
                onClick={() => setOutput({ kind: 'gradient', stops: stops.filter((_, i) => i !== index) })}
              >
                ×
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className="btn btn-sm rl-wide-btn"
          title="Add a color stop between the others"
          onClick={() => setOutput({ kind: 'gradient', stops: addStop(stops) })}
        >
          + STOP
        </button>
      </CardFrame>
    );
  }

  return null;
};
