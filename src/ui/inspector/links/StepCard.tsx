/**
 * One step of a chain: icon, plain name, its parameters as compact controls, the
 * histogram of its output. The combine step also holds its second input as an
 * indented sub-chain.
 */

import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { COMBINE_MODES, stepInfo } from '../../../core/expr/catalog';
import type { Chain, CombineMode, ParamValue, Step } from '../../../core/expr/chainTypes';
import type { DitherAlgorithm, DitherParams } from '../../../core/dither/types';
import { CurveEditor } from '../../widgets/CurveEditor';
import { DitherAlgorithmPicker } from '../../widgets/DitherAlgorithmPicker';
import { DitherParamControls } from '../../widgets/DitherParamControls';
import { CardFrame, DragGlyph, type CardFrameProps } from './CardFrame';
import { useChainEditor, type WriteOpts } from './chainContext';
import { ChainColumn } from './ChainColumn';
import { ParamControl } from './ParamControl';
import { PickerList, type PickerItem } from './PickerList';
import { StepIcon } from './StepIcon';
import { combineModeName, stepParam } from './linkModel';

export type StepPatch = (patch: Partial<Step>, opts?: WriteOpts) => void;

type FrameProps = Pick<
  CardFrameProps,
  'onKeyDown' | 'dropClass' | 'onDragOver' | 'onDrop' | 'onDragLeave'
>;

export interface StepCardProps extends FrameProps {
  step: Step;
  onPatch: StepPatch;
  onToggle: () => void;
  onRemove: () => void;
  dragHandleProps: React.HTMLAttributes<HTMLSpanElement> & { draggable: boolean };
  /** A sub-chain is never the one that ends the link: its Output is direct. */
  nestedDepth: number;
}

const CombineModeMenu: React.FC<{
  mode: CombineMode;
  onPick: (mode: CombineMode) => void;
}> = ({ mode, onPick }) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const items: PickerItem[] = COMBINE_MODES.map((entry) => ({
    id: entry.mode,
    group: 'How to combine',
    name: entry.name,
    description: entry.description,
    active: entry.mode === mode,
  }));
  return (
    <>
      <div className="rl-param">
        <span className="rl-param-label">How</span>
        <button
          type="button"
          className="btn btn-sm rl-select-btn"
          aria-expanded={open}
          title={COMBINE_MODES.find((entry) => entry.mode === mode)?.description}
          onClick={(event) => setAnchor(open ? null : event.currentTarget)}
        >
          <span>{combineModeName(mode)}</span>
          <ChevronDown size={11} aria-hidden />
        </button>
      </div>
      {open && (
        <PickerList
          title="How to combine"
          anchor={anchor}
          items={items}
          searchable={false}
          descriptions={false}
          onClose={() => setAnchor(null)}
          onPick={(id) => {
            setAnchor(null);
            onPick(id as CombineMode);
          }}
        />
      )}
    </>
  );
};

