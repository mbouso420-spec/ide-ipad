/**
 * Controlador de emulación de dispositivos para la vista previa:
 * presets de dispositivos Apple (iPhone SE/X/16 Pro/Pro Max, iPad Air y Escritorio),
 * cálculo de métricas de viewport/bisel, autoajuste de escala y sincronización DOM.
 */

import { readStoredValue, saveStoredValue } from "../../utils/storage.js";
import { t } from "../../i18n/i18n.js";

export const DEVICE_MODEL_STORAGE_KEY = "ide.preview.deviceModel";
export const DEVICE_ORIENTATION_STORAGE_KEY = "ide.preview.deviceOrientation";
export const DEVICE_SAFARI_BAR_STORAGE_KEY = "ide.preview.safariBar";

const DEFAULT_FALLBACK_MOBILE_ID = "iphone-x";
const DEFAULT_FALLBACK_TABLET_ID = "ipad-air";

const DEVICE_STAGE_CSS_VARS = Object.freeze([
  "--device-scale",
  "--device-outer-w",
  "--device-outer-h",
  "--device-screen-w",
  "--device-screen-h",
  "--device-viewport-w",
  "--device-viewport-h",
  "--device-bezel-x",
  "--device-bezel-y",
  "--device-status-h",
  "--device-safari-h"
]);

/**
 * Catálogo inmutable de presets de dispositivos soportados en la vista previa.
 */
export const PREVIEW_DEVICE_PRESETS = Object.freeze([
  Object.freeze({
    id: "desktop",
    category: "desktop",
    label: "Escritorio (100%)",
    shortLabel: "100%",
    width: 0,
    height: 0,
    cutout: "none",
    bezelX: 0,
    bezelY: 0,
    statusBarHeight: 0,
    safariBarPosition: "none",
    safariBarHeight: 0,
    homeIndicatorHeight: 0
  }),
  Object.freeze({
    id: "iphone-se",
    category: "mobile",
    label: "iPhone SE (375×667)",
    shortLabel: "iPhone SE",
    width: 375,
    height: 667,
    cutout: "touchid",
    bezelX: 16,
    bezelY: 64,
    statusBarHeight: 20,
    safariBarPosition: "top",
    safariBarHeight: 44,
    homeIndicatorHeight: 0
  }),
  Object.freeze({
    id: "iphone-x",
    category: "mobile",
    label: "iPhone X · Notch (375×812)",
    shortLabel: "iPhone X",
    width: 375,
    height: 812,
    cutout: "notch",
    bezelX: 16,
    bezelY: 16,
    statusBarHeight: 44,
    safariBarPosition: "bottom",
    safariBarHeight: 52,
    homeIndicatorHeight: 20
  }),
  Object.freeze({
    id: "iphone-16-pro",
    category: "mobile",
    label: "iPhone 16 Pro · Island (402×874)",
    shortLabel: "16 Pro",
    width: 402,
    height: 874,
    cutout: "dynamic-island",
    bezelX: 14,
    bezelY: 14,
    statusBarHeight: 54,
    safariBarPosition: "bottom",
    safariBarHeight: 52,
    homeIndicatorHeight: 20
  }),
  Object.freeze({
    id: "iphone-pro-max",
    category: "mobile",
    label: "iPhone Pro Max · 6.9\" (440×956)",
    shortLabel: "Pro Max",
    width: 440,
    height: 956,
    cutout: "dynamic-island",
    bezelX: 14,
    bezelY: 14,
    statusBarHeight: 54,
    safariBarPosition: "bottom",
    safariBarHeight: 52,
    homeIndicatorHeight: 20
  }),
  Object.freeze({
    id: "ipad-air",
    category: "tablet",
    label: "iPad Air (820×1180)",
    shortLabel: "iPad Air",
    width: 820,
    height: 1180,
    cutout: "ipad",
    bezelX: 22,
    bezelY: 22,
    statusBarHeight: 24,
    safariBarPosition: "top",
    safariBarHeight: 48,
    homeIndicatorHeight: 16
  })
]);

