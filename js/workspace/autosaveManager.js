import {
  clearEmergencyBackup,
  writeEmergencyBackup,
  getTabInstanceId
} from "../storage/emergencyBackup.js";
import { evictCleanGithubCache } from "../storage/storageQuota.js";
import { requestPersistentStorage } from "../storage/workspaceDb.js";
import { isQuotaExceededError, readStoredValue } from "../utils/storage.js";

export const AUTOSAVE_STORAGE_KEY = "studio_autosave_delay";
const EMERGENCY_BACKUP_DEBOUNCE_MS = 500;
const MAX_MONOTONIC_AHEAD_MS = 60_000;

/**
 * Administra temporizadores de autoguardado por archivo, volcado síncrono de emergencia
 * en `visibilitychange`/`pagehide`/`beforeunload` y descarga pendiente a IndexedDB.
 */
export function createAutosaveManager({
  getActiveProjectId,
  updateFileContent,
  setAutosaveStatus,
  refreshStorageIndicator,
  refreshTopbarBadge
}) {
  /** @type {Map<string, { timerId: number, projectId: string, filePath: string, content: string, editedAt: number, inFlight: Promise<unknown> | null }>} */
  const saveTimers = new Map();
  /** @type {Map<string, Promise<unknown>>} */
  const inFlightByKey = new Map();
  /** @type {Map<string, number>} */
  const backupTimersByProject = new Map();
  const tabInstanceId = getTabInstanceId();
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  let destroyed = false;
  let requestedPersistOnInteraction = false;
  let lastEditTimestamp = 0;

  function nextMonotonicEditTimestamp() {
    const now = Date.now();
    // Si el reloj del sistema retrocedió más de la tolerancia, reanclar para no envenenar updatedAt en el futuro.
    if (lastEditTimestamp - now > MAX_MONOTONIC_AHEAD_MS) {
      lastEditTimestamp = now;
      return lastEditTimestamp;
    }
    lastEditTimestamp = now > lastEditTimestamp ? now : lastEditTimestamp + 1;
    return lastEditTimestamp;
  }

  function clearEmergencyBackupTimer(projectId) {
    if (!projectId) return;
    const tid = backupTimersByProject.get(projectId);
    if (tid) {
      clearTimer(tid);
      backupTimersByProject.delete(projectId);
    }
  }

  function clearAllEmergencyBackupTimers() {
    for (const tid of backupTimersByProject.values()) {
      if (tid) {
        clearTimer(tid);
      }
    }
    backupTimersByProject.clear();
  }

  function computeBackupSavedAt(items) {
    let maxEditedAt = Date.now();
    for (const it of items) {
      if (typeof it?.editedAt === "number" && Number.isFinite(it.editedAt) && it.editedAt > maxEditedAt) {
        maxEditedAt = it.editedAt;
      }
    }
    return maxEditedAt;
  }

  function snapshotProjectToEmergencyBackup(projectId) {
    clearEmergencyBackupTimer(projectId);
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    if (!storage || !projectId) return;
    const items = [];
    for (const item of saveTimers.values()) {
      if (item && item.projectId === projectId && item.filePath && typeof item.content === "string") {
        items.push(item);
      }
    }
    if (items.length > 0) {
      const ok = writeEmergencyBackup(items, storage, projectId, tabInstanceId, {
        savedAt: computeBackupSavedAt(items)
      });
      if (!ok) {
        setAutosaveStatus?.("Respaldo rápido omitido (supera 2 MB o cuota llena): guardado en IndexedDB");
      }
    }
  }

  function scheduleEmergencyBackupSnapshot(projectId) {
    if (destroyed || !projectId) return;
    clearEmergencyBackupTimer(projectId);
    const tid = setTimer(() => {
      backupTimersByProject.delete(projectId);
      if (!destroyed) {
        snapshotProjectToEmergencyBackup(projectId);
      }
    }, EMERGENCY_BACKUP_DEBOUNCE_MS);
    backupTimersByProject.set(projectId, tid);
  }
  const setTimer = typeof window !== "undefined" && typeof window.setTimeout === "function"
    ? window.setTimeout.bind(window)
    : setTimeout;
  const clearTimer = typeof window !== "undefined" && typeof window.clearTimeout === "function"
    ? window.clearTimeout.bind(window)
    : clearTimeout;

  function getAutosaveDelay() {
    const stored = readStoredValue(AUTOSAVE_STORAGE_KEY);
    if (stored === "manual") return -1;
    if (stored === "1000") return 1000;
    return 240;
  }

  function hasPendingSavesForProject(projectId) {
    if (!projectId) return false;
    for (const item of saveTimers.values()) {
      if (item && item.projectId === projectId) {
        return true;
      }
    }
    return false;
  }

  function clearProjectEmergencyBackupIfIdle(projectId) {
    if (!projectId || hasPendingSavesForProject(projectId)) return;
    clearEmergencyBackupTimer(projectId);
    if (typeof window !== "undefined" && window.localStorage) {
      clearEmergencyBackup(window.localStorage, projectId, tabInstanceId);
    }
  }

  function hasPendingTimer(projectId, filePath) {
    if (!projectId || !filePath) return false;
    return saveTimers.has(`${projectId}::${filePath}`);
  }

  function clearTimersForProject(projectId, predicate) {
    let removedAny = false;
    for (const [key, item] of [...saveTimers.entries()]) {
      if (item && item.projectId === projectId && predicate(item.filePath)) {
        if (item.timerId) {
          clearTimer(item.timerId);
        }
        saveTimers.delete(key);
        removedAny = true;
      }
    }
    if (removedAny && projectId) {
      if (hasPendingSavesForProject(projectId)) {
        snapshotProjectToEmergencyBackup(projectId);
      } else {
        clearProjectEmergencyBackupIfIdle(projectId);
      }
    }
  }

  async function runSaveItem(key, item) {
    if (item.inFlight) {
      return item.inFlight;
    }
    const prior = inFlightByKey.get(key) || null;
    const task = (async () => {
      if (prior) {
        try {
          await prior;
        } catch {
          // Continuar intentando persistir la versión más reciente
        }
      }
      try {
        await updateFileContent(item.projectId, item.filePath, item.content, { editedAt: item.editedAt });
      } catch (saveErr) {
        if (isQuotaExceededError(saveErr)) {
          let freed = 0;
          try {
            const targetBytes = Math.max(512 * 1024, String(item.content || "").length * 4);
            const evictResult = await evictCleanGithubCache({
              excludeProjectId: item.projectId,
              targetBytes
            });
            freed = evictResult?.evictedCount || 0;
          } catch {
            freed = 0;
          }
          if (freed > 0) {
            await updateFileContent(item.projectId, item.filePath, item.content, { editedAt: item.editedAt });
          } else {
            throw saveErr;
          }
        } else {
          throw saveErr;
        }
      }
      if (saveTimers.get(key) === item) {
        saveTimers.delete(key);
      }
    })();
    item.inFlight = task;
    inFlightByKey.set(key, task);
    try {
      await task;
    } finally {
      if (item.inFlight === task) {
        item.inFlight = null;
      }
      if (inFlightByKey.get(key) === task) {
        inFlightByKey.delete(key);
      }
    }
  }

  function scheduleAutosave(projectId, filePath, content) {
    if (destroyed) return;
    if (!requestedPersistOnInteraction) {
      requestedPersistOnInteraction = true;
      void requestPersistentStorage();
    }
    const delay = getAutosaveDelay();
    const timerKey = `${projectId}::${filePath}`;
    const prev = saveTimers.get(timerKey);
    if (prev && prev.timerId) {
      clearTimer(prev.timerId);
    }

    const editedAt = nextMonotonicEditTimestamp();
    if (delay < 0) {
      saveTimers.set(timerKey, { timerId: 0, projectId, filePath, content, editedAt, inFlight: null });
      scheduleEmergencyBackupSnapshot(projectId);
      setAutosaveStatus?.("Modificado (Guardar con Cmd+S)");
      return;
    }

    setAutosaveStatus?.("Guardando…");
    const item = { timerId: 0, projectId, filePath, content, editedAt, inFlight: null };
    saveTimers.set(timerKey, item);
    // Respaldo síncrono con debounce (500 ms) para evitar serializar MB en localStorage por tecla;
    // visibilitychange/freeze/pagehide/beforeunload disparan flush inmediato sin esperar el debounce.
    scheduleEmergencyBackupSnapshot(projectId);
    item.timerId = setTimer(async () => {
      item.timerId = 0;
      if (destroyed) return;
      try {
        await runSaveItem(timerKey, item);
        clearProjectEmergencyBackupIfIdle(projectId);
        if (destroyed) return;
        setAutosaveStatus?.("Autoguardado en IndexedDB");
        refreshStorageIndicator?.();
        await refreshTopbarBadge?.();
      } catch (err) {
        if (destroyed) return;
        const isQuota = isQuotaExceededError(err);
        setAutosaveStatus?.(
          isQuota ? "Error: Almacenamiento local lleno" : "Error al guardar en IndexedDB"
        );
      }
    }, delay);
  }

  async function flushFile(projectId, filePath) {
    const timerKey = `${projectId}::${filePath}`;
    const pending = saveTimers.get(timerKey);
    if (!pending) {
      const residual = inFlightByKey.get(timerKey);
      if (residual) {
        try {
          await residual;
          return true;
        } catch {
          return false;
        }
      }
      return true;
    }
    if (pending.timerId) {
      clearTimer(pending.timerId);
      pending.timerId = 0;
    }
    try {
      await runSaveItem(timerKey, pending);
      clearProjectEmergencyBackupIfIdle(pending.projectId);
      refreshStorageIndicator?.();
      await refreshTopbarBadge?.();
      return true;
    } catch (err) {
      const isQuota = isQuotaExceededError(err);
      setAutosaveStatus?.(
        isQuota
          ? "Almacenamiento lleno (QuotaExceededError). Exportá tu proyecto o liberá espacio."
          : "Error al guardar en IndexedDB"
      );
      return false;
    }
  }

  async function flushPendingSaves({ skipUiRefresh = false } = {}) {
    if (saveTimers.size === 0 && inFlightByKey.size === 0) return true;
    const entries = [...saveTimers.entries()];
    const flushedProjectIds = new Set();
    const failedProjectIds = new Set();
    let hadQuotaError = false;
    let hadError = false;

    for (const [key, item] of entries) {
      if (item && item.timerId) {
        clearTimer(item.timerId);
        item.timerId = 0;
      }
      if (item && item.projectId && item.filePath && typeof item.content === "string") {
        try {
          await runSaveItem(key, item);
          flushedProjectIds.add(item.projectId);
        } catch (err) {
          hadError = true;
          if (isQuotaExceededError(err)) {
            hadQuotaError = true;
          }
          failedProjectIds.add(item.projectId);
        }
      } else if (saveTimers.get(key) === item) {
        saveTimers.delete(key);
      }
    }

    for (const pid of flushedProjectIds) {
      if (!failedProjectIds.has(pid)) {
        clearProjectEmergencyBackupIfIdle(pid);
      }
    }

    if (inFlightByKey.size > 0) {
      await Promise.allSettled([...inFlightByKey.values()]);
    }

    if (hadError) {
      if (!destroyed) {
        setAutosaveStatus?.(
          hadQuotaError
            ? "Almacenamiento lleno (QuotaExceededError). Exportá tu proyecto o liberá espacio."
            : "Error al guardar en IndexedDB"
        );
      }
      return false;
    }
    if (saveTimers.size === 0 && !destroyed) {
      setAutosaveStatus?.("Autoguardado en IndexedDB");
      if (!skipUiRefresh) {
        refreshStorageIndicator?.();
        await refreshTopbarBadge?.();
      }
    }
    return true;
  }

  let isFlushingBackup = false;

  function backupAndFlush() {
    clearAllEmergencyBackupTimers();
    if (destroyed || saveTimers.size === 0) return;
    const storage = typeof window !== "undefined" ? window.localStorage : null;
    if (storage) {
      const byProject = new Map();
      for (const item of saveTimers.values()) {
        if (!item || !item.projectId || !item.filePath || typeof item.content !== "string") continue;
        let list = byProject.get(item.projectId);
        if (!list) {
          list = [];
          byProject.set(item.projectId, list);
        }
        list.push(item);
      }
      for (const [pid, items] of byProject.entries()) {
        writeEmergencyBackup(items, storage, pid, tabInstanceId, {
          savedAt: computeBackupSavedAt(items)
        });
      }
    }
    if (isFlushingBackup) return;
    isFlushingBackup = true;
    const currentPid = getActiveProjectId?.() || null;
    void flushPendingSaves({ skipUiRefresh: true })
      .then((ok) => {
        if (ok && saveTimers.size === 0 && storage) {
          if (currentPid) {
            clearEmergencyBackup(storage, currentPid, tabInstanceId);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        isFlushingBackup = false;
      });
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        backupAndFlush();
      }
    }, listenOpts);
    // Page Lifecycle API: Safari/iPadOS y navegadores móviles disparan `freeze` antes de suspender memoria
    document.addEventListener("freeze", backupAndFlush, listenOpts);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", backupAndFlush, listenOpts);
    window.addEventListener("beforeunload", backupAndFlush, listenOpts);
  }

  return {
    scheduleAutosave,
    flushPendingSaves,
    flushFile,
    backupAndFlush,
    hasPendingTimer,
    clearTimersForProject,
    destroy() {
      destroyed = true;
      controller?.abort();
      clearAllEmergencyBackupTimers();
      for (const item of saveTimers.values()) {
        if (item?.timerId) {
          clearTimer(item.timerId);
        }
      }
      saveTimers.clear();
    }
  };
}
