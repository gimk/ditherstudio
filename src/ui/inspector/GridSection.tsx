/**
 * Grid section: the preset and every parameter each preset edits (§4.3).
 *
 * `GridSpec` is a union, so every edit here goes through the helpers at the top:
 * `withPreset` keeps the shared parameters and, when both presets have one, the
 * column count. The preset's own fields that the new preset does not have are
 * dropped, and the ones it needs take their defaults. A stale field is never
 * spread into a shape that does not have it.
 */

import React from 'react';
import { Grid3x3 } from 'lucide-react';

import { CollapsibleSection } from '../widgets/CollapsibleSection';
import type { GridCommon, GridPreset, GridSpec } from '../../core/document/types';
import { DEFAULT_GRID_COMMON, DEFAULT_COLUMNS } from '../../core/document/defaults';
import { ChoiceRow, LogSliderRow, RowShell, SeedRow, SliderRow, ToggleRow } from './controlKit';
import type { ChoiceOption } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';

const PRESET_OPTIONS: ChoiceOption<GridPreset>[] = [
  { value: 'square', label: 'SQUARE', title: 'Square cells, the simplest grid' },
  { value: 'rect', label: 'RECT', title: 'Rectangular cells, e.g. the monospace aspect' },
  { value: 'hex', label: 'HEX', title: 'Hexagons, pointy or flat top' },
  { value: 'brick', label: 'BRICK', title: 'Rectangles in rows, every other row shifted like bricks in a wall' },
  { value: 'diamond', label: 'DIAMOND', title: 'Squares turned 45 degrees' },
  { value: 'triangle', label: 'TRIANGLE', title: 'Alternating up and down triangles in rows' },
  { value: 'radial', label: 'RADIAL', title: 'Rings cut into sectors around a centre point' },
  { value: 'scatter', label: 'SCATTER', title: 'Random points spread evenly, with no visible lattice' },
];

const RECT_ASPECT_PRESETS = [
  { label: '1:1', value: 1 },
  { label: 'MONO', value: 0.6 },
  { label: '2:1', value: 2 },
];

/** Defaults a preset takes when a switch brings in a field the old preset lacked. */
const RADIAL_DEFAULTS = { rings: 8, sectors: 16, center: { x: 0.5, y: 0.5 } };
const SCATTER_DEFAULT_DENSITY = 0.5;
const BRICK_DEFAULT_SHIFT = 0.5;

function commonOf(grid: GridSpec): GridCommon {
  return {
    rotation: grid.rotation,
    offset: grid.offset,
    jitter: grid.jitter,
    seed: grid.seed,
    outside: grid.outside,
  };
}

/** The aspect of a rect or brick grid, or 1 for any other preset. */
function aspectOf(grid: GridSpec): number {
  return grid.preset === 'rect' || grid.preset === 'brick' ? grid.aspect : 1;
}

export function gridColumns(grid: GridSpec): number {
  return 'columns' in grid ? grid.columns : DEFAULT_COLUMNS;
}

/** Switch preset, keeping the shared parameters and the column count where both have one. */
export function withPreset(grid: GridSpec, preset: GridPreset): GridSpec {
  const common = commonOf(grid);
  const columns = gridColumns(grid);
  switch (preset) {
    case 'square':
      return { preset: 'square', columns, ...common };
    case 'diamond':
      return { preset: 'diamond', columns, ...common };
    case 'triangle':
      return { preset: 'triangle', columns, ...common };
    case 'rect':
      return { preset: 'rect', columns, aspect: aspectOf(grid), ...common };
    case 'brick':
      return {
        preset: 'brick',
        columns,
        aspect: aspectOf(grid),
        shift: grid.preset === 'brick' ? grid.shift : BRICK_DEFAULT_SHIFT,
        ...common,
      };
    case 'hex':
      return {
        preset: 'hex',
        columns,
        orientation: grid.preset === 'hex' ? grid.orientation : 'pointy',
        ...common,
      };
    case 'radial':
      return {
        preset: 'radial',
        rings: grid.preset === 'radial' ? grid.rings : RADIAL_DEFAULTS.rings,
        sectors: grid.preset === 'radial' ? grid.sectors : RADIAL_DEFAULTS.sectors,
        growSectors: grid.preset === 'radial' ? grid.growSectors : false,
        center: grid.preset === 'radial' ? { ...grid.center } : { ...RADIAL_DEFAULTS.center },
        ...common,
      };
    case 'scatter':
      return {
        preset: 'scatter',
        density: grid.preset === 'scatter' ? grid.density : SCATTER_DEFAULT_DENSITY,
        ...common,
      };
  }
}

/** The collapsed header's text: the preset and its main size parameter. */
function gridBadge(grid: GridSpec): string {
  switch (grid.preset) {
    case 'radial':
      return `radial · ${grid.rings}×${grid.sectors}`;
    case 'scatter':
      return `scatter · ${Number(grid.density.toFixed(2))}`;
    default:
      return `${grid.preset} · ${gridColumns(grid)}`;
  }
}

