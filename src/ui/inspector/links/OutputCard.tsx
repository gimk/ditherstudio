/**
 * The last card of a link, pinned: what 0 and 1 become in the property's own units
 * (size × cell, rotation °, opacity 0–1), or, for a colour, the way a number becomes
 * a colour: a gradient (blends between stops) or a palette (picks one colour, no
 * blending). Derived channels have no output card.
 */

import React from 'react';
import { ArrowRightToLine } from 'lucide-react';

import type { Chain, ChainOutput } from '../../../core/expr/chainTypes';
import { COLOR_OUTPUTS } from '../../../core/expr/catalog';
import {
  GRADIENT_MAX,
  GRADIENT_PRESETS,
  PALETTE_MAX,
  PALETTE_MIN,
  PALETTE_PRESETS,
  addStop,
  gradientToPalette,
  paletteToGradient,
  type GradientStop as Stop,
} from '../../../core/expr/colorLists';
import { DeferredColorInput, NumberInput } from '../../widgets/controlPrimitives';
import { colorToHex, hexToColor } from '../colorHex';
import { CardFrame } from './CardFrame';
import { OUTPUT_KEY, SOURCE_KEY, formatNumber, resolveParam } from './linkModel';
import { useChainEditor, type ChainChange } from './chainContext';
import { ParamControl } from './ParamControl';

/** CSS for a bar of stops: blended for a gradient, hard-edged bands for a palette. */
function barBackground(stops: readonly Stop[], palette: boolean): string {
  if (!palette) {
    return `linear-gradient(90deg, ${[...stops]
      .sort((a, b) => a.pos - b.pos)
      .map((stop) => `${colorToHex(stop.color)} ${stop.pos * 100}%`)
      .join(', ')})`;
  }
  const n = stops.length;
  const bands = stops.map((stop, i) => `${colorToHex(stop.color)} ${(i / n) * 100}% ${((i + 1) / n) * 100}%`);
  return `linear-gradient(90deg, ${bands.join(', ')})`;
}

