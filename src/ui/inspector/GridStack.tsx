/**
 * Grid stack: a stack of grids, each holding one or more contents, shown at the
 * top of the Grid step (both popover and sheet).
 *
 * Top-first display (`grids` and `contents` reversed from bottom-to-top document
 * order). Supports collapse/expand, visibility toggles, double-click rename,
 * toolbar actions, pointer drag-and-drop (grids and contents, with Escape to
 * cancel), and Opacity / Blend controls for the selected content.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Images,
  LayoutGrid,
  Plus,
  Trash2,
} from 'lucide-react';

import {
  addContent,
  addGrid,
  countContents,
  deleteContent,
  duplicateContent,
  MAX_CONTENTS,
  moveContent,
  moveGrid,
  renameContent,
  renameGrid,
  setContentBlend,
  setContentOpacity,
  toggleContentVisible,
  toggleGridVisible,
} from '../../core/document/layers';
import {
  ALL_BLEND_MODES,
  type BlendMode,
  type Color,
  type ContentLayer,
  type GridLayer,
} from '../../core/document/types';
import { splitGlyphs } from '../../render/atlas/segment';
import { resolveSelectedContent, useAppStore, useUiState } from '../store/appStore';
import { GridThumb } from '../widgets/GridThumb';
import { ShapeThumb } from '../widgets/ShapeThumb';
import { RowShell, SliderRow } from './controlKit';
import { useDocumentSlice } from './layerEdit';
import { contentSummary, gridSummary } from './layerSummary';

const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  add: 'Add',
  difference: 'Difference',
};

const THUMB_NEUTRAL = 'var(--color-text-2)';
const DRAG_THRESHOLD_PX = 4;

function isColor(value: number | Color | boolean): value is Color {
  return typeof value === 'object' && value !== null && 'r' in value;
}

function thumbColor(content: ContentLayer): string {
  const prop = content.props.color;
  if (!prop || prop.kind !== 'const' || !isColor(prop.value)) return THUMB_NEUTRAL;
  const { r, g, b } = prop.value;
  const channel = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return `rgb(${channel(r)} ${channel(g)} ${channel(b)})`;
}

function glyphThumbText(chars: string): string {
  return splitGlyphs(chars).slice(0, 3).join('');
}

const ContentThumb: React.FC<{ item: ContentLayer }> = ({ item }) => {
  const color = thumbColor(item);
  const spec = item.content;

  return (
    <span className="rework-layer-thumb" aria-hidden="true">
      {spec.type === 'shape' && <ShapeThumb shape={spec.shape} color={color} size={14} />}
      {spec.type === 'shapeSet' && (
        <>
          {spec.shapes[0] && <ShapeThumb shape={spec.shapes[0]} color={color} size={13} />}
          {spec.shapes.length > 1 && (
            <span className="rework-layer-thumb-more">+{spec.shapes.length - 1}</span>
          )}
        </>
      )}
      {spec.type === 'glyphs' && (
        <span
          className="rework-layer-thumb-glyphs"
          style={{ color, fontFamily: spec.font.family }}
        >
          {glyphThumbText(spec.chars)}
        </span>
      )}
      {spec.type === 'images' && <Images size={14} style={{ color }} />}
    </span>
  );
};

function contentMeta(item: ContentLayer): string {
  const parts: string[] = [];
  if (item.blend !== 'normal') parts.push(BLEND_LABELS[item.blend]);
  if (item.opacity < 0.995) parts.push(`${Math.round(item.opacity * 100)}%`);
  return parts.join(' · ');
}

type DragState =
  | {
      kind: 'grid';
      id: string;
      startY: number;
      active: boolean;
      /** Display gap index (0 = before top grid, grids.length = after bottom grid). */
      dropDisplayGap: number;
      toIndex: number;
    }
  | {
      kind: 'content';
      id: string;
      startY: number;
      active: boolean;
      targetGridId: string;
      /** Display gap inside `targetGridId` (0 = before top content). */
      dropDisplayGap: number;
      toIndex: number;
    };

