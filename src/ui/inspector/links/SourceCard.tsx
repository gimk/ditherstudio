/**
 * The first card of a chain (and of every sub-chain): where the values come from.
 * Click the name to change the source.
 */

import React, { useState } from 'react';
import { ChevronDown, Circle } from 'lucide-react';

import type { ChainSource } from '../../../core/expr/chainTypes';
import { CardFrame } from './CardFrame';
import { useChainEditor } from './chainContext';
import { sourceName } from './linkModel';
import { SourcePicker } from './SourcePicker';

export const SourceCard: React.FC<{
  cardKey: string;
  source: ChainSource;
  colorAllowed: boolean;
  onChange: (source: ChainSource) => void;
}> = ({ cardKey, source, colorAllowed, onChange }) => {
  const editor = useChainEditor();
  const [open, setOpen] = useState(false);
  const name = sourceName(source, editor.names);

  return (
    <CardFrame
      cardKey={cardKey}
      className="rl-source"
      icon={<Circle size={9} fill="currentColor" aria-hidden />}
      title={
        <button
          type="button"
          className="rl-name-btn"
          title="Change the source"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span>{name}</span>
          <ChevronDown size={11} aria-hidden />
        </button>
      }
    >
      {open && (
        <SourcePicker
          title="Start from"
          current={source}
          colorAllowed={colorAllowed}
          derived={editor.names.derived}
          knobs={editor.knobs}
          excludeDerivedIds={editor.excludeDerivedIds}
          onClose={() => setOpen(false)}
          onPick={(next) => {
            setOpen(false);
            onChange(next);
          }}
        />
      )}
    </CardFrame>
  );
};
