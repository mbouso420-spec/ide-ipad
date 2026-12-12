/**
 * Controlador unificado de marcadores de error por archivo y regla lateral (#editor-error-ruler).
 * Deduplica mensajes repetidos y acota el número de marcadores/archivos para evitar fugas de memoria.
 */

const DEFAULT_ERROR_KEY = "__default__";
const DEFAULT_MAX_MARKERS_PER_FILE = 50;
const DEFAULT_MAX_TRACKED_FILES = 50;
const WARNING_SEVERITY_RE = /warning/i;

function resolveMarkerSeverity(severity, message) {
  if (severity === "warning") return "warning";
  if (severity === "error") return "error";
  return WARNING_SEVERITY_RE.test(message || "") ? "warning" : "error";
}

/**
 * Renderiza los marcadores de error en la regla visual global (#editor-error-ruler).
 * @param {Array<{ lineNum: number, errorMessage: string, severity?: "error" | "warning" }>} markers
 * @param {number} totalLines
 * @param {(lineNum: number) => void} onJump
 * @param {(() => void) | null} [onOpenDiagnosticsPanel]
 */
function renderErrorRuler(markers, totalLines, onJump, onOpenDiagnosticsPanel = null) {
  const rulerEl = typeof document !== "undefined" ? document.getElementById("editor-error-ruler") : null;
  if (!rulerEl) return;
  if (!markers || markers.length === 0) {
    if (rulerEl.hidden && rulerEl.childElementCount === 0) return;
    rulerEl.hidden = true;
    rulerEl.innerHTML = "";
    return;
  }
  rulerEl.hidden = false;
  rulerEl.innerHTML = "";
  const linesCount = Math.max(1, totalLines || 1);
  const frag = typeof document.createDocumentFragment === "function"
    ? document.createDocumentFragment()
    : null;

  for (const m of markers) {
    const pill = document.createElement("button");
    pill.type = "button";
    const isWarn = resolveMarkerSeverity(m.severity, m.errorMessage) === "warning";
    pill.className = isWarn ? "editor-error-marker-pill is-warning" : "editor-error-marker-pill";
    pill.title = `Línea ${m.lineNum}: ${m.errorMessage} (tocá para ir a la línea)`;
    pill.setAttribute("aria-label", `Línea ${m.lineNum}: ${m.errorMessage}`);
    const pct = Math.min(97, Math.max(3, (m.lineNum / linesCount) * 100));
    pill.style.top = `${pct}%`;
    pill.addEventListener("click", (e) => {
      e.stopPropagation();
      onJump?.(m.lineNum);
      onOpenDiagnosticsPanel?.();
    });
    if (frag) {
      frag.appendChild(pill);
    } else {
      rulerEl.appendChild(pill);
    }
  }

  if (frag) {
    rulerEl.appendChild(frag);
  }
}

/**
 * Crea un gestor de marcadores por archivo compartido entre CodeMirror y el editor fallback.
 */
