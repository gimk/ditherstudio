import React, { useMemo } from 'react';
import { Minus, Plus } from 'lucide-react';
import { NumberInput } from './controlPrimitives';

export interface QuantizeLevelsControlProps {
  value?: number; // 0 (auto) or 2..256
  onChange: (val: number) => void;
}

const QUANTIZE_PRESETS: { label: string; value: number; title: string }[] = [
  { label: '2', value: 2, title: '2 Levels — 1-bit Monochrome' },
  { label: '4', value: 4, title: '4 Levels — 2-bit (Game Boy / CGA)' },
  { label: '8', value: 8, title: '8 Levels — 3-bit Color' },
  { label: '16', value: 16, title: '16 Levels — 4-bit (C64 / PICO-8)' },
  { label: '32', value: 32, title: '32 Levels — 5-bit Depth' },
  { label: '64', value: 64, title: '64 Levels — 6-bit Posterization' },
  { label: '128', value: 128, title: '128 Levels — 7-bit Semi-continuous' },
  { label: 'Max', value: 256, title: 'Max (256 Levels — Continuous Tone)' },
];

export const QuantizeLevelsControl: React.FC<QuantizeLevelsControlProps> = ({
  value = 0,
  onChange,
}) => {
  const normalizedVal = !value || value <= 0 || value >= 256 ? 256 : value;
  const isMax = !value || value <= 0 || value >= 256;

  // Logarithmic slider warp mapping:
  // pos 0..100 -> exponential 2^1..2^8 (2 to 256)
  const sliderPos = useMemo(() => {
    const clamped = Math.max(2, Math.min(256, normalizedVal));
    const exp = Math.log2(clamped); // 1 to 8
    const t = (exp - 1) / 7; // 0 to 1
    return Math.round(t * 100);
  }, [normalizedVal]);

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pos = parseInt(e.target.value, 10);
    const t = pos / 100; // 0 to 1
    const exp = 1 + t * 7; // 1 to 8
    const rawVal = Math.round(Math.pow(2, exp));
    const nextVal = Math.max(2, Math.min(256, rawVal));
    onChange(nextVal >= 256 ? 0 : nextVal);
  };

  const handleStep = (delta: number) => {
    const next = normalizedVal + delta;
    if (next < 2) {
      onChange(2);
    } else if (next >= 256) {
      onChange(0);
    } else {
      onChange(next);
    }
  };

  return (
    <div className="quantize-controls-section">
      <div className="tonal-subheading tonal-subheading-flush">
        <span>Quantize Depth</span>
        {!isMax && (
          <button
            type="button"
            className="btn-reset"
            onClick={() => onChange(0)}
            title="Reset Quantization Depth to Max"
          >
            Reset
          </button>
        )}
      </div>

      {/* Quick Bit-Depth Preset Chips */}
      <div className="quantize-chip-row quantize-chip-row-inset">
        {QUANTIZE_PRESETS.map((p) => {
          const isSelected = p.value === 256 ? isMax : normalizedVal === p.value;
          return (
            <button
              key={p.value}
              type="button"
              className={`quantize-chip ${isSelected ? 'active' : ''}`}
              onClick={() => onChange(p.value === 256 ? 0 : p.value)}
              title={p.title}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* Stepper + Warp Slider + Numeric Direct Entry */}
      <div className="control-inline">
        <button
          type="button"
          className="slider-nudge-btn"
          disabled={normalizedVal <= 2}
          onClick={() => handleStep(-1)}
          title="Decrease levels by 1"
        >
          <Minus size={10} />
        </button>

        <input
          type="range"
          className="range-slider"
          min={0}
          max={100}
          step={1}
          value={sliderPos}
          onChange={handleSliderChange}
          title={`Quantize level: ${isMax ? 'Max (256)' : normalizedVal}`}
        />

        <button
          type="button"
          className="slider-nudge-btn"
          disabled={isMax}
          onClick={() => handleStep(1)}
          title="Increase levels by 1"
        >
          <Plus size={10} />
        </button>

        <NumberInput
          value={normalizedVal}
          min={2}
          max={256}
          step={1}
          onChange={(val) => onChange(val >= 256 ? 0 : Math.max(2, val))}
        />
      </div>
    </div>
  );
};
