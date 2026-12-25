import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHELL_CACHE } from "./helpers/appMeta.js";
import { createSwHarness } from "./helpers/swHarness.js";

import {
  applyPendingPwaUpdate,
  hasPendingPwaUpdate,
  onPwaUpdateAvailable,
  registerPwaServiceWorker
} from "../js/workspace/pwaBootstrap.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createMockElement(tagName) {
  const listeners = new Map();
  const attributes = new Map();
  const el = {
    tagName: String(tagName).toUpperCase(),
    id: "",
    className: "",
    type: "",
    textContent: "",
    disabled: false,
    hidden: false,
    children: [],
    parentNode: null,
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get("click") || []) {
        fn({ type: "click", target: el });
      }
    }
  };
  return el;
}

function findById(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  for (const child of root.children || []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function countById(root, id) {
  if (!root) return 0;
  let count = root.id === id ? 1 : 0;
  for (const child of root.children || []) {
    count += countById(child, id);
  }
  return count;
}

function installBrowserMock({ controller = null, registration = null } = {}) {
  const body = createMockElement("body");
  const docListeners = new Map();
  const winListeners = new Map();
  const swListeners = new Map();
  const eventsLog = [];
  let reloadCalls = 0;

  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };

  globalThis.document = {
    hidden: false,
    readyState: "complete",
    body,
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => findById(body, id),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  globalThis.window = {
    location: {
      protocol: "https:",
      hostname: "studio.example.com",
      search: "",
      reload() {
        reloadCalls += 1;
        eventsLog.push("reload");
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      eventsLog.push(`event:${ev.type}`);
      for (const fn of winListeners.get(ev.type) || []) {
        fn(ev);
      }
      return true;
    }
  };

  const swContainer = {
    controller,
    addEventListener(type, fn) {
      if (!swListeners.has(type)) swListeners.set(type, []);
      swListeners.get(type).push(fn);
    },
    register: () => Promise.resolve(registration)
  };

  Object.defineProperty(globalThis, "navigator", {
    value: { serviceWorker: swContainer },
    configurable: true,
    writable: true
  });

  return {
    body,
    eventsLog,
    getReloadCalls: () => reloadCalls,
    triggerControllerChange() {
      for (const fn of swListeners.get("controllerchange") || []) {
        fn({ type: "controllerchange" });
      }
    }
  };
}

function createMockRegistration({ waiting = null, installing = null } = {}) {
  const regListeners = new Map();
  const reg = {
    waiting,
    installing,
    update: () => Promise.resolve(),
    addEventListener(type, fn) {
      if (!regListeners.has(type)) regListeners.set(type, []);
      regListeners.get(type).push(fn);
    },
    emit(type) {
      for (const fn of regListeners.get(type) || []) {
        fn({ type });
      }
    }
  };
  return reg;
}

function createMockWorker(initialState = "installing") {
  const listeners = new Map();
  const messages = [];
  const worker = {
    state: initialState,
    messages,
    postMessage(msg) {
      messages.push(msg);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    setState(nextState) {
      worker.state = nextState;
      for (const fn of listeners.get("statechange") || []) {
        fn({ type: "statechange" });
      }
    }
  };
  return worker;
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("PWA One-Tap Update Banner & SW SKIP_WAITING", () => {
  let prevDocument;
  let prevWindow;
  let prevCustomEvent;
  let prevNavigator;

  beforeEach(() => {
    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevCustomEvent = globalThis.CustomEvent;
    prevNavigator = globalThis.navigator;
  });

  afterEach(() => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.CustomEvent = prevCustomEvent;
    if (prevNavigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", {
        value: prevNavigator,
        configurable: true,
        writable: true
      });
    }
  });

  test("muestra el banner de actualización cuando existe un SW en espera (registration.waiting) sin duplicarlo", async () => {
    const waitingWorker = createMockWorker("installed");
    const reg = createMockRegistration({ waiting: waitingWorker });
    const env = installBrowserMock({ controller: { state: "activated" }, registration: reg });

    registerPwaServiceWorker();
    await flushMicrotasks();

    const banner = globalThis.document.getElementById("pwa-update-banner");
    assert.ok(banner, "Debe crear #pwa-update-banner");
    assert.equal(banner.getAttribute("role"), "status");
    assert.equal(banner.getAttribute("aria-live"), "polite");
    assert.equal(banner.children[0].textContent, "Nueva versión disponible");
    assert.equal(banner.children[1].textContent, "Actualizar");
    assert.equal(banner.children[2].textContent, "×");

    // Disparar updatefound adicional no debe duplicar el banner
    const nextInstalling = createMockWorker("installing");
    reg.installing = nextInstalling;
    reg.emit("updatefound");
    nextInstalling.setState("installed");
    assert.equal(countById(env.body, "pwa-update-banner"), 1, "No debe duplicar #pwa-update-banner");
  });

  test("muestra el banner en updatefound -> installed cuando ya existe un controller activo", async () => {
    const installingWorker = createMockWorker("installing");
    const reg = createMockRegistration({ waiting: null, installing: installingWorker });
    installBrowserMock({ controller: { state: "activated" }, registration: reg });

    registerPwaServiceWorker();
    await flushMicrotasks();
    assert.equal(globalThis.document.getElementById("pwa-update-banner"), null);

    reg.emit("updatefound");
    installingWorker.setState("installed");

    const banner = globalThis.document.getElementById("pwa-update-banner");
    assert.ok(banner, "Debe mostrar el banner tras updatefound -> installed con controller activo");
  });

  test("no muestra el banner en la primera instalación (sin controller)", async () => {
    const installingWorker = createMockWorker("installing");
    const reg = createMockRegistration({ waiting: null, installing: installingWorker });
    installBrowserMock({ controller: null, registration: reg });

    registerPwaServiceWorker();
    await flushMicrotasks();

    reg.emit("updatefound");
    installingWorker.setState("installed");

    assert.equal(
      globalThis.document.getElementById("pwa-update-banner"),
      null,
      "No debe mostrar banner de actualización en la primera instalación"
    );
  });

  test("hacer clic en 'Actualizar' envía SKIP_WAITING, emite studio-pwa-before-reload y recarga una sola vez en controllerchange", async () => {
    const waitingWorker = createMockWorker("installed");
    const reg = createMockRegistration({ waiting: waitingWorker });
    const env = installBrowserMock({ controller: { state: "activated" }, registration: reg });

    registerPwaServiceWorker();
    await flushMicrotasks();

    const banner = globalThis.document.getElementById("pwa-update-banner");
    const updateBtn = banner.children[1];
    updateBtn.click();
    // Segundo clic no debe re-enviar postMessage
    updateBtn.click();

    assert.deepEqual(waitingWorker.messages, [{ type: "SKIP_WAITING" }]);
    assert.equal(updateBtn.disabled, true);
    assert.equal(env.getReloadCalls(), 0, "No debe recargar antes de controllerchange");

    env.triggerControllerChange();
    env.triggerControllerChange();

    assert.equal(env.getReloadCalls(), 1, "Debe recargar exactamente una vez");
    assert.deepEqual(
      env.eventsLog,
      ["event:studio-pwa-before-reload", "reload"],
      "Debe emitir studio-pwa-before-reload sincrónicamente antes de window.location.reload()"
    );
  });

  test("hacer clic en el botón de descartar ('×') oculta y remueve el banner", async () => {
    const waitingWorker = createMockWorker("installed");
    const reg = createMockRegistration({ waiting: waitingWorker });
    installBrowserMock({ controller: { state: "activated" }, registration: reg });

    registerPwaServiceWorker();
    await flushMicrotasks();

    const banner = globalThis.document.getElementById("pwa-update-banner");
    assert.ok(banner);
    const dismissBtn = banner.children[2];
    dismissBtn.click();

    assert.equal(banner.hidden, true);
    assert.equal(globalThis.document.getElementById("pwa-update-banner"), null);
  });

  test("no lanza errores si faltan DOM o APIs de Service Worker en entornos Node", async () => {
    delete globalThis.navigator;
    assert.doesNotThrow(() => registerPwaServiceWorker());

    const waitingWorker = createMockWorker("installed");
    const reg = createMockRegistration({ waiting: waitingWorker });
    installBrowserMock({ controller: { state: "activated" }, registration: reg });
    globalThis.document = { readyState: "complete" }; // Sin body ni createElement

    assert.doesNotThrow(() => registerPwaServiceWorker());
    await flushMicrotasks();
  });

  test("sw.js maneja el mensaje SKIP_WAITING llamando a self.skipWaiting() e ignora otros mensajes", () => {
    const swCode = fs.readFileSync(path.join(ROOT_DIR, "sw.js"), "utf8");
    assert.ok(swCode.includes(`SHELL_CACHE = "${SHELL_CACHE}"`));

    const harness = createSwHarness({
      rootDir: ROOT_DIR,
      origin: "https://ide.local",
      fetch: async () => ({ ok: true, status: 200, type: "basic", clone: () => ({}) })
    });

    assert.equal(typeof harness.listeners.get("message"), "function", "sw.js debe registrar listener 'message'");

    harness.triggerMessage({ type: "OTHER_MESSAGE" });
    harness.triggerMessage(null);
    harness.triggerMessage(undefined);
    assert.equal(harness.getSkipWaitingCalls(), 0, "No debe llamar skipWaiting para otros mensajes");

    harness.triggerMessage({ type: "SKIP_WAITING" });
    assert.equal(harness.getSkipWaitingCalls(), 1, "Debe llamar self.skipWaiting() al recibir SKIP_WAITING");
  });

  test("applyPendingPwaUpdate(), hasPendingPwaUpdate() y onPwaUpdateAvailable() permiten aplicar la actualización desde Configuración", async () => {
    const waitingWorker = createMockWorker("installed");
    const reg = createMockRegistration({ waiting: waitingWorker });
    const env = installBrowserMock({ controller: { state: "activated" }, registration: reg });

    let notifiedCount = 0;
    const unsubscribe = onPwaUpdateAvailable(() => {
      notifiedCount += 1;
    });

    try {
      registerPwaServiceWorker();
      await flushMicrotasks();

      assert.equal(hasPendingPwaUpdate(), true);
      assert.equal(notifiedCount, 1);

      const applied = applyPendingPwaUpdate();
      assert.equal(applied, true);
      assert.equal(applyPendingPwaUpdate(), false, "No debe reenviar SKIP_WAITING en clics repetidos");
      assert.deepEqual(waitingWorker.messages, [{ type: "SKIP_WAITING" }]);

      env.triggerControllerChange();
      assert.equal(env.getReloadCalls(), 1);
      assert.deepEqual(env.eventsLog, ["event:studio-pwa-before-reload", "reload"]);
    } finally {
      unsubscribe();
    }
  });
});
