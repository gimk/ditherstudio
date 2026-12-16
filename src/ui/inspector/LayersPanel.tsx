/**
 * Layers panel: the level above the steps. A row is one layer — pick it here, then
 * edit its Grid, Content and Drive in the tabs beside.
 *
 * A row shows what is on the layer: the eye, a 24 × 24 thumb of the content (the
 * shape, the first glyphs, or the images icon), then two lines of text — the name,
 * renamed on double-click, and a one-line summary ("Circle · Square 80 · size ←
 * cyan", see `layerSummary`) — and the blend and opacity meta. The content thumb is
 * drawn in the layer's own colour when its colour is a fixed value, so a row of
 * coloured layers reads at a glance.
 *
 * The rest of the section manages the selected layer: visibility, opacity, blend
 * mode, order and grid sharing (`gridFrom`).
 */

import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Images, Plus, Trash2 } from 'lucide-react';

import {
  deleteLayer,
  duplicateLayer,
  MAX_LAYERS,
  moveLayer,
  renameLayer,
  setLayerBlend,
  setLayerGridFrom,
  setLayerOpacity,
  toggleLayerVisibility,
} from '../../core/document/layers';
import { ALL_BLEND_MODES, type BlendMode, type Color, type Layer } from '../../core/document/types';
import { splitGlyphs } from '../../render/atlas/segment';
import { resolveSelectedLayer, useAppStore, useUiState } from '../store/appStore';
import { ShapeThumb } from '../widgets/ShapeThumb';
import { RowShell, SliderRow } from './controlKit';
import { useDocumentSlice } from './layerEdit';
import { layerSummary } from './layerSummary';

const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  add: 'Add',
  difference: 'Difference',
};

/** The thumb colour when the layer's colour is not a fixed value. */
const THUMB_NEUTRAL = 'var(--color-text-2)';

function isColor(value: number | Color | boolean): value is Color {
  return typeof value === 'object' && value !== null && 'r' in value;
}

/**
 * The colour of a layer's content thumb: its fixed colour when `props.color` is a
 * constant, else the neutral label colour. A very light colour on the dark box is
 * left as it is: the thumb must show the colour the layer actually draws with.
 */
function thumbColor(layer: Layer): string {
  const prop = layer.props.color;
  if (!prop || prop.kind !== 'const' || !isColor(prop.value)) return THUMB_NEUTRAL;
  const { r, g, b } = prop.value;
  const channel = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return `rgb(${channel(r)} ${channel(g)} ${channel(b)})`;
}

/** The first glyphs of a set, clipped to the thumb by the box. */
function glyphThumbText(chars: string): string {
  return splitGlyphs(chars).slice(0, 3).join('');
}

/** A 24 × 24 picture of what the layer draws. */
const LayerThumb: React.FC<{ layer: Layer }> = ({ layer }) => {
  const color = thumbColor(layer);
  const content = layer.content;

  return (
    <span className="rework-layer-thumb" aria-hidden="true">
      {content.type === 'shape' && <ShapeThumb shape={content.shape} color={color} size={14} />}
      {content.type === 'shapeSet' && (
        <>
          {content.shapes[0] && <ShapeThumb shape={content.shapes[0]} color={color} size={13} />}
          {content.shapes.length > 1 && (
            <span className="rework-layer-thumb-more">+{content.shapes.length - 1}</span>
          )}
        </>
      )}
      {content.type === 'glyphs' && (
        <span
          className="rework-layer-thumb-glyphs"
          style={{ color, fontFamily: content.font.family }}
        >
          {glyphThumbText(content.chars)}
        </span>
      )}
      {content.type === 'images' && <Images size={14} style={{ color }} />}
    </span>
  );
};

