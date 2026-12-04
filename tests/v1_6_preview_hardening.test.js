import "./setup.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  COMPILER_MODES,
  mountCRunnerView,
  getCStdinHistoryKey,
  loadCStdinHistory,
  saveCStdinHistoryEntry
} from "../js/preview/cRunner.js";
import {
  bundleHtmlWithFolderAssets,
  buildWorkspaceAssetMap
} from "../js/preview/htmlBundler.js";
import { buildRuntimeAssetsBridgeScript } from "../js/preview/html/assetResolver.js";
import {
  buildSqlRunnerPreview,
  getSqlHistoryKey,
  loadSqlQueryHistory,
  saveSqlQueryHistoryEntry
} from "../js/preview/sqlRunner.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";

const SAMPLE_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
const SAMPLE_PNG_URL = `data:image/png;base64,${SAMPLE_PNG_B64}`;

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1].trim()) scripts.push(m[1]);
  }
  return scripts;
}

describe("v1.6 Preview Hardening", () => {
  test("1. cRunner terminates Clang WASM worker on window pagehide mid-compilation and cleans up listener on destroy()", () => {
    const origAdd = window.addEventListener;
    const origRemove = window.removeEventListener;
    const pagehideListeners = new Set();
    window.addEventListener = (type, fn, opts) => {
      if (type === "pagehide") {
        pagehideListeners.add(fn);
        opts?.signal?.addEventListener?.("abort", () => pagehideListeners.delete(fn), { once: true });
      }
    };
    window.removeEventListener = (type, fn) => {
      if (type === "pagehide") pagehideListeners.delete(fn);
    };

    let terminatedCount = 0;
    let postedMessages = 0;
    const fakeWorkerFactory = () => ({
      addEventListener() {},
      removeEventListener() {},
      postMessage() {
        postedMessages += 1;
      },
      terminate() {
        terminatedCount += 1;
      }
    });

    const container = document.createElement("div");
    let runner = null;
    try {
      runner = mountCRunnerView(container, {
        activeFile: { path: "main.c", shortName: "main.c", content: "int main(void){return 0;}" },
        initialMode: COMPILER_MODES.WASM,
        workerFactory: fakeWorkerFactory,
        projectId: "proj-pagehide"
      });

      assert.equal(postedMessages, 1, "Initial WASM compile should start worker");
      assert.equal(pagehideListeners.size, 1, "pagehide listener must be registered");
      assert.equal(terminatedCount, 0);

      // Simulate Safari/iPadOS suspending the PWA mid-compilation
      for (const fn of Array.from(pagehideListeners)) {
        fn();
      }
      assert.ok(terminatedCount >= 1, "pagehide must terminate active Clang WASM worker mid-compilation");

      runner.destroy();
      assert.equal(pagehideListeners.size, 0, "destroy() must clean up pagehide listener");
    } finally {
      runner?.destroy();
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    }
  });

  test("2a. htmlBundler inlines image-set() and -webkit-image-set() inside inline style='...'", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/card-1x.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/card-2x.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" }
    ]);
    const html = `<!DOCTYPE html>
<html>
<body>
  <div id="a" style="background-image: image-set('img/card-1x.png' 1x, 'img/card-2x.png' 2x)"></div>
  <div id="b" style='background-image: -webkit-image-set("img/card-1x.png" 1x, "img/card-2x.png" 2x)'></div>
</body>
</html>`;

    const out = bundleHtmlWithFolderAssets("index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(
      out.includes(`style="background-image: image-set('${SAMPLE_PNG_URL}' 1x, '${SAMPLE_PNG_URL}' 2x)"`),
      "Inline style with image-set() must inline local images"
    );
    assert.ok(
      out.includes(`style='background-image: -webkit-image-set("${SAMPLE_PNG_URL}" 1x, "${SAMPLE_PNG_URL}" 2x)'`),
      "Inline style with -webkit-image-set() must inline local images"
    );
  });

  test("2b. assetResolver on-demand resolve-asset supports srcset (img/source), video poster, and SVG image href/xlink:href", () => {
    const bridgeHtml = buildRuntimeAssetsBridgeScript(
      "",
      new Map(),
      true,
      () => null,
      undefined,
      { bridgeNonce: "nonce-v16", hasUnresolvedMedia: true }
    );
    const [scriptCode] = extractInlineScripts(bridgeHtml);
    assert.ok(scriptCode, "Runtime bridge script must be emitted when bridgeNonce & hasUnresolvedMedia are set");

    const postedToParent = [];
    const msgListeners = [];
    const parentMock = {
      postMessage(msg) {
        postedToParent.push(msg);
      }
    };

    function FakeElement(tagName) {
      this.nodeType = 1;
      this.tagName = tagName;
      this._attrs = Object.create(null);
      this._nsAttrs = Object.create(null);
      this.children = [];
    }
    FakeElement.prototype.setAttribute = function (name, val) {
      this._attrs[String(name).toLowerCase()] = String(val);
    };
    FakeElement.prototype.setAttributeNS = function (ns, name, val) {
      this._nsAttrs[`${ns}:${String(name).toLowerCase()}`] = String(val);
    };
    FakeElement.prototype.getAttribute = function (name) {
      const k = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    };
    FakeElement.prototype.removeAttribute = function (name) {
      delete this._attrs[String(name).toLowerCase()];
    };
    FakeElement.prototype.querySelectorAll = function () {
      return this.children;
    };
    Object.defineProperty(FakeElement.prototype, "firstElementChild", {
      configurable: true,
      get() {
        return this.children[0] || null;
      }
    });

    const sandbox = {
      Object,
      Array,
      String,
      RegExp,
      Number,
      Boolean,
      Math,
      JSON,
      Promise,
      decodeURIComponent,
      Element: FakeElement,
      parent: parentMock,
      document: {
        readyState: "complete",
        hidden: false,
        documentElement: new FakeElement("HTML"),
        body: new FakeElement("BODY"),
        addEventListener() {}
      },
      addEventListener(type, fn) {
        if (type === "message") msgListeners.push(fn);
      }
    };
    sandbox.window = sandbox;

    vm.runInNewContext(scriptCode, sandbox);

    const imgEl = new FakeElement("IMG");
    imgEl.setAttribute("srcset", "img/hero-1x.png 1x, img/hero-2x.png 2x");

    const sourceEl = new FakeElement("SOURCE");
    sourceEl.setAttribute("srcset", "img/pic-2x.png 2x");

    const videoEl = new FakeElement("VIDEO");
    videoEl.setAttribute("poster", "img/poster.png");

    const svgHrefEl = new FakeElement("image");
    svgHrefEl.setAttribute("href", "img/svg-href.png");

    const svgXlinkEl = new FakeElement("image");
    svgXlinkEl.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "img/svg-xlink.png");

    const requestedRefs = postedToParent
      .filter((m) => m.action === "resolve-asset" && m.nonce === "nonce-v16")
      .map((m) => m.ref);

    assert.deepEqual(
      requestedRefs.sort(),
      ["img/hero-1x.png", "img/hero-2x.png", "img/pic-2x.png", "img/poster.png", "img/svg-href.png", "img/svg-xlink.png"]
    );

    // Wrong nonce must be ignored
    for (const fn of msgListeners) {
      fn({
        source: parentMock,
        data: {
          source: "studio-ide-repl",
          action: "asset-resolved",
          nonce: "wrong-nonce",
          ref: "img/poster.png",
          canonicalPath: "img/poster.png",
          dataUrl: SAMPLE_PNG_URL
        }
      });
    }
    assert.equal(videoEl.getAttribute("poster"), "img/poster.png", "Wrong nonce must not patch element");

    // Valid nonce responses patch all 4 element types
    for (const ref of requestedRefs) {
      for (const fn of msgListeners) {
        fn({
          source: parentMock,
          data: {
            source: "studio-ide-repl",
            action: "asset-resolved",
            nonce: "nonce-v16",
            ref,
            canonicalPath: ref,
            dataUrl: SAMPLE_PNG_URL
          }
        });
      }
    }

    assert.equal(imgEl.getAttribute("srcset"), `${SAMPLE_PNG_URL} 1x, ${SAMPLE_PNG_URL} 2x`);
    assert.equal(sourceEl.getAttribute("srcset"), `${SAMPLE_PNG_URL} 2x`);
    assert.equal(videoEl.getAttribute("poster"), SAMPLE_PNG_URL);
    assert.equal(svgHrefEl.getAttribute("href"), SAMPLE_PNG_URL);
    assert.equal(svgXlinkEl.getAttribute("href"), SAMPLE_PNG_URL);
    assert.equal(svgXlinkEl._nsAttrs["http://www.w3.org/1999/xlink:xlink:href"], SAMPLE_PNG_URL);
  });

  test("3a. C/C++ batch stdin history persists max 10 entries per project, deduplicates consecutive, survives storage errors, and renders reusable chips", async () => {
    localStorage.clear();
    assert.equal(getCStdinHistoryKey("p-c"), "ide.preview.cStdinHistory.p-c");

    // Consecutive duplicates ignored & max 10 cap enforced
    for (let i = 1; i <= 12; i += 1) {
      saveCStdinHistoryEntry("p-c", `input-${i}`);
    }
    saveCStdinHistoryEntry("p-c", "input-12"); // consecutive duplicate
    const list = loadCStdinHistory("p-c");
    assert.equal(list.length, 10);
    assert.equal(list[0], "input-12");
    assert.equal(list[9], "input-3");

    // Project isolation
    saveCStdinHistoryEntry("other-proj", "isolated");
    assert.deepEqual(loadCStdinHistory("other-proj"), ["isolated"]);
    assert.equal(loadCStdinHistory("p-c")[0], "input-12");

    // Tolerant to throwing storage & corrupt JSON
    const brokenStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      }
    };
    assert.deepEqual(loadCStdinHistory("p-c", brokenStorage), []);
    assert.deepEqual(saveCStdinHistoryEntry("p-c", "ok", brokenStorage), ["ok"]);
    localStorage.setItem(getCStdinHistoryKey("corrupt-c"), "{not-json");
    assert.deepEqual(loadCStdinHistory("corrupt-c"), []);

    // UI integration in mountCRunnerView
    localStorage.clear();
    const container = document.createElement("div");
    const runner = mountCRunnerView(container, {
      activeFile: { path: "main.c", shortName: "main.c", content: "#include <stdio.h>\nint main(){int x; scanf(\"%d\", &x); return 0;}" },
      initialMode: COMPILER_MODES.WASM,
      projectId: "proj-ui-c",
      wasmFn: async () => ({ status: 0, success: true, stdout: "ok", stderr: "", compilerOut: "", compilerErr: "" })
    });

    try {
      await new Promise((r) => setTimeout(r, 10));
      const textarea = container.querySelector(".c-stdin-textarea");
      const btnSendStdin = container.querySelector(".btn-c-send-stdin");
      assert.ok(textarea && btnSendStdin);

      textarea.value = "10 20\n30";
      btnSendStdin.click();
      await new Promise((r) => setTimeout(r, 10));

      assert.deepEqual(loadCStdinHistory("proj-ui-c"), ["10 20\n30"]);
      const chips = container.querySelectorAll(".c-stdin-history-chip");
      assert.equal(chips.length, 1);

      textarea.value = "";
      chips[0].click();
      assert.equal(textarea.value, "10 20\n30", "Clicking recent stdin chip must refill batch textarea");
    } finally {
      runner.destroy();
    }
  });

  test("3b. SQL query history persists per project, works across sandboxed iframe via nonce-authenticated postMessage, and renders clickable chips", async () => {
    localStorage.clear();
    assert.equal(getSqlHistoryKey("p-sql"), "ide.preview.sqlHistory.p-sql");

    for (let i = 1; i <= 12; i += 1) {
      saveSqlQueryHistoryEntry("p-sql", `SELECT ${i};`);
    }
    saveSqlQueryHistoryEntry("p-sql", "SELECT 12;"); // consecutive duplicate
    const saved = loadSqlQueryHistory("p-sql");
    assert.equal(saved.length, 10);
    assert.equal(saved[0], "SELECT 12;");
    assert.equal(saved[9], "SELECT 3;");

    // Tolerant to throwing storage
    const brokenStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      }
    };
    assert.deepEqual(loadSqlQueryHistory("p-sql", brokenStorage), []);
    assert.deepEqual(saveSqlQueryHistoryEntry("p-sql", "SELECT 1;", brokenStorage), ["SELECT 1;"]);

    // Verify iframe script renders recentQueries chips and posts nonce-authenticated sql-history-push
    const sqlHtml = buildSqlRunnerPreview(
      { path: "db.sql", shortName: "db.sql", content: "CREATE TABLE t(id INT); INSERT INTO t VALUES (1);" },
      { bridgeNonce: "nonce-sql-16", recentQueries: ["SELECT * FROM t;"] }
    );
    const scripts = extractInlineScripts(sqlHtml);
    const runnerScript = scripts[scripts.length - 1];
    assert.ok(runnerScript && runnerScript.includes("sql-history-push"));

    const posted = [];
    const byId = Object.create(null);
    function makeEl(id, tag = "div") {
      const el = {
        id,
        tagName: tag.toUpperCase(),
        value: "",
        textContent: "",
        title: "",
        hidden: false,
        className: "",
        style: {},
        children: [],
        _listeners: Object.create(null),
        addEventListener(type, fn) {
          (this._listeners[type] ||= []).push(fn);
        },
        click() {
          for (const fn of this._listeners.click || []) fn();
        },
        focus() {},
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        set innerHTML(_v) {
          this.children = [];
        }
      };
      if (id) byId[id] = el;
      return el;
    }

    makeEl("results-area");
    makeEl("engine-status");
    const queryInput = makeEl("interactive-sql", "textarea");
    const historyBar = makeEl("sql-history-bar");
    const historyChips = makeEl("sql-history-chips");
    const btnRun = makeEl("btn-run-query", "button");
    makeEl("btn-reset-db", "button");
    makeEl("btn-export-csv", "button");
    makeEl("btn-export-json", "button");

    const sqlCtx = {
      Object,
      Array,
      String,
      Number,
      Boolean,
      Math,
      JSON,
      RegExp,
      Promise,
      parent: {
        postMessage(msg) {
          posted.push(msg);
        }
      },
      document: {
        getElementById: (id) => byId[id] || null,
        createElement: (tag) => makeEl("", tag)
      },
      initSqlJs: () =>
        Promise.resolve({
          Database: function FakeDb() {
            this.exec = () => [{ columns: ["id"], values: [[1]] }];
            this.close = () => {};
          }
        }),
      addEventListener() {}
    };
    sqlCtx.window = sqlCtx;
    vm.runInNewContext(runnerScript, sqlCtx);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(historyBar.hidden, false);
    assert.equal(historyChips.children.length, 1);
    historyChips.children[0].click();
    assert.equal(queryInput.value, "SELECT * FROM t;", "Clicking SQL history chip must refill query textarea");

    queryInput.value = "SELECT id FROM t LIMIT 5;";
    btnRun.click();
    const pushMsg = posted.find((m) => m.action === "sql-history-push");
    assert.ok(pushMsg, "Running a custom SQL query must post sql-history-push to parent");
    assert.equal(pushMsg.nonce, "nonce-sql-16");
    assert.equal(pushMsg.query, "SELECT id FROM t LIMIT 5;");
    assert.equal(historyChips.children.length, 2);

    // livePreviewModal integration: injects saved SQL history & persists authenticated sql-history-push
    localStorage.clear();
    saveSqlQueryHistoryEntry("proj-sql-modal", "SELECT count(*) FROM items;");

    const origAdd = window.addEventListener;
    const origRemove = window.removeEventListener;
    const msgListeners = new Set();
    window.addEventListener = (type, fn, opts) => {
      if (type === "message") {
        msgListeners.add(fn);
        opts?.signal?.addEventListener?.("abort", () => msgListeners.delete(fn), { once: true });
      }
    };
    window.removeEventListener = (type, fn) => {
      if (type === "message") msgListeners.delete(fn);
    };

    document.body.children = [];
    const dialog = document.createElement("dialog");
    dialog.id = "preview-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    iframe.contentWindow = { postMessage() {} };
    const consoleList = document.createElement("div");
    consoleList.id = "preview-console-list";
    dialog.append(iframe, consoleList);
    document.body.appendChild(dialog);

    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-modal-sql",
      getWorkspaceSnapshot: () => ({
        projectId: "proj-sql-modal",
        activeFileId: "schema.sql",
        files: [{ path: "schema.sql", shortName: "schema.sql", content: "CREATE TABLE items(id INT);" }]
      })
    });

    try {
      await modal.openPreview();
      assert.ok(
        iframe.srcdoc.includes("SELECT count(*) FROM items;"),
        "livePreviewModal must pass persisted SQL history to buildSqlRunnerPreview"
      );

      // Invalid nonce -> ignored
      for (const fn of msgListeners) {
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "bad-nonce", action: "sql-history-push", query: "DROP TABLE items;" }
        });
      }
      assert.deepEqual(loadSqlQueryHistory("proj-sql-modal"), ["SELECT count(*) FROM items;"]);

      // Valid nonce -> persisted
      for (const fn of msgListeners) {
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "nonce-modal-sql", action: "sql-history-push", query: "SELECT * FROM items;" }
        });
      }
      assert.deepEqual(loadSqlQueryHistory("proj-sql-modal"), [
        "SELECT * FROM items;",
        "SELECT count(*) FROM items;"
      ]);
    } finally {
      modal.destroy();
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    }
  });
});
