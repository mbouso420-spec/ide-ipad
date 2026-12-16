import { isBinaryFile } from "../storage/fileImport.js";
import { normalizePath } from "../storage/workspaceDb.js";
import { sanitizeRemoteRepoPath } from "../storage/db/dbCore.js";

function normalizeFetchedBlob(fetched) {
  if (fetched && typeof fetched === "object") {
    if (fetched.isBinary) {
      return {
        isBinary: true,
        base64: String(fetched.base64 || "").replace(/\s+/g, ""),
        content: ""
      };
    }
    return {
      isBinary: false,
      base64: typeof fetched.base64 === "string" ? fetched.base64.replace(/\s+/g, "") : null,
      content: typeof fetched.content === "string" ? fetched.content : ""
    };
  }
  return {
    isBinary: false,
    base64: null,
    content: typeof fetched === "string" ? fetched : String(fetched ?? "")
  };
}

/**
 * Clasifica los cambios remotos (entre base y HEAD remoto) frente a los cambios
 * locales pendientes en Studio IDE para permitir un Pull inteligente sin sobrescribir
 * ediciones locales no conflictivas.
 *
 * @param {{
 *   localEntries?: Array<{ path: string, contentLoaded?: boolean }>,
 *   localPendingChanges?: Array<{ path: string, status: string, content?: string, baseContent?: string }>,
 *   remoteDiffFiles?: Array<{ path: string, previousPath?: string | null, status: string, blobSha?: string | null }>
 * }} params
 * @returns {{
 *   safeUpdates: Array<{ path: string, status: string, blobSha: string | null }>,
 *   safeDeletions: Array<{ path: string, status: string }>,
 *   conflicts: Array<{
 *     path: string,
 *     remoteStatus: string,
 *     localStatus: string,
 *     blobSha: string | null,
 *     resolution: "keep-local" | "take-remote"
 *   }>
 * }}
 */
