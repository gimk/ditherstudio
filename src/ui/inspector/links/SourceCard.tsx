/**
 * The first card of a chain (and of every sub-chain): where the values come from.
 * Click the name to change the source.
 */

import React, { useState } from 'react';
import { ChevronDown, Circle } from 'lucide-react';

import type { ChainSource } from '../../../core/expr/chainTypes';
import { CardFrame } from './CardFrame';
import { useChainEditor } from './chainContext';
import { sourceEnds, sourceName } from './linkModel';
import { SourcePicker } from './SourcePicker';

export const SourceCard: React.FC<{
  cardKey: string;
  source: ChainSource;
  colorAllowed: boolean;
  onChange: (source: ChainSource) => void;
}> = ({ cardKey, source, colorAllowed, onChange }) => {
  const editor = useChainEditor();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const name = sourceName(source, editor.names);

  return (
    <CardFrame
      cardKey={cardKey}
      className="rl-source"
      axis={sourceEnds(source)}
      caption={source.kind === 'channel' && source.id === 'color' ? 'cells by brightness' : `cells by ${name.toLowerCase()}`}
      icon={<Circle size={9} fill="currentColor" aria-hidden />}
      title={
        <button
          type="button"
          className="rl-name-btn"
          title="Change the source"
          aria-expanded={open}
          onClick={(event) => setAnchor(open ? null : event.currentTarget)}
        >
          <span>{name}</span>
          <ChevronDown size={11} aria-hidden />
        </button>
      }
    >
      {open && (
        <SourcePicker
          title="Start from"
          anchor={anchor}
          current={source}
          colorAllowed={colorAllowed}
          derived={editor.names.derived}
          knobs={editor.knobs}
          excludeDerivedIds={editor.excludeDerivedIds}
          onClose={() => setAnchor(null)}
          onPick={(next) => {
            setAnchor(null);
            onChange(next);
          }}
        />
      )}
    </CardFrame>
  );
};
