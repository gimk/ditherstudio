/**
 * The main area: a tree of panes, split Blender-style. The tree is UI state (see
 * `layoutTree.ts`); this file draws it and turns pointer gestures into tree edits.
 *
 * Keys: every leaf is wrapped in a cell keyed by its id. A split changes the
 * shape of the tree, so the leaf under it re-mounts. That is expected: the output
 * pane re-creates its renderer, and only one output pane ever exists.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';

import '../../styles/workspace.css';
import { ViewportArea } from '../ViewportArea';
import { Pane } from './Pane';
import { OriginalPane } from './OriginalPane';
import { DIVIDER_PX, ResizeDivider } from './ResizeDivider';
import {
  closePane,
  countKind,
  readStoredLayout,
  setPaneKind,
  setRatio,
  splitPane,
  writeStoredLayout,
  type LayoutNode,
  type LeafNode,
  type PaneKind,
  type SplitDirection,
  type SplitNode,
} from './layoutTree';

type Update = (edit: (tree: LayoutNode) => LayoutNode) => void;

/** The layout, read once from storage, and saved as it changes. */
export function useWorkspaceLayout(): [LayoutNode, Update] {
  const [tree, setTree] = useState<LayoutNode>(() => readStoredLayout());
  useEffect(() => writeStoredLayout(tree), [tree]);
  const update = useCallback<Update>((edit) => setTree((current) => edit(current)), []);
  return [tree, update];
}

const SplitView: React.FC<{ node: SplitNode; tree: LayoutNode; update: Update }> = ({ node, tree, update }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const row = node.direction === 'row';

  // Ratio from the pointer: the share of the free space (split minus divider)
  // that lies before the pointer.
  const onDrag = (clientX: number, clientY: number): void => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = row
      ? (clientX - rect.left - DIVIDER_PX / 2) / Math.max(1, rect.width - DIVIDER_PX)
      : (clientY - rect.top - DIVIDER_PX / 2) / Math.max(1, rect.height - DIVIDER_PX);
    update((current) => setRatio(current, node.id, ratio));
  };

  return (
    <div ref={ref} className={`ws-split ${row ? 'ws-split-row' : 'ws-split-column'}`}>
      <div className="ws-cell" key={node.a.id} style={{ flex: `${node.ratio} 1 0px` }}>
        <NodeView node={node.a} tree={tree} update={update} />
      </div>
      <ResizeDivider
        direction={node.direction}
        label={row ? 'Resize panes side by side' : 'Resize panes stacked'}
        onDrag={onDrag}
        onReset={() => update((current) => setRatio(current, node.id, 0.5))}
      />
      <div className="ws-cell" key={node.b.id} style={{ flex: `${1 - node.ratio} 1 0px` }}>
        <NodeView node={node.b} tree={tree} update={update} />
      </div>
    </div>
  );
};

const LeafView: React.FC<{ leaf: LeafNode; tree: LayoutNode; update: Update }> = ({ leaf, tree, update }) => {
  const outputCount = countKind(tree, 'output');
  const isOutput = leaf.pane === 'output';
  const canClose = !isOutput && tree.kind !== 'leaf';

  const setKind = (kind: PaneKind): void => update((current) => setPaneKind(current, leaf.id, kind));

  return (
    <Pane
      kind={leaf.pane}
      outputDisabled={!isOutput && outputCount > 0}
      originalDisabled={isOutput}
      canClose={canClose}
      onKind={setKind}
      onSplit={(direction: SplitDirection) => update((current) => splitPane(current, leaf.id, direction, 'original'))}
      onClose={() => update((current) => closePane(current, leaf.id))}
    >
      {isOutput ? <ViewportArea /> : <OriginalPane />}
    </Pane>
  );
};

const NodeView: React.FC<{ node: LayoutNode; tree: LayoutNode; update: Update }> = ({ node, tree, update }) =>
  node.kind === 'leaf' ? (
    <LeafView leaf={node} tree={tree} update={update} />
  ) : (
    <SplitView node={node} tree={tree} update={update} />
  );

export const Workspace: React.FC = () => {
  const [tree, update] = useWorkspaceLayout();
  return (
    <div className="ws-root">
      <div className="ws-cell ws-cell-root">
        <NodeView node={tree} tree={tree} update={update} />
      </div>
    </div>
  );
};
