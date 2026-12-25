import { keyboardRouter } from "./keyboardRouter.js";
import { readStoredBool, readStoredValue, saveStoredValue } from "../utils/storage.js";
import { t } from "../i18n/i18n.js";

const STORAGE_KEYS = {
  leftOpen: "ide.layout.leftOpen",
  rightOpen: "ide.layout.rightOpen",
  leftWidth: "ide.layout.leftWidth",
  rightWidth: "ide.layout.rightWidth"
};

const COMPACT_MEDIA = "(max-width: 73.99rem)";

/**
 * Inicializa el sistema de layout híbrido de 3 paneles (islas acopladas en ancho / drawers flotantes en Stage Manager o vertical),
 * divisores táctiles, atajos de teclado, gestos swipe de cierre y ajuste al teclado virtual de iPadOS.
 */
export function initLayoutController({ onLeftPanelVisibilityChange, onRightPanelVisibilityChange } = {}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const signal = controller?.signal;
  const listenOpts = signal ? { signal } : undefined;
  const passiveOpts = signal ? { passive: true, signal } : { passive: true };

  const mqCompact = window.matchMedia(COMPACT_MEDIA);
  const btnLeft = document.getElementById("btn-toggle-left");
  const btnRight = document.getElementById("btn-toggle-right");
  const btnCloseLeft = document.getElementById("btn-close-left");
  const btnCloseRight = document.getElementById("btn-close-right");
  const backdrop = document.getElementById("drawer-backdrop");
  const panelLeft = document.getElementById("panel-explorer");
  const panelRight = document.getElementById("panel-assistant");
  const resizerLeft = document.getElementById("resizer-left");
  const resizerRight = document.getElementById("resizer-right");
  const btnToggleZen = document.getElementById("btn-toggle-zen");
  const btnExitZen = document.getElementById("btn-exit-zen");

  const isCompact = () => mqCompact.matches;

  let leftOpen = readStoredBool(STORAGE_KEYS.leftOpen, !isCompact());
  let rightOpen = readStoredBool(STORAGE_KEYS.rightOpen, !isCompact());
  let isZenActive = false;
  let lastReportedLeftVisible = null;
  let lastReportedRightVisible = null;

  // En modo compacto inicial evitamos abrir ambos drawers superpuestos a la vez
  if (isCompact() && leftOpen && rightOpen) {
    leftOpen = false;
  }

  restorePanelWidths();
  applyState();

  function applyState() {
    const compact = isCompact();
    if (document.body) {
      document.body.dataset.leftOpen = String(leftOpen);
      document.body.dataset.rightOpen = String(rightOpen);
      document.body.dataset.drawerBackdrop = String(!isZenActive && compact && (leftOpen || rightOpen));
      document.body.dataset.zenMode = String(isZenActive);
    }

    if (btnToggleZen) {
      btnToggleZen.setAttribute("aria-pressed", String(isZenActive));
    }

    if (panelLeft) {
      panelLeft.inert = compact && !leftOpen;
    }
    if (panelRight) {
      panelRight.inert = compact && !rightOpen;
    }

    if (btnLeft) {
      btnLeft.setAttribute("aria-expanded", String(leftOpen));
    }
    if (btnRight) {
      btnRight.setAttribute("aria-expanded", String(rightOpen));
    }

    const leftVisibleNow = leftOpen && !isZenActive;
    if (lastReportedLeftVisible !== leftVisibleNow) {
      lastReportedLeftVisible = leftVisibleNow;
      onLeftPanelVisibilityChange?.(leftVisibleNow);
    }
    const rightVisibleNow = rightOpen && !isZenActive;
    if (lastReportedRightVisible !== rightVisibleNow) {
      lastReportedRightVisible = rightVisibleNow;
      onRightPanelVisibilityChange?.(rightVisibleNow);
    }
  }

  function setLeftOpen(next) {
    leftOpen = Boolean(next);
    if (isCompact() && leftOpen && rightOpen) {
      rightOpen = false;
    }
    saveStoredValue(STORAGE_KEYS.leftOpen, leftOpen);
    saveStoredValue(STORAGE_KEYS.rightOpen, rightOpen);
    if (leftOpen) {
      const storedW = Number(readStoredValue(STORAGE_KEYS.leftWidth));
      if (!Number.isFinite(storedW) || storedW < 220) {
        document.documentElement.style.setProperty("--left-panel-w", "256px");
        saveStoredValue(STORAGE_KEYS.leftWidth, "256");
      }
    }
    applyState();
  }

  function setRightOpen(next) {
    rightOpen = Boolean(next);
    if (isCompact() && rightOpen && leftOpen) {
      leftOpen = false;
    }
    saveStoredValue(STORAGE_KEYS.leftOpen, leftOpen);
    saveStoredValue(STORAGE_KEYS.rightOpen, rightOpen);
    if (rightOpen) {
      const storedW = Number(readStoredValue(STORAGE_KEYS.rightWidth));
      if (!Number.isFinite(storedW) || storedW < 260) {
        document.documentElement.style.setProperty("--right-panel-w", "340px");
        saveStoredValue(STORAGE_KEYS.rightWidth, "340");
      }
    }
    applyState();
  }

  function syncZenButtonTitle() {
    if (btnToggleZen) {
      btnToggleZen.setAttribute("aria-pressed", String(isZenActive));
      btnToggleZen.title = isZenActive
        ? t("layout.zen.exitTitle")
        : t("layout.zen.enterTitle");
    }
  }

  function toggleZenMode(force) {
    isZenActive = typeof force === "boolean" ? force : !isZenActive;
    syncZenButtonTitle();
    if (btnExitZen) {
      btnExitZen.hidden = !isZenActive;
    }
    applyState();
    return isZenActive;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", () => {
      syncZenButtonTitle();
      resizerLeft?.setAttribute?.("aria-label", t("layout.resizer.leftAria"));
      resizerRight?.setAttribute?.("aria-label", t("layout.resizer.rightAria"));
    }, listenOpts);
  }

  btnLeft?.addEventListener("click", () => setLeftOpen(!leftOpen), listenOpts);
  btnRight?.addEventListener("click", () => setRightOpen(!rightOpen), listenOpts);
  btnCloseLeft?.addEventListener("click", () => setLeftOpen(false), listenOpts);
  btnCloseRight?.addEventListener("click", () => setRightOpen(false), listenOpts);
  btnToggleZen?.addEventListener("click", () => toggleZenMode(), listenOpts);
  btnExitZen?.addEventListener("click", () => toggleZenMode(false), listenOpts);
  backdrop?.addEventListener("click", () => {
    setLeftOpen(false);
    setRightOpen(false);
  }, listenOpts);

  mqCompact.addEventListener("change", (event) => {
    if (event.matches && leftOpen && rightOpen) {
      leftOpen = false;
    }
    applyState();
    restorePanelWidths();
  }, listenOpts);

  let restoreRaf = 0;
  let pendingRestoreWhileHidden = false;
  const scheduleRestoreWidths = () => {
    if (typeof document !== "undefined" && document.hidden) {
      pendingRestoreWhileHidden = true;
      return;
    }
    if (restoreRaf) return;
    restoreRaf = window.requestAnimationFrame(() => {
      restoreRaf = 0;
      if (typeof document !== "undefined" && document.hidden) {
        pendingRestoreWhileHidden = true;
        return;
      }
      restorePanelWidths();
    });
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (restoreRaf && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(restoreRaf);
          restoreRaf = 0;
          pendingRestoreWhileHidden = true;
        }
        return;
      }
      if (pendingRestoreWhileHidden) {
        pendingRestoreWhileHidden = false;
        scheduleRestoreWidths();
      }
    }, listenOpts);
  }

  window.addEventListener("resize", scheduleRestoreWidths, passiveOpts);
  window.addEventListener("orientationchange", scheduleRestoreWidths, passiveOpts);

  if (typeof screen !== "undefined" && screen.orientation && typeof screen.orientation.addEventListener === "function") {
    screen.orientation.addEventListener("change", scheduleRestoreWidths, listenOpts);
  }

  // Atajos globales enrutados por KeyboardRouter (Cmd/Ctrl + B Explorador, Cmd/Ctrl + J Asistente, Cmd/Ctrl + Alt + Z Modo Zen)
  const toggleLeftShortcut = () => setLeftOpen(!leftOpen);
  const toggleRightShortcut = () => setRightOpen(!rightOpen);
  const toggleZenShortcut = () => toggleZenMode();
  keyboardRouter.registerGlobalShortcut("ctrl+b", toggleLeftShortcut);
  keyboardRouter.registerGlobalShortcut("meta+b", toggleLeftShortcut);
  keyboardRouter.registerGlobalShortcut("ctrl+j", toggleRightShortcut);
  keyboardRouter.registerGlobalShortcut("meta+j", toggleRightShortcut);
  keyboardRouter.registerGlobalShortcut("ctrl+alt+z", toggleZenShortcut);
  keyboardRouter.registerGlobalShortcut("meta+alt+z", toggleZenShortcut);

  // Escape para cerrar drawers en modo compacto cuando no hay modales ni edición en línea
  window.addEventListener("keydown", (event) => {
    if (keyboardRouter.shouldBlockGlobalShortcuts()) {
      return;
    }
    if (event.key === "Escape") {
      if (event.defaultPrevented) {
        return;
      }
      const hasOpenDialog = Boolean(document.querySelector("dialog[open]"));
      const ctxMenu = document.getElementById("tree-context-menu");
      const hasOpenContextMenu = Boolean(
        (ctxMenu && !ctxMenu.hidden) ||
          document.querySelector(".tree-context-menu:not([hidden])")
      );
      const hasActiveRename = Boolean(document.querySelector(".inline-edit-input"));
      if (hasOpenDialog || hasOpenContextMenu || hasActiveRename) {
        return;
      }
      if (isZenActive) {
        event.preventDefault();
        toggleZenMode(false);
        return;
      }
      if (isCompact() && (leftOpen || rightOpen)) {
        setLeftOpen(false);
        setRightOpen(false);
      }
    }
  }, listenOpts);

  // Divisores arrastrables con soporte táctil y mouse (Pointer Events)
  if (resizerLeft) {
    bindSplitter(resizerLeft, "left", {
      signal,
      getPanelEl: () => panelLeft,
      onCollapse: () => setLeftOpen(false),
      onExpand: () => setLeftOpen(true),
      isOpen: () => leftOpen
    });
  }
  if (resizerRight) {
    bindSplitter(resizerRight, "right", {
      signal,
      onCollapse: () => setRightOpen(false),
      onExpand: () => setRightOpen(true),
      isOpen: () => rightOpen
    });
  }

  // Gestos swipe cortos sobre cada panel abierto para cerrarlo sin interferir con bordes de Safari/Stage Manager
  if (panelLeft) {
    bindSwipeToClose(panelLeft, "left", () => setLeftOpen(false), signal);
  }
  if (panelRight) {
    bindSwipeToClose(panelRight, "right", () => setRightOpen(false), signal);
  }

  // Sincronización con visualViewport para elevar la barra de símbolos sobre el teclado virtual de iPadOS
  const cancelViewportSync = bindVisualViewport(signal);

  return {
    isLeftPanelOpen: () => leftOpen,
    isRightPanelOpen: () => rightOpen,
    toggleLeftPanel: () => setLeftOpen(!leftOpen),
    toggleRightPanel: () => setRightOpen(!rightOpen),
    isZenMode: () => isZenActive,
    toggleZenMode: (force) => toggleZenMode(force),
    closeLeftOnCompactSelect() {
      if (isCompact() && leftOpen) {
        setLeftOpen(false);
      }
    },
    closeRightOnCompactAction() {
      if (isCompact() && rightOpen) {
        setRightOpen(false);
      }
    },
    destroy() {
      if (restoreRaf && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(restoreRaf);
      }
      restoreRaf = 0;
      cancelViewportSync?.();
      controller?.abort();
      keyboardRouter.unregisterGlobalShortcut("ctrl+b");
      keyboardRouter.unregisterGlobalShortcut("meta+b");
      keyboardRouter.unregisterGlobalShortcut("ctrl+j");
      keyboardRouter.unregisterGlobalShortcut("meta+j");
      keyboardRouter.unregisterGlobalShortcut("ctrl+alt+z");
      keyboardRouter.unregisterGlobalShortcut("meta+alt+z");
    }
  };
}

