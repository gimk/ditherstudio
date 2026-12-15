/**
 * Fonts for the glyph atlas.
 *
 * Three sources, one shape: a `FontRef` from the document (rework-plan.md §4.6).
 *
 * - **Built-in presets** — the terminal stack that the app already ships, plus
 *   the generic CSS families, so a glyph set always has a usable font even
 *   before anything is uploaded.
 * - **A family name** — resolved by the browser from its own fonts (or from the
 *   `@font-face` rules in `terminal.css`).
 * - **An uploaded file** — stored in the asset store, then registered as a
 *   `FontFace` under a name derived from the asset id, which keeps the document
 *   free of font bytes.
 *
 * Nothing here throws on a missing font: the atlas builder has to draw
 * *something*, and a fallback is what a browser does with an unknown family
 * anyway. Failing softly keeps a project openable on a machine that does not
 * have the font installed.
 */

import { getBlob, putBlob } from '../../assets/assetStore';
import type { FontRef } from '../../core/document/types';

/* -------------------------------------------------------------------------- */
/* Presets                                                                    */
/* -------------------------------------------------------------------------- */

export interface FontPreset {
  id: string;
  label: string;
  /** CSS `font-family` name, unquoted. Generic keywords stay unquoted. */
  family: string;
}

/**
 * Fonts offered in the glyph panel.
 *
 * The terminal stack in `src/ui/styles/terminal.css` lists JuliaMono, Noto Sans
 * Mono, JetBrains Mono, DejaVu Sans Mono, `ui-monospace` and `SFMono-Regular`,
 * but only JuliaMono is shipped in `public/fonts`, so only that one is a preset:
 * a preset that silently falls back to another face would make the coverage
 * numbers and the preview lie. The rest of the stack still works as a family
 * name on a machine that has it.
 */
export const FONT_PRESETS: FontPreset[] = [
  { id: 'juliamono', label: 'JuliaMono (terminal)', family: 'JuliaMono' },
  { id: 'monospace', label: 'Monospace', family: 'monospace' },
  { id: 'sans-serif', label: 'Sans Serif', family: 'sans-serif' },
  { id: 'serif', label: 'Serif', family: 'serif' },
  { id: 'system-ui', label: 'System UI', family: 'system-ui' },
];

/**
 * Family name used when a font cannot be loaded at all. It is also the last
 * entry of the CSS font stack built by `fontString`, so the canvas never ends up
 * with the browser default serif.
 */
export const FALLBACK_FAMILY = 'monospace';

/** CSS generic family keywords, which must never be wrapped in quotes. */
const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
]);

/**
 * A `font` shorthand value for a canvas context: `size` px of `family`, with the
 * monospace fallback behind it.
 *
 * Generic keywords are left unquoted — `"monospace"` is a *named* family that
 * does not exist, so quoting it would silently resolve to the browser default.
 */
export function fontString(sizePx: number, family: string): string {
  const name = family.trim();
  if (name === '') return `${sizePx}px ${FALLBACK_FAMILY}`;
  // A stray quote would break the whole shorthand; family names cannot hold one.
  const safe = name.replace(/["\\]/g, '');
  const quoted = GENERIC_FAMILIES.has(safe.toLowerCase()) ? safe : `"${safe}"`;
  return `${sizePx}px ${quoted}, ${FALLBACK_FAMILY}`;
}

/* -------------------------------------------------------------------------- */
/* Loading                                                                    */
/* -------------------------------------------------------------------------- */

/** Registered uploaded faces, by asset id, so each file is added once. */
const uploadedFaces = new Map<string, Promise<boolean>>();

/**
 * `document.fonts` in a window and `self.fonts` in a worker are the same object
 * in both cases, so one probe covers both places the atlas can run.
 */
function fontSet(): FontFaceSet | null {
  const scope = globalThis as { fonts?: FontFaceSet };
  if (scope.fonts) return scope.fonts;
  if (typeof document !== 'undefined' && document.fonts) return document.fonts;
  return null;
}

/** True when the API needed to load a font exists in this scope. */
function canLoadFonts(): boolean {
  return fontSet() !== null && typeof FontFace === 'function';
}

/**
 * Make `font` ready to draw, and resolve either way.
 *
 * For an uploaded font the blob is fetched from the asset store, wrapped in a
 * `FontFace` and added to the document's font set; the work is cached per asset
 * id, so a panel rebuild does not re-add the same face. For a family name the
 * browser is asked to load it, which matters for `@font-face` fonts that are
 * declared but not yet used at that size — a canvas would otherwise draw with
 * the fallback and never re-render.
 *
 * A font that is missing, blocked or not a font at all still resolves: callers
 * draw with the fallback, exactly as CSS would.
 */
export async function ensureFont(font: FontRef): Promise<void> {
  const family = font.family?.trim() ?? '';
  if (font.assetId) {
    await ensureUploadedFace(font.assetId, family || FALLBACK_FAMILY);
    return;
  }
  if (family === '' || !canLoadFonts()) return;
  const set = fontSet();
  if (!set) return;
  try {
    await set.load(fontString(64, family));
  } catch {
    // Unknown family, blocked file, offline: the fallback face draws instead.
  }
}

/**
 * Register the stored font behind `assetId`, once. Resolves to false when the
 * blob is gone or the browser refuses the file, so `ensureFont` can stay quiet.
 */
function ensureUploadedFace(assetId: string, family: string): Promise<boolean> {
  const cached = uploadedFaces.get(assetId);
  if (cached) return cached;

  const pending = (async (): Promise<boolean> => {
    try {
      if (!canLoadFonts()) return false;
      const set = fontSet();
      if (!set) return false;
      const blob = await getBlob(assetId);
      if (!blob) return false;
      const bytes = await blob.arrayBuffer();
      const face = new FontFace(family, bytes);
      await face.load();
      set.add(face);
      return true;
    } catch {
      return false;
    }
  })();

  uploadedFaces.set(assetId, pending);
  return pending;
}

/**
 * Store an uploaded font file and describe it as a document `FontRef`.
 *
 * The family name comes from the stored id, so two projects that upload the same
 * file share one face, and the name never collides with an installed font. The
 * eight-character prefix is enough to tell faces apart in a document; the helper
 * is not an identifier anyone types.
 */
export async function registerUploadedFont(blob: Blob, name: string): Promise<FontRef> {
  const assetId = await putBlob(blob, name);
  return { family: `user-${assetId.slice(0, 8)}`, assetId };
}

/** Test and HMR helper: forget which uploads were registered. */
export function forgetUploadedFonts(): void {
  uploadedFaces.clear();
}
