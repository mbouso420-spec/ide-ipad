/**
 * Controlador del panel inferior integrado de Consola y Problemas para Studio IDE.
 * Espeja la salida multi-lenguaje de ejecución/compilación con redacción segura de secretos,
 * coordina la pestaña de Problemas con `diagnosticsPanel` y admite redimensionamiento táctil/teclado.
 */

import { CREDENTIALS_UPDATED_EVENT } from "../security/credentialGuard.js";
import {
  collectActiveKnownSecrets,
  formatSafeConsoleText
} from "./preview/previewConsolePanel.js";
import {
  parseConsoleErrorLocation,
  resolveErrorTargetFile
} from "../preview/consoleErrorParser.js";
import { readStoredValue, saveStoredValue } from "../utils/storage.js";
import { t } from "../i18n/i18n.js";

export const BOTTOM_DRAWER_HEIGHT_KEY = "ide.layout.bottomDrawerHeight";

const DRAWER_MIN_HEIGHT = 110;
const DRAWER_DEFAULT_HEIGHT = 210;
const DRAWER_MAX_HEIGHT_RATIO = 0.55;
const MAX_DRAWER_CONSOLE_LINES = 500;
const SYNTHETIC_COMPILER_FILE_RE = /^prog\.(?:c|cc|cpp|cxx|rs|go|java|cs|ts)$/i;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Inicializa el cajón inferior integrado de Consola y Problemas.
 *
 * @param {{
 *   drawerEl?: HTMLElement | null,
 *   resizerEl?: HTMLElement | null,
 *   tabConsoleEl?: HTMLElement | null,
 *   consoleBadgeEl?: HTMLElement | null,
 *   tabProblemsEl?: HTMLElement | null,
 *   problemsCountEl?: HTMLElement | null,
 *   btnRunEl?: HTMLElement | null,
 *   btnClearEl?: HTMLElement | null,
 *   btnCloseEl?: HTMLElement | null,
 *   paneConsoleEl?: HTMLElement | null,
 *   consoleMetaEl?: HTMLElement | null,
 *   consoleListEl?: HTMLElement | null,
 *   paneProblemsEl?: HTMLElement | null,
 *   diagnosticsPanel?: { open?: () => void, close?: () => void, isOpen?: () => boolean } | null,
 *   getWorkspaceSnapshot?: (() => { files?: Array<any>, activeFileId?: string | null, projectId?: string | null }) | null,
 *   onRun?: (() => void) | null,
 *   onClearDiagnostics?: (() => void) | null,
 *   onOpenFileAtLine?: ((filePath: string, line: number, column?: number) => void) | null,
 *   onGoToLine?: ((line: number) => void) | null,
 *   onAskAiFix?: ((payload: { filePath: string, line?: number, column?: number, message: string }) => void) | null,
 *   onStateChange?: ((state: {
 *     open: boolean,
 *     activeTab: "console" | "problems",
 *     unreadCount: number,
 *     errorCount: number,
 *     lineCount: number,
 *     problemsErrors: number,
 *     problemsWarnings: number
 *   }) => void) | null
 * }} [options]
 */
