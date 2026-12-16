/**
 * The export actions the Export popover runs: PNG, SVG, project file, open
 * project, share link. DOM and asset-store glue only; the logic they call
 * (tiles, SVG writer, zip, id collection) is in the pure modules.
 */

import { getBlob, loadImage } from '../assets/assetStore';
import { loadImageSetManifest } from '../assets/imageSets';
import { normalizeProject } from '../core/document/normalize';
import type { Project } from '../core/document/types';
import { getExportSource, type ExportLayerSource, type ExportSource } from '../render/exportSource';
import { renderPng } from '../render/exportPng';
import { usedImageIndexes, writeSvg, type SvgImage, type SvgLayerOptions } from '../render/exportSvg';
import type { AppStore } from '../ui/store/appStore';
import { withSafeColumns } from '../ui/store/appStore';
import { exportFileName } from './fileName';
import { buildProjectZip, importOpenedProject, projectToJson, readProjectBytes } from './projectFile';
import { SHARE_PARAM, buildShareUrl, decodeShare } from './share';

/* -------------------------------------------------------------------------- */
/* Download                                                                   */
/* -------------------------------------------------------------------------- */

/** Saves a blob through a temporary link. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The click starts the download at once; the URL can go a little later.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}

function requireSource(): ExportSource {
  const source = getExportSource();
  const hasContent =
    source !== null &&
    (source.backgroundCount > 0 || source.exportLayers.some((layer) => layer.instances.count > 0));
  if (!source || !hasContent) throw new Error('Nothing to export yet. Open an image first.');
  return source;
}

/* -------------------------------------------------------------------------- */
/* PNG                                                                        */
/* -------------------------------------------------------------------------- */

export async function downloadPng(
  width: number,
  height: number,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const blob = await renderPng(requireSource(), width, height, { onProgress, signal });
  downloadBlob(blob, exportFileName('png'));
}

/* -------------------------------------------------------------------------- */
/* SVG                                                                        */
/* -------------------------------------------------------------------------- */

/** Asset ids of the images the renderer holds, by index (images that did not decode are left out). */
async function imageItems(layer: ExportLayerSource): Promise<string[]> {
  const items = (await loadImageSetManifest(layer.setId)).items;
  if (layer.imageFailed <= 0) return items;
  const good: string[] = [];
  for (const id of items) {
    if (await loadImage(id).then(() => true, () => false)) good.push(id);
  }
  return good;
}

/** The SVG text for the newest frame, with the images and custom fonts embedded per layer. */
export async function buildSvgText(source: ExportSource): Promise<string> {
  const layers: SvgLayerOptions[] = [];
  for (const layer of source.exportLayers) {
    const images = new Map<number, SvgImage>();
    const indexes = usedImageIndexes(layer.instances);
    if (indexes.length > 0 && layer.setId) {
      const items = await imageItems(layer);
      for (const index of indexes) {
        const id = items[index];
        const blob = id ? await getBlob(id) : undefined;
        if (!blob) continue;
        images.set(index, { href: await blobToDataUrl(blob), aspect: layer.imageAspect?.[index] ?? 1 });
      }
    }

    let fontFaceCss: string | undefined;
    const font = layer.font;
    if (layer.glyphAtlas && font?.assetId) {
      const blob = await getBlob(font.assetId);
      if (blob) {
        const family = font.family.replace(/["'\\]/g, '');
        fontFaceCss = `@font-face{font-family:'${family}';src:url(${await blobToDataUrl(blob)});}`;
      }
    }

    layers.push({
      id: layer.id,
      name: layer.name,
      instances: layer.instances,
      opacity: layer.opacity,
      blend: layer.blend,
      innerBlend: layer.innerBlend,
      glyphAtlas: layer.glyphAtlas,
      fontFamily: font?.family,
      fontFaceCss,
      images,
    });
  }

  return writeSvg({
    width: source.canvasWidth,
    height: source.canvasHeight,
    background: source.background,
    backgroundCount: source.backgroundCount,
    layers,
  });
}

export async function downloadSvg(): Promise<void> {
  const text = await buildSvgText(requireSource());
  downloadBlob(new Blob([text], { type: 'image/svg+xml' }), exportFileName('svg'));
}

/* -------------------------------------------------------------------------- */
/* Project file                                                               */
/* -------------------------------------------------------------------------- */

/** Saves the project with its assets. Returns the ids the asset store did not have. */
export async function downloadProjectZip(project: Project): Promise<string[]> {
  const { blob, missing } = await buildProjectZip(project);
  downloadBlob(blob, exportFileName('zip'));
  return missing;
}

export function downloadProjectJson(project: Project): void {
  downloadBlob(new Blob([projectToJson(project)], { type: 'application/json' }), exportFileName('json'));
}

/**
 * Opens a `.json` or `.zip` project: the assets go into the asset store, the
 * document is normalised, and it replaces the current project as one undo step.
 */
export async function openProjectFile(app: AppStore, file: Blob): Promise<void> {
  const opened = readProjectBytes(new Uint8Array(await file.arrayBuffer()));
  const project = withSafeColumns(await importOpenedProject(opened));
  app.document.endCoalesce();
  app.document.update(() => project);
  app.document.endCoalesce();
  app.ui.update((state) => ({ ...state, cropEditing: false, message: null }));
}

/* -------------------------------------------------------------------------- */
/* Share link                                                                 */
/* -------------------------------------------------------------------------- */

/** Copies text with the Clipboard API, or with a hidden field where that is blocked. */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall through to the field.
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  const ok = document.execCommand('copy');
  field.remove();
  if (!ok) throw new Error('The browser did not let the page copy. Copy the link from the address field instead.');
}

export async function copyShareLink(project: Project): Promise<string> {
  const url = await buildShareUrl(project);
  await copyText(url);
  return url;
}

export const SHARED_LOOK_MESSAGE = 'Shared look loaded. Open an image to see it.';

/** The address without the share parameter, other parameters and the hash kept. */
export function urlWithoutShare(href: string, param: string = SHARE_PARAM): string {
  const url = new URL(href);
  url.searchParams.delete(param);
  return url.pathname + url.search + url.hash;
}

/**
 * On start: if the address carries a share payload, load that document. The
 * parameter leaves the address at once, so a reload does not load it twice. When
 * the source image is not in this browser the project opens with no image and a
 * short message. Returns true when a share parameter was found.
 */
export async function loadSharedLook(app: AppStore): Promise<boolean> {
  const packed = new URLSearchParams(window.location.search).get(SHARE_PARAM);
  if (!packed) return false;
  window.history.replaceState(window.history.state, '', urlWithoutShare(window.location.href));

  const value = await decodeShare(packed);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    app.ui.update((state) => ({ ...state, message: 'This share link could not be read.' }));
    return true;
  }

  let project = withSafeColumns(normalizeProject(value));
  const assetId = project.source.assetId;
  const haveImage = assetId !== '' && (await getBlob(assetId)) !== undefined;
  if (!haveImage) project = { ...project, source: { ...project.source, assetId: '' } };

  app.document.endCoalesce();
  app.document.update(() => project);
  app.document.endCoalesce();
  app.ui.update((state) => ({
    ...state,
    cropEditing: false,
    message: haveImage ? null : SHARED_LOOK_MESSAGE,
  }));
  return true;
}
