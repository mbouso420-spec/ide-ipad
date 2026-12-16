import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  DEVICE_MODEL_STORAGE_KEY,
  DEVICE_ORIENTATION_STORAGE_KEY,
  DEVICE_SAFARI_BAR_STORAGE_KEY,
  PREVIEW_DEVICE_PRESETS,
  getDevicePreset,
  computeDeviceViewportMetrics,
  computeAutoFitScale,
  createDeviceFrameController
} from "../js/ui/preview/deviceFrameController.js";

function buildDeviceFrameDom({ wrapperWidth = 1000, wrapperHeight = 760 } = {}) {
  const wrapperEl = document.createElement("div");
  wrapperEl.id = "preview-iframe-wrapper";
  wrapperEl.clientWidth = wrapperWidth;
  wrapperEl.clientHeight = wrapperHeight;
  wrapperEl.getBoundingClientRect = () => ({
    width: wrapperEl.clientWidth,
    height: wrapperEl.clientHeight,
    top: 0,
    left: 0,
    right: wrapperEl.clientWidth,
    bottom: wrapperEl.clientHeight
  });

  const stageEl = document.createElement("div");
  stageEl.id = "preview-device-stage";
  stageEl.className = "preview-device-stage is-desktop";

  const shellEl = document.createElement("div");
  shellEl.id = "preview-device-shell";
  const screenEl = document.createElement("div");
  screenEl.id = "preview-device-screen";
  const viewportEl = document.createElement("div");
  viewportEl.id = "preview-device-viewport";

  const statusBarEl = document.createElement("div");
  statusBarEl.id = "preview-device-statusbar";
  statusBarEl.hidden = true;

  const safariTopEl = document.createElement("div");
  safariTopEl.id = "preview-safari-bar-top";
  safariTopEl.hidden = true;
  const safariTopUrl = document.createElement("span");
  safariTopUrl.className = "preview-safari-url";
  safariTopEl.appendChild(safariTopUrl);

  const safariBottomEl = document.createElement("div");
  safariBottomEl.id = "preview-safari-bar-bottom";
  safariBottomEl.hidden = true;
  const safariBottomUrl = document.createElement("span");
  safariBottomUrl.className = "preview-safari-url";
  safariBottomEl.appendChild(safariBottomUrl);

  const homeIndicatorEl = document.createElement("div");
  homeIndicatorEl.id = "preview-device-home-indicator";
  homeIndicatorEl.hidden = true;

  const homeBtnEl = document.createElement("div");
  homeBtnEl.id = "preview-device-home-btn";
  homeBtnEl.hidden = true;

  let currentIframe = document.createElement("iframe");
  currentIframe.id = "preview-iframe";
  currentIframe.className = "preview-iframe device-desktop";
  viewportEl.appendChild(currentIframe);

  screenEl.append(statusBarEl, safariTopEl, viewportEl, safariBottomEl, homeIndicatorEl);
  shellEl.append(screenEl, homeBtnEl);
  stageEl.appendChild(shellEl);
  wrapperEl.appendChild(stageEl);

  const switcherEl = document.createElement("div");
  switcherEl.className = "preview-device-switcher";
  const makeRadioBtn = (device) => {
    const btn = document.createElement("button");
    btn.className = "preview-device-btn";
    btn.setAttribute("role", "radio");
    btn.setAttribute("data-device", device);
    btn.setAttribute("aria-checked", device === "desktop" ? "true" : "false");
    switcherEl.appendChild(btn);
    return btn;
  };
  const deviceButtons = [
    makeRadioBtn("mobile"),
    makeRadioBtn("tablet"),
    makeRadioBtn("desktop")
  ];

  const modelSelectEl = document.createElement("select");
  modelSelectEl.id = "preview-device-model";
  Object.defineProperty(modelSelectEl, "options", {
    get() {
      return modelSelectEl.children;
    }
  });

  const rotateBtnEl = document.createElement("button");
  rotateBtnEl.id = "btn-preview-rotate";
  rotateBtnEl.hidden = true;

  const safariBarBtnEl = document.createElement("button");
  safariBarBtnEl.id = "btn-preview-safari-bar";
  safariBarBtnEl.hidden = true;

  const metricsEl = document.createElement("span");
  metricsEl.id = "preview-device-metrics";
  metricsEl.hidden = true;

  document.body.append(wrapperEl, switcherEl, modelSelectEl, rotateBtnEl, safariBarBtnEl, metricsEl);

  return {
    wrapperEl,
    stageEl,
    shellEl,
    screenEl,
    viewportEl,
    statusBarEl,
    safariTopEl,
    safariBottomEl,
    safariUrlEls: [safariTopUrl, safariBottomUrl],
    homeIndicatorEl,
    homeBtnEl,
    switcherEl,
    deviceButtons,
    modelSelectEl,
    rotateBtnEl,
    safariBarBtnEl,
    metricsEl,
    getIframe: () => currentIframe,
    replaceIframe: (nextIframe) => {
      currentIframe = nextIframe;
    }
  };
}