/** The aspect slider and its quick presets, shared by rect and brick. */
const AspectRows: React.FC<{
  aspect: number;
  onChange: (aspect: number, coalesceKey?: string) => void;
}> = ({ aspect, onChange }) => (
  <>
    <SliderRow
      label="Aspect"
      value={aspect}
      min={0.2}
      max={5}
      hardMin={0.05}
      hardMax={20}
      step={0.01}
      resetTo={1}
      onChange={(next) => onChange(next, 'grid.aspect')}
    />
    <div className="control-row rework-row">
      <span className="control-label">Quick</span>
      <div className="btn-group rework-choice">
        {RECT_ASPECT_PRESETS.map((option) => (
          <button
            key={option.label}
            type="button"
            className={`btn btn-sm${Math.abs(aspect - option.value) < 1e-6 ? ' active' : ''}`}
            title={`Aspect ${option.label}`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  </>
);

export const GridSection: React.FC = () => {
  const layer = useLayer();
  const update = useUpdateLayer();
  const grid = layer.grid;

  const patch = (fn: (current: GridSpec) => GridSpec, coalesceKey?: string): void => {
    update((current) => ({ ...current, grid: fn(current.grid) }), coalesceKey ? { coalesceKey } : undefined);
  };

  const patchCommon = (part: Partial<GridCommon>, coalesceKey?: string): void => {
    patch((current) => ({ ...current, ...part } as GridSpec), coalesceKey);
  };

  // Radial and scatter size their cells from other parameters, not columns.
  const hasColumns = grid.preset !== 'radial' && grid.preset !== 'scatter';

  return (
    <CollapsibleSection
      title="Grid"
      icon={<Grid3x3 size={13} />}
      persistKey="rework-grid"
      defaultOpen
      badge={gridBadge(grid)}
    >
      {/* Eight presets do not fit a segmented row in the inspector width, so a select. */}
      <RowShell label="Preset">
        <select
          className="rework-select"
          value={grid.preset}
          title={PRESET_OPTIONS.find((option) => option.value === grid.preset)?.title}
          onChange={(event) =>
            patch((current) => withPreset(current, event.target.value as GridPreset))
          }
        >
          {PRESET_OPTIONS.map((option) => (
            <option key={option.value} value={option.value} title={option.title}>
              {option.label}
            </option>
          ))}
        </select>
      </RowShell>

      {hasColumns && (
        <LogSliderRow
          label="Columns"
          value={gridColumns(grid)}
          min={4}
          max={1000}
          onChange={(columns) => patch((current) => ({ ...current, columns } as GridSpec), 'grid.columns')}
        />
      )}

      {(grid.preset === 'rect' || grid.preset === 'brick') && (
        <AspectRows
          aspect={grid.aspect}
          onChange={(aspect, coalesceKey) =>
            patch((current) => ({ ...current, aspect } as GridSpec), coalesceKey)
          }
        />
      )}

      {grid.preset === 'brick' && (
        <SliderRow
          label="Shift"
          value={grid.shift}
          min={0}
          max={1}
          step={0.01}
          resetTo={BRICK_DEFAULT_SHIFT}
          onChange={(shift) => patch((current) => ({ ...current, shift } as GridSpec), 'grid.shift')}
        />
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

      {grid.preset === 'radial' && (
        <>
          <SliderRow
            label="Rings"
            value={grid.rings}
            min={1}
            max={200}
            step={1}
            resetTo={RADIAL_DEFAULTS.rings}
            onChange={(rings) => patch((current) => ({ ...current, rings } as GridSpec), 'grid.rings')}
          />
          <SliderRow
            label="Sectors"
            value={grid.sectors}
            min={1}
            max={360}
            step={1}
            resetTo={RADIAL_DEFAULTS.sectors}
            onChange={(sectors) => patch((current) => ({ ...current, sectors } as GridSpec), 'grid.sectors')}
          />
          <ToggleRow
            label="Grow sectors"
            checked={grid.growSectors}
            title="Outer rings get more sectors, so cells stay about the same size"
            onChange={(growSectors) => patch((current) => ({ ...current, growSectors } as GridSpec))}
          />
          <SliderRow
            label="Center X"
            value={grid.center.x}
            min={0}
            max={1}
            step={0.01}
            resetTo={RADIAL_DEFAULTS.center.x}
            onChange={(x) =>
              patch(
                (current) =>
                  current.preset === 'radial'
                    ? ({ ...current, center: { ...current.center, x } } as GridSpec)
                    : current,
                'grid.centerX'
              )
            }
          />
          <SliderRow
            label="Center Y"
            value={grid.center.y}
            min={0}
            max={1}
            step={0.01}
            resetTo={RADIAL_DEFAULTS.center.y}
            onChange={(y) =>
              patch(
                (current) =>
                  current.preset === 'radial'
                    ? ({ ...current, center: { ...current.center, y } } as GridSpec)
                    : current,
                'grid.centerY'
              )
            }
          />
        </>
      )}

      {grid.preset === 'scatter' && (
        <SliderRow
          label="Density"
          value={grid.density}
          min={0}
          max={1}
          step={0.01}
          resetTo={SCATTER_DEFAULT_DENSITY}
          onChange={(density) => patch((current) => ({ ...current, density } as GridSpec), 'grid.density')}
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
      <SeedRow label="Seed" value={grid.seed} onChange={(seed) => patchCommon({ seed })} />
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