export function classifyRemotePullChanges({
  localEntries = [],
  localPendingChanges = [],
  remoteDiffFiles = []
}) {
  const localPendingByPath = new Map();
  for (const ch of localPendingChanges) {
    const p = normalizePath(ch?.path);
    if (p) localPendingByPath.set(p, ch);
  }

  const localEntryByPath = new Map();
  for (const entry of localEntries) {
    if (!entry || entry.isFolder) continue;
    const p = normalizePath(entry.path);
    if (p) localEntryByPath.set(p, entry);
  }

  const safeUpdatesMap = new Map();
  const safeDeletionsMap = new Map();
  const conflictsByPath = new Map();

  function recordSafeUpdate(path, status, blobSha = null) {
    if (conflictsByPath.has(path)) return;
    safeDeletionsMap.delete(path);
    safeUpdatesMap.set(path, {
      path,
      status,
      blobSha: blobSha || null
    });
  }

  function recordSafeDeletion(path) {
    if (conflictsByPath.has(path) || safeUpdatesMap.has(path)) return;
    safeDeletionsMap.set(path, { path, status: "removed" });
  }

  function recordConflict(path, remoteStatus, localStatus, blobSha = null) {
    safeUpdatesMap.delete(path);
    safeDeletionsMap.delete(path);
    const existing = conflictsByPath.get(path);
    if (existing) {
      // Si un rename previo marcó la ruta como "removed" y luego se re-creó/modificó en el mismo compare,
      // actualizar el estado remoto y el blobSha para reflejar el contenido final en HEAD.
      if (existing.remoteStatus === "removed" && remoteStatus !== "removed") {
        existing.remoteStatus = remoteStatus;
        existing.blobSha = blobSha || existing.blobSha || null;
      }
      return;
    }
    conflictsByPath.set(path, {
      path,
      remoteStatus,
      localStatus,
      blobSha: blobSha || null,
      resolution: "keep-local"
    });
  }

  for (const file of remoteDiffFiles) {
    if (!file || !file.path) continue;
    const status = String(file.status || "").toLowerCase();
    const cleanPath = sanitizeRemoteRepoPath(file.path);
    if (!cleanPath) continue;

    if (status === "renamed") {
      const prevPath = sanitizeRemoteRepoPath(file.previousPath || "");
      if (prevPath) {
        const localPrev = localPendingByPath.get(prevPath);
        if (localPrev) {
          if (localPrev.status === "deleted") {
            // El origen fue movido en remoto y ya estaba borrado localmente: limpiar el registro sin conflicto.
            recordSafeDeletion(prevPath);
          } else {
            recordConflict(prevPath, "removed", localPrev.status, null);
          }
        } else if (localEntryByPath.has(prevPath)) {
          recordSafeDeletion(prevPath);
        }
      }

      const localDest = localPendingByPath.get(cleanPath);
      if (localDest) {
        recordConflict(cleanPath, "added", localDest.status, file.blobSha || null);
      } else {
        recordSafeUpdate(cleanPath, "added", file.blobSha || null);
      }
      continue;
    }

    if (status === "removed") {
      const localPending = localPendingByPath.get(cleanPath);
      if (localPending) {
        if (localPending.status === "deleted") {
          // Ambos borraron el mismo archivo: limpiar registro sin conflicto
          recordSafeDeletion(cleanPath);
        } else {
          recordConflict(cleanPath, "removed", localPending.status, null);
        }
      } else {
        recordSafeDeletion(cleanPath);
      }
      continue;
    }

    // added / modified / changed
    const localPending = localPendingByPath.get(cleanPath);
    if (localPending) {
      recordConflict(cleanPath, status || "modified", localPending.status, file.blobSha || null);
    } else {
      recordSafeUpdate(cleanPath, status || "modified", file.blobSha || null);
    }
  }

  // Detectar colisiones archivo-vs-carpeta entre rutas actualizadas remotamente y rutas locales activas/pendientes
  const activeLocalPaths = new Set();
  for (const p of localEntryByPath.keys()) {
    const pend = localPendingByPath.get(p);
    if (pend && pend.status === "deleted") continue;
    if (safeDeletionsMap.has(p)) continue;
    activeLocalPaths.add(p);
  }
  for (const [p, pend] of localPendingByPath.entries()) {
    if (pend && pend.status !== "deleted") {
      activeLocalPaths.add(p);
    }
  }

  for (const upd of Array.from(safeUpdatesMap.values())) {
    const updPath = upd.path;
    const updPrefix = `${updPath}/`;
    const collidingChildren = [];
    for (const localPath of activeLocalPaths) {
      if (localPath.startsWith(updPrefix)) {
        collidingChildren.push(localPath);
      }
    }
    if (collidingChildren.length > 0) {
      recordConflict(updPath, upd.status || "added", "folder-conflict", upd.blobSha || null);
      const conflictObj = conflictsByPath.get(updPath);
      if (conflictObj) {
        conflictObj.collisionType = "file-over-folder";
        conflictObj.collidingPaths = collidingChildren.sort();
      }
      continue;
    }

    // Verificar si algún ancestro de `updPath` existe localmente como archivo activo (no borrado por el pull)
    const parts = updPath.split("/");
    let ancestor = "";
    const collidingAncestors = [];
    for (let i = 0; i < parts.length - 1; i += 1) {
      ancestor = ancestor ? `${ancestor}/${parts[i]}` : parts[i];
      if (activeLocalPaths.has(ancestor)) {
        collidingAncestors.push(ancestor);
      }
    }
    if (collidingAncestors.length > 0) {
      recordConflict(updPath, upd.status || "added", "file-conflict", upd.blobSha || null);
      const conflictObj = conflictsByPath.get(updPath);
      if (conflictObj) {
        conflictObj.collisionType = "folder-over-file";
        conflictObj.collidingPaths = collidingAncestors;
      }
    }
  }

  // También adjuntar rutas colisionantes en conflictos ya existentes (p. ej. archivo borrado localmente y reemplazado por carpeta)
  // para que elegir "take-remote" elimine primero las rutas incompatibles antes de escribir.
  for (const conflictObj of conflictsByPath.values()) {
    if (conflictObj.remoteStatus === "removed" || conflictObj.collidingPaths) continue;
    const cPath = conflictObj.path;
    const cPrefix = `${cPath}/`;
    const collidingChildren = [];
    for (const localPath of activeLocalPaths) {
      if (localPath.startsWith(cPrefix)) {
        collidingChildren.push(localPath);
      }
    }
    if (collidingChildren.length > 0) {
      conflictObj.collidingPaths = collidingChildren.sort();
      continue;
    }
    const parts = cPath.split("/");
    let ancestor = "";
    const collidingAncestors = [];
    for (let i = 0; i < parts.length - 1; i += 1) {
      ancestor = ancestor ? `${ancestor}/${parts[i]}` : parts[i];
      if (activeLocalPaths.has(ancestor)) {
        collidingAncestors.push(ancestor);
      }
    }
    if (collidingAncestors.length > 0) {
      conflictObj.collidingPaths = collidingAncestors;
    }
  }

  const safeUpdates = Array.from(safeUpdatesMap.values());
  const safeDeletions = Array.from(safeDeletionsMap.values());
  const conflicts = Array.from(conflictsByPath.values());
  safeUpdates.sort((a, b) => a.path.localeCompare(b.path));
  safeDeletions.sort((a, b) => a.path.localeCompare(b.path));
  conflicts.sort((a, b) => a.path.localeCompare(b.path));

  return {
    safeUpdates,
    safeDeletions,
    conflicts
  };
}