function bindSplitter(handle, side, callbacks = {}) {
  let activePointerId = null;
  const { signal } = callbacks;
  const listenOpts = signal ? { signal } : undefined;
  const isLeft = side === "left";
  const minW = isLeft ? 220 : 260;
  const storageKey = isLeft ? STORAGE_KEYS.leftWidth : STORAGE_KEYS.rightWidth;
  const defaultW = isLeft ? 256 : 340;
  const getMaxW = (viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200) => {
    const safeViewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1200;
    return Math.max(
      minW,
      isLeft ? Math.min(420, Math.floor(safeViewport * 0.36)) : Math.min(540, Math.floor(safeViewport * 0.44))
    );
  };

  const savedInitialW = Number(readStoredValue(storageKey));
  const initialW = clamp(Number.isFinite(savedInitialW) && savedInitialW > 0 ? savedInitialW : defaultW, minW, getMaxW());

  handle.setAttribute("role", "separator");
  handle.setAttribute("tabindex", "0");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-valuemin", String(minW));
  handle.setAttribute("aria-valuemax", String(getMaxW()));
  handle.setAttribute("aria-valuenow", String(initialW));
  handle.setAttribute(
    "aria-label",
    isLeft ? t("layout.resizer.leftAria") : t("layout.resizer.rightAria")
  );

  const passiveOpts = signal ? { passive: true, signal } : { passive: true };
  let dragRaf = 0;
  let pendingClientX = null;
  let lastAppliedDragWidth = null;
  let dragLeftOrigin = null;

  const measureLeftOrigin = () => {
    const explorerEl =
      callbacks.getPanelEl?.() ||
      (typeof document !== "undefined" ? document.getElementById("panel-explorer") : null);
    const rect =
      explorerEl && typeof explorerEl.getBoundingClientRect === "function"
        ? explorerEl.getBoundingClientRect()
        : null;
    if (rect && Number.isFinite(rect.left) && rect.left > 0) {
      return rect.left;
    }
    return 8;
  };

  const applyWidth = (nextWidth, { persist = true, maxW = getMaxW() } = {}) => {
    if (isLeft) {
      document.documentElement.style.setProperty("--left-panel-w", `${nextWidth}px`);
      if (persist) saveStoredValue(STORAGE_KEYS.leftWidth, String(nextWidth));
    } else {
      document.documentElement.style.setProperty("--right-panel-w", `${nextWidth}px`);
      if (persist) saveStoredValue(STORAGE_KEYS.rightWidth, String(nextWidth));
    }
    handle.setAttribute("aria-valuemax", String(maxW));
    handle.setAttribute("aria-valuenow", String(nextWidth));
    lastAppliedDragWidth = nextWidth;
  };

  const applyPointerPosition = (clientX, persist = false) => {
    const viewportWidth = window.innerWidth;
    const maxW = getMaxW(viewportWidth);
    let nextW;
    if (isLeft) {
      const leftOrigin = dragLeftOrigin ?? measureLeftOrigin();
      const rawWidth = Math.round(clientX - leftOrigin);
      if (rawWidth < 140) {
        callbacks.onCollapse?.();
        return;
      }
      if (callbacks.isOpen && !callbacks.isOpen()) {
        callbacks.onExpand?.();
      }
      nextW = clamp(rawWidth, minW, maxW);
    } else {
      const rawWidth = Math.round(viewportWidth - clientX - 8);
      if (rawWidth < 160) {
        callbacks.onCollapse?.();
        return;
      }
      if (callbacks.isOpen && !callbacks.isOpen()) {
        callbacks.onExpand?.();
      }
      nextW = clamp(rawWidth, minW, maxW);
    }
    applyWidth(nextW, { persist, maxW });
  };

  const flushDragRaf = () => {
    dragRaf = 0;
    if (pendingClientX !== null) {
      const x = pendingClientX;
      pendingClientX = null;
      applyPointerPosition(x, false);
    }
  };

  handle.addEventListener("keydown", (event) => {
    const step = 16;
    const viewportWidth = window.innerWidth;
    const maxW = getMaxW(viewportWidth);
    const savedW = Number(readStoredValue(storageKey));
    const currentW = Number.isFinite(savedW) && savedW > 0 ? savedW : defaultW;

    let targetW = currentW;
    if (event.key === "ArrowLeft") {
      targetW = isLeft ? currentW - step : currentW + step;
    } else if (event.key === "ArrowRight") {
      targetW = isLeft ? currentW + step : currentW - step;
    } else if (event.key === "Home") {
      targetW = minW;
    } else if (event.key === "End") {
      targetW = maxW;
    } else {
      return;
    }

    event.preventDefault();
    applyWidth(clamp(targetW, minW, maxW), { persist: true, maxW });
  }, listenOpts);

  handle.addEventListener("pointerdown", (event) => {
    activePointerId = event.pointerId;
    if (isLeft) {
      dragLeftOrigin = measureLeftOrigin();
    }
    try {
      handle.setPointerCapture?.(event.pointerId);
    } catch {
      /* setPointerCapture no disponible */
    }
    handle.classList.add("is-dragging");
    event.preventDefault();
  }, listenOpts);

  handle.addEventListener("pointermove", (event) => {
    if (event.pointerId !== activePointerId) {
      return;
    }
    pendingClientX = event.clientX;
    if (!dragRaf) {
      if (typeof window.requestAnimationFrame === "function") {
        dragRaf = window.requestAnimationFrame(flushDragRaf);
      } else {
        flushDragRaf();
      }
    }
  }, passiveOpts);

  const endDrag = (event) => {
    if (event.pointerId !== activePointerId) {
      return;
    }
    activePointerId = null;
    handle.classList.remove("is-dragging");
    if (dragRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    if (pendingClientX !== null) {
      const x = pendingClientX;
      pendingClientX = null;
      applyPointerPosition(x, true);
    } else if (lastAppliedDragWidth !== null) {
      saveStoredValue(storageKey, String(lastAppliedDragWidth));
    }
    dragLeftOrigin = null;
  };

  if (signal) {
    signal.addEventListener("abort", () => {
      if (dragRaf && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dragRaf);
        dragRaf = 0;
      }
    }, { once: true });
  }

  handle.addEventListener("pointerup", endDrag, listenOpts);
  handle.addEventListener("pointercancel", endDrag, listenOpts);
  handle.addEventListener("lostpointercapture", endDrag, listenOpts);
}

