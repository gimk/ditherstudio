/**
 * Grid section: preset plus the parameters Phase 1 supports (§4.3, §12 Phase 1:
 * `square`, `rect`, `hex` only).
 *
 * `GridSpec` is a union, so every edit here goes through the small helpers at the
 * top: they keep the preset's own fields (aspect, orientation) when they are still
 * meaningful and drop them when they are not, instead of spreading a stale field
 * into a shape that does not have it.
 */

import React from 'react';
import { Grid3x3 } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import type { GridCommon, GridPreset, GridSpec } from '../../core/document/types';
import { DEFAULT_GRID_COMMON, DEFAULT_COLUMNS } from '../../core/document/defaults';
import { ChoiceRow, Hint, LogSliderRow, SeedRow, SliderRow } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

type Phase1Preset = 'square' | 'rect' | 'hex';

const PRESET_OPTIONS = [
  { value: 'square' as const, label: 'SQUARE', title: 'Square cells on a square raster' },
  { value: 'rect' as const, label: 'RECT', title: 'Rectangular cells, e.g. the monospace aspect' },
  { value: 'hex' as const, label: 'HEX', title: 'Hexagons, pointy or flat top' },
];

const RECT_ASPECT_PRESETS = [
  { label: '1:1', value: 1 },
  { label: 'MONO', value: 0.6 },
  { label: '2:1', value: 2 },
];

export function phase1Preset(grid: GridSpec): Phase1Preset | null {
  const preset: GridPreset = grid.preset;
  return preset === 'square' || preset === 'rect' || preset === 'hex' ? preset : null;
}

function commonOf(grid: GridSpec): GridCommon {
  return {
    rotation: grid.rotation,
    offset: grid.offset,
    jitter: grid.jitter,
    seed: grid.seed,
    outside: grid.outside,
  };
}

export function gridColumns(grid: GridSpec): number {
  return 'columns' in grid ? grid.columns : DEFAULT_COLUMNS;
}

/** Switch preset, keeping the shared parameters and the column count. */
export function withPreset(grid: GridSpec, preset: Phase1Preset): GridSpec {
  const common = commonOf(grid);
  const columns = gridColumns(grid);
  if (preset === 'square') return { preset: 'square', columns, ...common };
  if (preset === 'rect') {
    const aspect = grid.preset === 'rect' ? grid.aspect : 1;
    return { preset: 'rect', columns, aspect, ...common };
  }
  const orientation = grid.preset === 'hex' ? grid.orientation : 'pointy';
  return { preset: 'hex', columns, orientation, ...common };
}

export const GridSection: React.FC = () => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const grid = layer.grid;
  const preset = phase1Preset(grid);

  const patch = (fn: (current: GridSpec) => GridSpec, coalesceKey?: string): void => {
    update((current) => ({ ...current, grid: fn(current.grid) }), coalesceKey ? { coalesceKey } : undefined);
  };

  const patchCommon = (part: Partial<GridCommon>, coalesceKey?: string): void => {
    patch((current) => ({ ...current, ...part } as GridSpec), coalesceKey);
  };

  return (
    <CollapsibleSection
      title="Grid"
      icon={<Grid3x3 size={13} />}
      persistKey="rework-grid"
      defaultOpen
      badge={`${preset ?? grid.preset} · ${gridColumns(grid)}`}
    >
      <ChoiceRow
        label="Preset"
        value={preset ?? 'square'}
        options={PRESET_OPTIONS}
        onChange={(value) => patch((current) => withPreset(current, value))}
      />
      {preset === null && (
        <Hint tone="warn">
          This file uses the “{grid.preset}” preset, which this build does not edit yet. Pick a preset
          to convert it.
        </Hint>
      )}

      <LogSliderRow
        label="Columns"
        value={gridColumns(grid)}
        min={4}
        max={1000}
        onChange={(columns) => patch((current) => ({ ...current, columns } as GridSpec), 'grid.columns')}
      />

      {grid.preset === 'rect' && (
        <>
          <SliderRow
            label="Aspect"
            value={grid.aspect}
            min={0.2}
            max={5}
            hardMin={0.05}
            hardMax={20}
            step={0.01}
            resetTo={1}
            onChange={(aspect) => patch((current) => ({ ...current, aspect } as GridSpec), 'grid.aspect')}
          />
          <div className="control-row rework-row">
            <span className="control-label">Quick</span>
            <div className="btn-group rework-choice">
              {RECT_ASPECT_PRESETS.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  className={`btn btn-sm${Math.abs(grid.aspect - option.value) < 1e-6 ? ' active' : ''}`}
                  title={`Aspect ${option.label}`}
                  onClick={() => patch((current) => ({ ...current, aspect: option.value } as GridSpec))}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {grid.preset === 'hex' && (
        <ChoiceRow
          label="Orientation"
          value={grid.orientation}
          options={[
            { value: 'pointy' as const, label: 'POINTY', title: 'Pointy-topped hexagons' },
            { value: 'flat' as const, label: 'FLAT', title: 'Flat-topped hexagons' },
          ]}
          onChange={(orientation) =>
            patch((current) => ({ ...current, orientation } as GridSpec))
          }
        />
      )}

      <SliderRow
        label="Rotation"
        value={grid.rotation}
        min={-180}
        max={180}
        hardMin={-360}
        hardMax={360}
        step={1}
        resetTo={0}
        onChange={(rotation) => patchCommon({ rotation }, 'grid.rotation')}
      />
      <SliderRow
        label="Offset X"
        value={grid.offset.x}
        min={0}
        max={1}
        step={0.01}
        resetTo={0}
        onChange={(x) => patchCommon({ offset: { ...grid.offset, x } }, 'grid.offsetX')}
      />
      <SliderRow
        label="Offset Y"
        value={grid.offset.y}
        min={0}
        max={1}
        step={0.01}
        resetTo={0}
        onChange={(y) => patchCommon({ offset: { ...grid.offset, y } }, 'grid.offsetY')}
      />
      <SliderRow
        label="Jitter"
        value={grid.jitter}
        min={0}
        max={1}
        step={0.01}
        resetTo={DEFAULT_GRID_COMMON.jitter}
        onChange={(jitter) => patchCommon({ jitter }, 'grid.jitter')}
      />
      <SeedRow
        label="Seed"
        value={grid.seed}
        onChange={(seed) => patchCommon({ seed })}
      />
      <ChoiceRow
        label="Outside"
        value={grid.outside}
        options={[
          { value: 'drop' as const, label: 'DROP', title: 'Cells beyond the image are not drawn' },
          { value: 'transparent' as const, label: 'TRANSPARENT', title: 'Cells beyond the image draw nothing but still exist' },
        ]}
        onChange={(outside) => patchCommon({ outside })}
      />
    </CollapsibleSection>
  );
};