const PALETTE_HINT =
  'Put a dither or steps step before this output for a classic limited-colour look.';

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
      unit: spec.unit || undefined,
    } as const;
    // The finished values sit outside 0–1, where the bins cannot hold them, so the
    // card shows what goes in (0–1) with its ends labelled in what comes out.
    const inputKey = chain.steps.length > 0 ? chain.steps[chain.steps.length - 1].uid : SOURCE_KEY;
    const ends: [string, string] = [
      `${formatNumber(resolveParam(output.lo, editor.knobs))}${spec.unit}`,
      `${formatNumber(resolveParam(output.hi, editor.knobs))}${spec.unit}`,
    ];
    return (
      <CardFrame
        cardKey={OUTPUT_KEY}
        className="rl-output"
        icon={<ArrowRightToLine size={13} aria-hidden />}
        title={`${spec.label} range`}
        histogramKey={inputKey}
        axis={ends}
      >
        <div className="rl-out-grid">
          <div className="rl-out-field">
            <span className="rl-out-label">At 0</span>
            <ParamControl
              {...common}
              label={`${spec.label} at 0`}
              value={output.lo}
              coalesceKey="chain.out.lo"
              onSet={(lo, opts) => onChange({ ...chain, output: { ...output, lo } }, opts)}
            />
          </div>
          <div className="rl-out-field">
            <span className="rl-out-label">At 1</span>
            <ParamControl
              {...common}
              label={`${spec.label} at 1`}
              value={output.hi}
              coalesceKey="chain.out.hi"
              onSet={(hi, opts) => onChange({ ...chain, output: { ...output, hi } }, opts)}
            />
          </div>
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
        title={`Output ${COLOR_OUTPUTS.gradient.name.toLowerCase()}`}
      >
        <ModeSwitch active="gradient" onPick={(mode) => setOutput(switchTo(output, mode))} />
        <p className="rl-hint">{COLOR_OUTPUTS.gradient.description}</p>
        <div className="rl-gradient-bar" style={{ background: barBackground(stops, false) }} />
        <PresetRow
          label="Gradient presets"
          presets={GRADIENT_PRESETS.map((preset) => ({ id: preset.id, name: preset.name }))}
          onPick={(id) => {
            const preset = GRADIENT_PRESETS.find((entry) => entry.id === id);
            if (preset) setOutput({ kind: 'gradient', stops: preset.stops.map((s) => ({ pos: s.pos, color: { ...s.color } })) });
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
          title={stops.length >= GRADIENT_MAX ? `A gradient takes at most ${GRADIENT_MAX} stops` : 'Add a color stop between the others'}
          disabled={stops.length >= GRADIENT_MAX}
          onClick={() => setOutput({ kind: 'gradient', stops: addStop(stops) })}
        >
          + STOP
        </button>
      </CardFrame>
    );
  }

  if (output.kind === 'palette') {
    const colors = output.colors;
    const writeColor = (index: number, hex: string, coalesceKey?: string): void =>
      setOutput(
        {
          kind: 'palette',
          colors: colors.map((color, i) => (i === index ? hexToColor(hex, color.a) : color)),
        },
        coalesceKey,
      );
    const move = (index: number, to: number): void => {
      const next = [...colors];
      const [moved] = next.splice(index, 1);
      next.splice(to, 0, moved);
      setOutput({ kind: 'palette', colors: next });
    };
    return (
      <CardFrame
        cardKey={OUTPUT_KEY}
        className="rl-output"
        icon={<ArrowRightToLine size={13} aria-hidden />}
        title={`Output ${COLOR_OUTPUTS.palette.name.toLowerCase()}`}
      >
        <ModeSwitch active="palette" onPick={(mode) => setOutput(switchTo(output, mode))} />
        <p className="rl-hint">
          {COLOR_OUTPUTS.palette.description} {PALETTE_HINT}
        </p>
        <div className="rl-gradient-bar" style={{ background: barBackground(colors.map((color, i) => ({ pos: i, color })), true) }} />
        <PresetRow
          label="Palette presets"
          presets={PALETTE_PRESETS.map((preset) => ({ id: preset.id, name: preset.name }))}
          onPick={(id) => {
            const preset = PALETTE_PRESETS.find((entry) => entry.id === id);
            if (preset) setOutput({ kind: 'palette', colors: preset.colors.map((color) => ({ ...color })) });
          }}
        />
        {colors.map((color, index) => (
          <div className="rl-pair" key={index}>
            <span className="rl-param-label">{`Colour ${index + 1}`}</span>
            <DeferredColorInput
              value={colorToHex(color)}
              showHexField={false}
              title={`Colour ${index + 1} of the palette`}
              onChange={(hex) => writeColor(index, hex)}
            />
            <button
              type="button"
              className="rl-tool"
              title="Move this colour up in the list"
              aria-label="Move colour up"
              disabled={index === 0}
              onClick={() => move(index, index - 1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="rl-tool"
              title="Move this colour down in the list"
              aria-label="Move colour down"
              disabled={index === colors.length - 1}
              onClick={() => move(index, index + 1)}
            >
              ↓
            </button>
            {colors.length > PALETTE_MIN && (
              <button
                type="button"
                className="rl-tool"
                title="Remove this colour"
                aria-label="Remove colour"
                onClick={() => setOutput({ kind: 'palette', colors: colors.filter((_, i) => i !== index) })}
              >
                ×
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className="btn btn-sm rl-wide-btn"
          title={colors.length >= PALETTE_MAX ? `A palette takes at most ${PALETTE_MAX} colours` : 'Add a colour at the end of the list'}
          disabled={colors.length >= PALETTE_MAX}
          onClick={() => setOutput({ kind: 'palette', colors: [...colors, { ...colors[colors.length - 1] }] })}
        >
          + COLOUR
        </button>
      </CardFrame>
    );
  }

  return null;
};

/** The other colour output, carrying the colours or stops across. */
function switchTo(output: ChainOutput, mode: 'gradient' | 'palette'): ChainOutput {
  if (output.kind === 'gradient' && mode === 'palette') {
    return { kind: 'palette', colors: gradientToPalette(output.stops) };
  }
  if (output.kind === 'palette' && mode === 'gradient') {
    return { kind: 'gradient', stops: paletteToGradient(output.colors) };
  }
  return output;
}

const ModeSwitch: React.FC<{ active: 'gradient' | 'palette'; onPick: (mode: 'gradient' | 'palette') => void }> = ({
  active,
  onPick,
}) => (
  <div className="rl-mode-switch" role="group" aria-label="Colour output type">
    {(['gradient', 'palette'] as const).map((mode) => (
      <button
        key={mode}
        type="button"
        className="btn btn-sm rl-mode-btn"
        aria-pressed={active === mode}
        onClick={() => {
          if (mode !== active) onPick(mode);
        }}
      >
        {COLOR_OUTPUTS[mode].name}
      </button>
    ))}
  </div>
);

const PresetRow: React.FC<{
  label: string;
  presets: { id: string; name: string }[];
  onPick: (id: string) => void;
}> = ({ label, presets, onPick }) => (
  <div className="rl-presets" role="group" aria-label={label}>
    {presets.map((preset) => (
      <button key={preset.id} type="button" className="btn btn-sm rl-preset" onClick={() => onPick(preset.id)}>
        {preset.name}
      </button>
    ))}
  </div>
);
