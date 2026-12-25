import { isBinaryFile } from "../storage/fileImport.js";
import { validateUserPath } from "../storage/workspaceDb.js";
import { applyTheme } from "../ui/themeManager.js";

function sanitizeBroadcastPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) return "";
  try {
    return validateUserPath(rawPath);
  } catch {
    return "";
  }
}

/**
 * Conecta la sincronización multi-pestaña vía BroadcastChannel para actualizaciones de archivos,
 * borrados, renombrados y cambios en el modo de almacenamiento de credenciales.
 * Devuelve un manejador con `destroy()` para desuscribirse limpiamente.
 */
export function initBroadcastSync({
  onWorkspaceBroadcast,
  getActiveProject,
  autosaveManager,
  reloadProjectEntries,
  getFilesOnly,
  getOpenTabIds,
  setOpenTabIds,
  getActiveFileId,
  setActiveFileId,
  persistTabsState,
  editor,
  editorMountEl,
  binaryPreview,
  symbolBar,
  statusBar,
  tabManager,
  renderWorkspaceView,
  openOrFocusFile,
  getSplitController,
  github,
  onKeyStorageModeBroadcast,
  onRemoteConflict
}) {
  let destroyed = false;
  let eventQueue = Promise.resolve();

  function notifyRemoteConflict(projectId, filePath) {
    if (typeof onRemoteConflict === "function") {
      onRemoteConflict({ projectId, path: filePath });
    }
    if (typeof document !== "undefined" && typeof document.dispatchEvent === "function") {
      const ev = typeof CustomEvent === "function"
        ? new CustomEvent("studio-remote-file-conflict", { detail: { projectId, path: filePath } })
        : { type: "studio-remote-file-conflict", detail: { projectId, path: filePath } };
      document.dispatchEvent(ev);
    }
    if (typeof console !== "undefined" && typeof console.info === "function") {
      console.info(`[BroadcastSync] Cambio remoto recibido en "${filePath}" con ediciones locales pendientes.`);
    }
    statusBar?.updateStatusBar?.();
  }

  function openFileDetached(filePath) {
    if (typeof openOrFocusFile !== "function") return;
    Promise.resolve()
      .then(() => {
        if (destroyed) return;
        return openOrFocusFile(filePath);
      })
      .catch((err) => {
        console.warn("[BroadcastSync] Error abriendo archivo remoto en segundo plano:", err?.message || err);
      });
  }

  async function processWorkspaceEvent(event) {
    if (destroyed || !event || typeof event !== "object" || typeof event.type !== "string") return;

    if (typeof event.projectId !== "string" || !event.projectId) return;
    const activeProject = getActiveProject();
    if (!activeProject || event.projectId !== activeProject.id) return;
    const splitController = getSplitController?.();

    const safeEventPath = sanitizeBroadcastPath(event.path);
    const safeOldPath = sanitizeBroadcastPath(event.oldPath);
    const safeNewPath = sanitizeBroadcastPath(event.newPath);

    if (event.type === "ENTRY_UPSERTED") {
      const hasLocalEditBeforeReload = Boolean(
        safeEventPath && !event.isFolder && autosaveManager.hasPendingTimer(activeProject.id, safeEventPath)
      );

      await reloadProjectEntries();
      const currentProject = getActiveProject();
      if (destroyed || !currentProject || event.projectId !== currentProject.id) {
        return;
      }

      if (!event.isFolder && safeEventPath) {
        const hasLocalEdit =
          hasLocalEditBeforeReload || autosaveManager.hasPendingTimer(currentProject.id, safeEventPath);
        if (hasLocalEdit) {
          // Conservar el buffer local sin pisar las teclas pendientes (tanto en CM6 como en fallbackEditor),
          // refrescar pestañas/badge y notificar el conflicto en lugar de descartar silenciosamente.
          notifyRemoteConflict(currentProject.id, safeEventPath);
          const activeId = getActiveFileId();
          const activeHasLocalEdit = Boolean(activeId && autosaveManager.hasPendingTimer(currentProject.id, activeId));
          if (safeEventPath === activeId || activeHasLocalEdit) {
            tabManager.renderTabs();
            await github.refreshTopbarBadge();
            return;
          }
        } else {
          const upserted = getFilesOnly().find((f) => f.id === safeEventPath);
          editor.dropFileState(safeEventPath);
          if (upserted) {
            splitController?.handleRemoteFileUpdated?.(safeEventPath, upserted);
          }
        }
      }

      renderWorkspaceView();
      await github.refreshTopbarBadge();
      return;
    }

    // Actualización de contenido de archivo emitida por otra pestaña (contrato FILE_UPDATED)
    if (event.type === "FILE_UPDATED" && safeEventPath) {
      const hasLocalEditBeforeReload = autosaveManager.hasPendingTimer(activeProject.id, safeEventPath);

      await reloadProjectEntries();
      const currentProject = getActiveProject();
      if (destroyed || !currentProject || event.projectId !== currentProject.id) {
        return;
      }

      const hasLocalEdit =
        hasLocalEditBeforeReload || autosaveManager.hasPendingTimer(currentProject.id, safeEventPath);
      if (hasLocalEdit) {
        // No sobrescribir ediciones locales pendientes; refrescar badge y notificar conflicto remoto.
        notifyRemoteConflict(currentProject.id, safeEventPath);
        tabManager.renderTabs();
        await github.refreshTopbarBadge();
        return;
      }

      const updated = getFilesOnly().find((f) => f.id === safeEventPath);
      if (!updated) return;

      if (safeEventPath === getActiveFileId()) {
        editor.dropFileState(safeEventPath);
        if (updated.contentLoaded === false && typeof openOrFocusFile === "function") {
          openFileDetached(safeEventPath);
        } else if (isBinaryFile(updated)) {
          if (editorMountEl) editorMountEl.hidden = true;
          binaryPreview.render(updated);
          statusBar.setEditorToolbarDisabled(false, true);
        } else {
          binaryPreview.hide();
          if (editorMountEl) editorMountEl.hidden = false;
          editor.openFile(updated);
          statusBar.setEditorToolbarDisabled(false, false);
        }
        symbolBar.setLanguage(updated.lang);
        tabManager.renderTabs();
        statusBar.updateStatusBar();
      } else {
        editor.dropFileState(safeEventPath);
        tabManager.renderTabs();
      }

      splitController?.handleRemoteFileUpdated?.(safeEventPath, updated);
      await github.refreshTopbarBadge();
      return;
    }

    let tabsChanged = false;

    if (event.type === "ENTRY_DELETED" && safeEventPath) {
      const deletedPrefix = `${safeEventPath}/`;
      const isDeletedTarget = (p) =>
        p === safeEventPath || (Boolean(event.isFolder) && Boolean(p) && p.startsWith(deletedPrefix));

      autosaveManager.clearTimersForProject(activeProject.id, isDeletedTarget);

      const nextTabs = [];
      for (const tabId of getOpenTabIds()) {
        if (isDeletedTarget(tabId)) {
          editor.dropFileState(tabId);
          tabsChanged = true;
        } else {
          nextTabs.push(tabId);
        }
      }
      if (tabsChanged) {
        setOpenTabIds(nextTabs);
      }
      splitController?.dropFileState?.(safeEventPath, Boolean(event.isFolder));
      if (isDeletedTarget(getActiveFileId())) {
        setActiveFileId(getOpenTabIds()[0] || null);
        tabsChanged = true;
      }
    } else if (event.type === "ENTRY_RENAMED" && safeOldPath) {
      const oldPrefix = `${safeOldPath}/`;
      const matchesOld = (p) =>
        p === safeOldPath || (Boolean(event.isFolder) && Boolean(p) && p.startsWith(oldPrefix));

      autosaveManager.clearTimersForProject(activeProject.id, matchesOld);

      if (safeNewPath) {
        const remapPath = (p) => {
          if (!p) return p;
          if (p === safeOldPath) return safeNewPath;
          if (event.isFolder && p.startsWith(oldPrefix)) {
            return `${safeNewPath}${p.slice(safeOldPath.length)}`;
          }
          return p;
        };

        const remappedTabs = [];
        for (const tabId of getOpenTabIds()) {
          const nextId = remapPath(tabId);
          if (nextId !== tabId) tabsChanged = true;
          if (!remappedTabs.includes(nextId)) {
            remappedTabs.push(nextId);
          }
        }
        setOpenTabIds(remappedTabs);

        const activeFileId = getActiveFileId();
        if (activeFileId) {
          const nextActive = remapPath(activeFileId);
          if (nextActive !== activeFileId) {
            setActiveFileId(nextActive);
            tabsChanged = true;
          }
        }

        editor.renameFileStates(safeOldPath, safeNewPath, Boolean(event.isFolder));
        splitController?.handleEntryRenamed?.(safeOldPath, safeNewPath, Boolean(event.isFolder));
      }
    } else {
      return;
    }

    await autosaveManager.flushPendingSaves();
    await reloadProjectEntries();
    if (destroyed || getActiveProject()?.id !== activeProject.id) return;
    const validIds = new Set(getFilesOnly().map((f) => f.id));
    const currentTabs = getOpenTabIds();
    const filteredTabs = currentTabs.filter((id) => validIds.has(id));
    if (filteredTabs.length !== currentTabs.length) {
      setOpenTabIds(filteredTabs);
      tabsChanged = true;
    }
    const currentActive = getActiveFileId();
    if (currentActive && !validIds.has(currentActive)) {
      setActiveFileId(filteredTabs[0] || null);
      tabsChanged = true;
    } else if (!currentActive && filteredTabs.length > 0) {
      setActiveFileId(filteredTabs[0]);
      tabsChanged = true;
    }
    if (tabsChanged) {
      await persistTabsState();
    }
    if (destroyed) return;
    const nextActiveId = getActiveFileId();
    const nextActiveFile = nextActiveId ? getFilesOnly().find((f) => f.id === nextActiveId) : null;
    if (nextActiveFile && nextActiveFile.contentLoaded === false && typeof openOrFocusFile === "function") {
      renderWorkspaceView();
      openFileDetached(nextActiveId);
    } else {
      renderWorkspaceView();
    }
    await github.refreshTopbarBadge();
  }

  const unsubscribe = onWorkspaceBroadcast((event) => {
    if (destroyed || !event || typeof event !== "object" || typeof event.type !== "string") return;
    if (event.type === "KEY_STORAGE_MODE_CHANGED" && (event.mode === "session" || event.mode === "local")) {
      onKeyStorageModeBroadcast?.(event.mode);
      return;
    }
    if (event.type === "THEME_CHANGED" && typeof event.theme === "string") {
      applyTheme(event.theme, { persist: false, broadcast: false });
      return;
    }
    eventQueue = eventQueue
      .then(() => processWorkspaceEvent(event))
      .catch((err) => {
        console.warn("[BroadcastSync] Error sincronizando evento de pestaña:", err?.message || err);
      });
  });

  return {
    destroy() {
      destroyed = true;
      if (typeof unsubscribe === "function") {
        unsubscribe();
      }
    }
  };
}