function bindSwipeToClose(panel, direction, onClose, signal) {
  let startX = 0;
  let startY = 0;
  let tracking = false;
  const passiveOpts = signal ? { passive: true, signal } : { passive: true };

  panel.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 1) {
        tracking = false;
        return;
      }
      const target = event.target;
      // No interceptar gestos sobre campos editables, scroll del editor, pestañas o tablas
      if (
        target instanceof Element &&
        target.closest("pre, code, input, textarea, .cm-scroller, .cm-editor, .editor-tabs-scroll, .chat-extra-tabs, .settings-tabs-bar, table")
      ) {
        tracking = false;
        return;
      }
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      tracking = true;
    },
    passiveOpts
  );

  panel.addEventListener(
    "touchend",
    (event) => {
      if (!tracking || event.changedTouches.length !== 1) {
        return;
      }
      tracking = false;
      const dx = event.changedTouches[0].clientX - startX;
      const dy = event.changedTouches[0].clientY - startY;

      if (Math.abs(dx) < 54 || Math.abs(dx) < Math.abs(dy) * 1.35) {
        return;
      }

      if (direction === "left" && dx < 0) {
        onClose();
      } else if (direction === "right" && dx > 0) {
        onClose();
      }
    },
    passiveOpts
  );
}

function bindVisualViewport(signal) {
  const vv = window.visualViewport;
  if (!vv) {
    return null;
  }
  const passiveOpts = signal ? { passive: true, signal } : { passive: true };
  let vpRaf = 0;
  let lastVHeight = -1;
  let lastOffsetTop = -1;
  let lastKeyboardOpen = null;

  const syncViewport = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    const vHeight = Math.round(vv.height);
    const offsetTop = Math.max(0, Math.round(vv.offsetTop));
    const keyboardOpen = window.innerHeight - vHeight > 110;

    if (vHeight !== lastVHeight) {
      lastVHeight = vHeight;
      document.documentElement.style.setProperty("--vvh", `${vHeight}px`);
    }
    if (offsetTop !== lastOffsetTop) {
      lastOffsetTop = offsetTop;
      document.documentElement.style.setProperty("--vv-offset-top", `${offsetTop}px`);
      if (document.body) {
        document.body.dataset.vvOffset = String(offsetTop > 0);
      }
    }
    const keyboardJustOpened = keyboardOpen && lastKeyboardOpen !== true;
    if (keyboardOpen !== lastKeyboardOpen) {
      lastKeyboardOpen = keyboardOpen;
      if (document.body) {
        document.body.dataset.keyboardOpen = String(keyboardOpen);
      }
    }

    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0);
    }

    if (keyboardJustOpened) {
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl.tagName !== "IFRAME" &&
        (activeEl.matches("input, textarea") || activeEl.closest(".ide-dialog"))
      ) {
        activeEl.scrollIntoView({ block: "nearest" });
      }
    }
  };

  const scheduleSyncViewport = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (vpRaf) return;
    if (typeof window.requestAnimationFrame === "function") {
      vpRaf = window.requestAnimationFrame(() => {
        vpRaf = 0;
        syncViewport();
      });
    } else {
      syncViewport();
    }
  };

  syncViewport();
  vv.addEventListener("resize", scheduleSyncViewport, passiveOpts);
  vv.addEventListener("scroll", scheduleSyncViewport, passiveOpts);
  document?.addEventListener?.(
    "visibilitychange",
    () => {
      if (document.hidden) {
        if (vpRaf && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(vpRaf);
          vpRaf = 0;
        }
        return;
      }
      scheduleSyncViewport();
    },
    signal ? { signal } : undefined
  );

  return () => {
    if (vpRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(vpRaf);
      vpRaf = 0;
    }
  };
}

function restorePanelWidths() {
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200;
  const leftW = Number(readStoredValue(STORAGE_KEYS.leftWidth));
  const rightW = Number(readStoredValue(STORAGE_KEYS.rightWidth));
  const maxLeft = Math.min(420, Math.floor(viewportWidth * 0.36));
  const maxRight = Math.min(540, Math.floor(viewportWidth * 0.44));

  if (Number.isFinite(leftW) && leftW >= 220) {
    const clampedL = clamp(leftW, 220, Math.max(220, maxLeft));
    document.documentElement.style.setProperty("--left-panel-w", `${clampedL}px`);
  } else {
    document.documentElement.style.setProperty("--left-panel-w", "256px");
  }
  if (Number.isFinite(rightW) && rightW >= 260) {
    const clampedR = clamp(rightW, 260, Math.max(260, maxRight));
    document.documentElement.style.setProperty("--right-panel-w", `${clampedR}px`);
  }
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