export const StepCard: React.FC<StepCardProps> = ({
  step,
  onPatch,
  onToggle,
  onRemove,
  dragHandleProps,
  nestedDepth,
  ...frame
}) => {
  const editor = useChainEditor();
  const info = stepInfo(step.kind);
  const [curveOpen, setCurveOpen] = useState(false);
  const [tuningOpen, setTuningOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(true);

  useEffect(() => {
    if (step.kind === 'curve' && editor.lastInserted === step.uid) setCurveOpen(true);
  }, [editor.lastInserted, step.kind, step.uid]);

  const field = (key: string, opts?: { slider?: boolean; bare?: boolean; label?: string }): React.ReactNode => {
    const meta = info.params.find((entry) => entry.key === key);
    if (!meta) return null;
    const value: ParamValue = stepParam(step, key) ?? 0;
    return (
      <ParamControl
        key={key}
        label={opts?.label ?? meta.label}
        value={value}
        min={meta.min}
        max={meta.max}
        step={meta.step}
        unit={meta.unit}
        knobbable={meta.knobbable}
        knobs={editor.knobs}
        slider={opts?.slider ?? true}
        bare={opts?.bare}
        coalesceKey={`chain.${step.uid}.${key}`}
        onSet={(next, writeOpts) => onPatch({ [key]: next } as Partial<Step>, writeOpts)}
      />
    );
  };

  const pair = (label: string, a: string, b: string): React.ReactNode => (
    <div className="rl-pair">
      <span className="rl-param-label">{label}</span>
      {field(a, { slider: false, bare: true })}
      <span className="rl-arrow">→</span>
      {field(b, { slider: false, bare: true })}
    </div>
  );

  let body: React.ReactNode = null;
  switch (step.kind) {
    case 'remap':
      body = (
        <>
          {pair('Take', 'inLo', 'inHi')}
          {pair('Make', 'outLo', 'outHi')}
        </>
      );
      break;
    case 'clamp':
      body = pair('Keep', 'lo', 'hi');
      break;
    case 'contrast':
      body = field('amount');
      break;
    case 'gamma':
      body = field('g');
      break;
    case 'steps':
      body = field('n');
      break;
    case 'smooth':
      body = field('radius');
      break;
    case 'curve':
      body = (
        <>
          <button
            type="button"
            className="btn btn-sm rl-wide-btn"
            aria-expanded={curveOpen}
            onClick={() => setCurveOpen((value) => !value)}
          >
            {curveOpen ? 'Hide curve' : 'Edit curve'}
          </button>
          {curveOpen && (
            <div className="rl-curve">
              <CurveEditor
                points={step.points}
                onChange={(points) => onPatch({ points }, { coalesceKey: `chain.${step.uid}.curve` })}
              />
            </div>
          )}
        </>
      );
      break;
    case 'dither':
      body = (
        <>
          <DitherAlgorithmPicker
            value={step.algorithm}
            compact
            onChange={(algorithm: DitherAlgorithm) => onPatch({ algorithm })}
          />
          {field('levels')}
          <button
            type="button"
            className="btn btn-sm rl-wide-btn"
            aria-expanded={tuningOpen}
            title="Strength, scale, angle, seed and serpentine for this algorithm"
            onClick={() => setTuningOpen((value) => !value)}
          >
            {tuningOpen ? 'Hide tuning' : 'Tuning'}
          </button>
          {tuningOpen && (
            <div className="rl-tuning">
              <DitherParamControls
                algorithm={step.algorithm}
                params={step.params}
                embedded
                onChange={(params: DitherParams) => onPatch({ params })}
              />
            </div>
          )}
        </>
      );
      break;
    case 'combine':
      body = (
        <>
          <CombineModeMenu mode={step.mode} onPick={(mode) => onPatch({ mode })} />
          {step.mode === 'blend' && field('amount')}
          <div className="rl-sub-head">
            <button
              type="button"
              className="rl-sub-toggle"
              aria-expanded={subOpen}
              onClick={() => setSubOpen((value) => !value)}
            >
              {subOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              <span>Second input</span>
            </button>
          </div>
          {subOpen && (
            <div className="rl-sub">
              <ChainColumn
                chain={step.other}
                columnId={step.uid}
                depth={nestedDepth + 1}
                onChange={(other: Chain, opts) => onPatch({ other }, opts)}
              />
            </div>
          )}
        </>
      );
      break;
    default:
      break;
  }

  return (
    <CardFrame
      cardKey={step.uid}
      uid={step.uid}
      icon={<StepIcon name={info.icon} />}
      title={step.kind === 'combine' ? 'Combine with' : info.name}
      disabled={step.disabled === true}
      axis={['0', '1']}
      caption="cells after this step"
      tools={{
        onToggle,
        onRemove,
        dragHandle: (
          <span
            {...dragHandleProps}
            className="rl-handle-grip"
            title="Drag to reorder (or Alt+↑ / Alt+↓ on the focused card)"
          >
            <DragGlyph />
          </span>
        ),
      }}
      {...frame}
    >
      {body}
    </CardFrame>
  );
};
