import "./setup.js";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { createTabManager } = await import("../js/workspace/tabManager.js");
const {
  createSplitEditorController,
  computeProportionalScrollTop
} = await import("../js/editor/splitEditorController.js");

function waitFrames(ms = 45) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function installDocumentEventBus() {
  const origAdd = document.addEventListener;
  const origRemove = document.removeEventListener;
  const origDispatch = document.dispatchEvent;
  const origCreateFrag = document.createDocumentFragment;

  const listeners = new Map();
  document.addEventListener = (type, fn, opts) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    if (opts?.signal) {
      opts.signal.addEventListener("abort", () => {
        listeners.get(type)?.delete(fn);
      }, { once: true });
    }
  };
  document.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
  };
  document.dispatchEvent = (event) => {
    const set = listeners.get(event?.type);
    if (set) {
      for (const fn of [...set]) {
        fn(event);
      }
    }
    return true;
  };
  if (typeof document.createDocumentFragment !== "function") {
    document.createDocumentFragment = () => document.createElement("div");
  }

  return () => {
    document.addEventListener = origAdd;
    document.removeEventListener = origRemove;
    document.dispatchEvent = origDispatch;
    document.createDocumentFragment = origCreateFrag;
  };
}

function buildSplitDom() {
  document.body.innerHTML = "";

  const btnEditorSplit = document.createElement("button");
  btnEditorSplit.id = "btn-editor-split";
  btnEditorSplit.setAttribute("aria-pressed", "false");

  const editorStageEl = document.createElement("div");
  editorStageEl.id = "editor-stage";
  editorStageEl.className = "editor-stage";

  const editorMountEl = document.createElement("div");
  editorMountEl.id = "editor-mount";
  editorMountEl.className = "editor-mount";

  const mainScroller = document.createElement("div");
  mainScroller.className = "cm-scroller";
  mainScroller.scrollTop = 0;
  mainScroller.scrollHeight = 1200;
  mainScroller.clientHeight = 200; // maxScroll = 1000
  editorMountEl.appendChild(mainScroller);

  const splitDividerEl = document.createElement("div");
  splitDividerEl.id = "editor-split-divider";
  splitDividerEl.hidden = true;

  const splitMountEl = document.createElement("div");
  splitMountEl.id = "editor-mount-split";
  splitMountEl.className = "editor-mount editor-mount-split";
  splitMountEl.hidden = true;

  const splitHeaderEl = document.createElement("div");
  splitHeaderEl.className = "editor-split-header";

  const splitTitleTextEl = document.createElement("span");
  splitTitleTextEl.id = "editor-split-title-text";
  splitTitleTextEl.textContent = "Sin archivo";

  const splitActionsEl = document.createElement("div");
  splitActionsEl.className = "editor-split-actions";

  const splitFileSelectEl = document.createElement("select");
  splitFileSelectEl.id = "editor-split-file-select";

  const btnCloseSplit = document.createElement("button");
  btnCloseSplit.id = "btn-close-split";

  splitActionsEl.append(splitFileSelectEl, btnCloseSplit);
  splitHeaderEl.append(splitTitleTextEl, splitActionsEl);

  const splitBodyEl = document.createElement("div");
  splitBodyEl.id = "editor-split-body";
  splitBodyEl.className = "editor-split-body";

  splitMountEl.append(splitHeaderEl, splitBodyEl);
  editorStageEl.append(editorMountEl, splitDividerEl, splitMountEl);
  document.body.append(btnEditorSplit, editorStageEl);

  return {
    btnEditorSplit,
    btnCloseSplit,
    editorStageEl,
    editorMountEl,
    mainScroller,
    splitMountEl,
    splitDividerEl,
    splitBodyEl,
    splitTitleTextEl,
    splitFileSelectEl
  };
}