export function createErrorMarkersController({
  enableGlobalRuler = true,
  onJump = null,
  onOpenDiagnosticsPanel = null,
  maxMarkersPerFile = DEFAULT_MAX_MARKERS_PER_FILE,
  maxTrackedFiles = DEFAULT_MAX_TRACKED_FILES
} = {}) {
  const markersByFile = new Map();

  function resolveKey(fileId) {
    return fileId || DEFAULT_ERROR_KEY;
  }

  function touchFileBucket(key, list) {
    if (markersByFile.has(key)) {
      markersByFile.delete(key);
    } else if (markersByFile.size >= maxTrackedFiles) {
      const oldestKey = markersByFile.keys().next().value;
      if (oldestKey !== undefined) {
        markersByFile.delete(oldestKey);
      }
    }
    markersByFile.set(key, list);
  }

  function getMarkers(fileId) {
    return [...(markersByFile.get(resolveKey(fileId)) || [])];
  }

  function getDiagnostics(fileId) {
    const list = markersByFile.get(resolveKey(fileId)) || [];
    return list.map((m) => ({
      line: m.lineNum,
      column: m.column || 1,
      severity: resolveMarkerSeverity(m.severity, m.errorMessage),
      message: m.errorMessage
    }));
  }

  function addMarker(fileId, lineNum, errorMessage, meta = null) {
    const num = Math.max(1, parseInt(lineNum, 10) || 1);
    const msg = String(errorMessage || "Error de compilación / sintaxis");
    const column = Math.max(1, parseInt(meta?.column, 10) || 1);
    const severity = resolveMarkerSeverity(meta?.severity, msg);
    const key = resolveKey(fileId);
    const existing = markersByFile.get(key) || [];
    const isDuplicate = existing.some((m) => m.lineNum === num && m.errorMessage === msg);
    const marker = { lineNum: num, errorMessage: msg, column, severity };

    if (!isDuplicate) {
      existing.push(marker);
      if (existing.length > maxMarkersPerFile) {
        existing.splice(0, existing.length - maxMarkersPerFile);
      }
    }
    touchFileBucket(key, existing);

    return {
      marker,
      isFirstForFile: existing.length === 1 && !isDuplicate,
      isDuplicate
    };
  }

  function replaceLiveMarkers(fileId, issues = []) {
    const normalized = [];
    if (Array.isArray(issues)) {
      for (const issue of issues) {
        if (!issue || !(issue.line > 0)) continue;
        normalized.push({
          lineNum: Math.max(1, parseInt(issue.line, 10) || 1),
          column: Math.max(1, parseInt(issue.column, 10) || 1),
          severity: issue.severity === "warning" ? "warning" : "error",
          errorMessage: String(issue.message || "Error de sintaxis")
        });
      }
    }

    const seenKeys = new Set();
    const deduped = normalized.filter((m) => {
      const k = `${m.lineNum}\u0000${m.errorMessage}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
    normalized.length = 0;
    normalized.push(...deduped);

    const prevMarkers = getMarkers(fileId);
    if (
      prevMarkers.length === normalized.length &&
      prevMarkers.every((m, idx) => m.lineNum === normalized[idx].lineNum && m.errorMessage === normalized[idx].errorMessage)
    ) {
      return { changed: false, markers: prevMarkers };
    }

    clearFile(fileId);
    const added = [];
    for (const item of normalized) {
      const { marker } = addMarker(fileId, item.lineNum, item.errorMessage, {
        column: item.column,
        severity: item.severity
      });
      added.push(marker);
    }
    return { changed: true, markers: added };
  }

  function clearFile(fileId) {
    markersByFile.delete(resolveKey(fileId));
  }

  function dropFile(fileId, isFolder = false) {
    const key = resolveKey(fileId);
    markersByFile.delete(key);
    if (isFolder && typeof fileId === "string" && fileId) {
      const prefix = `${fileId}/`;
      for (const existingKey of [...markersByFile.keys()]) {
        if (existingKey.startsWith(prefix)) {
          markersByFile.delete(existingKey);
        }
      }
    }
  }

  function renamePaths(oldPath, newPath, isFolder) {
    for (const [markerKey, markerList] of [...markersByFile.entries()]) {
      if (markerKey === oldPath) {
        markersByFile.delete(markerKey);
        markersByFile.set(newPath, markerList);
      } else if (isFolder && markerKey.startsWith(`${oldPath}/`)) {
        markersByFile.delete(markerKey);
        markersByFile.set(`${newPath}${markerKey.slice(oldPath.length)}`, markerList);
      }
    }
  }

  function syncRuler(fileId, totalLines = 1) {
    if (!enableGlobalRuler) return;
    const list = markersByFile.get(resolveKey(fileId)) || [];
    renderErrorRuler(list, totalLines, onJump, onOpenDiagnosticsPanel);
  }

  function destroy() {
    markersByFile.clear();
    if (enableGlobalRuler) {
      renderErrorRuler([], 1, () => {}, null);
    }
  }

  return {
    getMarkers,
    getDiagnostics,
    addMarker,
    replaceLiveMarkers,
    clearFile,
    dropFile,
    renamePaths,
    syncRuler,
    destroy
  };
}