export const GridStack: React.FC = () => {
  const app = useAppStore();
  const project = useDocumentSlice((document) => document);
  const uiSelectedId = useUiState((state) => state.selectedContentId);
  const loc = resolveSelectedContent(project, uiSelectedId);
  const selectedGrid = loc.grid;
  const selectedContent = loc.content;
  const totalContents = countContents(project);

  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [drag, setDrag] = useState<DragState | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  const selectContent = (id: string): void => {
    app.ui.update((state) =>
      state.selectedContentId === id ? state : { ...state, selectedContentId: id },
    );
  };

  const commitDiscrete = (fn: Parameters<typeof app.document.update>[0]): void => {
    app.document.endCoalesce();
    app.document.update(fn);
    app.document.endCoalesce();
  };

  const atLimit = totalContents >= MAX_CONTENTS;
  const limitTitle = `Maximum of ${MAX_CONTENTS} contents reached`;

  const onAddGrid = (): void => {
    if (atLimit) return;
    let addedId: string | null = null;
    commitDiscrete((doc) => {
      const res = addGrid(doc, selectedContent.id);
      if (!res) return doc;
      addedId = res.addedId;
      return res.project;
    });
    if (addedId) selectContent(addedId);
  };

  const onAddContent = (): void => {
    if (atLimit) return;
    let addedId: string | null = null;
    commitDiscrete((doc) => {
      const res = addContent(doc, selectedGrid.id, selectedContent.id);
      if (!res) return doc;
      addedId = res.addedId;
      return res.project;
    });
    if (addedId) {
      setCollapsed((prev) => {
        if (!prev.has(selectedGrid.id)) return prev;
        const next = new Set(prev);
        next.delete(selectedGrid.id);
        return next;
      });
      selectContent(addedId);
    }
  };

  const onDuplicate = (): void => {
    if (atLimit) return;
    let addedId: string | null = null;
    commitDiscrete((doc) => {
      const res = duplicateContent(doc, selectedContent.id);
      if (!res) return doc;
      addedId = res.addedId;
      return res.project;
    });
    if (addedId) selectContent(addedId);
  };

  const onDelete = (): void => {
    if (totalContents <= 1) return;
    let nextId: string | null = null;
    commitDiscrete((doc) => {
      const res = deleteContent(doc, selectedContent.id);
      if (!res) return doc;
      nextId = res.nextSelectedId;
      return res.project;
    });
    if (nextId) selectContent(nextId);
  };

  const canMoveUp =
    loc.contentIndex < selectedGrid.contents.length - 1 ||
    loc.gridIndex < project.grids.length - 1;
  const canMoveDown = loc.contentIndex > 0 || loc.gridIndex > 0;

  const onMoveStep = (direction: 'up' | 'down'): void => {
    commitDiscrete((doc) => {
      const current = resolveSelectedContent(doc, selectedContent.id);
      if (direction === 'up') {
        if (current.contentIndex < current.grid.contents.length - 1) {
          return moveContent(doc, current.content.id, current.grid.id, current.contentIndex + 1);
        }
        if (current.gridIndex < doc.grids.length - 1) {
          const nextGrid = doc.grids[current.gridIndex + 1];
          return moveContent(doc, current.content.id, nextGrid.id, 0);
        }
        return doc;
      }
      if (current.contentIndex > 0) {
        return moveContent(doc, current.content.id, current.grid.id, current.contentIndex - 1);
      }
      if (current.gridIndex > 0) {
        const prevGrid = doc.grids[current.gridIndex - 1];
        return moveContent(doc, current.content.id, prevGrid.id, prevGrid.contents.length);
      }
      return doc;
    });
  };

  const toggleCollapse = (gridId: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(gridId)) next.delete(gridId);
      else next.add(gridId);
      return next;
    });
  };

  const startRename = (id: string, currentName: string): void => {
    setEditingId(id);
    setDraftName(currentName);
  };

  const commitGridRename = (gridId: string): void => {
    setEditingId(null);
    commitDiscrete((doc) => renameGrid(doc, gridId, draftName));
  };

  const commitContentRename = (contentId: string): void => {
    setEditingId(null);
    commitDiscrete((doc) => renameContent(doc, contentId, draftName));
  };

  const cancelRename = (): void => {
    setEditingId(null);
  };

  // Pointer drag-and-drop listeners (attached while a drag is pending or active).
  useEffect(() => {
    if (!drag) return;

    const computeGridDrop = (clientY: number, draggedId: string): { gap: number; toIndex: number } => {
      const list = listRef.current;
      if (!list) return { gap: 0, toIndex: project.grids.length - 1 };
      const groups = Array.from(list.querySelectorAll<HTMLElement>('[data-grid-group-id]'));
      let gap = groups.length;
      for (let i = 0; i < groups.length; i += 1) {
        const rect = groups[i].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
          gap = i;
          break;
        }
      }
      let nonDraggedAbove = 0;
      for (let i = 0; i < gap; i += 1) {
        if (groups[i].dataset.gridGroupId !== draggedId) nonDraggedAbove += 1;
      }
      const toIndex = Math.max(0, project.grids.length - 1 - nonDraggedAbove);
      return { gap, toIndex };
    };

    const computeContentDrop = (
      clientY: number,
      draggedId: string,
    ): { targetGridId: string; gap: number; toIndex: number } => {
      const list = listRef.current;
      if (!list) {
        return { targetGridId: selectedGrid.id, gap: 0, toIndex: selectedGrid.contents.length };
      }

      const contentRows = Array.from(list.querySelectorAll<HTMLElement>('[data-content-row-id]'));
      const gridRows = Array.from(list.querySelectorAll<HTMLElement>('[data-grid-row-id]'));

      // Check if pointer is directly over a grid header row.
      for (const gridRow of gridRows) {
        const rect = gridRow.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const targetGridId = gridRow.dataset.gridRowId!;
          const targetGrid = project.grids.find((g) => g.id === targetGridId) ?? selectedGrid;
          const remaining = targetGrid.contents.filter((c) => c.id !== draggedId);
          return { targetGridId, gap: 0, toIndex: remaining.length };
        }
      }

      // Otherwise find the nearest content row / grid group.
      const groups = Array.from(list.querySelectorAll<HTMLElement>('[data-grid-group-id]'));
      let targetGridId = selectedGrid.id;
      for (const group of groups) {
        const rect = group.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          targetGridId = group.dataset.gridGroupId!;
          break;
        }
        if (clientY < rect.top) {
          targetGridId = group.dataset.gridGroupId!;
          break;
        }
        targetGridId = group.dataset.gridGroupId!;
      }

      const rowsInGrid = contentRows.filter((el) => el.dataset.parentGridId === targetGridId);
      let gap = rowsInGrid.length;
      for (let i = 0; i < rowsInGrid.length; i += 1) {
        const rect = rowsInGrid[i].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) {
          gap = i;
          break;
        }
      }

      let nonDraggedAbove = 0;
      for (let i = 0; i < gap; i += 1) {
        if (rowsInGrid[i].dataset.contentRowId !== draggedId) nonDraggedAbove += 1;
      }
      const targetGrid = project.grids.find((g) => g.id === targetGridId) ?? selectedGrid;
      const remaining = targetGrid.contents.filter((c) => c.id !== draggedId);
      const toIndex = Math.max(0, Math.min(remaining.length, remaining.length - nonDraggedAbove));
      return { targetGridId, gap, toIndex };
    };

    const onPointerMove = (event: PointerEvent): void => {
      const curr = dragRef.current;
      if (!curr) return;
      const active = curr.active || Math.abs(event.clientY - curr.startY) > DRAG_THRESHOLD_PX;
      if (!active) return;

      if (curr.kind === 'grid') {
        const { gap, toIndex } = computeGridDrop(event.clientY, curr.id);
        setDrag({ ...curr, active: true, dropDisplayGap: gap, toIndex });
      } else {
        const { targetGridId, gap, toIndex } = computeContentDrop(event.clientY, curr.id);
        setDrag({ ...curr, active: true, targetGridId, dropDisplayGap: gap, toIndex });
      }
    };

    const onPointerUp = (): void => {
      const curr = dragRef.current;
      setDrag(null);
      if (!curr || !curr.active) return;

      if (curr.kind === 'grid') {
        commitDiscrete((doc) => moveGrid(doc, curr.id, curr.toIndex));
      } else {
        commitDiscrete((doc) => moveContent(doc, curr.id, curr.targetGridId, curr.toIndex));
        selectContent(curr.id);
      }
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setDrag(null);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [drag !== null, project.grids, selectedGrid]);

  const startGridDrag = (event: React.PointerEvent, grid: GridLayer): void => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest('button, input')) return;
    const gridIndex = project.grids.findIndex((g) => g.id === grid.id);
    const displayIndex = project.grids.length - 1 - gridIndex;
    setDrag({
      kind: 'grid',
      id: grid.id,
      startY: event.clientY,
      active: false,
      dropDisplayGap: displayIndex,
      toIndex: gridIndex,
    });
  };

  const startContentDrag = (
    event: React.PointerEvent,
    grid: GridLayer,
    content: ContentLayer,
  ): void => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest('button, input')) return;
    const contentIndex = grid.contents.findIndex((c) => c.id === content.id);
    const displayIndex = grid.contents.length - 1 - contentIndex;
    setDrag({
      kind: 'content',
      id: content.id,
      startY: event.clientY,
      active: false,
      targetGridId: grid.id,
      dropDisplayGap: displayIndex,
      toIndex: contentIndex,
    });
  };

  const displayGrids = [...project.grids].reverse();

  return (
    <div className="rework-stack-block">
      <div className="rework-layers-toolbar">
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Add grid"
          title={atLimit ? limitTitle : 'Add grid'}
          disabled={atLimit}
          onClick={onAddGrid}
        >
          <LayoutGrid size={14} />
        </button>
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Add content"
          title={atLimit ? limitTitle : `Add content to ${selectedGrid.name}`}
          disabled={atLimit}
          onClick={onAddContent}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Duplicate content"
          title={atLimit ? limitTitle : 'Duplicate selected content'}
          disabled={atLimit}
          onClick={onDuplicate}
        >
          <Copy size={14} />
        </button>
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Delete"
          title={totalContents <= 1 ? 'Cannot delete the last content' : 'Delete selected content'}
          disabled={totalContents <= 1}
          onClick={onDelete}
        >
          <Trash2 size={14} />
        </button>
        <span className="rework-spacer" />
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Move up"
          title={canMoveUp ? 'Move selected content up' : 'Already at the top'}
          disabled={!canMoveUp}
          onClick={() => onMoveStep('up')}
        >
          <ArrowUp size={14} />
        </button>
        <button
          type="button"
          className="btn rework-icon-btn"
          aria-label="Move down"
          title={canMoveDown ? 'Move selected content down' : 'Already at the bottom'}
          disabled={!canMoveDown}
          onClick={() => onMoveStep('down')}
        >
          <ArrowDown size={14} />
        </button>
      </div>

      <div
        ref={listRef}
        className="rework-layers-list"
        role="tree"
        aria-label="Grids and contents"
      >
        {displayGrids.map((grid, gridDisplayIndex) => {
          const isGridActive = grid.id === selectedGrid.id;
          const isCollapsed = collapsed.has(grid.id);
          const isEditingGrid = editingId === grid.id;
          const isDraggingThisGrid = drag?.active && drag.kind === 'grid' && drag.id === grid.id;
          const showGridLineBefore =
            drag?.active && drag.kind === 'grid' && drag.dropDisplayGap === gridDisplayIndex;
          const showGridLineAfter =
            drag?.active &&
            drag.kind === 'grid' &&
            gridDisplayIndex === displayGrids.length - 1 &&
            drag.dropDisplayGap === displayGrids.length;

          const displayContents = [...grid.contents].reverse();

          return (
            <div
              key={grid.id}
              data-grid-group-id={grid.id}
              className="rework-grid-group"
            >
              {showGridLineBefore && <div className="rework-drop-line" aria-hidden="true" />}

              <div
                role="treeitem"
                aria-expanded={!isCollapsed}
                aria-selected={isGridActive}
                data-grid-row-id={grid.id}
                className={[
                  'rework-layer-row',
                  'rework-grid-row',
                  isGridActive ? 'is-grid-active' : '',
                  !grid.visible ? 'is-hidden' : '',
                  isDraggingThisGrid ? 'is-dragging' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onPointerDown={(event) => startGridDrag(event, grid)}
                onClick={() => {
                  const topContent = grid.contents[grid.contents.length - 1];
                  if (topContent) selectContent(topContent.id);
                }}
              >
                <button
                  type="button"
                  className="rework-icon-btn rework-collapse-btn"
                  aria-label={isCollapsed ? `Expand ${grid.name}` : `Collapse ${grid.name}`}
                  title={isCollapsed ? 'Expand grid' : 'Collapse grid'}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleCollapse(grid.id);
                  }}
                >
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>

                <button
                  type="button"
                  className="rework-icon-btn"
                  aria-label={grid.visible ? `Hide ${grid.name}` : `Show ${grid.name}`}
                  title={grid.visible ? 'Hide grid' : 'Show grid'}
                  onClick={(event) => {
                    event.stopPropagation();
                    commitDiscrete((doc) => toggleGridVisible(doc, grid.id));
                  }}
                >
                  {grid.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                </button>

                <span className="rework-layer-thumb" aria-hidden="true">
                  <GridThumb preset={grid.grid.preset} size={14} />
                </span>

                <div className="rework-layer-text">
                  {isEditingGrid ? (
                    <input
                      type="text"
                      className="rework-layer-name-input"
                      value={draftName}
                      autoFocus
                      onChange={(event) => setDraftName(event.target.value)}
                      onBlur={() => commitGridRename(grid.id)}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitGridRename(grid.id);
                        if (event.key === 'Escape') cancelRename();
                      }}
                    />
                  ) : (
                    <>
                      <span
                        className="rework-layer-name"
                        title="Double-click to rename"
                        onDoubleClick={(event) => {
                          event.stopPropagation();
                          startRename(grid.id, grid.name);
                        }}
                      >
                        {grid.name}
                      </span>
                      <span className="rework-layer-summary">{gridSummary(grid)}</span>
                    </>
                  )}
                </div>
              </div>

              {!isCollapsed &&
                displayContents.map((item, contentDisplayIndex) => {
                  const isSelected = item.id === selectedContent.id;
                  const isEditing = editingId === item.id;
                  const isDraggingThisContent =
                    drag?.active && drag.kind === 'content' && drag.id === item.id;
                  const showContentLineBefore =
                    drag?.active &&
                    drag.kind === 'content' &&
                    drag.targetGridId === grid.id &&
                    drag.dropDisplayGap === contentDisplayIndex;
                  const showContentLineAfter =
                    drag?.active &&
                    drag.kind === 'content' &&
                    drag.targetGridId === grid.id &&
                    contentDisplayIndex === displayContents.length - 1 &&
                    drag.dropDisplayGap === displayContents.length;
                  const meta = contentMeta(item);

                  return (
                    <React.Fragment key={item.id}>
                      {showContentLineBefore && (
                        <div className="rework-drop-line rework-drop-line-indent" aria-hidden="true" />
                      )}
                      <div
                        role="treeitem"
                        aria-selected={isSelected}
                        data-content-row-id={item.id}
                        data-parent-grid-id={grid.id}
                        className={[
                          'rework-layer-row',
                          'rework-content-row',
                          isSelected ? 'is-selected' : '',
                          !item.visible || !grid.visible ? 'is-hidden' : '',
                          isDraggingThisContent ? 'is-dragging' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onPointerDown={(event) => startContentDrag(event, grid, item)}
                        onClick={() => selectContent(item.id)}
                      >
                        <button
                          type="button"
                          className="rework-icon-btn"
                          aria-label={item.visible ? `Hide ${item.name}` : `Show ${item.name}`}
                          title={item.visible ? 'Hide content' : 'Show content'}
                          onClick={(event) => {
                            event.stopPropagation();
                            commitDiscrete((doc) => toggleContentVisible(doc, item.id));
                          }}
                        >
                          {item.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                        </button>

                        <ContentThumb item={item} />

                        <div className="rework-layer-text">
                          {isEditing ? (
                            <input
                              type="text"
                              className="rework-layer-name-input"
                              value={draftName}
                              autoFocus
                              onChange={(event) => setDraftName(event.target.value)}
                              onBlur={() => commitContentRename(item.id)}
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') commitContentRename(item.id);
                                if (event.key === 'Escape') cancelRename();
                              }}
                            />
                          ) : (
                            <>
                              <span
                                className="rework-layer-name"
                                title="Double-click to rename"
                                onDoubleClick={(event) => {
                                  event.stopPropagation();
                                  startRename(item.id, item.name);
                                }}
                              >
                                {item.name}
                              </span>
                              <span className="rework-layer-summary">{contentSummary(item)}</span>
                            </>
                          )}
                        </div>

                        {meta && !isEditing && <span className="rework-layer-meta">{meta}</span>}
                      </div>
                      {showContentLineAfter && (
                        <div className="rework-drop-line rework-drop-line-indent" aria-hidden="true" />
                      )}
                    </React.Fragment>
                  );
                })}

              {showGridLineAfter && <div className="rework-drop-line" aria-hidden="true" />}
            </div>
          );
        })}
      </div>

      <div className="rework-layers-props">
        <SliderRow
          label="Opacity"
          value={selectedContent.opacity}
          min={0}
          max={1}
          step={0.01}
          resetTo={1}
          onChange={(value) =>
            app.document.update((doc) => setContentOpacity(doc, selectedContent.id, value), {
              coalesceKey: `content:${selectedContent.id}:opacity`,
            })
          }
        />

        <RowShell label="Blend">
          <select
            className="rework-select"
            value={selectedContent.blend}
            onChange={(event) =>
              commitDiscrete((doc) =>
                setContentBlend(doc, selectedContent.id, event.target.value as BlendMode),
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
      </div>
    </div>
  );
};