describe("v1.7.0 — Simulador Realista de Dispositivos (deviceFrameController)", () => {
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    globalThis.ResizeObserver = prevResizeObserver;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  test("PREVIEW_DEVICE_PRESETS contiene los 6 presets congelados y getDevicePreset resuelve con fallback a desktop", () => {
    assert.equal(Object.isFrozen(PREVIEW_DEVICE_PRESETS), true);
    assert.equal(PREVIEW_DEVICE_PRESETS.length, 6);

    const ids = PREVIEW_DEVICE_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, [
      "desktop",
      "iphone-se",
      "iphone-x",
      "iphone-16-pro",
      "iphone-pro-max",
      "ipad-air"
    ]);

    for (const preset of PREVIEW_DEVICE_PRESETS) {
      assert.equal(Object.isFrozen(preset), true);
      assert.equal(getDevicePreset(preset.id), preset);
    }

    assert.equal(getDevicePreset("iphone-x").width, 375);
    assert.equal(getDevicePreset("iphone-x").height, 812);
    assert.equal(getDevicePreset("iphone-x").cutout, "notch");
    assert.equal(getDevicePreset("iphone-16-pro").width, 402);
    assert.equal(getDevicePreset("iphone-16-pro").height, 874);
    assert.equal(getDevicePreset("iphone-16-pro").cutout, "dynamic-island");
    assert.equal(getDevicePreset("iphone-pro-max").width, 440);
    assert.equal(getDevicePreset("iphone-pro-max").height, 956);
    assert.equal(getDevicePreset("iphone-se").cutout, "touchid");
    assert.equal(getDevicePreset("ipad-air").width, 820);
    assert.equal(getDevicePreset("ipad-air").height, 1180);
    assert.equal(getDevicePreset("ipad-air").category, "tablet");

    assert.equal(getDevicePreset("desconocido").id, "desktop");
    assert.equal(getDevicePreset("").id, "desktop");
    assert.equal(getDevicePreset(null).id, "desktop");
    assert.equal(getDevicePreset(undefined).id, "desktop");
  });

  test("computeDeviceViewportMetrics calcula dimensiones, biseles intercambiados, barra de estado colapsada y Safari bar", () => {
    const desktopMetrics = computeDeviceViewportMetrics(getDevicePreset("desktop"), {
      orientation: "landscape",
      safariBar: true
    });
    assert.equal(desktopMetrics.isFramed, false);
    assert.equal(desktopMetrics.viewportWidth, 0);
    assert.equal(desktopMetrics.viewportHeight, 0);
    assert.equal(computeDeviceViewportMetrics(null).isFramed, false);

    // iPhone SE (bezelX=16, bezelY=64, statusBar=20, safariBar=44 top)
    const sePortrait = computeDeviceViewportMetrics(getDevicePreset("iphone-se"), {
      orientation: "portrait",
      safariBar: false
    });
    assert.deepEqual(sePortrait, {
      isFramed: true,
      screenWidth: 375,
      screenHeight: 667,
      viewportWidth: 375,
      viewportHeight: 647,
      outerWidth: 407,
      outerHeight: 795,
      orientation: "portrait",
      safariBarPosition: "top",
      safariBarHeight: 0,
      statusBarHeight: 20
    });

    const seLandscapeSafari = computeDeviceViewportMetrics(getDevicePreset("iphone-se"), {
      orientation: "landscape",
      safariBar: true
    });
    assert.equal(seLandscapeSafari.screenWidth, 667);
    assert.equal(seLandscapeSafari.screenHeight, 375);
    assert.equal(seLandscapeSafari.outerWidth, 667 + 64 * 2);
    assert.equal(seLandscapeSafari.outerHeight, 375 + 16 * 2);
    assert.equal(seLandscapeSafari.statusBarHeight, 20);
    assert.equal(seLandscapeSafari.safariBarHeight, 44);
    assert.equal(seLandscapeSafari.viewportHeight, 375 - 20 - 44);

    // iPhone X (notch): en landscape colapsa la barra de estado a 0
    const xPortraitSafari = computeDeviceViewportMetrics(getDevicePreset("iphone-x"), {
      orientation: "portrait",
      safariBar: true
    });
    assert.equal(xPortraitSafari.statusBarHeight, 44);
    assert.equal(xPortraitSafari.safariBarHeight, 52);
    assert.equal(xPortraitSafari.safariBarPosition, "bottom");
    assert.equal(xPortraitSafari.viewportHeight, 812 - 44 - 52);

    const xLandscapeSafari = computeDeviceViewportMetrics(getDevicePreset("iphone-x"), {
      orientation: "landscape",
      safariBar: true
    });
    assert.equal(xLandscapeSafari.screenWidth, 812);
    assert.equal(xLandscapeSafari.screenHeight, 375);
    assert.equal(xLandscapeSafari.statusBarHeight, 0);
    assert.equal(xLandscapeSafari.safariBarHeight, 52);
    assert.equal(xLandscapeSafari.viewportHeight, 375 - 52);

    // iPhone Pro Max (dynamic-island): 440x956 -> landscape 956x440, con Safari bottom 440 - 52 = 388
    const pmLandscapeSafari = computeDeviceViewportMetrics(getDevicePreset("iphone-pro-max"), {
      orientation: "landscape",
      safariBar: true
    });
    assert.equal(pmLandscapeSafari.screenWidth, 956);
    assert.equal(pmLandscapeSafari.screenHeight, 440);
    assert.equal(pmLandscapeSafari.statusBarHeight, 0);
    assert.equal(pmLandscapeSafari.viewportHeight, 388);

    // iPad Air (820x1180, top safari bar 48, statusBar 24 en ambas orientaciones)
    const ipadLandscape = computeDeviceViewportMetrics(getDevicePreset("ipad-air"), {
      orientation: "landscape",
      safariBar: true
    });
    assert.equal(ipadLandscape.screenWidth, 1180);
    assert.equal(ipadLandscape.screenHeight, 820);
    assert.equal(ipadLandscape.statusBarHeight, 24);
    assert.equal(ipadLandscape.safariBarHeight, 48);
    assert.equal(ipadLandscape.viewportHeight, 820 - 24 - 48);

    // Guardia de altura mínima de viewport (120px)
    const tinyViewport = computeDeviceViewportMetrics(
      {
        id: "tiny",
        width: 200,
        height: 150,
        cutout: "none",
        bezelX: 10,
        bezelY: 10,
        statusBarHeight: 40,
        safariBarPosition: "top",
        safariBarHeight: 50
      },
      { orientation: "portrait", safariBar: true }
    );
    assert.equal(tinyViewport.viewportHeight, 120);
  });

  test("computeAutoFitScale ajusta entre [0.2, 1] para modal, dock estrecho y entradas inválidas", () => {
    // Modal amplio donde cabe 1:1
    assert.equal(
      computeAutoFitScale({
        outerWidth: 407,
        outerHeight: 844,
        availableWidth: 1200,
        availableHeight: 920
      }),
      1
    );

    // Modal estándar con iPad Air: escala proporcional
    const modalIpadScale = computeAutoFitScale({
      outerWidth: 864,
      outerHeight: 1224,
      availableWidth: 1100,
      availableHeight: 680
    });
    assert.ok(modalIpadScale > 0.45 && modalIpadScale < 0.65);

    // Dock lateral estrecho (~360px) con iPhone Pro Max (468x984)
    const dockScale = computeAutoFitScale({
      outerWidth: 468,
      outerHeight: 984,
      availableWidth: 360,
      availableHeight: 720
    });
    assert.ok(dockScale >= 0.2 && dockScale < 0.75);

    // Clamp mínimo 0.2
    assert.equal(
      computeAutoFitScale({
        outerWidth: 3000,
        outerHeight: 3000,
        availableWidth: 150,
        availableHeight: 150
      }),
      0.2
    );

    // Valores inválidos o cero caen limpiamente en 1
    assert.equal(computeAutoFitScale({}), 1);
    assert.equal(
      computeAutoFitScale({ outerWidth: 0, outerHeight: 800, availableWidth: 500, availableHeight: 500 }),
      1
    );
    assert.equal(
      computeAutoFitScale({ outerWidth: 400, outerHeight: 800, availableWidth: NaN, availableHeight: 500 }),
      1
    );
    assert.equal(
      computeAutoFitScale({ outerWidth: 400, outerHeight: 800, availableWidth: 500, availableHeight: -10 }),
      1
    );
  });

  test("createDeviceFrameController sincroniza radios <-> select, persiste en localStorage, rota y alterna Safari bar", () => {
    const dom = buildDeviceFrameDom({ wrapperWidth: 1100, wrapperHeight: 720 });
    const ac = new AbortController();
    const ctrl = createDeviceFrameController({
      ...dom,
      listenOpts: { signal: ac.signal }
    });

    // Estado inicial: desktop
    let state = ctrl.getState();
    assert.equal(state.modelId, "desktop");
    assert.equal(state.isFramed, false);
    assert.equal(dom.modelSelectEl.children.length, 6);
    assert.equal(dom.stageEl.classList.contains("is-desktop"), true);
    assert.equal(dom.rotateBtnEl.hidden, true);
    assert.equal(dom.safariBarBtnEl.hidden, true);
    assert.equal(dom.metricsEl.hidden, true);

    // Seleccionar vía radio "mobile" -> debe activar default "iphone-x"
    dom.deviceButtons[0].click();
    state = ctrl.getState();
    assert.equal(state.modelId, "iphone-x");
    assert.equal(state.category, "mobile");
    assert.equal(state.isFramed, true);
    assert.equal(localStorage.getItem(DEVICE_MODEL_STORAGE_KEY), "iphone-x");
    assert.equal(dom.modelSelectEl.value, "iphone-x");
    assert.equal(dom.deviceButtons[0].getAttribute("aria-checked"), "true");
    assert.equal(dom.deviceButtons[2].getAttribute("aria-checked"), "false");
    assert.equal(dom.wrapperEl.classList.contains("has-device-frame"), true);
    assert.equal(dom.stageEl.classList.contains("is-framed"), true);
    assert.equal(dom.stageEl.dataset.deviceModel, "iphone-x");
    assert.equal(dom.stageEl.dataset.cutout, "notch");
    assert.equal(dom.statusBarEl.hidden, false);
    assert.equal(dom.homeIndicatorEl.hidden, false);
    assert.equal(dom.homeBtnEl.hidden, true);
    assert.equal(dom.rotateBtnEl.hidden, false);
    assert.equal(dom.safariBarBtnEl.hidden, false);
    assert.equal(dom.metricsEl.hidden, false);
    assert.match(dom.metricsEl.textContent, /^375×812 · \d+%$/);
    assert.equal(dom.getIframe().className, "preview-iframe device-mobile");

    // Cambiar select a "iphone-pro-max" y verificar radio "mobile" sigue activo + memoria lastMobileModelId
    dom.modelSelectEl.value = "iphone-pro-max";
    dom.modelSelectEl.dispatchEvent(new Event("change"));
    assert.equal(ctrl.getState().modelId, "iphone-pro-max");
    assert.equal(dom.stageEl.dataset.cutout, "dynamic-island");

    // Ir a tablet y volver a mobile: debe recordar "iphone-pro-max"
    dom.deviceButtons[1].click();
    assert.equal(ctrl.getState().modelId, "ipad-air");
    assert.equal(dom.deviceButtons[1].getAttribute("aria-checked"), "true");
    assert.equal(dom.getIframe().className, "preview-iframe device-tablet");
    dom.deviceButtons[0].click();
    assert.equal(ctrl.getState().modelId, "iphone-pro-max");

    // Rotar a landscape
    dom.rotateBtnEl.click();
    state = ctrl.getState();
    assert.equal(state.orientation, "landscape");
    assert.equal(localStorage.getItem(DEVICE_ORIENTATION_STORAGE_KEY), "landscape");
    assert.equal(dom.stageEl.dataset.orientation, "landscape");
    assert.equal(dom.statusBarEl.hidden, true);
    assert.equal(dom.rotateBtnEl.getAttribute("aria-pressed"), "true");
    assert.match(dom.metricsEl.textContent, /^956×440 · \d+%$/);

    // Activar Safari bar (en Pro Max va abajo) y actualizar etiqueta URL
    ctrl.setActiveUrlLabel("web/tienda.html");
    assert.equal(dom.safariUrlEls[0].textContent, "web/tienda.html");
    assert.equal(dom.safariUrlEls[1].textContent, "web/tienda.html");
    assert.equal(ctrl.setActiveUrlLabel("   "), "vista-previa.local");
    ctrl.setActiveUrlLabel("index.html");

    dom.safariBarBtnEl.click();
    state = ctrl.getState();
    assert.equal(state.safariBar, true);
    assert.equal(localStorage.getItem(DEVICE_SAFARI_BAR_STORAGE_KEY), "1");
    assert.equal(dom.safariBarBtnEl.getAttribute("aria-pressed"), "true");
    assert.equal(dom.safariBottomEl.hidden, false);
    assert.equal(dom.safariTopEl.hidden, true);
    assert.equal(dom.stageEl.style.getPropertyValue("--device-viewport-h"), "388px");

    // Reemplazar iframe y verificar syncIframeClass explícito
    const freshIframe = document.createElement("iframe");
    dom.replaceIframe(freshIframe);
    ctrl.syncIframeClass(freshIframe);
    assert.equal(freshIframe.className, "preview-iframe device-mobile");

    // iPhone SE muestra Touch ID home button y barra Safari arriba
    ctrl.setModel("iphone-se");
    assert.equal(dom.homeBtnEl.hidden, false);
    assert.equal(dom.homeIndicatorEl.hidden, true);
    assert.equal(dom.safariTopEl.hidden, false);
    assert.equal(dom.safariBottomEl.hidden, true);
    assert.equal(dom.stageEl.style.getPropertyValue("--device-bezel-x"), "64px");
    assert.equal(dom.stageEl.style.getPropertyValue("--device-bezel-y"), "16px");

    ac.abort();
    ctrl.destroy();

    // Al recrear el controlador en el mismo localStorage debe restaurar modelo, orientación y Safari bar
    const dom2 = buildDeviceFrameDom({ wrapperWidth: 1100, wrapperHeight: 720 });
    const ctrl2 = createDeviceFrameController(dom2);
    const restored = ctrl2.getState();
    assert.equal(restored.modelId, "iphone-se");
    assert.equal(restored.orientation, "landscape");
    assert.equal(restored.safariBar, true);
    assert.equal(dom2.modelSelectEl.value, "iphone-se");
    assert.equal(dom2.safariTopEl.hidden, false);
    ctrl2.destroy();
  });

  test("setFrameEnabled(false/true) oculta controles sin sobrescribir el preset guardado del usuario", () => {
    const dom = buildDeviceFrameDom({ wrapperWidth: 960, wrapperHeight: 700 });
    const ctrl = createDeviceFrameController(dom);

    ctrl.setModel("iphone-16-pro");
    ctrl.toggleOrientation();
    ctrl.toggleSafariBar();
    assert.equal(localStorage.getItem(DEVICE_MODEL_STORAGE_KEY), "iphone-16-pro");

    // Deshabilitar marcos (modo C/C++ o SQL)
    const disabledState = ctrl.setFrameEnabled(false);
    assert.equal(disabledState.frameEnabled, false);
    assert.equal(disabledState.isFramed, false);
    assert.equal(disabledState.category, "desktop");
    assert.equal(dom.switcherEl.hidden, true);
    assert.equal(dom.modelSelectEl.hidden, true);
    assert.equal(dom.rotateBtnEl.hidden, true);
    assert.equal(dom.safariBarBtnEl.hidden, true);
    assert.equal(dom.metricsEl.hidden, true);
    assert.equal(dom.stageEl.classList.contains("is-desktop"), true);
    assert.equal(dom.stageEl.classList.contains("is-framed"), false);
    assert.equal(dom.wrapperEl.classList.contains("has-device-frame"), false);
    assert.equal(dom.stageEl.style.getPropertyValue("--device-scale"), "");
    assert.equal(dom.getIframe().className, "preview-iframe device-desktop");
    assert.equal(localStorage.getItem(DEVICE_MODEL_STORAGE_KEY), "iphone-16-pro");

    // Volver a habilitar marcos (regreso a HTML/Markdown) restaura exactamente el dispositivo
    const reenabled = ctrl.setFrameEnabled(true);
    assert.equal(reenabled.frameEnabled, true);
    assert.equal(reenabled.isFramed, true);
    assert.equal(reenabled.modelId, "iphone-16-pro");
    assert.equal(reenabled.orientation, "landscape");
    assert.equal(reenabled.safariBar, true);
    assert.equal(dom.switcherEl.hidden, false);
    assert.equal(dom.modelSelectEl.hidden, false);
    assert.equal(dom.stageEl.classList.contains("is-framed"), true);
    assert.equal(dom.getIframe().className, "preview-iframe device-mobile");

    ctrl.destroy();
  });

  test("destroy() desconecta ResizeObserver, ignora mutaciones posteriores y soporta DOM vacío sin errores", () => {
    let disconnected = false;
    let observedTarget = null;
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb) {
        this.cb = cb;
      }
      observe(target) {
        observedTarget = target;
      }
      disconnect() {
        disconnected = true;
      }
    };
    globalThis.requestAnimationFrame = (fn) => {
      fn();
      return 1;
    };
    globalThis.cancelAnimationFrame = () => {};

    const dom = buildDeviceFrameDom({ wrapperWidth: 900, wrapperHeight: 650 });
    const ctrl = createDeviceFrameController(dom);
    assert.equal(observedTarget, dom.wrapperEl);

    ctrl.setModel("iphone-x");
    ctrl.destroy();
    assert.equal(disconnected, true);

    // Mutaciones tras destroy() no cambian estado
    const afterDestroy = ctrl.setModel("ipad-air");
    assert.equal(afterDestroy.modelId, "iphone-x");
    assert.equal(ctrl.toggleOrientation().orientation, "portrait");
    assert.equal(ctrl.toggleSafariBar().safariBar, false);

    // Controlador con DOM vacío no lanza errores
    localStorage.clear();
    const emptyCtrl = createDeviceFrameController({});
    assert.equal(emptyCtrl.getState().modelId, "desktop");
    emptyCtrl.setModel("iphone-x");
    assert.equal(emptyCtrl.getState().modelId, "iphone-x");
    emptyCtrl.setActiveUrlLabel("demo.html");
    emptyCtrl.updateScale();
    emptyCtrl.destroy();
  });
});