/**
 * Obtiene un preset de dispositivo por identificador o devuelve `"desktop"` por defecto.
 * @param {string} id
 * @returns {(typeof PREVIEW_DEVICE_PRESETS)[number]}
 */
export function getDevicePreset(id) {
  return PREVIEW_DEVICE_PRESETS.find((preset) => preset.id === id) || PREVIEW_DEVICE_PRESETS[0];
}

/**
 * Calcula las dimensiones efectivas del marco y viewport interno según orientación y barra de Safari.
 * @param {(typeof PREVIEW_DEVICE_PRESETS)[number]|null|undefined} preset
 * @param {{ orientation?: "portrait"|"landscape"|string, safariBar?: boolean }} [options]
 */
export function computeDeviceViewportMetrics(preset, { orientation = "portrait", safariBar = false } = {}) {
  if (!preset || preset.id === "desktop" || !(preset.width > 0) || !(preset.height > 0)) {
    return {
      isFramed: false,
      screenWidth: 0,
      screenHeight: 0,
      viewportWidth: 0,
      viewportHeight: 0,
      outerWidth: 0,
      outerHeight: 0,
      orientation: "portrait",
      safariBarPosition: "none",
      safariBarHeight: 0,
      statusBarHeight: 0
    };
  }

  const ori = orientation === "landscape" ? "landscape" : "portrait";
  const isLandscape = ori === "landscape";
  const screenWidth = isLandscape ? preset.height : preset.width;
  const screenHeight = isLandscape ? preset.width : preset.height;
  const outerWidth = screenWidth + (isLandscape ? preset.bezelY : preset.bezelX) * 2;
  const outerHeight = screenHeight + (isLandscape ? preset.bezelX : preset.bezelY) * 2;

  const effectiveStatusBarHeight =
    isLandscape && (preset.cutout === "notch" || preset.cutout === "dynamic-island")
      ? 0
      : preset.statusBarHeight;
  const effectiveSafariBarHeight = safariBar ? preset.safariBarHeight : 0;
  const viewportWidth = screenWidth;
  const viewportHeight = Math.max(120, screenHeight - effectiveStatusBarHeight - effectiveSafariBarHeight);

  return {
    isFramed: true,
    screenWidth,
    screenHeight,
    viewportWidth,
    viewportHeight,
    outerWidth,
    outerHeight,
    orientation: ori,
    safariBarPosition: preset.safariBarPosition,
    safariBarHeight: effectiveSafariBarHeight,
    statusBarHeight: effectiveStatusBarHeight
  };
}

/**
 * Calcula el factor de escala uniforme (entre 0.2 y 1) para encajar el marco dentro del contenedor disponible.
 * @param {{ outerWidth?: number, outerHeight?: number, availableWidth?: number, availableHeight?: number, padding?: number }} [options]
 * @returns {number}
 */
export function computeAutoFitScale({
  outerWidth,
  outerHeight,
  availableWidth,
  availableHeight,
  padding = 28
} = {}) {
  if (
    !(outerWidth > 0) ||
    !(outerHeight > 0) ||
    !(availableWidth > 0) ||
    !(availableHeight > 0) ||
    !Number.isFinite(outerWidth) ||
    !Number.isFinite(outerHeight) ||
    !Number.isFinite(availableWidth) ||
    !Number.isFinite(availableHeight)
  ) {
    return 1;
  }

  const safePadding = Number.isFinite(padding) && padding >= 0 ? padding : 28;
  const usableW = Math.max(80, availableWidth - safePadding);
  const usableH = Math.max(80, availableHeight - safePadding);
  const raw = Math.min(1, usableW / outerWidth, usableH / outerHeight);
  const clamped = Math.max(0.2, Math.min(1, raw));
  return Math.round(clamped * 1000) / 1000;
}

