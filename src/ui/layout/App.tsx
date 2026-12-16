/**
 * The shell: one document store, one viewport, one set of tools (§7.3, §13).
 *
 * Everything that is neither the document nor a control lives here:
 * - the store is created once and handed down through `AppStoreProvider` and
 *   `DocumentStoreProvider`, so every panel reads the same document;
 * - one engine client for the whole app (`EngineProvider`), so the tools can
 *   inspect the same cells the viewport draws;
 * - the project is saved to localStorage, debounced, and restored on start;
 * - undo/redo come from the keyboard;
 * - a pasted image becomes the source, the same way a dropped one does.
 *
 * The layout itself is the canvas-first shell (`canvasFirst/Shell`): the output
 * fills the window and the tools float over it.
 */

import React, { useEffect, useRef } from 'react';

import { loadSharedLook } from '../../io/exportActions';
import { DocumentStoreProvider } from '../store/documentStore';
import {
  AppStoreProvider,
  createAppStore,
  installHistoryShortcuts,
  startPersistence,
  useAppStore,
  type AppStore,
} from '../store/appStore';
import { loadSourceFile, restoreSourceInfo } from '../store/source';
import { useDocumentSlice } from '../inspector/layerEdit';
import { EngineProvider } from './engineContext';
import { Shell } from './canvasFirst/Shell';

/** The image first in the clipboard, if there is one. */
function imageFromClipboard(data: DataTransfer | null): File | null {
  if (!data) return null;
  const files = data.files;
  if (files && files.length > 0) {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (file.type.startsWith('image/')) return file;
    }
  }
  const items = data.items;
  if (!items) return null;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file) return file;
  }
  return null;
}

const Workbench: React.FC = () => {
  const app = useAppStore();
  const assetId = useDocumentSlice((project) => project.source.assetId);

  // Save the project as it changes, and flush anything waiting on unload.
  useEffect(() => startPersistence(app.document), [app]);

  // Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Ctrl+Y.
  useEffect(() => installHistoryShortcuts(app.document, window), [app]);

  // Re-read the size of a restored source. The document keeps the asset id; the
  // natural size is UI state (§7.3).
  useEffect(() => {
    void restoreSourceInfo(app, assetId);
  }, [app, assetId]);

  // A share link in the address: load its document once, then drop the parameter.
  useEffect(() => {
    void loadSharedLook(app).catch(() => {
      app.ui.update((state) => ({ ...state, message: 'This share link could not be read.' }));
    });
  }, [app]);

  // Paste an image anywhere outside a text field.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      const file = imageFromClipboard(event.clipboardData);
      if (!file) return;
      event.preventDefault();
      void loadSourceFile(app, file).catch(() => {
        // The message is in UI state already.
      });
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [app]);

  return <Shell />;
};

export const App: React.FC = () => {
  // One store for the life of the page, including across StrictMode's double mount.
  const storeRef = useRef<AppStore | null>(null);
  if (storeRef.current === null) storeRef.current = createAppStore();
  const store = storeRef.current;

  return (
    <AppStoreProvider store={store}>
      <DocumentStoreProvider store={store.document}>
        <EngineProvider>
          <Workbench />
        </EngineProvider>
      </DocumentStoreProvider>
    </AppStoreProvider>
  );
};