export const LayersPanel: React.FC = () => {
  const app = useAppStore();
  const project = useDocumentSlice((document) => document);
  const layers = project.layers;
  const uiSelectedId = useUiState((state) => state.selectedLayerId);
  const selected = useDocumentSlice((project) => resolveSelectedLayer(project, uiSelectedId));
  const selectedIndex = layers.findIndex((l) => l.id === selected.id);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const selectLayer = (id: string): void => {
    app.ui.update((state) => (state.selectedLayerId === id ? state : { ...state, selectedLayerId: id }));
  };

  const commitDiscrete = (fn: Parameters<typeof app.document.update>[0]): void => {
    app.document.endCoalesce();
    app.document.update(fn);
    app.document.endCoalesce();
  };

  const onAdd = (): void => {
    if (layers.length >= MAX_LAYERS) return;
    let addedId: string | null = null;
    commitDiscrete((project) => {
      const res = duplicateLayer(project, selected.id);
      if (!res) return project;
      addedId = res.addedId;
      return res.project;
    });
    if (addedId) selectLayer(addedId);
  };

  const onDelete = (): void => {
    if (layers.length <= 1) return;
    let nextId: string | null = null;
    commitDiscrete((project) => {
      const res = deleteLayer(project, selected.id);
      if (!res) return project;
      nextId = res.nextSelectedId;
      return res.project;
    });
    if (nextId) selectLayer(nextId);
  };

  const startRename = (id: string, currentName: string): void => {
    setEditingId(id);
    setDraftName(currentName);
  };

  const commitRename = (): void => {
    if (!editingId) return;
    const id = editingId;
    const next = draftName;
    setEditingId(null);
    commitDiscrete((project) => renameLayer(project, id, next));
  };

  const atMax = layers.length >= MAX_LAYERS;
  const atMin = layers.length <= 1;
  const canMoveUp = selectedIndex >= 0 && selectedIndex < layers.length - 1;
  const canMoveDown = selectedIndex > 0;

  // Display top layer first (reverse of document order).
  const displayLayers = [...layers].reverse();

  return (
    <div className="step-page rework-layers-panel">
      <div className="rework-layers-toolbar" role="toolbar" aria-label="Layer actions">
        <button
          type="button"
          className="btn"
          disabled={atMax}
          title={atMax ? `Maximum of ${MAX_LAYERS} layers reached` : 'Duplicate selected layer'}
          onClick={onAdd}
        >
          <Plus size={14} />
          Add
        </button>
        <button
          type="button"
          className="btn"
          disabled={atMin}
          title={atMin ? 'Cannot delete the last layer' : 'Delete selected layer'}
          onClick={onDelete}
        >
          <Trash2 size={14} />
          Delete
        </button>
        <span className="cf-sheet-spacer" />
        <button
          type="button"
          className="cf-icon-btn"
          disabled={!canMoveUp}
          aria-label="Move layer up"
          title="Move layer up"
          onClick={() => commitDiscrete((project) => moveLayer(project, selected.id, 'up'))}
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          className="cf-icon-btn"
          disabled={!canMoveDown}
          aria-label="Move layer down"
          title="Move layer down"
          onClick={() => commitDiscrete((project) => moveLayer(project, selected.id, 'down'))}
        >
          <ArrowDown size={14} />
        </button>
      </div>

      <div className="rework-layers-list" role="listbox" aria-label="Layers">
        {displayLayers.map((layer) => {
          const isSelected = layer.id === selected.id;
          const isEditing = editingId === layer.id;
          return (
            <div
              key={layer.id}
              role="option"
              aria-selected={isSelected}
              className={`rework-layer-row${isSelected ? ' is-selected' : ''}${layer.visible ? '' : ' is-hidden'}`}
              onClick={() => selectLayer(layer.id)}
            >
              <button
                type="button"
                className="cf-icon-btn rework-layer-vis"
                aria-label={layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`}
                aria-pressed={layer.visible}
                title={layer.visible ? 'Hide layer' : 'Show layer'}
                onClick={(event) => {
                  event.stopPropagation();
                  commitDiscrete((project) => toggleLayerVisibility(project, layer.id));
                }}
              >
                {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>

              <LayerThumb layer={layer} />

              <span className="rework-layer-text">
                {isEditing ? (
                  <input
                    type="text"
                    className="rework-layer-name-input"
                    value={draftName}
                    autoFocus
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => setDraftName(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitRename();
                      else if (event.key === 'Escape') setEditingId(null);
                    }}
                  />
                ) : (
                  <span
                    className="rework-layer-name"
                    title="Double-click to rename"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      startRename(layer.id, layer.name);
                    }}
                  >
                    {layer.name}
                  </span>
                )}
                <span className="rework-layer-summary">{layerSummary(layer, project)}</span>
              </span>

              <span className="rework-layer-meta">
                {layer.blend !== 'normal' ? BLEND_LABELS[layer.blend] : ''}
                {layer.opacity < 1 ? ` ${Math.round(layer.opacity * 100)}%` : ''}
              </span>
            </div>
          );
        })}
      </div>

      <div className="rework-layers-props">
        <SliderRow
          label="Opacity"
          value={selected.opacity}
          min={0}
          max={1}
          step={0.01}
          onChange={(value) =>
            app.document.update((project) => setLayerOpacity(project, selected.id, value), {
              coalesceKey: `layer-opacity-${selected.id}`,
            })
          }
        />

        <RowShell label="Blend">
          <select
            className="rework-select"
            aria-label="Layer blend mode"
            value={selected.blend}
            onChange={(event) =>
              commitDiscrete((project) =>
                setLayerBlend(project, selected.id, event.target.value as BlendMode),
              )
            }
          >
            {ALL_BLEND_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {BLEND_LABELS[mode]}
              </option>
            ))}
          </select>
        </RowShell>

        <RowShell label="Grid">
          <select
            className="rework-select"
            aria-label="Layer grid source"
            value={selected.gridFrom ?? ''}
            onChange={(event) => {
              const target = event.target.value || undefined;
              commitDiscrete((project) => setLayerGridFrom(project, selected.id, target));
            }}
          >
            <option value="">Own grid</option>
            {layers
              .filter((other) => other.id !== selected.id)
              .map((other) => (
                <option key={other.id} value={other.id}>
                  Same as {other.name}
                </option>
              ))}
          </select>
        </RowShell>
      </div>
    </div>
  );
};
