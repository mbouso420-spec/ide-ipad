import { computeSmartReplacement } from "../editor/editorManager.js";
import {
  deleteProjectEntry,
  inferFileMeta,
  normalizePath,
  updateFileContent,
  upsertEntry,
  validateUserPath
} from "../storage/workspaceDb.js";
import { isBinaryFile } from "../storage/fileImport.js";

/**
 * Infiere un nombre de archivo de respaldo a partir de la etiqueta de lenguaje de un bloque IA.
 *
 * @param {string} rawLang
 * @returns {string}
 */
export function inferFallbackFilename(rawLang) {
  const clean = String(rawLang || "").trim().toLowerCase();
  switch (clean) {
    case "py":
    case "python":
      return "main.py";
    case "cpp":
    case "c++":
      return "main.cpp";
    case "rust":
    case "rs":
      return "main.rs";
    case "go":
    case "golang":
      return "main.go";
    case "c":
      return "main.c";
    case "html":
      return "index.html";
    case "css":
      return "styles.css";
    case "js":
    case "javascript":
      return "app.js";
    case "sql":
      return "consulta.sql";
    case "md":
    case "markdown":
      return "README.md";
    case "json":
      return "datos.json";
    default:
      return "archivo.txt";
  }
}

/**
 * Puente de aplicación de código entre el Asistente IA y el espacio de trabajo (cursor,
 * selección, archivo completo, ruta específica y lotes multi-archivo con rollback transaccional).
 */