function setStyleVar(styleObj, name, value) {
  if (!styleObj) return;
  if (typeof styleObj.setProperty === "function") {
    styleObj.setProperty(name, value);
  } else {
    styleObj[name] = value;
  }
}

function removeStyleVar(styleObj, name) {
  if (!styleObj) return;
  if (typeof styleObj.removeProperty === "function") {
    styleObj.removeProperty(name);
  } else if (name in styleObj) {
    delete styleObj[name];
  }
}

function normalizeElementList(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection.filter(Boolean);
  if (typeof collection.length === "number" && typeof collection !== "string") {
    return Array.from(collection).filter(Boolean);
  }
  if (typeof collection === "object") return [collection];
  return [];
}

function measureWrapperSize(wrapperEl) {
  if (!wrapperEl) return { width: 0, height: 0 };
  try {
    if (typeof wrapperEl.getBoundingClientRect === "function") {
      const rect = wrapperEl.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        return { width: rect.width, height: rect.height };
      }
    }
  } catch {
    /* fallback a clientWidth/clientHeight */
  }
  return {
    width: Number(wrapperEl.clientWidth) || 0,
    height: Number(wrapperEl.clientHeight) || 0
  };
}

/**
 * Crea y vincula el controlador del marco de dispositivo para la vista previa.
 */