/**
 * Construye el plan transaccional de Pull e integración descargando únicamente
 * los blobs remotos necesarios (respeta proyectos lazy para archivos no abiertos).
 *
 * @param {{
 *   project: { offlineCached?: boolean },
 *   localEntries: Array<{ path: string, contentLoaded?: boolean }>,
 *   classification: ReturnType<typeof classifyRemotePullChanges>,
 *   newCommitSha: string,
 *   fetchBlob: (blobSha: string, path: string) => Promise<string>
 * }} params
 */
export async function buildRemotePullPlan({
  project,
  localEntries = [],
  classification,
  newCommitSha,
  fetchBlob
}) {
  const localByPath = new Map();
  for (const entry of localEntries) {
    if (!entry || entry.isFolder) continue;
    const p = normalizePath(entry.path);
    if (p) localByPath.set(p, entry);
  }

  const updates = [];
  const deletions = (classification?.safeDeletions || []).map((d) => d.path);
  const keepLocalRebases = [];
  const missingBlobPaths = [];
  const offlineFull = Boolean(project?.offlineCached);
  const blobTasks = [];
  const PULL_BLOB_CONCURRENCY = 6;

  function queueRemoteUpdate(path, blobSha) {
    const target = {
      path,
      blobSha,
      content: "",
      isBinary: false,
      base64: null,
      contentLoaded: true
    };
    updates.push(target);
    blobTasks.push({
      blobSha,
      path,
      apply(parsed) {
        target.content = parsed.content;
        target.isBinary = parsed.isBinary;
        target.base64 = parsed.base64;
      }
    });
  }

  for (const item of classification?.safeUpdates || []) {
    if (!item.blobSha) {
      missingBlobPaths.push(item.path);
      continue;
    }
    const existing = localByPath.get(item.path);
    const shouldFetchContent = Boolean(
      typeof fetchBlob === "function" &&
        (offlineFull || (existing && existing.contentLoaded !== false))
    );

    if (shouldFetchContent) {
      queueRemoteUpdate(item.path, item.blobSha);
    } else {
      updates.push({
        path: item.path,
        blobSha: item.blobSha,
        content: "",
        isBinary: Boolean(existing?.isBinary || isBinaryFile(item.path)),
        base64: null,
        contentLoaded: false
      });
    }
  }

  for (const conflict of classification?.conflicts || []) {
    const choice = conflict.resolution === "take-remote" ? "take-remote" : "keep-local";
    if (choice === "take-remote") {
      if (conflict.remoteStatus === "removed") {
        deletions.push(conflict.path);
      } else if (!conflict.blobSha) {
        missingBlobPaths.push(conflict.path);
      } else if (typeof fetchBlob === "function") {
        if (Array.isArray(conflict.collidingPaths) && conflict.collidingPaths.length > 0) {
          for (const cp of conflict.collidingPaths) {
            deletions.push(cp);
          }
        }
        queueRemoteUpdate(conflict.path, conflict.blobSha);
      }
      continue;
    }

    // Conservar edición local: reanclar baseContent/baseBase64 y estado de tracking al nuevo commit remoto
    if (conflict.collisionType) {
      // En colisión archivo-vs-carpeta conservando local no sobrescribir ni avanzar silenciosamente la ruta remota colisionante
      continue;
    }
    if (conflict.remoteStatus === "removed") {
      keepLocalRebases.push({
        path: conflict.path,
        remoteRemoved: true,
        remoteBlobSha: null,
        remoteContent: null,
        remoteIsBinary: false,
        remoteBase64: null
      });
    } else {
      const target = {
        path: conflict.path,
        remoteRemoved: false,
        remoteBlobSha: conflict.blobSha || null,
        remoteContent: null,
        remoteIsBinary: false,
        remoteBase64: null
      };
      keepLocalRebases.push(target);
      if (
        conflict.blobSha &&
        typeof fetchBlob === "function"
      ) {
        blobTasks.push({
          blobSha: conflict.blobSha,
          path: conflict.path,
          apply(parsed) {
            target.remoteContent = parsed.content;
            target.remoteIsBinary = parsed.isBinary;
            target.remoteBase64 = parsed.base64;
          }
        });
      }
    }
  }

  if (missingBlobPaths.length > 0) {
    const uniqMissing = Array.from(new Set(missingBlobPaths));
    const missingErr = new Error(
      `No se puede integrar automáticamente: faltan referencias blobSha para ${uniqMissing.join(", ")}. Usá Actualizar remoto para una sincronización completa.`
    );
    missingErr.code = "ERR_MISSING_BLOB_SHA";
    missingErr.missingBlobPaths = uniqMissing;
    throw missingErr;
  }

  if (blobTasks.length > 0) {
    let nextTaskIdx = 0;
    let poolFailed = false;
    const workerCount = Math.min(PULL_BLOB_CONCURRENCY, blobTasks.length);
    async function blobWorker() {
      while (nextTaskIdx < blobTasks.length && !poolFailed) {
        const task = blobTasks[nextTaskIdx++];
        try {
          const parsed = normalizeFetchedBlob(await fetchBlob(task.blobSha, task.path));
          task.apply(parsed);
        } catch (err) {
          poolFailed = true;
          throw err;
        }
      }
    }
    await Promise.all(Array.from({ length: workerCount }, () => blobWorker()));
  }

  const finalDeletions = Array.from(new Set(deletions));
  const finalDeletionSet = new Set(finalDeletions);
  const updatedPathList = updates.map((u) => u.path).filter(Boolean);
  const safeKeepLocalRebases = keepLocalRebases.filter((rebase) => {
    const rp = rebase?.path;
    if (!rp) return false;
    if (finalDeletionSet.has(rp)) return false;
    const prefix = `${rp}/`;
    if (updatedPathList.some((up) => up.startsWith(prefix))) {
      return false;
    }
    return true;
  });

  return {
    newCommitSha,
    updates,
    deletions: finalDeletions,
    keepLocalRebases: safeKeepLocalRebases
  };
}

