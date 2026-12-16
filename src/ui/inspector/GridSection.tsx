/**
 * Grid controls: the preset and every parameter each preset edits (§4.3).
 *
 * `GridSpec` is a union, so every edit here goes through the helpers at the top:
 * `withPreset` keeps the shared parameters and, when both presets have one, the
 * column count. The preset's own fields that the new preset does not have are
 * dropped, and the ones it needs take their defaults. A stale field is never
 * spread into a shape that does not have it.
 *
 * The controls have no frame: the Grid step page (steps/GridStep.tsx) gives them
 * a title and places them. `GridMainControls` is always visible; `GridPlacementControls`
 * sits inside the "More" area of that page.
 */

import React, { useState } from 'react';

import type { GridCommon, GridPreset, GridSpec } from '../../core/document/types';
import { DEFAULT_GRID_COMMON, DEFAULT_COLUMNS } from '../../core/document/defaults';
import { ChoiceRow, LogSliderRow, RowShell, SeedRow, SliderRow, ToggleRow } from './controlKit';
import type { ChoiceOption } from './controlKit';
import { useLayer, useUpdateLayer } from './layerEdit';
import { ConfirmDialog } from '../widgets/ConfirmDialog';

/**
 * The column slider ends here. More columns can still be typed, up to
 * `COLUMNS_MAX`, after a warning: 500 columns on a 4:3 canvas is already
 * 187,500 cells, and the cost of a frame grows with the square of the count.
 */
const COLUMNS_WARN_ABOVE = 500;
/** The most columns the field accepts. */
const COLUMNS_MAX = 1000;

const PRESET_OPTIONS: ChoiceOption<GridPreset>[] = [
  { value: 'square', label: 'Square', title: 'Square cells, the simplest grid' },
  { value: 'rect', label: 'Rect', title: 'Rectangular cells, e.g. the monospace aspect' },
  { value: 'hex', label: 'Hex', title: 'Hexagons, pointy or flat top' },
  { value: 'brick', label: 'Brick', title: 'Rectangles in rows, every other row shifted like bricks in a wall' },
  { value: 'diamond', label: 'Diamond', title: 'Squares turned 45 degrees' },
  { value: 'triangle', label: 'Triangle', title: 'Alternating up and down triangles in rows' },
  { value: 'radial', label: 'Radial', title: 'Rings cut into sectors around a centre point' },
  { value: 'scatter', label: 'Scatter', title: 'Random points spread evenly, with no visible lattice' },
];

const RECT_ASPECT_PRESETS = [
  { label: '1:1', value: 1 },
  { label: 'Mono', value: 0.6 },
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

/** Shared edit helpers for the grid controls: one undo step per gesture when a key is given. */
function useGridPatch(): {
  grid: GridSpec;
  patch: (fn: (current: GridSpec) => GridSpec, coalesceKey?: string) => void;
  patchCommon: (part: Partial<GridCommon>, coalesceKey?: string) => void;
} {
  const layer = useLayer();
  const update = useUpdateLayer();
  const patch = (fn: (current: GridSpec) => GridSpec, coalesceKey?: string): void => {
    update((current) => ({ ...current, grid: fn(current.grid) }), coalesceKey ? { coalesceKey } : undefined);
  };
  const patchCommon = (part: Partial<GridCommon>, coalesceKey?: string): void => {
    patch((current) => ({ ...current, ...part } as GridSpec), coalesceKey);
  };
  return { grid: layer.grid, patch, patchCommon };
}

/**
 * Always-visible grid controls: preset, the preset's size, its shape, and rotation.
 * Size is Columns, or Rings and Sectors for radial, or Density for scatter.
 */
export const GridMainControls: React.FC = () => {
  const { grid, patch, patchCommon } = useGridPatch();
  /** A column count past the warning line, waiting for the user to confirm it. */
  const [pendingColumns, setPendingColumns] = useState<number | null>(null);
  const setColumns = (columns: number): void =>
    patch((current) => ({ ...current, columns } as GridSpec), 'grid.columns');

  // Radial and scatter size their cells from other parameters, not columns.
  const hasColumns = grid.preset !== 'radial' && grid.preset !== 'scatter';

  return (
    <>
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

      {/* Size */}
      {hasColumns && (
        <LogSliderRow
          label="Columns"
          value={gridColumns(grid)}
          min={4}
          max={COLUMNS_WARN_ABOVE}
          hardMax={COLUMNS_MAX}
          onChange={(columns) => {
            // Past the track only by typing: ask first, the frame can take seconds.
            if (columns > COLUMNS_WARN_ABOVE && columns > gridColumns(grid)) {
              setPendingColumns(columns);
              return;
            }
            setColumns(columns);
          }}
        />
      )}

      <ConfirmDialog
        open={pendingColumns !== null}
        title={`Use ${pendingColumns ?? ''} columns?`}
        confirmLabel={`Use ${pendingColumns ?? ''}`}
        onConfirm={() => {
          if (pendingColumns !== null) setColumns(pendingColumns);
          setPendingColumns(null);
        }}
        onCancel={() => setPendingColumns(null)}
      >
        <p>
          More than {COLUMNS_WARN_ABOVE} columns makes a very large number of cells. Each change can then
          take seconds, and the page can use a lot of memory or stop responding.
        </p>
      </ConfirmDialog>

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

      {/* Shape */}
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
            { value: 'pointy' as const, label: 'Pointy', title: 'Pointy-topped hexagons' },
            { value: 'flat' as const, label: 'Flat', title: 'Flat-topped hexagons' },
          ]}
          onChange={(orientation) =>
            patch((current) => ({ ...current, orientation } as GridSpec))
          }
        />
      )}

      {grid.preset === 'radial' && (
        <>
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
    </>
  );
};

/** Optional grid placement: offset, jitter, seed and what happens outside the image. */
export const GridPlacementControls: React.FC = () => {
  const { grid, patchCommon } = useGridPatch();

  return (
    <>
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
          { value: 'drop' as const, label: 'Drop', title: 'Cells beyond the image are not drawn' },
          { value: 'transparent' as const, label: 'Transparent', title: 'Cells beyond the image draw nothing but still exist' },
        ]}
        onChange={(outside) => patchCommon({ outside })}
      />
    </>
  );
};