export function createDeviceFrameController({
  wrapperEl,
  stageEl,
  shellEl: _shellEl,
  screenEl: _screenEl,
  viewportEl: _viewportEl,
  statusBarEl,
  safariTopEl,
  safariBottomEl,
  safariUrlEls,
  homeIndicatorEl,
  homeBtnEl,
  switcherEl,
  deviceButtons,
  modelSelectEl,
  rotateBtnEl,
  safariBarBtnEl,
  metricsEl,
  getIframe,
  listenOpts
} = {}) {
  const initialPreset = getDevicePreset(readStoredValue(DEVICE_MODEL_STORAGE_KEY, "desktop"));
  let modelId = initialPreset.id;
  let lastMobileModelId =
    initialPreset.category === "mobile" ? initialPreset.id : DEFAULT_FALLBACK_MOBILE_ID;
  let orientation =
    readStoredValue(DEVICE_ORIENTATION_STORAGE_KEY, "portrait") === "landscape"
      ? "landscape"
      : "portrait";
  let safariBar = readStoredValue(DEVICE_SAFARI_BAR_STORAGE_KEY, "0") === "1";
  let frameEnabled = true;
  let currentScale = 1;
  let activeUrlLabel = null;
  let destroyed = false;
  let resizeRaf = 0;
  let resizeObserver = null;

  const buttonList = normalizeElementList(deviceButtons);
  const urlElements = normalizeElementList(safariUrlEls);

  function getActiveSnapshot() {
    const preset = getDevicePreset(modelId);
    const metrics = computeDeviceViewportMetrics(preset, { orientation, safariBar });
    const isFramed = Boolean(frameEnabled && metrics.isFramed);
    const activeCategory = isFramed ? preset.category : "desktop";
    return { preset, metrics, isFramed, activeCategory };
  }

  function populateModelSelect() {
    if (!modelSelectEl) return;
    if (
      (!modelSelectEl.options || modelSelectEl.options.length === 0) &&
      typeof modelSelectEl.appendChild === "function" &&
      typeof document !== "undefined" &&
      typeof document.createElement === "function"
    ) {
      for (const preset of PREVIEW_DEVICE_PRESETS) {
        const optionEl = document.createElement("option");
        optionEl.value = preset.id;
        optionEl.textContent = preset.label;
        if (optionEl.dataset) {
          optionEl.dataset.category = preset.category;
        }
        modelSelectEl.appendChild(optionEl);
      }
    }
    modelSelectEl.value = getDevicePreset(modelId).id;
  }

  function syncIframeClass(targetIframe = null) {
    const iframe = targetIframe || (typeof getIframe === "function" ? getIframe() : null);
    if (!iframe) return;
    const { activeCategory } = getActiveSnapshot();
    iframe.className = `preview-iframe device-${activeCategory}`;
  }

  function syncDeviceButtons(activeCategory) {
    for (const btn of buttonList) {
      const btnCategory = btn?.getAttribute?.("data-device") || btn?.dataset?.device || "desktop";
      const isActive = btnCategory === activeCategory;
      btn?.classList?.toggle?.("is-active", isActive);
      btn?.setAttribute?.("aria-checked", isActive ? "true" : "false");
    }
  }

  function updateMetricsLabel(metrics, scale) {
    if (!metricsEl) return;
    if (!frameEnabled || !metrics.isFramed) {
      metricsEl.hidden = true;
      metricsEl.textContent = "";
      return;
    }
    metricsEl.textContent = `${metrics.screenWidth}×${metrics.screenHeight} · ${Math.round(scale * 100)}%`;
    metricsEl.hidden = false;
  }

  function updateScale() {
    const { metrics, isFramed } = getActiveSnapshot();
    if (!isFramed) {
      currentScale = 1;
      return 1;
    }

    const { width: availableWidth, height: availableHeight } = measureWrapperSize(wrapperEl);
    currentScale = computeAutoFitScale({
      outerWidth: metrics.outerWidth,
      outerHeight: metrics.outerHeight,
      availableWidth,
      availableHeight
    });

    if (stageEl?.style) {
      setStyleVar(stageEl.style, "--device-scale", String(currentScale));
    }
    updateMetricsLabel(metrics, currentScale);
    return currentScale;
  }

  function applyState() {
    const { preset, metrics, isFramed, activeCategory } = getActiveSnapshot();

    if (switcherEl) {
      switcherEl.hidden = !frameEnabled;
    }
    if (modelSelectEl) {
      modelSelectEl.hidden = !frameEnabled;
      modelSelectEl.value = preset.id;
    }

    syncDeviceButtons(activeCategory);
    syncIframeClass();

    if (isFramed) {
      const bezelX = metrics.orientation === "landscape" ? preset.bezelY : preset.bezelX;
      const bezelY = metrics.orientation === "landscape" ? preset.bezelX : preset.bezelY;

      wrapperEl?.classList?.add?.("has-device-frame");
      stageEl?.classList?.add?.("is-framed");
      stageEl?.classList?.remove?.("is-desktop");

      if (stageEl?.dataset) {
        stageEl.dataset.deviceModel = preset.id;
        stageEl.dataset.cutout = preset.cutout;
        stageEl.dataset.orientation = metrics.orientation;
        stageEl.dataset.safariBar = safariBar ? "true" : "false";
        stageEl.dataset.safariPos = metrics.safariBarPosition;
      }

      if (statusBarEl) statusBarEl.hidden = metrics.statusBarHeight <= 0;
      if (safariTopEl) safariTopEl.hidden = !(safariBar && metrics.safariBarPosition === "top");
      if (safariBottomEl) safariBottomEl.hidden = !(safariBar && metrics.safariBarPosition === "bottom");
      if (homeIndicatorEl) homeIndicatorEl.hidden = preset.homeIndicatorHeight <= 0;
      if (homeBtnEl) homeBtnEl.hidden = preset.cutout !== "touchid";

      if (stageEl?.style) {
        setStyleVar(stageEl.style, "--device-outer-w", `${metrics.outerWidth}px`);
        setStyleVar(stageEl.style, "--device-outer-h", `${metrics.outerHeight}px`);
        setStyleVar(stageEl.style, "--device-screen-w", `${metrics.screenWidth}px`);
        setStyleVar(stageEl.style, "--device-screen-h", `${metrics.screenHeight}px`);
        setStyleVar(stageEl.style, "--device-viewport-w", `${metrics.viewportWidth}px`);
        setStyleVar(stageEl.style, "--device-viewport-h", `${metrics.viewportHeight}px`);
        setStyleVar(stageEl.style, "--device-bezel-x", `${bezelX}px`);
        setStyleVar(stageEl.style, "--device-bezel-y", `${bezelY}px`);
        setStyleVar(stageEl.style, "--device-status-h", `${metrics.statusBarHeight}px`);
        setStyleVar(stageEl.style, "--device-safari-h", `${metrics.safariBarHeight}px`);
      }

      if (rotateBtnEl) {
        rotateBtnEl.hidden = false;
        const isLandscape = metrics.orientation === "landscape";
        rotateBtnEl.setAttribute?.("aria-pressed", String(isLandscape));
        rotateBtnEl.setAttribute?.(
          "title",
          isLandscape ? t("preview.device.rotateToPortrait") : t("preview.device.rotateToLandscape")
        );
      }

      if (safariBarBtnEl) {
        safariBarBtnEl.hidden = false;
        safariBarBtnEl.setAttribute?.("aria-pressed", String(Boolean(safariBar)));
      }

      updateScale();
    } else {
      currentScale = 1;
      wrapperEl?.classList?.remove?.("has-device-frame");
      stageEl?.classList?.remove?.("is-framed");
      stageEl?.classList?.add?.("is-desktop");

      if (stageEl?.dataset) {
        stageEl.dataset.deviceModel = "desktop";
        stageEl.dataset.cutout = "none";
        stageEl.dataset.orientation = "portrait";
        stageEl.dataset.safariBar = "false";
        stageEl.dataset.safariPos = "none";
      }

      if (statusBarEl) statusBarEl.hidden = true;
      if (safariTopEl) safariTopEl.hidden = true;
      if (safariBottomEl) safariBottomEl.hidden = true;
      if (homeIndicatorEl) homeIndicatorEl.hidden = true;
      if (homeBtnEl) homeBtnEl.hidden = true;

      if (rotateBtnEl) {
        rotateBtnEl.hidden = true;
        rotateBtnEl.setAttribute?.("aria-pressed", "false");
      }
      if (safariBarBtnEl) {
        safariBarBtnEl.hidden = true;
        safariBarBtnEl.setAttribute?.("aria-pressed", "false");
      }
      updateMetricsLabel(metrics, 1);

      if (stageEl?.style) {
        for (const cssVar of DEVICE_STAGE_CSS_VARS) {
          removeStyleVar(stageEl.style, cssVar);
        }
      }
    }
  }

  function getState() {
    const { preset, metrics, isFramed, activeCategory } = getActiveSnapshot();
    return {
      modelId: preset.id,
      category: activeCategory,
      preset,
      orientation: isFramed ? metrics.orientation : "portrait",
      safariBar,
      frameEnabled,
      isFramed,
      scale: isFramed ? currentScale : 1,
      metrics,
      activeUrlLabel
    };
  }

  function setModel(id) {
    if (destroyed) return getState();
    const preset = getDevicePreset(id);
    modelId = preset.id;
    if (preset.category === "mobile") {
      lastMobileModelId = preset.id;
    }
    saveStoredValue(DEVICE_MODEL_STORAGE_KEY, modelId);
    applyState();
    return getState();
  }

  function setCategory(category) {
    if (destroyed) return getState();
    if (category === "mobile") {
      const current = getDevicePreset(modelId);
      const targetMobile = current.category === "mobile" ? current.id : lastMobileModelId;
      return setModel(targetMobile);
    }
    if (category === "tablet") {
      const tabletPreset =
        PREVIEW_DEVICE_PRESETS.find((preset) => preset.category === "tablet")?.id ||
        DEFAULT_FALLBACK_TABLET_ID;
      return setModel(tabletPreset);
    }
    return setModel("desktop");
  }

  function toggleOrientation() {
    if (destroyed) return getState();
    orientation = orientation === "landscape" ? "portrait" : "landscape";
    saveStoredValue(DEVICE_ORIENTATION_STORAGE_KEY, orientation);
    applyState();
    return getState();
  }

  function toggleSafariBar() {
    if (destroyed) return getState();
    safariBar = !safariBar;
    saveStoredValue(DEVICE_SAFARI_BAR_STORAGE_KEY, safariBar ? "1" : "0");
    applyState();
    return getState();
  }

  function setActiveUrlLabel(label) {
    const nextLabel =
      typeof label === "string" && label.trim() ? label.trim() : t("preview.device.localUrl");
    activeUrlLabel = nextLabel;
    for (const el of urlElements) {
      if (el) {
        el.textContent = nextLabel;
      }
    }
    return nextLabel;
  }

  function setFrameEnabled(enabled) {
    if (destroyed) return getState();
    frameEnabled = Boolean(enabled);
    applyState();
    return getState();
  }

  function scheduleScaleUpdate() {
    if (destroyed || resizeRaf) return;
    const rafFn =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : null;

    if (!rafFn) {
      updateScale();
      return;
    }

    resizeRaf = rafFn(() => {
      resizeRaf = 0;
      if (!destroyed) {
        updateScale();
      }
    });
  }

  for (const btn of buttonList) {
    btn?.addEventListener?.(
      "click",
      () => {
        if (destroyed) return;
        const category = btn.getAttribute?.("data-device") || btn.dataset?.device || "desktop";
        setCategory(category);
      },
      listenOpts
    );
  }

  modelSelectEl?.addEventListener?.(
    "change",
    () => {
      if (destroyed) return;
      setModel(modelSelectEl.value);
    },
    listenOpts
  );

  rotateBtnEl?.addEventListener?.(
    "click",
    () => {
      if (destroyed) return;
      toggleOrientation();
    },
    listenOpts
  );

  safariBarBtnEl?.addEventListener?.(
    "click",
    () => {
      if (destroyed) return;
      toggleSafariBar();
    },
    listenOpts
  );

  if (wrapperEl && typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      scheduleScaleUpdate();
    });
    resizeObserver.observe(wrapperEl);
  }

  const handleDeviceSwitcherKeydown = (event) => {
    if (destroyed) return;
    const key = event?.key;
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
    const btns = Array.from(deviceButtons || []).filter(Boolean);
    if (btns.length === 0) return;
    const currentIdx = Math.max(0, btns.indexOf(event.target?.closest?.(".preview-device-btn")));
    let nextIdx = currentIdx;
    if (key === "ArrowRight" || key === "ArrowDown") {
      nextIdx = (currentIdx + 1) % btns.length;
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      nextIdx = (currentIdx - 1 + btns.length) % btns.length;
    } else if (key === "Home") {
      nextIdx = 0;
    } else if (key === "End") {
      nextIdx = btns.length - 1;
    }
    event.preventDefault();
    const targetBtn = btns[nextIdx];
    const cat = targetBtn?.dataset?.device || targetBtn?.getAttribute?.("data-device");
    if (cat) {
      setCategory(cat);
    }
    targetBtn?.focus?.();
  };
  switcherEl?.addEventListener?.("keydown", handleDeviceSwitcherKeydown, listenOpts);

  const handleLanguageChange = () => {
    if (destroyed) return;
    applyState();
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", scheduleScaleUpdate, listenOpts);
    window.addEventListener("studio:language-change", handleLanguageChange, listenOpts);
  }

  populateModelSelect();
  applyState();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (resizeRaf) {
      const cancelFn =
        typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function"
          ? window.cancelAnimationFrame.bind(window)
          : typeof cancelAnimationFrame === "function"
            ? cancelAnimationFrame
            : null;
      cancelFn?.(resizeRaf);
      resizeRaf = 0;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", scheduleScaleUpdate);
      window.removeEventListener("studio:language-change", handleLanguageChange);
    }
  }

  return {
    setModel,
    setCategory,
    toggleOrientation,
    toggleSafariBar,
    setActiveUrlLabel,
    setFrameEnabled,
    updateScale,
    syncIframeClass,
    getState,
    destroy
  };
}
