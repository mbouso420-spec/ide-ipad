import { isImageFile } from "../storage/fileImport.js";
import { cacheBatchGithubFileContents } from "../storage/workspaceDb.js";
import { applyCachedBlobRecordToFile } from "./githubBlobCache.js";

const PREVIEWABLE_LANGS = new Set([
  "html",
  "js",
  "ts",
  "tsx",
  "css",
  "python",
  "markdown",
  "c",
  "cpp",
  "java",
  "csharp",
  "sql",
  "rust",
  "go"
]);

/**
 * Sincroniza bajo demanda archivos remotos de GitHub (lazy blobs, lotes, precarga de vista previa
 * y sincronización de estado offline del repositorio).
 */
export function createGithubLazySync({
  getActiveProject,
  setProjects,
  getTreeEntries,
  setTreeEntries,
  getFilesOnly,
  setFilesOnly,
  getOpenTabIds,
  setOpenTabIds,
  getActiveFileId,
  setActiveFileId,
  persistTabsState,
  renderWorkspaceView,
  renderTabs,
  explorer,
  editor,
  getSplitController,
  cacheAndSyncGithubFileFn,
  cacheBatchFn = cacheBatchGithubFileContents,
  getGithubToken,
  fetchSingleRepoBlob,
  downloadBatchBlobs,
  markProjectOfflineCached,
  listProjects
}) {
  const inFlightFileFetches = new Map();
  /** @type {WeakMap<object, { blobSha: string | null, payload: unknown }>} */
  const memoryOnlyFiles = new WeakMap();
  let previewPreloadController = null;
  const MAX_PREVIEW_PRELOAD_FILES = 100;

  function isFileMissingRemotePayload(f) {
    if (!f || !f.blobSha) return false;
    if (f.contentLoaded === false) return true;
    if (f.isBinary && !f.base64) return true;
    return false;
  }

  function isFileOfflinePending(f) {
    return isFileMissingRemotePayload(f) || (Boolean(f) && memoryOnlyFiles.has(f));
  }

  function hasMemoryOnlyFiles() {
    return getFilesOnly().some((f) => Boolean(f) && memoryOnlyFiles.has(f));
  }

  async function persistMemoryOnlyFiles() {
    const activeProject = getActiveProject();
    if (!activeProject || activeProject.kind !== "github") {
      return { persistedAll: true, persistedCount: 0, failedPersistCount: 0 };
    }
    const sourceProjectId = activeProject.id;
    const candidates = getFilesOnly()
      .filter((f) => Boolean(f) && memoryOnlyFiles.has(f))
      .map((fileObj) => {
        const entry = memoryOnlyFiles.get(fileObj);
        return {
          fileObj,
          payload: entry.payload,
          blobSha: entry.blobSha || fileObj.blobSha || null
        };
      });
    if (candidates.length === 0) {
      return { persistedAll: true, persistedCount: 0, failedPersistCount: 0 };
    }

    const syncedFiles = [];
    let hasDeleted = false;
    let persistedCount = 0;
    let failedPersistCount = 0;

    if (typeof cacheBatchFn === "function") {
      let savedList = null;
      let batchPersistFailed = false;
      try {
        savedList = await cacheBatchFn(
          sourceProjectId,
          candidates.map((c) => ({ path: c.fileObj.path, payload: c.payload, blobSha: c.blobSha }))
        );
      } catch {
        batchPersistFailed = true;
      }
      candidates.forEach((c, idx) => {
        const savedRecord = Array.isArray(savedList) ? (savedList[idx] || null) : null;
        if (!batchPersistFailed && savedRecord) {
          memoryOnlyFiles.delete(c.fileObj);
          const { deleted } = applyCachedBlobRecordToFile(c.fileObj, savedRecord, c.payload);
          if (deleted) hasDeleted = true;
          persistedCount += 1;
          syncedFiles.push(c.fileObj);
        } else {
          failedPersistCount += 1;
        }
      });
    } else {
      for (const c of candidates) {
        try {
          const { deleted } = await cacheAndSyncGithubFileFn({
            projectId: sourceProjectId,
            fileObj: c.fileObj,
            remotePayload: c.payload,
            blobSha: c.blobSha
          });
          memoryOnlyFiles.delete(c.fileObj);
          if (deleted) hasDeleted = true;
          persistedCount += 1;
          syncedFiles.push(c.fileObj);
        } catch {
          failedPersistCount += 1;
        }
      }
    }

    const persistedAll = failedPersistCount === 0;
    if (getActiveProject()?.id === sourceProjectId) {
      await finalizeLoadedProjectFiles(sourceProjectId, syncedFiles, hasDeleted, { persistedAll });
    }
    return { persistedAll, persistedCount, failedPersistCount };
  }

  function isWebScriptOrMarkupFile(file) {
    if (!file) return false;
    if (file.lang === "html" || file.lang === "js" || file.lang === "ts" || file.lang === "tsx" || file.lang === "css") {
      return true;
    }
    const lowerPath = String(file.path || "").toLowerCase();
    return (
      lowerPath.endsWith(".tsx") ||
      lowerPath.endsWith(".ts") ||
      lowerPath.endsWith(".jsx") ||
      lowerPath.endsWith(".mjs") ||
      lowerPath.endsWith(".cjs")
    );
  }

  function syncOfflineButtonState() {
    const activeProject = getActiveProject();
    if (!activeProject || activeProject.kind !== "github") {
      explorer.setOfflineRepoState({ visible: false });
      return;
    }
    const pendingCount = getFilesOnly().filter((f) => isFileOfflinePending(f)).length;
    explorer.setOfflineRepoState({
      visible: true,
      isOfflineReady: pendingCount === 0,
      pendingCount,
      busy: false
    });
  }

  async function finalizeLoadedProjectFiles(sourceProjectId, loadedFiles, hasDeleted = false, { persistedAll = true } = {}) {
    const activeProject = getActiveProject();
    if (!activeProject || activeProject.id !== sourceProjectId) {
      return;
    }

    const splitController = getSplitController?.();

    if (hasDeleted) {
      const deletedIds = new Set(loadedFiles.filter((f) => f?.deleted).map((f) => f.id));
      if (deletedIds.size > 0) {
        setTreeEntries(getTreeEntries().filter((entry) => !deletedIds.has(entry.path)));
        setFilesOnly(getFilesOnly().filter((file) => !deletedIds.has(file.id)));
        const nextOpenTabs = getOpenTabIds().filter((id) => !deletedIds.has(id));
        setOpenTabIds(nextOpenTabs);

        const activeFileId = getActiveFileId();
        if (activeFileId && deletedIds.has(activeFileId)) {
          setActiveFileId(nextOpenTabs[0] || null);
          await persistTabsState();
          if (getActiveProject()?.id !== sourceProjectId) return;
          renderWorkspaceView();
        } else {
          renderTabs();
        }
        explorer.renderTree(getTreeEntries(), getActiveFileId());
        for (const deletedId of deletedIds) {
          editor.dropFileState(deletedId);
          splitController?.dropFileState?.(deletedId);
        }
      }
    }

    for (const fileObj of loadedFiles) {
      if (fileObj && !fileObj.deleted) {
        editor.dropFileState(fileObj.id);
        splitController?.dropFileState?.(fileObj.id);
      }
    }

    const currentFiles = getFilesOnly();
    const canMarkOffline =
      persistedAll &&
      currentFiles.length > 0 &&
      currentFiles.every((f) => !isFileOfflinePending(f));
    if (canMarkOffline) {
      await markProjectOfflineCached(activeProject.id, true);
      if (getActiveProject()?.id !== sourceProjectId) return;
      activeProject.offlineCached = true;
      const nextProjects = await listProjects();
      if (getActiveProject()?.id !== sourceProjectId) return;
      setProjects(nextProjects);
      explorer.renderProjects(nextProjects, activeProject.id);
    }
    syncOfflineButtonState();
  }

  async function ensureFileContentLoaded(fileObj) {
    const activeProject = getActiveProject();
    if (
      !fileObj ||
      !isFileMissingRemotePayload(fileObj) ||
      !activeProject ||
      activeProject.kind !== "github" ||
      !activeProject.github ||
      !fileObj.blobSha
    ) {
      return;
    }

    // Fijar el proyecto ANTES de esperar a la red para no contaminar otro proyecto si el usuario cambia
    const sourceProjectId = activeProject.id;
    const fetchKey = `${sourceProjectId}::${fileObj.path}`;
    const existingFetch = inFlightFileFetches.get(fetchKey);
    if (existingFetch) {
      return existingFetch;
    }

    const promise = (async () => {
      const blobPayload = await fetchSingleRepoBlob({
        token: getGithubToken(),
        owner: activeProject.github.owner,
        repo: activeProject.github.repo,
        blobSha: fileObj.blobSha,
        path: fileObj.path,
        isBinary: Boolean(fileObj.isBinary)
      });
      if (blobPayload === null || blobPayload === undefined) {
        throw new Error(`No se recibió contenido válido al descargar "${fileObj.path}" desde GitHub.`);
      }
      const { deleted } = await cacheAndSyncGithubFileFn({
        projectId: sourceProjectId,
        fileObj,
        remotePayload: blobPayload,
        blobSha: fileObj.blobSha
      });
      memoryOnlyFiles.delete(fileObj);
      if (getActiveProject()?.id !== sourceProjectId) {
        return;
      }
      await finalizeLoadedProjectFiles(sourceProjectId, [fileObj], deleted, { persistedAll: true });
    })();

    inFlightFileFetches.set(fetchKey, promise);
    try {
      await promise;
    } finally {
      if (inFlightFileFetches.get(fetchKey) === promise) {
        inFlightFileFetches.delete(fetchKey);
      }
    }
  }

  async function ensureFilesLoaded(fileList, onProgress, { signal = null } = {}) {
    const activeProject = getActiveProject();
    const candidates = (Array.isArray(fileList) ? fileList : []).filter((f) => isFileMissingRemotePayload(f));
    if (candidates.length === 0 || !activeProject || activeProject.kind !== "github" || !activeProject.github) {
      return;
    }

    const sourceProjectId = activeProject.id;
    const alreadyInFlight = [];
    const unloaded = [];
    for (const f of candidates) {
      const key = `${sourceProjectId}::${f.path}`;
      const existing = inFlightFileFetches.get(key);
      if (existing) {
        alreadyInFlight.push(existing);
      } else {
        unloaded.push(f);
      }
    }

    if (unloaded.length === 0) {
      await Promise.all(alreadyInFlight);
      return { loadedCount: 0, persistedAll: !hasMemoryOnlyFiles(), failedPersistCount: 0 };
    }

    const batchPromise = (async () => {
      const loadedItems = await downloadBatchBlobs({
        token: getGithubToken(),
        owner: activeProject.github.owner,
        repo: activeProject.github.repo,
        items: unloaded.map((f) => ({ path: f.path, blobSha: f.blobSha, isBinary: Boolean(f.isBinary) })),
        onProgress,
        signal
      });

      const byPath = new Map((Array.isArray(loadedItems) ? loadedItems : []).map((item) => [item.path, item]));
      const syncedFiles = [];
      let hasDeleted = false;
      let failedPersistCount = 0;

      if (typeof cacheBatchFn === "function") {
        const matchedEntries = [];
        for (const fileObj of unloaded) {
          const hit = byPath.get(fileObj.path);
          if (!hit) continue;
          matchedEntries.push({
            fileObj,
            hit,
            batchItem: { path: fileObj.path, payload: hit, blobSha: hit.blobSha || fileObj.blobSha }
          });
        }
        let savedList = null;
        let batchPersistFailed = false;
        try {
          savedList = await cacheBatchFn(
            sourceProjectId,
            matchedEntries.map((m) => m.batchItem)
          );
        } catch {
          // Resiliencia ante QuotaExceededError o abort en iPad Safari: hidratar en memoria para la vista previa
          // pero NO marcar el repositorio como cacheado offline en IndexedDB.
          savedList = null;
          batchPersistFailed = true;
        }
        matchedEntries.forEach((m, idx) => {
          const savedRecord = Array.isArray(savedList) ? (savedList[idx] || null) : null;
          const persisted = !batchPersistFailed && Boolean(savedRecord);
          if (persisted) {
            memoryOnlyFiles.delete(m.fileObj);
          } else {
            memoryOnlyFiles.set(m.fileObj, { blobSha: m.batchItem.blobSha || null, payload: m.hit });
            failedPersistCount += 1;
          }
          const { deleted } = applyCachedBlobRecordToFile(m.fileObj, savedRecord, m.hit);
          if (deleted) hasDeleted = true;
          syncedFiles.push(m.fileObj);
        });
      } else {
        for (const fileObj of unloaded) {
          const hit = byPath.get(fileObj.path);
          if (!hit) continue;
          try {
            const { deleted } = await cacheAndSyncGithubFileFn({
              projectId: sourceProjectId,
              fileObj,
              remotePayload: hit,
              blobSha: hit.blobSha || fileObj.blobSha
            });
            memoryOnlyFiles.delete(fileObj);
            if (deleted) {
              hasDeleted = true;
            }
          } catch {
            memoryOnlyFiles.set(fileObj, { blobSha: hit.blobSha || fileObj.blobSha || null, payload: hit });
            failedPersistCount += 1;
            applyCachedBlobRecordToFile(fileObj, null, hit);
          }
          syncedFiles.push(fileObj);
        }
      }

      const persistedAll = failedPersistCount === 0;
      if (getActiveProject()?.id !== sourceProjectId) {
        return { loadedCount: syncedFiles.length, persistedAll, failedPersistCount };
      }
      await finalizeLoadedProjectFiles(sourceProjectId, syncedFiles, hasDeleted, { persistedAll });
      return { loadedCount: syncedFiles.length, persistedAll, failedPersistCount };
    })();

    for (const f of unloaded) {
      inFlightFileFetches.set(`${sourceProjectId}::${f.path}`, batchPromise);
    }
    try {
      const [batchResult] = await Promise.all([batchPromise, ...alreadyInFlight]);
      return batchResult;
    } finally {
      for (const f of unloaded) {
        const key = `${sourceProjectId}::${f.path}`;
        if (inFlightFileFetches.get(key) === batchPromise) {
          inFlightFileFetches.delete(key);
        }
      }
    }
  }

  async function preloadForPreview(activeFile) {
    const activeProject = getActiveProject();
    if (!activeProject || activeProject.kind !== "github" || !activeFile) return;
    const sourceProjectId = activeProject.id;
    const activeIsImage = isImageFile(activeFile);
    if (!activeIsImage && !PREVIEWABLE_LANGS.has(activeFile.lang) && !isWebScriptOrMarkupFile(activeFile)) return;

    if (activeIsImage || activeFile.lang === "markdown") {
      if (isFileMissingRemotePayload(activeFile)) {
        try {
          await ensureFileContentLoaded(activeFile);
        } catch {
          // Se muestra con el estado actual en memoria
        }
      }
      if (getActiveProject()?.id !== sourceProjectId) {
        return;
      }
    }

    const lastSlash = activeFile.path.lastIndexOf("/");
    const folderPrefix = lastSlash === -1 ? "" : `${activeFile.path.slice(0, lastSlash + 1)}`;
    const isWeb = isWebScriptOrMarkupFile(activeFile) || activeIsImage;

    const needed = getFilesOnly().filter((f) => {
      if (!isFileMissingRemotePayload(f)) return false;
      if (!isWeb && activeFile.lang !== "markdown" && folderPrefix && !f.path.startsWith(folderPrefix)) return false;
      if (activeFile.lang === "markdown") {
        return isImageFile(f);
      }
      if (activeFile.lang === "python") {
        return f.lang === "python";
      }
      if (
        activeFile.lang === "c" ||
        activeFile.lang === "cpp" ||
        activeFile.lang === "rust" ||
        activeFile.lang === "go" ||
        activeFile.lang === "java" ||
        activeFile.lang === "csharp"
      ) {
        return f.lang === activeFile.lang || f.path.endsWith(".h") || f.path.endsWith(".hpp");
      }
      if (activeFile.lang === "sql") {
        return f.lang === "sql";
      }
      const lowerP = f.path.toLowerCase();
      return (
        isWebScriptOrMarkupFile(f) ||
        /\.(?:json|csv|xml|txt|woff2?|ttf|otf)$/i.test(lowerP) ||
        isImageFile(f)
      );
    });

    if (needed.length > 0) {
      // Priorizar referencias directas del archivo activo, misma carpeta e imágenes para evitar que código no relacionado
      // desplace imágenes visibles en la vista previa.
      if (needed.length > MAX_PREVIEW_PRELOAD_FILES) {
        const directRefLower = new Set();
        const directRefBasenames = new Set();
        const activeText = typeof activeFile.content === "string" ? activeFile.content : "";
        if (activeText) {
          const refRe =
            /(?:(?:src|srcset|href|poster|data-src|data-srcset|data-lazy-src|data-original|data-bg)\s*=\s*["']([^"'?#]+)|url\(\s*["']?([^"')?#]+)|["'`]([^"'`\r\n]{1,260}\.(?:png|jpe?g|jfif|pjpeg|pjp|gif|webp|avif|apng|svg|ico|cur|bmp|heic|heif|tiff?|css|js|mjs|ts|tsx|jsx|json))(?:[?#][^"'`\r\n]*)?["'`])/gi;
          let m;
          const addRefCandidate = (rawSegment) => {
            const rawRef = String(rawSegment || "").trim().replace(/\\/g, "/");
            if (!rawRef || /^(?:https?:|data:|blob:|#|\/\/)/i.test(rawRef)) return;
            let clean = rawRef;
            try {
              clean = decodeURIComponent(clean);
            } catch {
              // conservar original si contiene % inválido
            }
            const stripped = clean.replace(/^\.?\//, "").toLowerCase();
            if (stripped) {
              directRefLower.add(stripped);
              if (folderPrefix) {
                directRefLower.add(`${folderPrefix.toLowerCase()}${stripped}`);
              }
              const base = stripped.split("/").pop();
              if (base) directRefBasenames.add(base);
            }
          };
          while ((m = refRe.exec(activeText)) !== null) {
            const rawAttrOrUrl = m[1] || m[2] || m[3] || "";
            if (rawAttrOrUrl.includes(",")) {
              for (const part of rawAttrOrUrl.split(",")) {
                addRefCandidate(part.trim().replace(/\s+(?:\d+(?:\.\d+)?[wx])$/i, ""));
              }
            } else {
              addRefCandidate(rawAttrOrUrl);
            }
          }
        }

        const isDirectlyReferenced = (f) => {
          if (directRefLower.size === 0 && directRefBasenames.size === 0) return false;
          const lowPath = String(f.path || "").toLowerCase();
          if (directRefLower.has(lowPath)) return true;
          const base = lowPath.split("/").pop();
          return Boolean(base && directRefBasenames.has(base));
        };

        const directHits = [];
        const sameFolderCode = [];
        const sameFolderImages = [];
        const otherImages = [];
        const otherFiles = [];

        for (const f of needed) {
          if (isDirectlyReferenced(f)) {
            directHits.push(f);
          } else if (folderPrefix && f.path.startsWith(folderPrefix)) {
            if (isImageFile(f)) sameFolderImages.push(f);
            else sameFolderCode.push(f);
          } else if (isImageFile(f)) {
            otherImages.push(f);
          } else {
            otherFiles.push(f);
          }
        }

        const selected = [];
        const takeUpTo = (list, limit) => {
          const room = Math.min(limit, MAX_PREVIEW_PRELOAD_FILES - selected.length);
          for (let i = 0; i < list.length && i < room; i += 1) {
            selected.push(list[i]);
          }
          return list.slice(Math.max(0, room));
        };

        // 1. Referencias directas primero (sin inanición)
        takeUpTo(directHits, MAX_PREVIEW_PRELOAD_FILES);
        // 2. Reservar cupo garantizado para imágenes de la misma carpeta y del proyecto
        const remSameImgs = takeUpTo(sameFolderImages, Math.min(sameFolderImages.length, 24));
        const remSameCode = takeUpTo(sameFolderCode, Math.min(sameFolderCode.length, 24));
        const remOtherImgs = takeUpTo(otherImages, Math.min(otherImages.length, 24));
        // 3. Completar con el remanente restante en orden de relevancia
        takeUpTo(remSameCode, MAX_PREVIEW_PRELOAD_FILES);
        takeUpTo(remSameImgs, MAX_PREVIEW_PRELOAD_FILES);
        takeUpTo(remOtherImgs, MAX_PREVIEW_PRELOAD_FILES);
        takeUpTo(otherFiles, MAX_PREVIEW_PRELOAD_FILES);

        needed.length = 0;
        needed.push(...selected);
      }

      previewPreloadController?.abort();
      previewPreloadController = typeof AbortController === "function" ? new AbortController() : null;
      const preloadSignal = previewPreloadController ? previewPreloadController.signal : null;

      explorer.setAutosaveStatus(`Cargando ${needed.length} archivo(s) para la vista previa…`);
      try {
        await ensureFilesLoaded(needed, undefined, { signal: preloadSignal });
        if (!preloadSignal?.aborted && getActiveProject()?.id === sourceProjectId) {
          explorer.setAutosaveStatus("Vista previa lista");
        }
      } catch (err) {
        if (err?.name !== "AbortError" && !preloadSignal?.aborted && getActiveProject()?.id === sourceProjectId) {
          explorer.setAutosaveStatus("Vista previa parcial (sin red)");
        }
      }
    }
  }

  function cancelPreviewPreload() {
    previewPreloadController?.abort();
    previewPreloadController = null;
  }

  return {
    syncOfflineButtonState,
    ensureFileContentLoaded,
    ensureFilesLoaded,
    preloadForPreview,
    cancelPreviewPreload,
    hasMemoryOnlyFiles,
    persistMemoryOnlyFiles
  };
}