export function initBottomDrawer({
  drawerEl = typeof document !== "undefined" ? document.getElementById("editor-bottom-drawer") : null,
  resizerEl = typeof document !== "undefined" ? document.getElementById("resizer-bottom-drawer") : null,
  tabConsoleEl = typeof document !== "undefined" ? document.getElementById("drawer-tab-console") : null,
  consoleBadgeEl = typeof document !== "undefined" ? document.getElementById("drawer-console-badge") : null,
  tabProblemsEl = typeof document !== "undefined" ? document.getElementById("drawer-tab-problems") : null,
  problemsCountEl = typeof document !== "undefined" ? document.getElementById("drawer-problems-count") : null,
  btnRunEl = typeof document !== "undefined" ? document.getElementById("btn-drawer-run") : null,
  btnClearEl = typeof document !== "undefined" ? document.getElementById("btn-drawer-clear") : null,
  btnCloseEl = typeof document !== "undefined" ? document.getElementById("btn-drawer-close") : null,
  paneConsoleEl = typeof document !== "undefined" ? document.getElementById("drawer-pane-console") : null,
  consoleMetaEl = typeof document !== "undefined" ? document.getElementById("drawer-console-meta") : null,
  consoleListEl = typeof document !== "undefined" ? document.getElementById("drawer-console-list") : null,
  paneProblemsEl = typeof document !== "undefined" ? document.getElementById("drawer-pane-problems") : null,
  diagnosticsPanel = null,
  getWorkspaceSnapshot = null,
  onRun = null,
  onClearDiagnostics = null,
  onOpenFileAtLine = null,
  onGoToLine = null,
  onAskAiFix = null,
  onStateChange = null
} = {}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const passiveListenOpts = controller ? { passive: true, signal: controller.signal } : { passive: true };

  let opened = false;
  /** @type {"console" | "problems"} */
  let activeTab = "console";
  let lineCount = 0;
  let unreadCount = 0;
  let errorCount = 0;
  let problemsErrors = 0;
  let problemsWarnings = 0;
  let currentSourceFilePath = "";
  let destroyed = false;
  let syncingDiagnostics = false;
  let scrollRaf = 0;
  let dragRaf = 0;
  let cachedKnownSecrets = null;
  const actionMeta = new WeakMap();

  function getCachedKnownSecrets() {
    if (cachedKnownSecrets === null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
    return cachedKnownSecrets;
  }

  const refreshCachedKnownSecrets = () => {
    if (!destroyed && cachedKnownSecrets !== null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener(CREDENTIALS_UPDATED_EVENT, refreshCachedKnownSecrets, listenOpts);
    window.addEventListener("storage", refreshCachedKnownSecrets, listenOpts);
  }

  function getMaxDrawerHeight() {
    const parentH =
      drawerEl?.parentElement && typeof drawerEl.parentElement.getBoundingClientRect === "function"
        ? drawerEl.parentElement.getBoundingClientRect().height
        : 0;
    const viewportH =
      typeof window !== "undefined" &&
      typeof window.innerHeight === "number" &&
      Number.isFinite(window.innerHeight) &&
      window.innerHeight > 0
        ? window.innerHeight
        : 800;
    const basis = parentH > 200 ? parentH : viewportH;
    return Math.max(DRAWER_MIN_HEIGHT, Math.floor(basis * DRAWER_MAX_HEIGHT_RATIO));
  }

  function readSavedHeight() {
    const raw = Number(readStoredValue(BOTTOM_DRAWER_HEIGHT_KEY, ""));
    return Number.isFinite(raw) && raw > 0 ? raw : DRAWER_DEFAULT_HEIGHT;
  }

  function applyDrawerHeight(heightPx, { persist = false } = {}) {
    const maxH = getMaxDrawerHeight();
    const clamped = clamp(Math.round(heightPx), DRAWER_MIN_HEIGHT, maxH);
    if (drawerEl?.style) {
      drawerEl.style.height = `${clamped}px`;
    }
    if (typeof document !== "undefined") {
      document.documentElement?.style?.setProperty?.("--bottom-drawer-h", `${clamped}px`);
    }
    if (resizerEl && typeof resizerEl.setAttribute === "function") {
      resizerEl.setAttribute("aria-valuemin", String(DRAWER_MIN_HEIGHT));
      resizerEl.setAttribute("aria-valuemax", String(maxH));
      resizerEl.setAttribute("aria-valuenow", String(clamped));
    }
    if (persist) {
      saveStoredValue(BOTTOM_DRAWER_HEIGHT_KEY, String(clamped));
    }
    return clamped;
  }

  function cancelPendingScroll() {
    if (scrollRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(scrollRaf);
    }
    scrollRaf = 0;
  }

  function scheduleConsoleScrollBottom() {
    if (!consoleListEl || scrollRaf || destroyed) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        if (consoleListEl && !destroyed && (!document || !document.hidden)) {
          consoleListEl.scrollTop = consoleListEl.scrollHeight;
        }
      });
    } else {
      consoleListEl.scrollTop = consoleListEl.scrollHeight;
    }
  }

  function getState() {
    return {
      open: opened,
      activeTab,
      unreadCount,
      errorCount,
      lineCount,
      problemsErrors,
      problemsWarnings
    };
  }

  function notifyStateChange() {
    if (destroyed || typeof onStateChange !== "function") return;
    try {
      onStateChange(getState());
    } catch {
      // notificación opcional de estado
    }
  }

  function syncBadges() {
    if (consoleBadgeEl) {
      if (errorCount > 0) {
        consoleBadgeEl.hidden = false;
        consoleBadgeEl.textContent = String(errorCount);
        consoleBadgeEl.classList?.add?.("is-error", "has-errors");
      } else if (unreadCount > 0) {
        consoleBadgeEl.hidden = false;
        consoleBadgeEl.textContent = String(unreadCount);
        consoleBadgeEl.classList?.remove?.("is-error", "has-errors");
      } else {
        consoleBadgeEl.hidden = true;
        consoleBadgeEl.textContent = "";
        consoleBadgeEl.classList?.remove?.("is-error", "has-errors");
      }
    }

    if (problemsCountEl) {
      const total = problemsErrors + problemsWarnings;
      if (total > 0) {
        problemsCountEl.hidden = false;
        problemsCountEl.textContent = String(total);
        problemsCountEl.classList?.toggle?.("has-errors", problemsErrors > 0);
        problemsCountEl.classList?.toggle?.("has-warnings", problemsErrors === 0 && problemsWarnings > 0);
      } else {
        problemsCountEl.hidden = true;
        problemsCountEl.textContent = "0";
        problemsCountEl.classList?.remove?.("has-errors", "has-warnings");
      }
    }
  }

  function syncTabsUi() {
    const isConsole = activeTab === "console";
    if (tabConsoleEl) {
      tabConsoleEl.setAttribute?.("aria-selected", String(isConsole));
      tabConsoleEl.setAttribute?.("tabindex", isConsole ? "0" : "-1");
      tabConsoleEl.tabIndex = isConsole ? 0 : -1;
      tabConsoleEl.classList?.toggle?.("is-active", isConsole);
    }
    if (tabProblemsEl) {
      tabProblemsEl.setAttribute?.("aria-selected", String(!isConsole));
      tabProblemsEl.setAttribute?.("tabindex", isConsole ? "-1" : "0");
      tabProblemsEl.tabIndex = isConsole ? -1 : 0;
      tabProblemsEl.classList?.toggle?.("is-active", !isConsole);
    }
    if (btnClearEl) {
      btnClearEl.setAttribute?.(
        "aria-label",
        isConsole ? t("drawer.clearConsole.aria") : t("drawer.clearProblems.aria")
      );
      btnClearEl.setAttribute?.(
        "title",
        isConsole ? t("drawer.clearConsole.title") : t("drawer.clearProblems.title")
      );
    }
    if (paneConsoleEl) {
      paneConsoleEl.hidden = !isConsole;
    }
    if (paneProblemsEl) {
      paneProblemsEl.hidden = isConsole;
    }
  }

  function syncBodyDataset() {
    if (typeof document !== "undefined" && document.body?.dataset) {
      document.body.dataset.bottomDrawerOpen = String(opened);
    }
  }

  function open(tab) {
    if (destroyed) return false;
    if (tab === "problems" || tab === "console") {
      activeTab = tab;
    }
    opened = true;
    if (activeTab === "console") {
      unreadCount = 0;
    }

    if (drawerEl) {
      drawerEl.hidden = false;
    }
    applyDrawerHeight(readSavedHeight(), { persist: false });
    syncTabsUi();
    syncBodyDataset();

    if (diagnosticsPanel) {
      syncingDiagnostics = true;
      try {
        if (activeTab === "problems") {
          if (!diagnosticsPanel.isOpen?.()) {
            diagnosticsPanel.open?.();
          }
        } else if (diagnosticsPanel.isOpen?.()) {
          diagnosticsPanel.close?.();
        }
      } finally {
        syncingDiagnostics = false;
      }
    }

    if (activeTab === "console") {
      scheduleConsoleScrollBottom();
    }
    syncBadges();
    notifyStateChange();
    return true;
  }

  function close() {
    if (destroyed) return;
    opened = false;
    cancelPendingScroll();
    if (drawerEl) {
      drawerEl.hidden = true;
    }
    syncBodyDataset();

    if (diagnosticsPanel && diagnosticsPanel.isOpen?.()) {
      syncingDiagnostics = true;
      try {
        diagnosticsPanel.close?.();
      } finally {
        syncingDiagnostics = false;
      }
    }

    syncBadges();
    notifyStateChange();
  }

  function toggle(tab) {
    if (destroyed) return false;
    const requestedTab = tab === "problems" || tab === "console" ? tab : null;
    if (opened) {
      if (requestedTab && requestedTab !== activeTab) {
        return open(requestedTab);
      }
      close();
      return false;
    }
    return open(requestedTab || activeTab);
  }

  function syncDiagnosticsVisibility(diagOpened) {
    if (syncingDiagnostics || destroyed) return;
    if (diagOpened) {
      open("problems");
    } else if (opened && activeTab === "problems") {
      close();
    }
  }

  function clearConsole() {
    if (destroyed) return;
    cancelPendingScroll();
    if (consoleListEl) {
      consoleListEl.innerHTML = "";
    }
    lineCount = 0;
    unreadCount = 0;
    errorCount = 0;
    syncBadges();
    notifyStateChange();
  }

  function setProblemsCount(errors = 0, warnings = 0) {
    if (destroyed) return;
    problemsErrors = Math.max(0, Number(errors) || 0);
    problemsWarnings = Math.max(0, Number(warnings) || 0);
    syncBadges();
    notifyStateChange();
  }

  function buildErrorActions(normLevel, safeText, eventFilePath) {
    if (normLevel !== "error" && normLevel !== "warn") return null;
    const snap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
    const files = Array.isArray(snap?.files) ? snap.files : [];
    const activeFilePath = snap?.activeFileId || "";
    const fallbackPath = eventFilePath || currentSourceFilePath || activeFilePath || "";
    const parsed = parseConsoleErrorLocation(safeText, fallbackPath);
    const targetFile = resolveErrorTargetFile(files, parsed?.filePath || "", fallbackPath);
    const useSyntheticFallback =
      !targetFile &&
      Boolean(parsed?.filePath) &&
      SYNTHETIC_COMPILER_FILE_RE.test(parsed.filePath) &&
      Boolean(fallbackPath);
    const resolvedPath =
      targetFile?.path ||
      (useSyntheticFallback ? fallbackPath : (parsed?.filePath || fallbackPath || ""));
    const line = parsed && Number.isFinite(parsed.line) && parsed.line >= 1 ? parsed.line : null;
    const column = parsed && Number.isFinite(parsed.column) && parsed.column >= 1 ? parsed.column : null;

    const canJump = Boolean(line && (typeof onOpenFileAtLine === "function" || typeof onGoToLine === "function"));
    const canAskAi = normLevel === "error" && typeof onAskAiFix === "function";
    if (!canJump && !canAskAi) return null;

    const actionsEl = document.createElement("div");
    actionsEl.className = "preview-log-actions drawer-log-actions";

    if (canJump) {
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "preview-log-jump-btn drawer-log-jump-btn";
      const shortName = resolvedPath ? resolvedPath.split("/").pop() : "";
      jumpBtn.textContent = shortName
        ? t("drawer.jumpToFile", { path: shortName, line })
        : t("drawer.jumpToLine", { line });
      jumpBtn.setAttribute(
        "title",
        resolvedPath
          ? t("drawer.jumpToFile", { path: resolvedPath, line })
          : t("drawer.jumpToLine", { line })
      );
      actionMeta.set(jumpBtn, { filePath: resolvedPath, line, column: column || 1 });
      actionsEl.appendChild(jumpBtn);
    }

    if (canAskAi) {
      const aiBtn = document.createElement("button");
      aiBtn.type = "button";
      aiBtn.className = "preview-log-ai-btn drawer-log-ai-btn";
      aiBtn.textContent = t("drawer.aiFix");
      aiBtn.setAttribute("title", "Enviar este error al asistente IA para analizar y corregir");
      actionMeta.set(aiBtn, {
        filePath: resolvedPath,
        line: line || undefined,
        column: column || undefined,
        message: safeText
      });
      actionsEl.appendChild(aiBtn);
    }

    return actionsEl;
  }

  function handleConsoleEvent(evt) {
    if (destroyed || !evt || typeof evt !== "object") return;
    const type = String(evt.type || "").toLowerCase();
    const evtFilePath = typeof evt.filePath === "string" ? evt.filePath.trim() : "";
    if (evtFilePath) {
      currentSourceFilePath = evtFilePath;
    }

    if (type === "clear") {
      clearConsole();
      return;
    }

    if (type === "meta") {
      const rawMeta =
        typeof evt.text === "string" && evt.text.trim()
          ? evt.text.trim()
          : [evt.source, evtFilePath].filter((part) => typeof part === "string" && part.trim()).join(" · ");
      if (consoleMetaEl && rawMeta) {
        consoleMetaEl.textContent = formatSafeConsoleText(rawMeta, getCachedKnownSecrets());
      }
      return;
    }

    if (type !== "log") return;

    const rawLevel = String(evt.level || "log").trim().toLowerCase();
    const normLevel =
      rawLevel === "error" || rawLevel === "stderr"
        ? "error"
        : rawLevel === "warn" || rawLevel === "warning"
          ? "warn"
          : rawLevel === "info"
            ? "info"
            : "log";

    const safeText = formatSafeConsoleText(evt.text ?? "", getCachedKnownSecrets());

    if (consoleListEl) {
      while (consoleListEl.children.length >= MAX_DRAWER_CONSOLE_LINES && consoleListEl.firstElementChild) {
        consoleListEl.removeChild(consoleListEl.firstElementChild);
      }

      const item = document.createElement("div");
      item.className =
        normLevel === "error"
          ? "preview-log-item drawer-log-item is-error"
          : normLevel === "warn"
            ? "preview-log-item drawer-log-item is-warn"
            : normLevel === "info"
              ? "preview-log-item drawer-log-item is-info"
              : "preview-log-item drawer-log-item";

      const textSpan = document.createElement("span");
      textSpan.className = "preview-log-text drawer-log-text";
      textSpan.textContent = safeText;
      if (!(typeof Node === "function" && item instanceof Node)) {
        item.textContent = safeText;
      }
      item.appendChild(textSpan);

      const actionsEl = buildErrorActions(normLevel, safeText, evtFilePath);
      if (actionsEl) {
        item.appendChild(actionsEl);
      }

      consoleListEl.appendChild(item);
      if (opened && activeTab === "console") {
        scheduleConsoleScrollBottom();
      }
    }

    lineCount += 1;
    if (normLevel === "error") {
      errorCount += 1;
    }
    if (!opened || activeTab !== "console") {
      unreadCount += 1;
    }
    syncBadges();
    notifyStateChange();
  }

  function handleTabKeydown(currentTab, event) {
    if (destroyed || !event) return;
    const key = event.key;
    if (key === "ArrowRight" || key === "ArrowLeft") {
      event.preventDefault();
      const nextTab = currentTab === "console" ? "problems" : "console";
      open(nextTab);
      (nextTab === "console" ? tabConsoleEl : tabProblemsEl)?.focus?.();
    } else if (key === "Home") {
      event.preventDefault();
      open("console");
      tabConsoleEl?.focus?.();
    } else if (key === "End") {
      event.preventDefault();
      open("problems");
      tabProblemsEl?.focus?.();
    }
  }

  tabConsoleEl?.addEventListener?.("click", () => {
    open("console");
  }, listenOpts);

  tabConsoleEl?.addEventListener?.("keydown", (event) => {
    handleTabKeydown("console", event);
  }, listenOpts);

  tabProblemsEl?.addEventListener?.("click", () => {
    open("problems");
  }, listenOpts);

  tabProblemsEl?.addEventListener?.("keydown", (event) => {
    handleTabKeydown("problems", event);
  }, listenOpts);

  btnRunEl?.addEventListener?.("click", () => {
    if (!destroyed) {
      onRun?.();
    }
  }, listenOpts);

  btnClearEl?.addEventListener?.("click", () => {
    if (destroyed) return;
    if (activeTab === "problems" && typeof onClearDiagnostics === "function") {
      onClearDiagnostics();
    } else {
      clearConsole();
    }
  }, listenOpts);

  btnCloseEl?.addEventListener?.("click", () => {
    close();
  }, listenOpts);

  consoleListEl?.addEventListener?.("click", (event) => {
    if (destroyed) return;
    const jumpBtn = event.target?.closest?.(".drawer-log-jump-btn, .preview-log-jump-btn");
    if (jumpBtn) {
      const meta = actionMeta.get(jumpBtn);
      if (!meta) return;
      if (typeof onOpenFileAtLine === "function") {
        onOpenFileAtLine(meta.filePath, meta.line, meta.column || 1);
      } else if (typeof onGoToLine === "function" && meta.line > 0) {
        onGoToLine(meta.line);
      }
      return;
    }
    const aiBtn = event.target?.closest?.(".drawer-log-ai-btn, .preview-log-ai-btn");
    if (aiBtn) {
      const meta = actionMeta.get(aiBtn);
      if (!meta || typeof onAskAiFix !== "function") return;
      onAskAiFix({
        filePath: meta.filePath,
        line: meta.line,
        column: meta.column,
        message: meta.message
      });
    }
  }, listenOpts);

  drawerEl?.addEventListener?.("keydown", (event) => {
    if (event.key === "Escape" && opened && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      close();
      if (typeof document !== "undefined") {
        document.getElementById("btn-toggle-console")?.focus?.();
      }
    }
  }, listenOpts);

  // Redimensionamiento vertical con Pointer Events y teclado (ArrowUp/ArrowDown/Home/End)
  if (resizerEl && drawerEl) {
    let activePointerId = null;
    let dragStartY = 0;
    let dragStartHeight = DRAWER_DEFAULT_HEIGHT;
    let pendingClientY = null;
    let lastAppliedHeight = null;

    const flushDragRaf = () => {
      dragRaf = 0;
      if (pendingClientY !== null) {
        const delta = dragStartY - pendingClientY;
        pendingClientY = null;
        lastAppliedHeight = applyDrawerHeight(dragStartHeight + delta, { persist: false });
      }
    };

    const endDrag = (event) => {
      if (activePointerId === null) return;
      if (event && typeof event.pointerId === "number" && event.pointerId !== activePointerId) return;
      if (dragRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dragRaf);
        dragRaf = 0;
      }
      if (pendingClientY !== null) {
        const delta = dragStartY - pendingClientY;
        pendingClientY = null;
        lastAppliedHeight = applyDrawerHeight(dragStartHeight + delta, { persist: true });
      } else if (lastAppliedHeight !== null) {
        saveStoredValue(BOTTOM_DRAWER_HEIGHT_KEY, String(lastAppliedHeight));
      }
      try {
        resizerEl.releasePointerCapture?.(activePointerId);
      } catch {
        /* captura ya liberada */
      }
      activePointerId = null;
      lastAppliedHeight = null;
      resizerEl.classList?.remove?.("is-dragging");
      if (typeof document !== "undefined") {
        document.body?.classList?.remove?.("is-resizing-bottom-drawer");
      }
    };

    resizerEl.addEventListener("pointerdown", (event) => {
      if (destroyed || !opened) return;
      if (typeof event.button === "number" && event.button !== 0) return;
      event.preventDefault?.();
      activePointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      dragStartY = Number(event.clientY) || 0;
      const rect = typeof drawerEl.getBoundingClientRect === "function" ? drawerEl.getBoundingClientRect() : null;
      dragStartHeight = rect && rect.height > 0 ? rect.height : readSavedHeight();
      lastAppliedHeight = dragStartHeight;
      resizerEl.classList?.add?.("is-dragging");
      if (typeof document !== "undefined") {
        document.body?.classList?.add?.("is-resizing-bottom-drawer");
      }
      try {
        resizerEl.setPointerCapture?.(activePointerId);
      } catch {
        /* captura opcional */
      }
    }, listenOpts);

    resizerEl.addEventListener("pointermove", (event) => {
      if (activePointerId === null || destroyed) return;
      if (typeof event.pointerId === "number" && event.pointerId !== activePointerId) return;
      pendingClientY = Number(event.clientY) || 0;
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        if (!dragRaf) {
          dragRaf = window.requestAnimationFrame(flushDragRaf);
        }
      } else {
        flushDragRaf();
      }
    }, passiveListenOpts);

    resizerEl.addEventListener("pointerup", endDrag, passiveListenOpts);
    resizerEl.addEventListener("pointercancel", endDrag, passiveListenOpts);
    resizerEl.addEventListener("lostpointercapture", endDrag, passiveListenOpts);

    resizerEl.addEventListener("keydown", (event) => {
      if (destroyed || !opened) return;
      const step = 24;
      const current = readSavedHeight();
      if (event.key === "ArrowUp") {
        event.preventDefault();
        applyDrawerHeight(current + step, { persist: true });
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        applyDrawerHeight(current - step, { persist: true });
      } else if (event.key === "Home") {
        event.preventDefault();
        applyDrawerHeight(DRAWER_DEFAULT_HEIGHT, { persist: true });
      } else if (event.key === "End") {
        event.preventDefault();
        applyDrawerHeight(getMaxDrawerHeight(), { persist: true });
      }
    }, listenOpts);
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      if (!destroyed && opened) {
        applyDrawerHeight(readSavedHeight(), { persist: false });
      }
    }, passiveListenOpts);
  }

  syncTabsUi();
  syncBadges();
  syncBodyDataset();
  applyDrawerHeight(readSavedHeight(), { persist: false });

  return {
    open,
    close,
    toggle,
    switchTab: open,
    isOpen: () => opened,
    getActiveTab: () => activeTab,
    handleConsoleEvent,
    clearConsole,
    setProblemsCount,
    syncDiagnosticsVisibility,
    getState,
    destroy() {
      destroyed = true;
      opened = false;
      cancelPendingScroll();
      if (dragRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dragRaf);
        dragRaf = 0;
      }
      controller?.abort();
      cachedKnownSecrets = null;
      if (drawerEl) {
        drawerEl.hidden = true;
      }
      resizerEl?.classList?.remove?.("is-dragging");
      if (typeof document !== "undefined") {
        document.body?.classList?.remove?.("is-resizing-bottom-drawer");
        if (document.body?.dataset) {
          document.body.dataset.bottomDrawerOpen = "false";
        }
      }
    }
  };
}
