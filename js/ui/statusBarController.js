import { isBinaryFile } from "../storage/fileImport.js";
import { t } from "../i18n/i18n.js";

/**
 * Controlador de la barra de estado inferior, indicador de red, etiqueta de contexto del asistente
 * y sincronización del estado de botones de la barra de herramientas del editor.
 */
export function createStatusBarController({
  editor,
  getActiveFile,
  getActiveSelection,
  onDiagnosticsCountChange = null
}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;

  const contextStatusEl = document.getElementById("chat-context-status");
  const contextFileEl = document.getElementById("chat-context-filename");
  const btnUndo = document.getElementById("btn-editor-undo");
  const btnRedo = document.getElementById("btn-editor-redo");
  const btnSearch = document.getElementById("btn-editor-search");
  const btnWrap = document.getElementById("btn-editor-wrap");
  const btnMinimap = document.getElementById("btn-editor-minimap");
  const btnExportFile = document.getElementById("btn-export-file");
  const zoomReadoutEl = document.getElementById("editor-zoom-readout");

  const statusFilePathEl = document.getElementById("status-file-path");
  const statusFileLangEl = document.getElementById("status-file-lang");
  const statusCursorPosEl = document.getElementById("status-cursor-pos");
  const statusNetworkEl = document.getElementById("status-network-state");
  const statusDiagnosticsBtn = document.getElementById("status-diagnostics-btn");
  const statusDiagnosticsLabel = document.getElementById("status-diagnostics-label");
  const btnToggleConsole = document.getElementById("btn-toggle-console");

  let lastConsoleDrawerState = null;
  let lastDiagnosticsCounts = null;

  function setConsoleDrawerState({
    open = false,
    activeTab = "console",
    unreadCount = 0,
    errorCount = 0
  } = {}) {
    lastConsoleDrawerState = { open, activeTab, unreadCount, errorCount };
    if (!btnToggleConsole) return;
    const isOpen = Boolean(open);
    const unread = Math.max(0, Number(unreadCount) || 0);
    const errors = Math.max(0, Number(errorCount) || 0);

    btnToggleConsole.setAttribute("aria-expanded", String(isOpen));
    btnToggleConsole.classList?.toggle?.("is-active", isOpen);
    btnToggleConsole.classList?.toggle?.("has-errors", errors > 0);
    btnToggleConsole.classList?.toggle?.("has-unread", errors === 0 && unread > 0);
    if (btnToggleConsole.dataset) {
      btnToggleConsole.dataset.errorCount = String(errors);
      btnToggleConsole.dataset.unreadCount = String(unread);
      btnToggleConsole.dataset.activeTab = String(activeTab || "console");
    }

    let badgeEl = btnToggleConsole.querySelector?.("#status-console-badge, .status-console-badge") || null;
    if (!badgeEl && (errors > 0 || unread > 0) && typeof document !== "undefined") {
      badgeEl = document.createElement("span");
      badgeEl.className = "status-console-badge code-font";
      badgeEl.setAttribute("aria-hidden", "true");
      btnToggleConsole.appendChild(badgeEl);
    }
    if (badgeEl) {
      if (errors > 0) {
        badgeEl.hidden = false;
        badgeEl.textContent = String(errors);
        badgeEl.classList?.add?.("is-error", "has-errors");
      } else if (unread > 0) {
        badgeEl.hidden = false;
        badgeEl.textContent = String(unread);
        badgeEl.classList?.remove?.("is-error", "has-errors");
      } else {
        badgeEl.hidden = true;
        badgeEl.textContent = "";
        badgeEl.classList?.remove?.("is-error", "has-errors");
      }
    }

    const baseLabel = isOpen ? t("status.console.hide") : t("status.console.show");
    const suffix =
      errors > 0
        ? t("status.console.errorsSuffix", { count: errors })
        : unread > 0
          ? t("status.console.unreadSuffix", { count: unread })
          : "";
    btnToggleConsole.setAttribute("aria-label", `${baseLabel}${suffix}`);
  }

  function setDiagnosticsCount(errors = 0, warnings = 0) {
    lastDiagnosticsCounts = { errors, warnings };
    const errCount = Math.max(0, Number(errors) || 0);
    const warnCount = Math.max(0, Number(warnings) || 0);
    if (typeof onDiagnosticsCountChange === "function") {
      onDiagnosticsCountChange(errCount, warnCount);
    }
    if (!statusDiagnosticsBtn) return;
    if (errCount === 0 && warnCount === 0) {
      statusDiagnosticsBtn.hidden = true;
      statusDiagnosticsBtn.classList?.remove("has-errors", "has-warnings");
      if (statusDiagnosticsLabel) {
        statusDiagnosticsLabel.textContent = "0";
      }
      statusDiagnosticsBtn.setAttribute("aria-label", t("status.diagnostics.none"));
      return;
    }
    statusDiagnosticsBtn.hidden = false;
    statusDiagnosticsBtn.classList?.toggle("has-errors", errCount > 0);
    statusDiagnosticsBtn.classList?.toggle("has-warnings", errCount === 0 && warnCount > 0);
    if (statusDiagnosticsLabel) {
      statusDiagnosticsLabel.textContent = `✖ ${errCount}  ⚠ ${warnCount}`;
    }
    statusDiagnosticsBtn.setAttribute(
      "aria-label",
      t("status.diagnostics.summary", { errors: errCount, warnings: warnCount })
    );
  }

  function syncWordWrapPressed(enabled = editor?.isWordWrapEnabled?.()) {
    if (btnWrap && enabled !== undefined) {
      const val = String(Boolean(enabled));
      btnWrap.setAttribute("aria-checked", val);
      if (btnWrap.getAttribute?.("role") !== "menuitemcheckbox") {
        btnWrap.setAttribute("aria-pressed", val);
      } else {
        btnWrap.removeAttribute?.("aria-pressed");
      }
    }
  }

  function syncMinimapPressed(visible = editor?.isMinimapVisible?.()) {
    if (btnMinimap && visible !== undefined) {
      const val = String(Boolean(visible));
      btnMinimap.setAttribute("aria-checked", val);
      if (btnMinimap.getAttribute?.("role") !== "menuitemcheckbox") {
        btnMinimap.setAttribute("aria-pressed", val);
      } else {
        btnMinimap.removeAttribute?.("aria-pressed");
      }
    }
  }

  function syncZoomReadout(size = editor?.getFontSize?.()) {
    if (zoomReadoutEl && size !== undefined) {
      zoomReadoutEl.textContent = `${size}px`;
    }
  }

  function syncToolbarState() {
    syncWordWrapPressed();
    syncMinimapPressed();
    syncZoomReadout();
  }

  function setEditorToolbarDisabled(disabled, isBinary = false) {
    if (btnUndo) btnUndo.disabled = disabled || isBinary;
    if (btnRedo) btnRedo.disabled = disabled || isBinary;
    if (btnSearch) btnSearch.disabled = disabled || isBinary;
    if (btnExportFile) btnExportFile.disabled = disabled;
    if (btnWrap) btnWrap.disabled = disabled || isBinary;
    if (btnMinimap) btnMinimap.disabled = disabled || isBinary;
  }

  function updateNetworkIndicator() {
    if (!statusNetworkEl) return;
    const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
    statusNetworkEl.textContent = isOnline ? t("status.online") : t("status.offline");
    statusNetworkEl.classList.toggle("is-offline", !isOnline);
  }

  function updateStatusBar() {
    const activeFile = getActiveFile?.() || null;
    const activeSelection = getActiveSelection?.() || { lineCount: 0, cursorLine: 1, cursorCol: 1 };

    if (!activeFile) {
      if (statusFilePathEl) statusFilePathEl.textContent = t("status.noFile");
      if (statusFileLangEl) statusFileLangEl.textContent = "—";
      if (statusCursorPosEl) statusCursorPosEl.textContent = "—";
    } else if (isBinaryFile(activeFile)) {
      if (statusFilePathEl) statusFilePathEl.textContent = activeFile.path;
      if (statusFileLangEl) statusFileLangEl.textContent = activeFile.badge || "BIN";
      if (statusCursorPosEl) statusCursorPosEl.textContent = t("status.binary");
    } else {
      if (statusFilePathEl) statusFilePathEl.textContent = activeFile.path;
      if (statusFileLangEl) statusFileLangEl.textContent = activeFile.badge;
      const line = activeSelection.cursorLine || 1;
      const col = activeSelection.cursorCol || 1;
      const selSuffix =
        activeSelection.lineCount > 0 ? t("status.cursorSel", { count: activeSelection.lineCount }) : "";
      if (statusCursorPosEl) {
        statusCursorPosEl.textContent = `${t("status.cursor", { line, col })}${selSuffix}`;
      }
    }
    updateNetworkIndicator();
  }

  function updateAssistantContextLabel() {
    const activeFile = getActiveFile?.() || null;
    const activeSelection = getActiveSelection?.() || { lineCount: 0 };

    if (!activeFile) {
      if (contextStatusEl) contextStatusEl.textContent = t("status.context.noFile");
      if (contextFileEl) contextFileEl.textContent = t("common.none");
      return;
    }

    if (isBinaryFile(activeFile)) {
      if (contextStatusEl) contextStatusEl.textContent = t("status.context.binary");
      if (contextFileEl) contextFileEl.textContent = activeFile.shortName;
      return;
    }

    if (activeSelection.lineCount > 0) {
      const label =
        activeSelection.lineCount === 1
          ? t("status.context.oneLine")
          : t("status.context.manyLines", { count: activeSelection.lineCount });
      if (contextStatusEl) contextStatusEl.textContent = label;
    } else {
      if (contextStatusEl) contextStatusEl.textContent = t("status.context.reading");
    }

    if (contextFileEl) {
      contextFileEl.textContent = activeFile.shortName;
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", updateNetworkIndicator, listenOpts);
    window.addEventListener("offline", updateNetworkIndicator, listenOpts);
    window.addEventListener("studio:language-change", () => {
      updateStatusBar();
      updateAssistantContextLabel();
      if (lastConsoleDrawerState) {
        setConsoleDrawerState(lastConsoleDrawerState);
      }
      if (lastDiagnosticsCounts) {
        setDiagnosticsCount(lastDiagnosticsCounts.errors, lastDiagnosticsCounts.warnings);
      }
    }, listenOpts);
  }

  return {
    updateStatusBar,
    updateAssistantContextLabel,
    setDiagnosticsCount,
    setConsoleDrawerState,
    syncToolbarState,
    setEditorToolbarDisabled,
    syncWordWrapPressed,
    syncMinimapPressed,
    syncZoomReadout,
    destroy() {
      controller?.abort();
    }
  };
}
