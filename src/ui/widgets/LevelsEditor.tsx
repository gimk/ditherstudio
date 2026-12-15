import React, { useMemo, useRef, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { computeAutoLevels } from '../../core/adjust/autoLevels';

const LV_W = 256;
const LV_HIST_H = 56;
const LV_TRACK_Y = 60;
const LV_TRACK_H = 12;

type LevelsHandle = 'black' | 'mid' | 'white';

export interface LevelsValue {
  /** 0..255 */
  black: number;
  /** 0..255 */
  mid: number;
  /** 0..255 */
  white: number;
}

export interface LevelsEditorProps {
  value: LevelsValue;
  onChange: (next: LevelsValue) => void;
  /** 256-bin histogram of the opaque cells, or null when none is available. */
  histogram: Uint32Array | null;
  histogramOpaque: number;
}

interface LevelsConfigShape {
  levelsBlack?: number;
  levelsMidtones?: number;
  levelsWhite?: number;
}

export const LevelsEditor: React.FC<LevelsEditorProps> = ({ value, onChange, histogram, histogramOpaque }) => {
  const config: LevelsConfigShape = { levelsBlack: value.black, levelsMidtones: value.mid, levelsWhite: value.white };
  const onChangeConfig = (next: LevelsConfigShape) =>
    onChange({
      black: next.levelsBlack ?? 0,
      mid: next.levelsMidtones ?? 128,
      white: next.levelsWhite ?? 255,
    });
  const svgRef = useRef<SVGSVGElement>(null);
  const [active, setActive] = useState<LevelsHandle | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<number | null>(null);

  const black = config.levelsBlack ?? 0;
  const mid = config.levelsMidtones ?? 128;
  const white = config.levelsWhite ?? 255;

  const midNorm = white > black ? (mid - black) / (white - black) : 0.5;
  const gamma = Math.log(0.5) / Math.log(Math.max(0.01, Math.min(0.99, midNorm)));

  const isNeutral =
    (config.levelsBlack ?? 0) === 0 &&
    (config.levelsWhite ?? 255) === 255 &&
    Math.abs((config.levelsMidtones ?? 128) - 128) <= 1;

  const commit = (nextBlack: number, nextWhite: number, keepGamma = true) => {
    const b = Math.max(0, Math.min(245, Math.round(nextBlack)));
    const w = Math.max(b + 10, Math.min(255, Math.round(nextWhite)));
    const m = keepGamma
      ? Math.round(b + midNorm * (w - b))
      : Math.max(b + 1, Math.min(w - 1, Math.round(mid)));
    onChangeConfig({
      ...config,
      levelsBlack: b,
      levelsWhite: w,
      levelsMidtones: Math.max(b + 1, Math.min(w - 1, m)),
    });
  };

  const posToValue = (e: { clientX: number }) => {
    const el = svgRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = Math.max(rect.left, Math.min(rect.right, e.clientX));
    return ((x - rect.left) / rect.width) * 255;
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = posToValue(e);
    const d = {
      black: Math.abs(p - black),
      white: Math.abs(p - white),
      mid: Math.abs(p - mid) + 0.001,
    };
    const pick = (Object.keys(d) as LevelsHandle[]).reduce((a, b) => (d[b] < d[a] ? b : a));
    setActive(pick);
    svgRef.current?.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!active) return;
    const p = posToValue(e);
    if (active === 'black') {
      commit(Math.min(p, white - 10), white);
    } else if (active === 'white') {
      commit(black, Math.max(p, black + 10));
    } else {
      onChangeConfig({
        ...config,
        levelsMidtones: Math.max(black + 1, Math.min(white - 1, Math.round(p))),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    setActive(null);
    svgRef.current?.releasePointerCapture?.(e.pointerId);
  };

  const flashNote = (msg: string) => {
    setNote(msg);
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 1800);
  };

  const resetHandle = (id: LevelsHandle) => {
    if (id === 'black') {
      commit(0, white);
      flashNote('RESET BLACK (0)');
    } else if (id === 'white') {
      commit(black, 255);
      flashNote('RESET WHITE (255)');
    } else {
      const neutralMid = Math.round((black + white) / 2);
      onChangeConfig({
        ...config,
        levelsMidtones: neutralMid,
      });
      flashNote(`RESET MID (${neutralMid})`);
    }
  };

  const handleSvgDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const p = posToValue(e);
    const d = {
      black: Math.abs(p - black),
      white: Math.abs(p - white),
      mid: Math.abs(p - mid) + 0.001,
    };
    const pick = (Object.keys(d) as LevelsHandle[]).reduce((a, b) => (d[b] < d[a] ? b : a));
    resetHandle(pick);
  };

  const handleReset = () => {
    onChangeConfig({
      ...config,
      levelsBlack: 0,
      levelsMidtones: 128,
      levelsWhite: 255,
    });
    flashNote('RESET');
  };

  const handleAuto = () => {
    if (!histogram || histogramOpaque <= 0) {
      flashNote('NO HISTOGRAM');
      return;
    }
    const res = computeAutoLevels(histogram, histogramOpaque);
    if (!res) {
      flashNote('NO SIGNAL');
      return;
    }
    const b = Math.max(0, Math.min(245, res.black));
    const w = Math.max(b + 10, Math.min(255, res.white));
    const m = Math.round(b + midNorm * (w - b));
    onChangeConfig({
      ...config,
      levelsBlack: b,
      levelsWhite: w,
      levelsMidtones: Math.max(b + 1, Math.min(w - 1, m)),
    });
    flashNote(`AUTO: ${b} / ${w}`);
  };

  const bars = useMemo(() => {
    if (!histogram || histogramOpaque <= 0) return null;
    let peak = 0;
    for (let i = 0; i < 256; i++) if (histogram[i] > peak) peak = histogram[i];
    if (peak <= 0) return null;
    const scale = Math.sqrt(peak);
    const out: number[] = new Array(256);
    for (let i = 0; i < 256; i++) {
      out[i] = (Math.sqrt(histogram[i]) / scale) * LV_HIST_H;
    }
    return out;
  }, [histogram, histogramOpaque]);

  const px = (val: number) => (val / 255) * LV_W;

  const handleMark = (val: number, fill: string, stroke: string, id: LevelsHandle) => (
    <g
      key={id}
      transform={`translate(${px(val).toFixed(2)}, 0)`}
      className="levels-handle"
      onDoubleClick={(e) => {
        e.stopPropagation();
        resetHandle(id);
      }}
    >
      <line
        x1={0}
        y1={0}
        x2={0}
        y2={LV_TRACK_Y + LV_TRACK_H}
        stroke={stroke}
        strokeWidth={active === id ? 1.6 : 0.8}
        opacity={active === id ? 0.9 : 0.5}
      />
      <path
        d={`M 0 ${LV_TRACK_Y} L -5 ${LV_TRACK_Y + LV_TRACK_H} L 5 ${LV_TRACK_Y + LV_TRACK_H} Z`}
        fill={fill}
        stroke={stroke}
        strokeWidth={0.8}
      />
    </g>
  );

  return (
    <div className="panel-group">
      <div className="tonal-subheading">
        <span className="control-inline">
          <span>Levels &amp; Histogram</span>
          {!isNeutral && <span className="badge-filled">ACTIVE</span>}
        </span>
        <button
          type="button"
          className="btn-reset"
          onClick={handleReset}
          title="Reset black, midtone and white points to 0 / 128 / 255"
        >
          RESET
        </button>
      </div>

      <div
        className="framed-block"
      >
        {/* Histogram Box */}
        <div className="histogram-frame">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${LV_W} ${LV_TRACK_Y + LV_TRACK_H + 2}`}
            preserveAspectRatio="none"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={handleSvgDoubleClick}
          >
            {/* Everything outside [black, white] is clipped flat by the engine. */}
            <rect x={0} y={0} width={px(black)} height={LV_HIST_H} fill="rgba(0,0,0,0.55)" />
            <rect
              x={px(white)}
              y={0}
              width={LV_W - px(white)}
              height={LV_HIST_H}
              fill="rgba(255,255,255,0.07)"
            />

            {bars ? (
              <g fill="var(--accent)" opacity={0.75}>
                {bars.map((h, i) =>
                  h > 0 ? (
                    <rect key={i} x={i} y={LV_HIST_H - h} width={1} height={h} />
                  ) : null
                )}
              </g>
            ) : (
              <text
                x={LV_W / 2}
                y={LV_HIST_H / 2 + 3}
                textAnchor="middle"
                fontSize={10}
                fill="var(--text-dim)"
                fontFamily="var(--font-mono)"
              >
                NO FRAME SAMPLED
              </text>
            )}

            {/* Gradient track along the bottom */}
            <defs>
              <linearGradient id="levels-ramp" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#000000" />
                <stop offset="100%" stopColor="#ffffff" />
              </linearGradient>
            </defs>
            <rect x={0} y={LV_TRACK_Y - 3} width={LV_W} height={2} fill="url(#levels-ramp)" />

            {handleMark(black, '#000000', 'var(--text-muted)', 'black')}
            {handleMark(mid, '#808080', 'var(--text-muted)', 'mid')}
            {handleMark(white, '#ffffff', 'var(--text-muted)', 'white')}
          </svg>
        </div>

        {/* Telemetry & Auto Levels */}
        <div
          className="histogram-telemetry"
        >
          <span className="histogram-readout">
            {note ? (
              <span className="histogram-note">{note}</span>
            ) : (
              <>
                BLACK {black.toFixed(0)} &bull; MID {mid.toFixed(0)} &bull; WHITE {white.toFixed(0)}
                {' '}&bull; &gamma; {gamma.toFixed(2)}
              </>
            )}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-auto-levels"
            onClick={handleAuto}
            title="Set the black and white points from the image's own histogram, clipping 0.1% at each end"
          >
            <BarChart3 size={10} />
            AUTO LEVELS
          </button>
        </div>
      </div>
    </div>
  );
};
