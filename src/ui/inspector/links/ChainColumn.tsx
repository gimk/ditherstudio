/**
 * A vertical column of cards read top to bottom, like a signal path: source, steps,
 * and (for the top column) the pinned output. Used for the link itself and,
 * indented, for the second input of every combine step.
 *
 * Reorder by drag, or Alt+↑ / Alt+↓ on a focused card. Delete removes, Space turns
 * the step off and on. "+" between cards and "+ Add step" open the step catalog.
 */

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';

import type { Chain, Step } from '../../../core/expr/chainTypes';
import { insertStep, moveStep, removeStep, toggleStep, updateStep } from '../../../core/expr/chain';
import type { StepInfo } from '../../../core/expr/catalog';
import { useChainEditor, type ChainChange } from './chainContext';
import { changeSource, SOURCE_KEY } from './linkModel';
import { OutputCard } from './OutputCard';
import { SourceCard } from './SourceCard';
import { StepCard } from './StepCard';
import { StepCatalog } from './StepCatalog';

/** What is being dragged: only a card of the same column may drop on it. */
let dragging: { columnId: string; uid: string } | null = null;

const Connector: React.FC<{ onAdd: () => void; open: boolean }> = ({ onAdd, open }) => (
  <div className={`rl-connector${open ? ' is-open' : ''}`}>
    <button
      type="button"
      className="rl-insert"
      title="Add a step here"
      aria-label="Add a step here"
      onClick={onAdd}
    >
      <Plus size={11} aria-hidden />
    </button>
  </div>
);

export const ChainColumn: React.FC<{
  chain: Chain;
  columnId: string;
  depth: number;
  onChange: ChainChange;
}> = ({ chain, columnId, depth, onChange }) => {
  const editor = useChainEditor();
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const [catalogAt, setCatalogAt] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ index: number; after: boolean } | null>(null);
  const top = depth === 0;
  const sourceKey = top ? SOURCE_KEY : `${columnId}:src`;

  // Moving a card in the DOM drops its focus: give it back after the render.
  useLayoutEffect(() => {
    const uid = pendingFocus.current;
    if (!uid) return;
    pendingFocus.current = null;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-card-uid="${uid}"]`)
      ?.focus({ preventScroll: false });
  });

  const insertAt = (index: number, info: StepInfo): void => {
    const step = info.make();
    setCatalogAt(null);
    pendingFocus.current = step.uid;
    editor.markInserted(step.uid);
    onChange(insertStep(chain, index, step));
  };

  const catalog = (index: number): React.ReactNode =>
    catalogAt === index ? (
      <StepCatalog onClose={() => setCatalogAt(null)} onPick={(info) => insertAt(index, info)} />
    ) : null;

  const move = (index: number, to: number): void => {
    if (to < 0 || to >= chain.steps.length || to === index) return;
    pendingFocus.current = chain.steps[index].uid;
    onChange(moveStep(chain, index, to));
  };

  const remove = (index: number): void => {
    const neighbour = chain.steps[index + 1] ?? chain.steps[index - 1];
    pendingFocus.current = neighbour ? neighbour.uid : null;
    onChange(removeStep(chain, index));
  };

  const keyDown = (index: number, step: Step) => (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      remove(index);
    } else if (event.key === ' ') {
      event.preventDefault();
      onChange(toggleStep(chain, step.uid));
    }
  };

  const dropHandlers = (index: number, step: Step) => ({
    dropClass:
      drop && drop.index === index ? (drop.after ? 'is-drop-after' : 'is-drop-before') : '',
    onDragOver: (event: React.DragEvent<HTMLDivElement>): void => {
      if (!dragging || dragging.columnId !== columnId || dragging.uid === step.uid) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      setDrop({ index, after: event.clientY > box.top + box.height / 2 });
    },
    onDragLeave: (): void => setDrop(null),
    onDrop: (event: React.DragEvent<HTMLDivElement>): void => {
      if (!dragging || dragging.columnId !== columnId) return;
      event.preventDefault();
      const from = chain.steps.findIndex((entry) => entry.uid === dragging?.uid);
      const slot = index + (drop?.after ? 1 : 0);
      setDrop(null);
      dragging = null;
      if (from < 0) return;
      const to = slot > from ? slot - 1 : slot;
      if (to !== from) onChange(moveStep(chain, from, to));
    },
  });

  return (
    <div className="rl-column" ref={rootRef}>
      <SourceCard
        cardKey={sourceKey}
        source={chain.source}
        colorAllowed={top && editor.target === 'color'}
        onChange={(source) =>
          onChange(top ? changeSource(editor.target, chain, source) : { ...chain, source })
        }
      />
      {chain.steps.map((step, index) => (
        <React.Fragment key={step.uid}>
          <Connector onAdd={() => setCatalogAt(catalogAt === index ? null : index)} open={catalogAt === index} />
          {catalog(index)}
          <StepCard
            step={step}
            nestedDepth={depth}
            onKeyDown={keyDown(index, step)}
            onPatch={(patch, opts) => onChange(updateStep(chain, step.uid, patch), opts)}
            onToggle={() => onChange(toggleStep(chain, step.uid))}
            onRemove={() => remove(index)}
            dragHandleProps={{
              draggable: true,
              onDragStart: (event) => {
                dragging = { columnId, uid: step.uid };
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', step.uid);
                const card = (event.currentTarget as HTMLElement).closest('.rl-card');
                if (card) event.dataTransfer.setDragImage(card, 12, 12);
              },
              onDragEnd: () => {
                dragging = null;
                setDrop(null);
              },
            }}
            {...dropHandlers(index, step)}
          />
        </React.Fragment>
      ))}
      {catalog(chain.steps.length)}
      <button
        type="button"
        className="btn btn-sm rl-add-step"
        onClick={() => setCatalogAt(catalogAt === chain.steps.length ? null : chain.steps.length)}
      >
        <Plus size={12} aria-hidden /> ADD STEP
      </button>
      {top && editor.target !== 'derived' && chain.output.kind !== 'direct' && (
        <>
          <div className="rl-connector is-static" />
          <OutputCard chain={chain} onChange={onChange} />
        </>
      )}
    </div>
  );
};
