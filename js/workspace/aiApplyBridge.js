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
function inferFallbackFilename(rawLang) {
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
    case "java":
      return "Main.java";
    case "cs":
    case "csharp":
      return "Program.cs";
    case "c":
      return "main.c";
    case "html":
      return "index.html";
    case "css":
      return "styles.css";
    case "ts":
    case "typescript":
      return "app.ts";
    case "tsx":
      return "App.tsx";
    case "jsx":
      return "App.jsx";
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
  renderWorkspaceView,
  onAiApplyStateChange
}) {
  const MAX_AI_UNDO_STACK = 10;
  /** @type {Array<{ projectId: string, label: string, files: Array<{ path: string, existed: boolean, content: string, isBinary: boolean, base64: string | null }> }>} */
  let aiApplyUndoStack = [];

  function setLastAiApplySnapshot(nextSnapshot) {
    if (!nextSnapshot) {
      aiApplyUndoStack = [];
    } else {
      aiApplyUndoStack.push(nextSnapshot);
      if (aiApplyUndoStack.length > MAX_AI_UNDO_STACK) {
        aiApplyUndoStack.splice(0, aiApplyUndoStack.length - MAX_AI_UNDO_STACK);
      }
    }
    onAiApplyStateChange?.();
  }

  function findLatestSnapshotIndexForProject(projectId) {
    if (!projectId) return -1;
    for (let i = aiApplyUndoStack.length - 1; i >= 0; i -= 1) {
      if (aiApplyUndoStack[i]?.projectId === projectId) return i;
    }
    return -1;
  }

  function getLastAiApplyInfo() {
    const activeProjectId = getActiveProject()?.id || null;
    const idx = findLatestSnapshotIndexForProject(activeProjectId);
    if (idx === -1) return null;
    const top = aiApplyUndoStack[idx];
    return {
      label: top.label,
      fileCount: top.files.length
    };
  }

  function getAiApplyUndoDepth() {
    const activeProjectId = getActiveProject()?.id || null;
    if (!activeProjectId) return 0;
    return aiApplyUndoStack.filter((s) => s?.projectId === activeProjectId).length;
  }

  async function undoLastAiApply() {
    const activeProjectId = getActiveProject()?.id || null;
    const idx = findLatestSnapshotIndexForProject(activeProjectId);
    if (idx === -1) {
      return false;
    }
    const [snapshot] = aiApplyUndoStack.splice(idx, 1);
    onAiApplyStateChange?.();

    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== snapshot.projectId) {
      return false;
    }

    const splitController = getSplitController?.();
    const explorer = getExplorer?.();
    const github = getGithub?.();
    const restoredPaths = new Set();

    for (const entry of snapshot.files) {
      const norm = normalizePath(entry.path);
      if (!norm) continue;
      restoredPaths.add(norm);
      autosaveManager.clearTimersForProject?.(snapshot.projectId, (p) => normalizePath(p) === norm);

      if (entry.existed) {
        await upsertEntry(snapshot.projectId, norm, {
          isFolder: false,
          content: entry.content ?? "",
          isBinary: Boolean(entry.isBinary),
          base64: entry.base64 ?? null,
          allowOverwrite: true
        });
        const existingInMem = getFilesOnly().find((f) => normalizePath(f.path) === norm);
        if (existingInMem) {
          existingInMem.content = entry.content ?? "";
          existingInMem.isBinary = Boolean(entry.isBinary);
          existingInMem.base64 = entry.base64 ?? null;
          existingInMem.contentLoaded = true;
        }
        editor?.dropFileState?.(existingInMem?.id || norm);
        splitController?.syncOrDropPath?.(existingInMem?.id || norm, entry.content ?? "", { markDirty: false });
      } else {
        await deleteProjectEntry(snapshot.projectId, norm, false);
        const existingInMem = getFilesOnly().find((f) => normalizePath(f.path) === norm);
        editor?.dropFileState?.(existingInMem?.id || norm);
        splitController?.dropFileState?.(existingInMem?.id || norm);
      }
    }

    await reloadProjectEntries?.();
    if (getActiveProject()?.id !== snapshot.projectId) {
      return false;
    }

    const currentActiveId = getActiveFileId?.();
    const freshActive = currentActiveId
      ? getFilesOnly().find((f) => f.id === currentActiveId)
      : null;

    if (freshActive && restoredPaths.has(normalizePath(freshActive.path))) {
      await openOrFocusFile?.(freshActive.id);
    }
    renderWorkspaceView?.();
    tabManager?.renderTabs?.();
    explorer?.setAutosaveStatus?.("Cambio IA deshecho");
    await github?.refreshTopbarBadge?.();
    return true;
  }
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
        const currentFile = getFilesOnly().find((f) => f.id === targetFileId) || activeFile;
        const normPath = normalizePath(currentFile.path || activeFile.path);
        setLastAiApplySnapshot({
          projectId: sourceProjectId,
          label: currentFile.shortName || activeFile.shortName || normPath,
          files: [
            {
              path: normPath,
              existed: true,
              content: currentFile.content ?? "",
              isBinary: false,
              base64: null
            }
          ]
        });
        editor.replaceEntireDocument(smart.text);
        layout.closeRightOnCompactAction();
      }
    });
  }

  async function onApplyToFile(targetPath, code, lang = "", contextHint = null) {
    const rawPath = String(targetPath || "").trim().replace(/^(?:\.\/)+/, "");
    let norm;
    try {
      norm = validateUserPath(rawPath);
    } catch {
      return false;
    }
    if (!norm) return false;
    const sourceProjectId = getActiveProject()?.id;
    if (!sourceProjectId) return false;
    const splitController = getSplitController();
    const explorer = getExplorer?.();
    await autosaveManager.flushPendingSaves();
    if (getActiveProject()?.id !== sourceProjectId) return false;
    let targetFile = getFilesOnly().find((f) => normalizePath(f.path) === norm);
    if (targetFile && isBinaryFile(targetFile)) return false;

    // Nunca capturar snapshot con content: "" sobre un archivo remoto aún no cargado (lazy).
    if (targetFile && targetFile.contentLoaded === false) {
      try {
        await githubLazySync.ensureFilesLoaded([targetFile]);
      } catch {
        if (getActiveProject()?.id === sourceProjectId) {
          explorer?.setAutosaveStatus?.("No se pudo cargar el archivo de GitHub para aplicar el cambio.");
        }
        return false;
      }
      if (getActiveProject()?.id !== sourceProjectId) return false;
      targetFile = getFilesOnly().find((f) => normalizePath(f.path) === norm);
      if (!targetFile || isBinaryFile(targetFile) || targetFile.contentLoaded === false) {
        return false;
      }
    }

    const isNewFile = !targetFile;
    const oldContent = isNewFile ? "" : (targetFile.content ?? "");
    const selection = getActiveSelection?.();
    const activeMatchesTarget = Boolean(targetFile && getActiveFileId?.() === targetFile.id);
    const proposedCode = isNewFile
      ? String(code ?? "")
      : computeSmartReplacement(oldContent, String(code ?? ""), {
          cursorLine: activeMatchesTarget ? (selection?.cursorLine || 1) : 1,
          selectionFrom: 0,
          selectionTo: 0,
          contextHint
        }).text;
    const fileLabel = targetFile?.shortName || norm.split("/").pop() || norm;
    const resolvedLang = targetFile?.lang || lang || inferFileMeta(norm).lang;

    const executeConfirmedApply = async () => {
      if (getActiveProject()?.id !== sourceProjectId) return false;
      let capturedSnapshot = null;
      if (isNewFile) {
        capturedSnapshot = {
          projectId: sourceProjectId,
          label: fileLabel,
          files: [
            {
              path: norm,
              existed: false,
              content: "",
              isBinary: false,
              base64: null
            }
          ]
        };
        await upsertEntry(sourceProjectId, norm, {
          content: proposedCode,
          isFolder: false,
          allowOverwrite: true
        });
        if (getActiveProject()?.id !== sourceProjectId) return false;
        setLastAiApplySnapshot(capturedSnapshot);
        await reloadProjectEntries();
        if (getActiveProject()?.id !== sourceProjectId) return false;
        const created = getFilesOnly().find((f) => normalizePath(f.path) === norm);
        if (created) {
          await openOrFocusFile(created.id);
        }
      } else {
        const freshBefore = getFilesOnly().find((f) => normalizePath(f.path) === norm) || targetFile;
        if (!freshBefore || isBinaryFile(freshBefore) || freshBefore.contentLoaded === false) {
          return false;
        }
        autosaveManager.clearTimersForProject(sourceProjectId, (p) => normalizePath(p) === norm);
        capturedSnapshot = {
          projectId: sourceProjectId,
          label: freshBefore.shortName || fileLabel,
          files: [
            {
              path: normalizePath(freshBefore.path),
              existed: true,
              content: freshBefore.content ?? "",
              isBinary: Boolean(freshBefore.isBinary),
              base64: freshBefore.base64 ?? null
            }
          ]
        };
        await openOrFocusFile(freshBefore.id);
        if (getActiveProject()?.id !== sourceProjectId) return false;
        const freshTarget = getFilesOnly().find((f) => f.id === freshBefore.id);
        if (!freshTarget || isBinaryFile(freshTarget) || freshTarget.contentLoaded === false) return false;
        if (getActiveFileId() === freshTarget.id) {
          setLastAiApplySnapshot(capturedSnapshot);
          editor.replaceEntireDocument(proposedCode);
          splitController?.replaceIfActive(freshTarget.id, proposedCode);
          freshTarget.content = proposedCode;
          autosaveManager.scheduleAutosave(sourceProjectId, freshTarget.id, proposedCode);
          tabManager.renderTabs();
        } else {
          freshTarget.content = proposedCode;
          freshTarget.contentLoaded = true;
          await updateFileContent(sourceProjectId, freshTarget.path, proposedCode);
          if (getActiveProject()?.id !== sourceProjectId) return false;
          setLastAiApplySnapshot(capturedSnapshot);
          editor.dropFileState(freshTarget.id);
          splitController?.syncOrDropPath(freshTarget.id, proposedCode, { markDirty: false });
          tabManager.renderTabs();
        }
      }
      layout.closeRightOnCompactAction();
      return true;
    };

    if (typeof diffModal?.openMultiFileApplyDiff === "function") {
      return new Promise((resolve) => {
        diffModal.openMultiFileApplyDiff({
          files: [
            {
              path: norm,
              oldCode: oldContent,
              newCode: proposedCode,
              isNew: isNewFile,
              lang: resolvedLang
            }
          ],
          onCancel: () => resolve(false),
          onConfirm: async (selectedItems) => {
            if (!Array.isArray(selectedItems) || selectedItems.length === 0) {
              resolve(false);
              return;
            }
            try {
              const ok = await executeConfirmedApply();
              resolve(ok);
            } catch {
              if (getActiveProject()?.id === sourceProjectId) {
                explorer?.setAutosaveStatus?.("No se pudo aplicar el cambio al archivo.");
              }
              resolve(false);
            }
          }
        });
      });
    }

    if (typeof diffModal?.openConfirmApplyDiff === "function") {
      return new Promise((resolve) => {
        diffModal.openConfirmApplyDiff({
          fileName: fileLabel,
          oldCode: oldContent,
          newCode: proposedCode,
          onCancel: () => resolve(false),
          onConfirm: async () => {
            try {
              const ok = await executeConfirmedApply();
              resolve(ok);
            } catch {
              if (getActiveProject()?.id === sourceProjectId) {
                explorer?.setAutosaveStatus?.("No se pudo aplicar el cambio al archivo.");
              }
              resolve(false);
            }
          }
        });
      });
    }

    return executeConfirmedApply();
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
            const appliedSnapshotFiles = [];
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
                appliedSnapshotFiles.push({
                  path: norm,
                  existed: true,
                  content: prevContent,
                  isBinary: Boolean(existing.isBinary),
                  base64: existing.base64 ?? null
                });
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
                appliedSnapshotFiles.push({
                  path: norm,
                  existed: false,
                  content: "",
                  isBinary: false,
                  base64: null
                });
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
            if (appliedCount > 0) {
              const label =
                appliedCount === 1
                  ? (appliedSnapshotFiles[0].path.split("/").pop() || appliedSnapshotFiles[0].path)
                  : `${appliedCount} archivos`;
              setLastAiApplySnapshot({
                projectId: sourceProjectId,
                label,
                files: appliedSnapshotFiles
              });
            }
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
    onApplyMultiFile,
    getLastAiApplyInfo,
    getAiApplyUndoDepth,
    undoLastAiApply
  };
}