/**
 * Detecta bloques completos de marcadores de conflicto Git (`<<<<<<<` / `=======` / `>>>>>>>`)
 * en archivos de texto salientes para evitar subir resoluciones de merge incompletas por accidente.
 * Requiere los tres marcadores en orden para evitar falsos positivos con encabezados Setext (`=======`) en Markdown.
 *
 * @param {Array<{ path?: string, content?: string, status?: string, deleted?: boolean, isBinary?: boolean, isFolder?: boolean }>} entries
 * @returns {Array<{ path: string, line: number }>}
 */
export function scanEntriesForConflictMarkers(entries = []) {
  const findings = [];
  for (const entry of entries || []) {
    if (!entry || entry.isFolder || entry.isBinary || entry.deleted || entry.status === "deleted") {
      continue;
    }
    const text = typeof entry.content === "string" ? entry.content : "";
    if (!text || !text.includes("<<<<<<<")) continue;
    const lines = text.split(/\r?\n/);
    let startLine = 0;
    let sawSeparator = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^<{7}(?:\s|$)/.test(line)) {
        startLine = i + 1;
        sawSeparator = false;
      } else if (startLine > 0 && /^={7}\s*$/.test(line)) {
        sawSeparator = true;
      } else if (startLine > 0 && sawSeparator && /^>{7}(?:\s|$)/.test(line)) {
        findings.push({ path: String(entry.path || "(archivo)"), line: startLine });
        break;
      }
    }
  }
  return findings;
}
