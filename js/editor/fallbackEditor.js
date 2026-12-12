import { inferFileMeta } from "../storage/workspaceDb.js";
import { saveStoredValue } from "../utils/storage.js";
import { createMinimapController } from "./minimap.js";
import { computeSmartReplacement } from "./smartReplace.js";
import {
  getLanguageCompletions,
  getEditorCompletions,
  createAutocompleteBarController
} from "./autocompleteCatalog.js";
import { getIndentSize, getPathExtension } from "./languageConfig.js";
import { createErrorMarkersController } from "./errorMarkersController.js";
import {
  isLiveLintablePath,
  lintDocument,
  LIVE_LINT_DEBOUNCE_MS,
  MAX_LIVE_LINT_CHARS
} from "./liveLinter.js";

/**
 * Respaldo local ligero por si el usuario abre el IDE sin conexión antes del cacheo PWA
 * o en entornos de prueba sin CodeMirror 6.
 */
export function createFallbackEditor({
  mountEl,
  initialWrap,
  initialFontSize,
  initialHardwareKeyboard = true,
  prefKeys,
  clampFontSize,
  applyFontSize,
  applyHardwareKeyboardAttributes,
  wrapTextWithDelimiters,
  resolveProjectPathsList = null,
  bindImageDropAndPaste = null,
  isDocumentThemeLight = null,
  onDocChange,
  onSelectionChange,
  onDiagnosticsChange = null,
  onOpenDiagnosticsPanel = null,
  getProjectFilePaths = null,
  onImportDroppedImage = null,
  enableMinimap = true,
  isSplitInstance = false,
  enableGlobalRuler = !isSplitInstance,
  enableAutocomplete = !isSplitInstance,
  minimapParent = mountEl
}) {
  let wordWrap = initialWrap;
  let fontSize = initialFontSize;
  let hardwareKeyboard = initialHardwareKeyboard;
  let isLightTheme = typeof isDocumentThemeLight === "function" ? isDocumentThemeLight() : false;
  let activeFileId = null;
  let activeLang = "js";

  const MAX_HISTORY_FILES = isSplitInstance ? 4 : 15;
  const MAX_HISTORY_ENTRIES = 100;
  const MAX_LARGE_DOC_HISTORY_ENTRIES = 15;
  const LARGE_DOC_HISTORY_THRESHOLD = 500000;
  const HISTORY_COALESCE_MS = 400;
  const historyByFile = new Map();

  function getHistoryLimitForValue(val) {
    return typeof val === "string" && val.length > LARGE_DOC_HISTORY_THRESHOLD
      ? MAX_LARGE_DOC_HISTORY_ENTRIES
      : MAX_HISTORY_ENTRIES;
  }

  function touchHistoryEntry(fileId, entry) {
    if (!fileId || !entry) return;
    if (historyByFile.has(fileId)) {
      historyByFile.delete(fileId);
    } else if (historyByFile.size >= MAX_HISTORY_FILES) {
      for (const candidateKey of historyByFile.keys()) {
        if (candidateKey !== activeFileId && candidateKey !== fileId) {
          historyByFile.delete(candidateKey);
          break;
        }
      }
    }
    historyByFile.set(fileId, entry);
  }

  function ensureFileHistory(fileId, value, start = 0, end = start) {
    if (!fileId) return null;
    const safeVal = String(value ?? "");
    const existing = historyByFile.get(fileId);
    if (existing) {
      touchHistoryEntry(fileId, existing);
      if (existing.current.value !== safeVal) {
        existing.undo.length = 0;
        existing.redo.length = 0;
        existing.current = { value: safeVal, start, end };
        existing.lastInputAt = 0;
      }
      return existing;
    }
    const created = {
      undo: [],
      redo: [],
      current: { value: safeVal, start, end },
      lastInputAt: 0
    };
    touchHistoryEntry(fileId, created);
    return created;
  }

  function recordHistoryChange(nextValue, { isolate = false, prevStart = null, prevEnd = null } = {}) {
    if (!activeFileId) return;
    const safeNext = String(nextValue ?? "");
    const nextStart = textarea.selectionStart ?? safeNext.length;
    const nextEnd = textarea.selectionEnd ?? nextStart;
    let entry = historyByFile.get(activeFileId);
    if (!entry) {
      entry = ensureFileHistory(activeFileId, safeNext, nextStart, nextEnd);
      return;
    }
    touchHistoryEntry(activeFileId, entry);
    if (entry.current.value === safeNext) {
      entry.current.start = nextStart;
      entry.current.end = nextEnd;
      return;
    }

    const now = Date.now();
    const prevSnapshot = {
      value: entry.current.value,
      start: prevStart !== null ? prevStart : entry.current.start,
      end: prevEnd !== null ? prevEnd : entry.current.end
    };
    const canCoalesce =
      !isolate &&
      entry.undo.length > 0 &&
      entry.lastInputAt > 0 &&
      (now - entry.lastInputAt) < HISTORY_COALESCE_MS &&
      Math.abs(safeNext.length - prevSnapshot.value.length) <= 1 &&
      !(nextStart > 0 && safeNext.charCodeAt(nextStart - 1) === 10);

    if (!canCoalesce) {
      entry.undo.push(prevSnapshot);
      const maxEntries = getHistoryLimitForValue(safeNext);
      if (entry.undo.length > maxEntries) {
        entry.undo.splice(0, entry.undo.length - maxEntries);
      }
    }
    entry.redo.length = 0;
    entry.current = { value: safeNext, start: nextStart, end: nextEnd };
    entry.lastInputAt = isolate ? 0 : now;
  }

  function dropHistoryForPath(fileId, isFolder = false) {
    historyByFile.delete(fileId);
    if (isFolder && typeof fileId === "string" && fileId) {
      const prefix = `${fileId}/`;
      for (const key of [...historyByFile.keys()]) {
        if (key.startsWith(prefix)) {
          historyByFile.delete(key);
        }
      }
    }
  }

  function renameHistoryPaths(oldPath, newPath, isFolder = false) {
    const moves = [];
    for (const [key, entry] of historyByFile.entries()) {
      if (key === oldPath) {
        moves.push([key, newPath, entry]);
      } else if (isFolder && key.startsWith(`${oldPath}/`)) {
        moves.push([key, `${newPath}${key.slice(oldPath.length)}`, entry]);
      }
    }
    for (const [fromKey, toKey, entry] of moves) {
      historyByFile.delete(fromKey);
      touchHistoryEntry(toKey, entry);
    }
  }

  function applyHistorySnapshot(snapshot) {
    const nextVal = snapshot.value;
    const clampedStart = Math.min(Math.max(0, snapshot.start ?? 0), nextVal.length);
    const clampedEnd = Math.min(Math.max(clampedStart, snapshot.end ?? clampedStart), nextVal.length);
    textarea.value = nextVal;
    try {
      textarea.setSelectionRange(clampedStart, clampedEnd);
    } catch (_) {
      /* entorno sin soporte */
    }
    fallbackAutocompleteBar.hide();
    notifyDocEdited(nextVal);
    fallbackMinimap?.render({ debounced: true });
    emitSel();
  }

  function triggerUndo() {
    textarea.focus();
    const entry = activeFileId ? historyByFile.get(activeFileId) : null;
    if (entry) {
      if (entry.undo.length === 0) return false;
      const maxEntries = getHistoryLimitForValue(textarea.value);
      entry.redo.push({
        value: textarea.value,
        start: textarea.selectionStart ?? 0,
        end: textarea.selectionEnd ?? 0
      });
      if (entry.redo.length > maxEntries) {
        entry.redo.splice(0, entry.redo.length - maxEntries);
      }
      const prev = entry.undo.pop();
      entry.current = { value: prev.value, start: prev.start, end: prev.end };
      entry.lastInputAt = 0;
      applyHistorySnapshot(prev);
      return true;
    }
    if (!activeFileId) {
      document.execCommand?.("undo");
    }
    return false;
  }

  function triggerRedo() {
    textarea.focus();
    const entry = activeFileId ? historyByFile.get(activeFileId) : null;
    if (entry) {
      if (entry.redo.length === 0) return false;
      const maxEntries = getHistoryLimitForValue(textarea.value);
      entry.undo.push({
        value: textarea.value,
        start: textarea.selectionStart ?? 0,
        end: textarea.selectionEnd ?? 0
      });
      if (entry.undo.length > maxEntries) {
        entry.undo.splice(0, entry.undo.length - maxEntries);
      }
      const next = entry.redo.pop();
      entry.current = { value: next.value, start: next.start, end: next.end };
      entry.lastInputAt = 0;
      applyHistorySnapshot(next);
      return true;
    }
    if (!activeFileId) {
      document.execCommand?.("redo");
    }
    return false;
  }

  function resolveProjectPaths() {
    return typeof resolveProjectPathsList === "function"
      ? resolveProjectPathsList(getProjectFilePaths)
      : null;
  }

  const textarea = document.createElement("textarea");
  textarea.className = "editor-fallback-surface";
  textarea.spellcheck = false;
  textarea.autocapitalize = "off";
  textarea.autocomplete = "off";
  textarea.setAttribute("aria-label", "Editor de código");
  applyHardwareKeyboardAttributes(hardwareKeyboard, textarea, !isSplitInstance);
  textarea.wrap = wordWrap ? "soft" : "off";
  if (mountEl) {
    mountEl.innerHTML = "";
    mountEl.appendChild(textarea);
  }

  // Caché ligero de líneas para navegación/errores y muestreo directo sin split masivo para el minimapa
  let cachedLineText = null;
  let cachedLines = [];
  function getFallbackLines() {
    const val = textarea ? textarea.value : "";
    if (cachedLineText !== val) {
      cachedLineText = val;
      cachedLines = val.split("\n");
    }
    return cachedLines;
  }

  function sampleFallbackDocLines(maxSamples) {
    const val = textarea ? textarea.value : "";
    const len = val.length;
    if (!len) return { totalLines: 1, samples: [] };
    let totalLines = 1;
    for (let pos = val.indexOf("\n"); pos !== -1; pos = val.indexOf("\n", pos + 1)) {
      totalLines += 1;
    }
    const targetSamples = Math.max(1, Math.min(totalLines, Number(maxSamples) || 200));
    const step = totalLines > targetSamples * 2 ? Math.max(1, Math.floor(totalLines / targetSamples)) : 1;
    const samples = [];
    let lineIdx = 0;
    let lineStart = 0;
    while (lineStart <= len) {
      const nlIdx = val.indexOf("\n", lineStart);
      const lineEnd = nlIdx === -1 ? len : nlIdx;
      if (lineIdx % step === 0) {
        const textEnd = lineEnd > lineStart && val.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
        samples.push({ index: lineIdx, text: val.slice(lineStart, textEnd) });
      }
      if (nlIdx === -1) break;
      lineStart = nlIdx + 1;
      lineIdx += 1;
    }
    return { totalLines, samples };
  }

  const fallbackMinimap = enableMinimap
    ? createMinimapController({
        mountEl: minimapParent || mountEl,
        sampleDocLines: sampleFallbackDocLines,
        getViewport: () => {
          if (textarea) {
            return {
              top: textarea.scrollTop,
              height: textarea.clientHeight,
              totalHeight: textarea.scrollHeight
            };
          }
          return { top: 0, height: 100, totalHeight: 100 };
        },
        onScrollToRatio: (ratio) => {
          if (textarea) {
            textarea.scrollTop = ratio * (textarea.scrollHeight - textarea.clientHeight);
          }
        }
      })
    : null;

  const fallbackAutocompleteBar = createAutocompleteBarController({
    mountEl,
    enabled: enableAutocomplete,
    sharedGlobalBar: enableAutocomplete,
    onAccept(item, wordRange) {
      const prevStart = textarea.selectionStart ?? 0;
      const prevEnd = textarea.selectionEnd ?? prevStart;
      const docLen = textarea.value.length;
      const from = Math.min(Math.max(0, wordRange.from), docLen);
      const to = Math.min(Math.max(from, wordRange.to), docLen);
      const insertText = item.apply || item.label;
      textarea.focus();
      textarea.setRangeText(insertText, from, to, "end");
      const newPos = from + insertText.length;
      textarea.setSelectionRange(newPos, newPos);
      fallbackAutocompleteBar.hide();
      recordHistoryChange(textarea.value, { isolate: true, prevStart, prevEnd });
      notifyDocEdited(textarea.value);
      fallbackMinimap?.render();
      emitSel();
    }
  });

  function refreshFallbackAutocomplete() {
    if (!enableAutocomplete) return;
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    if (start !== end) {
      fallbackAutocompleteBar.hide();
      return;
    }
    const resolved = getEditorCompletions({
      lang: activeLang,
      docText: textarea.value,
      cursorOffset: end,
      projectPaths: resolveProjectPaths(),
      activeFilePath: activeFileId || "",
      limit: 6,
      explicit: false
    });
    if (resolved.items.length === 0) {
      fallbackAutocompleteBar.hide();
      return;
    }
    fallbackAutocompleteBar.update(resolved.items, {
      word: resolved.word,
      from: resolved.from,
      to: resolved.to
    });
  }

  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenerOpts = listenerController ? { signal: listenerController.signal } : undefined;

  function setThemeMode(isLight) {
    isLightTheme = Boolean(isLight);
    fallbackMinimap?.render();
    return isLightTheme;
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (isDestroyed || !document.hidden) return;
      cancelLiveLint();
      for (const cachedKey of [...historyByFile.keys()]) {
        if (cachedKey !== activeFileId) {
          historyByFile.delete(cachedKey);
        }
      }
    }, listenerOpts);
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio-theme-changed", (event) => {
      if (isDestroyed) return;
      const nextIsLight =
        typeof event?.detail?.isLight === "boolean"
          ? event.detail.isLight
          : (typeof isDocumentThemeLight === "function" ? isDocumentThemeLight() : false);
      setThemeMode(nextIsLight);
    }, listenerOpts);
  }

  bindImageDropAndPaste?.({
    targetEl: textarea,
    mountEl,
    listenerOpts,
    onImportDroppedImage,
    getActiveFileId: () => activeFileId,
    getActiveLang: () => activeLang,
    isReady: () => !isDestroyed,
    onInsertText: (snippet) => insertInTextarea(snippet, 0)
  });

  function notifyDocEdited(nextValue) {
    if (activeFileId) {
      onDocChange?.(activeFileId, nextValue);
      if (isLiveLintablePath(activeFileId)) {
        scheduleLiveLint(activeFileId);
      } else if (errorMarkers.getMarkers(activeFileId).length > 0) {
        clearErrorMarkers();
      }
    }
  }

  textarea.addEventListener("scroll", () => {
    fallbackMinimap?.updateSlider();
  }, { passive: true, ...(listenerController ? { signal: listenerController.signal } : {}) });

  textarea.addEventListener("input", () => {
    recordHistoryChange(textarea.value, { isolate: false });
    notifyDocEdited(textarea.value);
    fallbackMinimap?.render({ debounced: true });
    refreshFallbackAutocomplete();
    emitSel();
  }, listenerOpts);

  const emitSel = () => {
    const val = textarea.value;
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    const lastNl = end > 0 ? val.lastIndexOf("\n", end - 1) : -1;
    let cursorLine = 1;
    for (let i = 0; i <= lastNl; i++) {
      if (val.charCodeAt(i) === 10) cursorLine += 1;
    }
    const cursorCol = lastNl === -1 ? end + 1 : end - lastNl;

    if (start === end) {
      onSelectionChange({ text: "", lineCount: 0, cursorLine, cursorCol });
      return;
    }
    const text = val.slice(start, end);
    let selLines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) selLines += 1;
    }
    onSelectionChange({ text, lineCount: selLines, cursorLine, cursorCol });
  };

  textarea.addEventListener("select", emitSel, listenerOpts);
  textarea.addEventListener("keyup", emitSel, listenerOpts);
  textarea.addEventListener("mouseup", emitSel, listenerOpts);
  textarea.addEventListener("click", emitSel, listenerOpts);

  textarea.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const lowerKey = String(event.key || "").toLowerCase();
      if (lowerKey === "z" && !event.shiftKey) {
        event.preventDefault();
        triggerUndo();
        return;
      }
      if ((lowerKey === "z" && event.shiftKey) || (lowerKey === "y" && !event.shiftKey)) {
        event.preventDefault();
        triggerRedo();
        return;
      }
    }
    if (event.key === "Tab") {
      event.preventDefault();
      if (!fallbackAutocompleteBar.isOpen()) {
        refreshFallbackAutocomplete();
      }
      if (fallbackAutocompleteBar.isOpen() && fallbackAutocompleteBar.acceptCurrent()) {
        return;
      }
      const spaces = " ".repeat(getIndentSize(activeLang));
      insertInTextarea(spaces, 0);
      return;
    }
    if (event.key === "Escape" && fallbackAutocompleteBar.isOpen()) {
      event.preventDefault();
      fallbackAutocompleteBar.hide();
    }
  }, listenerOpts);

  function insertInTextarea(text, cursorBack = 0) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    textarea.focus();
    if (start !== end && cursorBack > 0 && cursorBack < text.length) {
      const selected = textarea.value.slice(start, end);
      const wrapped = wrapTextWithDelimiters(text, selected, cursorBack);
      textarea.setRangeText(wrapped.text, start, end, "select");
      textarea.setSelectionRange(start + wrapped.selectFrom, start + wrapped.selectTo);
    } else {
      textarea.setRangeText(text, start, end, "end");
      const pos = Math.max(0, start + text.length - cursorBack);
      textarea.setSelectionRange(pos, pos);
    }
    recordHistoryChange(textarea.value, { isolate: true, prevStart: start, prevEnd: end });
    notifyDocEdited(textarea.value);
    fallbackMinimap?.render({ debounced: true });
    refreshFallbackAutocomplete();
    emitSel();
  }

  function getLineStartOffset(lineNo) {
    const lines = getFallbackLines();
    const boundedLine = Math.max(1, Math.min(lineNo, lines.length));
    let offset = 0;
    for (let i = 0; i < boundedLine - 1; i++) {
      offset += lines[i].length + 1;
    }
    return { offset, boundedLine };
  }

  function goToFallbackLine(lineNo) {
    const target = Math.max(1, parseInt(lineNo, 10) || 1);
    const { offset, boundedLine } = getLineStartOffset(target);
    textarea.focus();
    textarea.setSelectionRange(offset, offset);
    const approxLineHeight = 20;
    const targetScroll = Math.max(0, (boundedLine - 3) * approxLineHeight);
    if (typeof textarea.scrollTo === "function") {
      textarea.scrollTo({ top: targetScroll, behavior: "smooth" });
    } else {
      textarea.scrollTop = targetScroll;
    }
    emitSel();
  }

  const errorMarkers = createErrorMarkersController({
    enableGlobalRuler,
    onJump: goToFallbackLine,
    onOpenDiagnosticsPanel
  });

  let liveLintTimer = null;
  let liveLintSeq = 0;
  let isDestroyed = false;

  function notifyDiagnosticsChange(fileId = activeFileId) {
    if (typeof onDiagnosticsChange !== "function") return;
    const diags = fileId ? errorMarkers.getDiagnostics(fileId) : [];
    onDiagnosticsChange(diags, fileId || "");
  }

  function cancelLiveLint() {
    liveLintSeq += 1;
    if (liveLintTimer) {
      clearTimeout(liveLintTimer);
      liveLintTimer = null;
    }
  }

  function setLiveMarkers(fileId, issues = []) {
    if (!fileId || fileId !== activeFileId) return;
    const { changed } = errorMarkers.replaceLiveMarkers(fileId, issues);
    if (!changed) return;
    syncFallbackErrorRuler();
    notifyDiagnosticsChange(fileId);
  }

  function scheduleLiveLint(targetFileId = activeFileId, delayMs = LIVE_LINT_DEBOUNCE_MS) {
    cancelLiveLint();
    if (isDestroyed || !targetFileId || !isLiveLintablePath(targetFileId)) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const seq = liveLintSeq;
    liveLintTimer = setTimeout(async () => {
      liveLintTimer = null;
      if (isDestroyed || seq !== liveLintSeq || targetFileId !== activeFileId) return;
      if (typeof document !== "undefined" && document.hidden) return;
      const docText = textarea.value || "";
      if (docText.length > MAX_LIVE_LINT_CHARS) return;
      try {
        const issues = await lintDocument(targetFileId, docText, {
          projectPaths: resolveProjectPaths()
        });
        if (isDestroyed || seq !== liveLintSeq || targetFileId !== activeFileId) return;
        setLiveMarkers(targetFileId, issues);
      } catch (_) {
        /* diagnóstico en vivo nunca debe interrumpir al usuario */
      }
    }, delayMs);
    if (typeof liveLintTimer?.unref === "function") liveLintTimer.unref();
  }

  function syncFallbackErrorRuler() {
    const markers = errorMarkers.getMarkers(activeFileId);
    if (markers.length > 0) {
      const last = markers[markers.length - 1];
      textarea.classList.add("has-error");
      textarea.title = `Línea ${last.lineNum}: ${last.errorMessage}`;
    } else {
      textarea.classList.remove("has-error");
      textarea.title = "";
    }
    errorMarkers.syncRuler(activeFileId, Math.max(1, getFallbackLines().length));
  }

  function clearErrorMarkers() {
    errorMarkers.clearFile(activeFileId);
    syncFallbackErrorRuler();
    notifyDiagnosticsChange(activeFileId);
  }

  function setHardwareKeyboardMode(nextState) {
    hardwareKeyboard = Boolean(nextState);
    saveStoredValue(prefKeys.hardwareKeyboard, String(hardwareKeyboard));
    applyHardwareKeyboardAttributes(hardwareKeyboard, textarea, !isSplitInstance);
    return hardwareKeyboard;
  }

  function replaceSelection(text, contextHint = null) {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    if (start < end) {
      insertInTextarea(text, 0);
      return;
    }
    const before = textarea.value.slice(0, end);
    const lastNl = before.lastIndexOf("\n");
    const cursorLine = lastNl === -1 ? 1 : before.split("\n").length;
    const smart = computeSmartReplacement(textarea.value, text, {
      cursorLine,
      selectionFrom: start,
      selectionTo: end,
      contextHint
    });
    if (smart.mode === "full") {
      textarea.value = smart.insertedText;
      textarea.setSelectionRange(0, 0);
    } else {
      textarea.value = smart.text;
      textarea.setSelectionRange(smart.from, smart.from + smart.insertedText.length);
    }
    recordHistoryChange(textarea.value, { isolate: true, prevStart: start, prevEnd: end });
    notifyDocEdited(textarea.value);
    fallbackMinimap?.render({ debounced: true });
    emitSel();
  }

  function replaceEntireDocument(text, { preserveCursorLine = false } = {}) {
    const prevStart = textarea.selectionStart ?? 0;
    const prevEnd = textarea.selectionEnd ?? prevStart;
    let prevLine = 1;
    if (preserveCursorLine) {
      prevLine = textarea.value.slice(0, prevStart).split("\n").length;
    }
    const nextText = String(text ?? "");
    textarea.value = nextText;
    const nextOffset = preserveCursorLine && prevLine > 1 ? getLineStartOffset(prevLine).offset : 0;
    textarea.setSelectionRange(nextOffset, nextOffset);
    recordHistoryChange(nextText, { isolate: true, prevStart, prevEnd });
    notifyDocEdited(nextText);
    fallbackMinimap?.render({ debounced: true });
    emitSel();
  }

  function resolveFallbackLang(fileId, explicitLang = "") {
    const baseLang = explicitLang || inferFileMeta(fileId).lang || "js";
    if (baseLang === "js" && fileId) {
      const ext = getPathExtension(fileId);
      if (ext === "tsx") return "tsx";
      if (ext === "jsx") return "jsx";
    }
    return baseLang;
  }

  function clearActiveFile() {
    cancelLiveLint();
    clearErrorMarkers();
    activeFileId = null;
    textarea.value = "";
    fallbackAutocompleteBar.hide();
    notifyDiagnosticsChange(null);
    fallbackMinimap?.render();
    fallbackMinimap?.updateSlider();
    onSelectionChange?.({ text: "", lineCount: 0, cursorLine: 1, cursorCol: 1 });
  }

  return {
    openFile(file) {
      if (!file || file.isBinary || file.encoding === "base64") {
        return;
      }
      activeFileId = file.id;
      activeLang = resolveFallbackLang(file.id, file.lang);
      if (mountEl && !mountEl.contains(textarea)) {
        mountEl.appendChild(textarea);
      }
      const nextContent = String(file.content ?? "");
      textarea.value = nextContent;
      ensureFileHistory(file.id, nextContent, 0, 0);
      fallbackAutocompleteBar.hide();
      syncFallbackErrorRuler();
      notifyDiagnosticsChange(file.id);
      fallbackMinimap?.render();
      fallbackMinimap?.updateSlider();
      onSelectionChange?.({ text: "", lineCount: 0, cursorLine: 1, cursorCol: 1 });
      if (isLiveLintablePath(file.id)) {
        scheduleLiveLint(file.id, 180);
      } else {
        cancelLiveLint();
      }
    },
    clearActiveFile,
    dropFileState(fileId, isFolder = false) {
      dropHistoryForPath(fileId, isFolder);
      errorMarkers.dropFile(fileId, isFolder);
      const affectsActive =
        activeFileId === fileId ||
        Boolean(isFolder && typeof fileId === "string" && fileId && activeFileId?.startsWith(`${fileId}/`));
      if (affectsActive) {
        clearActiveFile();
      }
    },
    purgeViewDocument() {
      fallbackAutocompleteBar.hide();
      textarea.value = "";
      cachedLineText = null;
      cachedLines = [];
      fallbackMinimap?.render();
      fallbackMinimap?.updateSlider();
    },
    renameFileStates(oldPath, newPath, isFolder) {
      renameHistoryPaths(oldPath, newPath, isFolder);
      errorMarkers.renamePaths(oldPath, newPath, isFolder);
      if (!activeFileId) return;
      if (activeFileId === oldPath) {
        activeFileId = newPath;
      } else if (isFolder && activeFileId.startsWith(`${oldPath}/`)) {
        activeFileId = `${newPath}${activeFileId.slice(oldPath.length)}`;
      } else {
        return;
      }
      activeLang = resolveFallbackLang(activeFileId);
      if (isLiveLintablePath(activeFileId)) {
        scheduleLiveLint(activeFileId, 180);
      } else {
        cancelLiveLint();
      }
      syncFallbackErrorRuler();
      notifyDiagnosticsChange(activeFileId);
    },
    insertAtCursor: insertInTextarea,
    replaceSelection,
    replaceEntireDocument,
    addErrorMarker(lineNum, errorMessage, meta = null) {
      const { marker } = errorMarkers.addMarker(activeFileId, lineNum, errorMessage, meta);
      if (meta?.jumpToLine !== false) {
        const { offset } = getLineStartOffset(marker.lineNum);
        textarea.setSelectionRange(offset, offset);
      }
      syncFallbackErrorRuler();
      notifyDiagnosticsChange(activeFileId);
    },
    clearErrorMarkers,
    getErrorMarkers() {
      return errorMarkers.getMarkers(activeFileId);
    },
    goToLine: goToFallbackLine,
    triggerUndo,
    triggerRedo,
    triggerSearch() {
      textarea.focus();
    },
    toggleWordWrap() {
      wordWrap = !wordWrap;
      textarea.wrap = wordWrap ? "soft" : "off";
      saveStoredValue(prefKeys.wordWrap, String(wordWrap));
      return wordWrap;
    },
    isWordWrapEnabled: () => wordWrap,
    stepFontSize(delta) {
      fontSize = clampFontSize(fontSize + delta);
      saveStoredValue(prefKeys.fontSize, String(fontSize));
      applyFontSize(fontSize);
      return fontSize;
    },
    getFontSize: () => fontSize,
    toggleMinimap: (force) => fallbackMinimap?.toggle(force),
    isMinimapVisible: () => (fallbackMinimap ? fallbackMinimap.isVisible() : false),
    setThemeMode,
    isLightThemeMode: () => isLightTheme,
    setHardwareKeyboardMode,
    toggleHardwareKeyboardMode() {
      return setHardwareKeyboardMode(!hardwareKeyboard);
    },
    isHardwareKeyboardMode: () => hardwareKeyboard,
    getActiveFileId: () => activeFileId,
    getValue: () => (textarea ? textarea.value : ""),
    getCompletions: (prefix) => {
      if (prefix === undefined) {
        return getEditorCompletions({
          lang: activeLang,
          docText: textarea.value,
          cursorOffset: textarea.selectionEnd ?? textarea.value.length,
          projectPaths: resolveProjectPaths(),
          activeFilePath: activeFileId || "",
          limit: 8,
          explicit: true
        }).items;
      }
      return getLanguageCompletions(activeLang, prefix, textarea.value);
    },
    acceptTopCompletion: () => {
      if (!fallbackAutocompleteBar.isOpen()) {
        refreshFallbackAutocomplete();
      }
      return fallbackAutocompleteBar.acceptCurrent();
    },
    syncDoc: (fileId, newContent) => {
      if (activeFileId === fileId && textarea) {
        if (textarea.value !== newContent) {
          const prevStart = Math.min(textarea.selectionStart ?? 0, newContent.length);
          const prevEnd = Math.min(textarea.selectionEnd ?? prevStart, newContent.length);
          const prevScrollTop = textarea.scrollTop;
          textarea.value = newContent;
          const entry = historyByFile.get(fileId);
          if (entry) {
            entry.current = { value: newContent, start: prevStart, end: prevEnd };
            entry.lastInputAt = 0;
          }
          try {
            textarea.setSelectionRange(prevStart, prevEnd);
          } catch (_) {
            /* entorno sin soporte */
          }
          textarea.scrollTop = prevScrollTop;
          fallbackMinimap?.render({ debounced: true });
          if (isLiveLintablePath(fileId)) {
            scheduleLiveLint(fileId);
          } else if (errorMarkers.getMarkers(fileId).length > 0) {
            clearErrorMarkers();
          }
        }
      } else {
        const cached = historyByFile.get(fileId);
        if (cached && cached.current.value !== newContent) {
          historyByFile.delete(fileId);
        }
      }
    },
    focus: () => textarea?.focus(),
    destroy() {
      isDestroyed = true;
      cancelLiveLint();
      listenerController?.abort();
      errorMarkers.destroy();
      fallbackAutocompleteBar.destroy();
      fallbackMinimap?.destroy?.();
      historyByFile.clear();
      cachedLineText = null;
      cachedLines = [];
      textarea.value = "";
      if (mountEl) mountEl.innerHTML = "";
      activeFileId = null;
    }
  };
}