export function createAiApplyBridge({
  getActiveProject,
  getFilesOnly,
  getActiveFileId,
  getActiveSelection,
  autosaveManager,
  githubLazySync,
  tabManager,
  editor,
  getSplitController,
  diffModal,
  layout,
  getExplorer,
  getGithub,
  reloadProjectEntries,
  openOrFocusFile,
  renderWorkspaceView
}) {
  async function ensureAnOpenFile(preferredLang = "") {
    if (getActiveFileId()) return;
    const filesOnly = getFilesOnly();
    if (filesOnly.length > 0) {
      const candidate = filesOnly.find((f) => f.contentLoaded !== false) || filesOnly[0];
      await openOrFocusFile(candidate.id);
      return;
    }
    const fallbackPath = inferFallbackFilename(preferredLang);
    await upsertEntry(getActiveProject().id, fallbackPath, {
      isFolder: false,
      content: "",
      allowOverwrite: false
    });
    await reloadProjectEntries();
    await openOrFocusFile(fallbackPath);
    await getGithub().refreshTopbarBadge();
  }

  async function onResolveFileContent(targetPath) {
    const sourceProjectId = getActiveProject()?.id;
    const norm = normalizePath(String(targetPath || "").trim());
    if (!norm) return null;
    const match = getFilesOnly().find((f) => normalizePath(f.path) === norm);
    if (!match || isBinaryFile(match)) return null;
    if (match.contentLoaded === false) {
      await githubLazySync.ensureFilesLoaded([match]);
      if (getActiveProject()?.id !== sourceProjectId) return null;
    }
    const fresh = getFilesOnly().find((f) => normalizePath(f.path) === norm);
    if (!fresh || isBinaryFile(fresh) || fresh.contentLoaded === false) return null;
    return {
      path: fresh.path,
      lang: fresh.lang,
      content: fresh.content ?? ""
    };
  }

  async function onInsertAtCursor(code, lang) {
    await ensureAnOpenFile(lang);
    const activeId = getActiveFileId();
    if (!activeId) {
      return false;
    }
    const targetFile = getFilesOnly().find((f) => f.id === activeId);
    if (!targetFile || isBinaryFile(targetFile) || targetFile.contentLoaded === false) {
      return false;
    }
    editor.insertAtCursor(code, 0);
    layout.closeRightOnCompactAction();
    return true;
  }

  async function onReplaceSelection(code, contextHint = null) {
    const activeId = getActiveFileId();
    if (!activeId) {
      return false;
    }
    const targetFile = getFilesOnly().find((f) => f.id === activeId);
    if (!targetFile || isBinaryFile(targetFile) || targetFile.contentLoaded === false) {
      return false;
    }
    editor.replaceSelection(code, contextHint);
    layout.closeRightOnCompactAction();
    return true;
  }

  async function onApplyWholeFile(code, lang, contextHint = null) {
    const sourceProjectId = getActiveProject()?.id;
    await ensureAnOpenFile(lang);
    if (getActiveProject()?.id !== sourceProjectId) return;
    const activeId = getActiveFileId();
    const activeFile = activeId ? getFilesOnly().find((f) => f.id === activeId) : null;
    if (!activeFile || isBinaryFile(activeFile) || activeFile.contentLoaded === false) return;
    const targetFileId = activeFile.id;
    const selection = getActiveSelection();
    const smart = computeSmartReplacement(activeFile.content ?? "", code, {
      cursorLine: selection?.cursorLine || 1,
      selectionFrom: 0,
      selectionTo: 0,
      contextHint
    });
    diffModal.openConfirmApplyDiff({
      fileName: activeFile.shortName,
      oldCode: activeFile.content,
      newCode: smart.text,
      onConfirm() {
        if (getActiveProject()?.id !== sourceProjectId || getActiveFileId() !== targetFileId) return;
        editor.replaceEntireDocument(smart.text);
        layout.closeRightOnCompactAction();
      }
    });
  }

  async function onApplyToFile(targetPath, code) {
    const rawPath = String(targetPath || "").trim().replace(/^(?:\.\/)+/, "");
    let norm;
    try {
      norm = validateUserPath(rawPath);
    } catch {
      return false;
    }
    if (!norm) return false;
    const sourceProjectId = getActiveProject()?.id;
    const splitController = getSplitController();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return false;
    let targetFile = getFilesOnly().find((f) => normalizePath(f.path) === norm);
    if (!targetFile) {
      await upsertEntry(sourceProjectId, norm, {
        content: code,
        isFolder: false,
        allowOverwrite: true
      });
      if (getActiveProject()?.id !== sourceProjectId) return false;
      await reloadProjectEntries();
      if (getActiveProject()?.id !== sourceProjectId) return false;
      targetFile = getFilesOnly().find((f) => normalizePath(f.path) === norm);
      if (targetFile) {
        await openOrFocusFile(targetFile.id);
      }
    } else {
      if (isBinaryFile(targetFile)) return false;
      autosaveManager.clearTimersForProject(sourceProjectId, (p) => normalizePath(p) === norm);
      await openOrFocusFile(targetFile.id);
      if (getActiveProject()?.id !== sourceProjectId) return false;
      const freshTarget = getFilesOnly().find((f) => f.id === targetFile.id);
      if (!freshTarget || isBinaryFile(freshTarget)) return false;
      if (getActiveFileId() === freshTarget.id && freshTarget.contentLoaded !== false) {
        editor.replaceEntireDocument(code);
        splitController?.replaceIfActive(freshTarget.id, code);
        freshTarget.content = code;
        autosaveManager.scheduleAutosave(sourceProjectId, freshTarget.id, code);
        tabManager.renderTabs();
      } else {
        freshTarget.content = code;
        freshTarget.contentLoaded = true;
        await updateFileContent(sourceProjectId, freshTarget.path, code);
        if (getActiveProject()?.id !== sourceProjectId) return false;
        editor.dropFileState(freshTarget.id);
        splitController?.syncOrDropPath(freshTarget.id, code, { markDirty: false });
        tabManager.renderTabs();
      }
    }
    return true;
  }

  async function onApplyMultiFile(filesToApply) {
    if (!Array.isArray(filesToApply) || filesToApply.length === 0) return false;
    const sourceProjectId = getActiveProject()?.id;
    if (!sourceProjectId) return false;
    const explorer = getExplorer();
    const github = getGithub();
    const splitController = getSplitController();

    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return false;

    const filesOnly = getFilesOnly();
    const deduped = new Map();
    for (const item of filesToApply) {
      const rawPath = String(item?.path || "").trim().replace(/^(?:\.\/)+/, "");
      let norm;
      try {
        norm = validateUserPath(rawPath);
      } catch {
        continue;
      }
      if (!norm) continue;
      const existing = filesOnly.find((f) => normalizePath(f.path) === norm);
      if (existing && isBinaryFile(existing)) continue;
      deduped.set(norm, { path: norm, code: String(item?.code ?? ""), existing });
    }
    if (deduped.size === 0) return false;

    const lazyToLoad = [];
    for (const entry of deduped.values()) {
      if (entry.existing && entry.existing.contentLoaded === false) {
        lazyToLoad.push(entry.existing);
      }
    }
    if (lazyToLoad.length > 0) {
      try {
        await githubLazySync.ensureFilesLoaded(lazyToLoad);
      } catch {
        if (getActiveProject()?.id === sourceProjectId) {
          explorer.setAutosaveStatus("No se pudieron cargar archivos de GitHub para comparar cambios");
        }
        return false;
      }
      if (getActiveProject()?.id !== sourceProjectId) return false;
    }

    const diffItems = [];
    const refreshedFiles = getFilesOnly();
    for (const entry of deduped.values()) {
      const fresh = refreshedFiles.find((f) => normalizePath(f.path) === entry.path);
      if (fresh && fresh.contentLoaded === false) continue;
      diffItems.push({
        path: entry.path,
        oldCode: fresh ? (fresh.content ?? "") : "",
        newCode: entry.code,
        isNew: !fresh,
        lang: fresh?.lang || inferFileMeta(entry.path).lang
      });
    }
    if (diffItems.length === 0) return false;

    return new Promise((resolve) => {
      diffModal.openMultiFileApplyDiff({
        files: diffItems,
        onCancel: () => resolve(false),
        onConfirm: async (selectedItems) => {
          const rollbackLog = [];
          try {
            if (!Array.isArray(selectedItems) || selectedItems.length === 0) {
              resolve(false);
              return;
            }
            if (getActiveProject()?.id !== sourceProjectId) {
              resolve(false);
              return;
            }
            let firstValidNorm = null;
            let appliedCount = 0;
            for (const item of selectedItems) {
              if (getActiveProject()?.id !== sourceProjectId) {
                throw new Error("El proyecto cambió durante la aplicación multiarchivo.");
              }
              const norm = normalizePath(item.path);
              if (!firstValidNorm) firstValidNorm = norm;
              const existing = getFilesOnly().find((f) => normalizePath(f.path) === norm);
              if (existing && (isBinaryFile(existing) || existing.contentLoaded === false)) continue;
              autosaveManager.clearTimersForProject(sourceProjectId, (p) => normalizePath(p) === norm);
              if (existing) {
                const prevContent = existing.content ?? "";
                await updateFileContent(sourceProjectId, norm, item.newCode);
                rollbackLog.push({ kind: "update", path: norm, existingId: existing.id, prevContent });
                existing.content = item.newCode;
                existing.contentLoaded = true;
                if (getActiveProject()?.id !== sourceProjectId) {
                  throw new Error("El proyecto cambió durante la aplicación multiarchivo.");
                }
                if (getActiveFileId() === existing.id) {
                  editor.replaceEntireDocument(item.newCode);
                } else {
                  editor.dropFileState(existing.id);
                }
                splitController?.syncOrDropPath(existing.id, item.newCode, { markDirty: false });
                appliedCount += 1;
              } else {
                await upsertEntry(sourceProjectId, norm, {
                  content: item.newCode,
                  isFolder: false,
                  allowOverwrite: true
                });
                rollbackLog.push({ kind: "create", path: norm });
                if (getActiveProject()?.id !== sourceProjectId) {
                  throw new Error("El proyecto cambió durante la aplicación multiarchivo.");
                }
                appliedCount += 1;
              }
            }
            await reloadProjectEntries();
            if (getActiveProject()?.id !== sourceProjectId || !firstValidNorm) {
              resolve(false);
              return;
            }
            const firstTarget = getFilesOnly().find((f) => normalizePath(f.path) === firstValidNorm);
            if (firstTarget) {
              await openOrFocusFile(firstTarget.id);
            }
            if (getActiveProject()?.id !== sourceProjectId) {
              resolve(false);
              return;
            }
            tabManager.renderTabs();
            await github.refreshTopbarBadge();
            layout.closeRightOnCompactAction();
            resolve(appliedCount > 0 ? appliedCount : false);
          } catch {
            for (let r = rollbackLog.length - 1; r >= 0; r -= 1) {
              const entry = rollbackLog[r];
              try {
                if (entry.kind === "create") {
                  await deleteProjectEntry(sourceProjectId, entry.path, false);
                } else {
                  await updateFileContent(sourceProjectId, entry.path, entry.prevContent);
                }
                editor.dropFileState(entry.existingId || entry.path);
                splitController?.dropFileState(entry.existingId || entry.path);
              } catch {
                // Continuar intentando revertir los demás archivos del lote
              }
            }
            if (getActiveProject()?.id === sourceProjectId) {
              try {
                await reloadProjectEntries();
                renderWorkspaceView();
                await github.refreshTopbarBadge();
              } catch {
                // Ignorar si falla la recarga tras rollback
              }
              explorer.setAutosaveStatus("No se pudo aplicar todo el lote; cambios locales revertidos.");
            }
            resolve(false);
          }
        }
      });
    });
  }

  return {
    ensureAnOpenFile,
    onResolveFileContent,
    onInsertAtCursor,
    onReplaceSelection,
    onApplyWholeFile,
    onApplyToFile,
    onApplyMultiFile
  };
}