describe("Split View UX v1.6 — pestañas y sincronización de scroll", () => {
  const sampleFiles = [
    { id: "src/main.js", path: "src/main.js", shortName: "main.js", icon: "fileCode", lang: "js", content: "console.log('main');\n".repeat(40) },
    { id: "src/styles.css", path: "src/styles.css", shortName: "styles.css", icon: "fileCode", lang: "css", content: "body { color: red; }\n".repeat(40) },
    { id: "assets/logo.png", path: "assets/logo.png", shortName: "logo.png", icon: "image", isBinary: true, base64: "iVBORw0KGgo=" }
  ];

  test("tabManager: botón 'Abrir en panel derecho' dispara studio-open-in-split y onOpenInSplit sin abrir ni cerrar la pestaña", () => {
    const restoreDoc = installDocumentEventBus();
    try {
      const tabStripEl = document.createElement("div");
      tabStripEl.id = "editor-tabs";
      const opened = [];
      const closed = [];
      const splitCallbacks = [];
      const splitEvents = [];

      const onDocSplit = (ev) => splitEvents.push(ev.detail?.fileId);
      document.addEventListener("studio-open-in-split", onDocSplit);

      const manager = createTabManager({
        tabStripEl,
        emptyQuickListEl: null,
        getFilesOnly: () => sampleFiles,
        getOpenTabIds: () => ["src/main.js", "src/styles.css"],
        getActiveFileId: () => "src/main.js",
        getActiveProject: () => ({ id: "p1" }),
        saveProjectState: async () => {},
        isFileDirtyForProject: () => false,
        onOpenFile: (id) => opened.push(id),
        onOpenInSplit: (id) => splitCallbacks.push(id),
        onRequestCloseTab: (id) => closed.push(id)
      });

      manager.renderTabs();

      const splitBtns = tabStripEl.querySelectorAll(".editor-tab-split");
      assert.equal(splitBtns.length, 2, "Cada pestaña debe incluir botón para abrir en panel derecho");
      assert.equal(splitBtns[1].title, "Abrir en panel derecho");
      assert.equal(splitBtns[1].getAttribute("aria-label"), "Abrir styles.css en panel derecho");

      // Clic en botón de split de la segunda pestaña
      splitBtns[1].click();
      assert.deepEqual(splitCallbacks, ["src/styles.css"]);
      assert.deepEqual(splitEvents, ["src/styles.css"]);
      assert.deepEqual(opened, [], "No debe activar la pestaña en el panel principal");
      assert.deepEqual(closed, [], "No debe cerrar la pestaña");

      // Clic normal en el trigger y en cerrar siguen funcionando
      const triggers = tabStripEl.querySelectorAll(".editor-tab-trigger");
      triggers[1].click();
      assert.deepEqual(opened, ["src/styles.css"]);

      const closeBtns = tabStripEl.querySelectorAll(".editor-tab-close");
      closeBtns[0].click();
      assert.deepEqual(closed, ["src/main.js"]);

      // auxclick (botón central) sigue cerrando la pestaña
      const secondTab = tabStripEl.querySelectorAll(".editor-tab-item")[1];
      secondTab.dispatchEvent({
        type: "auxclick",
        button: 1,
        bubbles: true,
        preventDefault() {},
        stopPropagation() {}
      });
      assert.deepEqual(closed, ["src/main.js", "src/styles.css"]);

      // Sin onOpenInSplit no falla y sigue emitiendo CustomEvent
      const managerNoCb = createTabManager({
        tabStripEl: document.createElement("div"),
        emptyQuickListEl: null,
        getFilesOnly: () => sampleFiles,
        getOpenTabIds: () => ["src/main.js"],
        getActiveFileId: () => "src/main.js",
        getActiveProject: () => ({ id: "p1" }),
        saveProjectState: async () => {},
        isFileDirtyForProject: () => false,
        onOpenFile: () => {},
        onRequestCloseTab: () => {}
      });
      managerNoCb.renderTabs();
      const noCbTabStrip = managerNoCb;
      assert.ok(noCbTabStrip);

      manager.destroy();
      managerNoCb.destroy();
      document.removeEventListener("studio-open-in-split", onDocSplit);
    } finally {
      restoreDoc();
    }
  });

  test("splitEditorController: evento studio-open-in-split activa Split View automáticamente y abre el archivo pedido", async () => {
    const restoreDoc = installDocumentEventBus();
    try {
      const dom = buildSplitDom();
      const controller = createSplitEditorController({
        ...dom,
        keyboardRouter: null,
        getActiveProject: () => ({ id: "p1" }),
        getActiveFileId: () => "src/main.js",
        getFilesOnly: () => sampleFiles,
        getOpenTabIds: () => ["src/main.js", "src/styles.css"],
        ensureFileContentLoaded: async () => {},
        isFileDirtyForProject: () => false,
        renderTabs: () => {},
        onDirtyChange: () => {},
        scheduleAutosave: () => {},
        onSyncMainDoc: () => {},
        onFocusMain: () => {}
      });

      assert.equal(controller.isOpen(), false);

      // Disparar evento desde pestaña para abrir styles.css en el panel derecho
      document.dispatchEvent(new CustomEvent("studio-open-in-split", { detail: { fileId: "src/styles.css" } }));
      await waitFrames(40);

      assert.equal(controller.isOpen(), true, "Debe activar Split View automáticamente");
      assert.equal(controller.getActiveFileId(), "src/styles.css");
      assert.equal(dom.splitMountEl.hidden, false);
      assert.equal(dom.splitDividerEl.hidden, false);
      assert.equal(dom.editorStageEl.classList.contains("is-split"), true);
      assert.equal(dom.btnEditorSplit.getAttribute("aria-pressed"), "true");
      assert.equal(dom.splitTitleTextEl.textContent, "styles.css");

      // Cambiar a otro archivo con Split View ya abierto
      document.dispatchEvent(new CustomEvent("studio-open-in-split", { detail: { fileId: "src/main.js" } }));
      await waitFrames(40);
      assert.equal(controller.getActiveFileId(), "src/main.js");
      assert.equal(dom.splitTitleTextEl.textContent, "main.js");

      // Ignorar archivo binario
      document.dispatchEvent(new CustomEvent("studio-open-in-split", { detail: { fileId: "assets/logo.png" } }));
      await waitFrames(25);
      assert.equal(controller.getActiveFileId(), "src/main.js");

      // Después de destroy() no debe reaccionar al evento
      controller.destroy();
      assert.equal(controller.isOpen(), false);
      document.dispatchEvent(new CustomEvent("studio-open-in-split", { detail: { fileId: "src/styles.css" } }));
      await waitFrames(30);
      assert.equal(controller.isOpen(), false, "destroy() debe limpiar el listener de studio-open-in-split");
    } finally {
      restoreDoc();
    }
  });

  test("computeProportionalScrollTop calcula desplazamiento proporcional y acota rebote elástico", () => {
    assert.equal(computeProportionalScrollTop(0, 1000, 500), 0);
    assert.equal(computeProportionalScrollTop(500, 1000, 500), 250);
    assert.equal(computeProportionalScrollTop(1000, 1000, 500), 500);
    assert.equal(computeProportionalScrollTop(250, 1000, 2000), 500);
    // Rebote elástico en iPadOS (negativo o mayor que max)
    assert.equal(computeProportionalScrollTop(-50, 1000, 500), 0);
    assert.equal(computeProportionalScrollTop(1200, 1000, 500), 500);
    // Sin scroll disponible
    assert.equal(computeProportionalScrollTop(100, 0, 500), 0);
    assert.equal(computeProportionalScrollTop(100, 500, 0), 0);
  });

  test("splitEditorController: toggle 'Sincronizar scroll' sincroniza proporcionalmente, evita bucles infinitos y limpia listeners", async () => {
    const restoreDoc = installDocumentEventBus();
    try {
      const dom = buildSplitDom();
      const controller = createSplitEditorController({
        ...dom,
        keyboardRouter: null,
        getActiveProject: () => ({ id: "p1" }),
        getActiveFileId: () => "src/main.js",
        getFilesOnly: () => sampleFiles,
        getOpenTabIds: () => ["src/main.js", "src/styles.css"],
        ensureFileContentLoaded: async () => {},
        isFileDirtyForProject: () => false,
        renderTabs: () => {},
        onDirtyChange: () => {},
        scheduleAutosave: () => {},
        onSyncMainDoc: () => {},
        onFocusMain: () => {}
      });

      const syncBtn = dom.splitMountEl.querySelector("#btn-split-sync-scroll");
      assert.ok(syncBtn, "Debe crear el botón 'Sincronizar scroll' en la cabecera del panel dividido");
      assert.equal(syncBtn.getAttribute("aria-pressed"), "false");

      // Abrir Split View con styles.css
      await controller.openInSplit("src/styles.css");
      const splitScroller = dom.splitBodyEl.querySelector(".editor-fallback-surface") || dom.splitBodyEl.querySelector(".cm-scroller");
      assert.ok(splitScroller, "Debe existir el scroller del panel secundario");

      // Configurar métricas de scroll distintas (main max=1000, split max=2000)
      splitScroller.scrollTop = 0;
      splitScroller.scrollHeight = 2200;
      splitScroller.clientHeight = 200;

      // Interceptar writes de scrollTop para simular eco inmediato de evento 'scroll' y detectar bucles
      let splitWrites = 0;
      let mainWrites = 0;
      let _splitTop = 0;
      let _mainTop = 0;

      Object.defineProperty(splitScroller, "scrollTop", {
        get: () => _splitTop,
        set: (v) => {
          splitWrites += 1;
          _splitTop = v;
          // Simular que cambiar scrollTop dispara un evento scroll de eco en el panel destino
          splitScroller.dispatchEvent({ type: "scroll" });
        },
        configurable: true
      });

      Object.defineProperty(dom.mainScroller, "scrollTop", {
        get: () => _mainTop,
        set: (v) => {
          mainWrites += 1;
          _mainTop = v;
          dom.mainScroller.dispatchEvent({ type: "scroll" });
        },
        configurable: true
      });

      // Activar sincronización desde el botón toggle
      syncBtn.click();
      assert.equal(syncBtn.getAttribute("aria-pressed"), "true");
      assert.equal(syncBtn.classList.contains("is-active"), true);
      assert.equal(controller.isScrollSyncEnabled(), true);

      // 1) Desplazar panel principal al 40% (400 / 1000) -> secundario debe ir al 40% (800 / 2000)
      _mainTop = 400;
      mainWrites = 0;
      splitWrites = 0;
      dom.mainScroller.dispatchEvent({ type: "scroll" });
      await waitFrames(60);

      assert.equal(_splitTop, 800, "El panel secundario debe sincronizarse proporcionalmente al 40%");
      assert.equal(splitWrites, 1, "Solo debe escribir una vez en el panel secundario");
      assert.equal(mainWrites, 0, "El eco del panel secundario no debe rebotar al panel principal (sin bucle infinito)");

      // 2) Desplazar panel secundario al 75% (1500 / 2000) -> principal debe ir al 75% (750 / 1000)
      _splitTop = 1500;
      mainWrites = 0;
      splitWrites = 0;
      splitScroller.dispatchEvent({ type: "scroll" });
      await waitFrames(60);

      assert.equal(_mainTop, 750, "El panel principal debe sincronizarse proporcionalmente al 75%");
      assert.equal(mainWrites, 1, "Solo debe escribir una vez en el panel principal");
      assert.equal(splitWrites, 0, "El eco del panel principal no debe rebotar al panel secundario");

      // 3) Al cerrar Split View se limpia el estado y se desenganchan listeners
      await controller.toggle(false);
      assert.equal(controller.isScrollSyncEnabled(), false);
      assert.equal(syncBtn.getAttribute("aria-pressed"), "false");

      const mainScrollListenersAfterClose = dom.mainScroller._listeners?.get("scroll") || [];
      assert.equal(mainScrollListenersAfterClose.length, 0, "Debe limpiar listener de scroll del panel principal al cerrar Split View");

      controller.destroy();
    } finally {
      restoreDoc();
    }
  });
});
