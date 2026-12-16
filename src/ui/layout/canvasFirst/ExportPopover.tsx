/**
 * The Export popover under the top bar: PNG at any size, SVG, project file
 * (save and open) and a share link. The work is in `io/exportActions`; this file
 * only holds the form state and the messages.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Link, X } from 'lucide-react';

import {
  copyShareLink,
  downloadPng,
  downloadProjectJson,
  downloadProjectZip,
  downloadSvg,
  openProjectFile,
} from '../../../io/exportActions';
import { MAX_EXPORT_EDGE, clampExportSize, planTiles, sizeForHeight, sizeForWidth } from '../../../render/exportPng';
import { useAppStore } from '../../store/appStore';
import { useDocumentStore } from '../../store/documentStore';
import { useDocumentSlice } from '../../inspector/layerEdit';
import { closeExport } from './uiState';

const PRESETS = [1, 2, 4] as const;
/** A link longer than this may be cut by chat clients and mail readers. */
const LONG_LINK = 8000;

function megapixels(width: number, height: number): string {
  const mp = (width * height) / 1e6;
  return mp >= 10 ? `${Math.round(mp)} MP` : `${mp.toFixed(1)} MP`;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export const ExportPopover: React.FC = () => {
  const app = useAppStore();
  const store = useDocumentStore();
  const canvasWidth = useDocumentSlice((project) => project.canvas.width);
  const canvasHeight = useDocumentSlice((project) => project.canvas.height);
  const hasSource = useDocumentSlice((project) => project.source.assetId !== '');

  const fileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [width, setWidth] = useState(canvasWidth);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  // A new canvas shape starts again at 1x.
  useEffect(() => {
    setWidth(canvasWidth);
  }, [canvasWidth, canvasHeight]);

  // A press outside closes it; the Export button handles its own press.
  useEffect(() => {
    const onDown = (event: PointerEvent): void => {
      const target = event.target as Element | null;
      if (target?.closest?.('.cf-export')) return;
      closeExport();
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, []);

  // Leaving while a render runs cancels it.
  useEffect(() => () => abortRef.current?.abort(), []);

  const wanted = useMemo(() => sizeForWidth(canvasWidth, canvasHeight, width), [canvasWidth, canvasHeight, width]);
  const size = useMemo(() => clampExportSize(wanted.width, wanted.height), [wanted]);
  const clamped = size.width !== wanted.width;
  const tiles = useMemo(() => planTiles(size.width, size.height).length, [size.width, size.height]);

  const say = (text: string, error = false): void => setNote({ text, error });

  const run = async (label: string, job: () => Promise<void>): Promise<void> => {
    setBusy(label);
    setNote(null);
    try {
      await job();
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') say('Cancelled.');
      else say(messageOf(cause), true);
    } finally {
      setBusy(null);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const savePng = (): Promise<void> =>
    run('png', async () => {
      const controller = new AbortController();
      abortRef.current = controller;
      setProgress({ done: 0, total: tiles });
      await downloadPng(size.width, size.height, (done, total) => setProgress({ done, total }), controller.signal);
      say(`Saved PNG, ${size.width} × ${size.height} px.`);
    });

  const saveSvg = (): Promise<void> =>
    run('svg', async () => {
      await downloadSvg();
      say('Saved SVG.');
    });

  const saveZip = (): Promise<void> =>
    run('zip', async () => {
      const missing = await downloadProjectZip(store.getState());
      say(
        missing.length === 0
          ? 'Saved project with its images.'
          : `Saved. ${missing.length} file${missing.length === 1 ? ' was' : 's were'} not in this browser, so not in the zip.`,
        missing.length > 0,
      );
    });

  const saveJson = (): Promise<void> =>
    run('json', async () => {
      downloadProjectJson(store.getState());
      say('Saved the document. Images are not inside it.');
    });

  const openFile = (file: File | undefined): Promise<void> => {
    if (!file) return Promise.resolve();
    return run('open', async () => {
      await openProjectFile(app, file);
      closeExport();
    });
  };

  const copyLink = (): Promise<void> =>
    run('link', async () => {
      const url = await copyShareLink(store.getState());
      say(url.length > LONG_LINK ? 'Link copied. It is long: some apps may cut it.' : 'Link copied.', url.length > LONG_LINK);
    });

  const rendering = busy === 'png';

  return (
    <div className="cf-float cf-export-panel" role="dialog" aria-label="Export">
      <section className="cf-export-section">
        <h3 className="cf-export-title">Image (PNG)</h3>
        <div className="cf-export-size">
          <label className="cf-export-field">
            <span>Width</span>
            <input
              type="number"
              min={1}
              max={MAX_EXPORT_EDGE}
              value={size.width}
              disabled={busy !== null}
              onChange={(event) => setWidth(Math.max(1, Number(event.target.value) || 1))}
            />
          </label>
          <span className="cf-export-times" aria-hidden="true">
            ×
          </span>
          <label className="cf-export-field">
            <span>Height</span>
            <input
              type="number"
              min={1}
              max={MAX_EXPORT_EDGE}
              value={size.height}
              disabled={busy !== null}
              onChange={(event) =>
                setWidth(sizeForHeight(canvasWidth, canvasHeight, Math.max(1, Number(event.target.value) || 1)).width)
              }
            />
          </label>
          <span className="cf-export-unit">px</span>
        </div>
        <div className="cf-export-presets" role="group" aria-label="Size presets">
          {PRESETS.map((factor) => (
            <button
              key={factor}
              type="button"
              className="btn btn-sm"
              aria-pressed={size.width === Math.round(canvasWidth * factor)}
              disabled={busy !== null}
              onClick={() => setWidth(Math.round(canvasWidth * factor))}
            >
              {factor}×
            </button>
          ))}
        </div>
        <p className="cf-export-meta">
          {megapixels(size.width, size.height)}
          {tiles > 1 ? ` · ${tiles} tiles` : ''}
          {clamped ? ` · limited to ${MAX_EXPORT_EDGE} px` : ''}
        </p>
        <div className="cf-export-actions">
          <button type="button" className="btn btn-primary" disabled={!hasSource || busy !== null} onClick={() => void savePng()}>
            {rendering && progress ? `Rendering ${progress.done} / ${progress.total}` : 'Download PNG'}
          </button>
          {rendering && (
            <button type="button" className="btn btn-sm" onClick={() => abortRef.current?.abort()}>
              <X size={12} />
              Cancel
            </button>
          )}
        </div>
      </section>

      <section className="cf-export-section">
        <h3 className="cf-export-title">Vector (SVG)</h3>
        <div className="cf-export-actions">
          <button type="button" className="btn" disabled={!hasSource || busy !== null} onClick={() => void saveSvg()}>
            Download SVG
          </button>
        </div>
      </section>

      <section className="cf-export-section">
        <h3 className="cf-export-title">Project</h3>
        <div className="cf-export-actions">
          <button type="button" className="btn" disabled={!hasSource || busy !== null} onClick={() => void saveZip()}>
            Save project (.zip)
          </button>
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void saveJson()}>
            Save document only (.json)
          </button>
          <button type="button" className="btn" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
            <FolderOpen size={12} />
            Open project…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,.json,application/zip,application/json"
            className="rework-hidden-input"
            onChange={(event) => {
              void openFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>
      </section>

      <section className="cf-export-section">
        <h3 className="cf-export-title">Share link</h3>
        <div className="cf-export-actions">
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void copyLink()}>
            <Link size={12} />
            Copy link
          </button>
        </div>
        <p className="cf-export-meta">The link holds the settings, not the image.</p>
      </section>

      {note && (
        <p className={note.error ? 'cf-export-note is-error' : 'cf-export-note'} role="status">
          {note.text}
        </p>
      )}
    </div>
  );
};
