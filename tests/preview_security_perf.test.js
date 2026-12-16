import "./setup.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sanitizeSvgMarkup } from "../js/preview/previewUtils.js";
import { buildConsoleBridgeScript } from "../js/preview/html/consoleBridge.js";
import {
  buildRuntimeAssetsBridgeScript,
  isSensitivePreviewAssetPath
} from "../js/preview/html/assetResolver.js";
import {
  buildStandaloneJsPreview,
  buildStandaloneTsPreview,
  buildStandaloneImagePreview
} from "../js/preview/html/standalonePreviews.js";
import { bundleHtmlWithFolderAssets, buildWorkspaceAssetMap } from "../js/preview/htmlBundler.js";
import { buildStandalonePythonPreview } from "../js/preview/pythonRunner.js";
import { buildSqlRunnerPreview } from "../js/preview/sqlRunner.js";
import { compileAndRunWithClang } from "../js/preview/clangWorker.js";
import { mountCRunnerView, COMPILER_MODES } from "../js/preview/cRunner.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    scripts.push(m[1]);
  }
  return scripts;
}

describe("Preview Security & iPadOS Performance Hardening", () => {
  describe("1. SVG sanitization blocks external HTTP/HTTPS URIs", () => {
    test("sanitizeSvgMarkup rejects http:, https:, and protocol-relative URIs in <use>, <image>, <feImage>, and CSS url()", () => {
      const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <style>
          .a { background: url("https://evil.example/track.png"); }
          .b { fill: url(http://evil.example/pixel.gif); }
          .c { mask: url(//evil.example/mask.svg); }
        </style>
        <use href="https://evil.example/sprite.svg#x" />
        <use xlink:href="&#x68;ttps://evil.example/entity.svg#y" />
        <image href="http://evil.example/pic.png" width="10" height="10" />
        <feImage xlink:href="//evil.example/filter.png" />
        <rect style="background-image:url('https://evil.example/bg.png')" fill="url(https://evil.example/grad.svg#g)" />
        <use href="#local-symbol" />
      </svg>`;

      const clean = sanitizeSvgMarkup(dirty);
      assert.ok(clean);
      assert.doesNotMatch(clean, /evil\.example/i);
      assert.doesNotMatch(clean, /(?:href\s*=|url\s*\()[^>"')]*https?:/i);
      assert.doesNotMatch(clean, /(?:href\s*=|url\s*\()[^>"')]*\/\//i);
      assert.match(clean, /href="#local-symbol"/);
    });
  });

  describe("2. htmlBundler: quote-aware meta refresh stripper, CSP meta & nonce propagation", () => {
    test("strips obfuscated <meta http-equiv=refresh> and <base>, injects strict CSP and passes bridgeNonce", () => {
      const rawHtml = `<!DOCTYPE html>
      <html>
        <head>
          <meta content="0;url=https://evil.example" http-equiv="&#x72;efresh">
          <meta title="x > y" http-equiv='ReFrEsH' content="0;url=https://evil.example">
          <meta http-equiv=&#114;efresh content="1;url=https://evil.example">
          <base href="https://evil.example/">
          <title>Test</title>
        </head>
        <body><h1>OK</h1></body>
      </html>`;

      const out = bundleHtmlWithFolderAssets("index.html", rawHtml, new Map(), null, (c) => c, null, true, {
        bridgeNonce: "nonce-html-123"
      });

      assert.doesNotMatch(out, /evil\.example/i);
      assert.doesNotMatch(out, /<base\b/i);
      assert.match(out, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
      assert.ok(out.includes('var bridgeNonce = "nonce-html-123"'));
      assert.ok(!out.includes("window.bridgeNonce"));
    });
  });

  describe("3. standalonePreviews & pythonRunner CSP meta tags", () => {
    test("buildStandaloneImagePreview, buildStandaloneJsPreview, buildStandaloneTsPreview & buildStandalonePythonPreview inject strict CSP", () => {
      const imgHtml = buildStandaloneImagePreview({
        path: "logo.png",
        shortName: "logo.png",
        isBinary: true,
        base64: "iVBORw0KGgo="
      });
      assert.match(
        imgHtml,
        /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';/
      );

      const jsHtml = buildStandaloneJsPreview(
        { path: "app.js", content: "console.log(42);" },
        (c) => c,
        { bridgeNonce: "nonce-js-99" }
      );
      assert.match(jsHtml, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
      assert.ok(jsHtml.includes('var bridgeNonce = "nonce-js-99"'));

      const tsHtml = buildStandaloneTsPreview(
        { path: "app.ts", content: "const n: number = 1; console.log(n);" },
        (c) => c,
        { bridgeNonce: "nonce-ts-77" }
      );
      assert.match(tsHtml, /<meta http-equiv="Content-Security-Policy" content="default-src 'none';/);
      assert.ok(tsHtml.includes('var bridgeNonce = "nonce-ts-77"'));

      const pyHtml = buildStandalonePythonPreview(
        { path: "main.py", shortName: "main.py", content: "print('hola')" },
        [],
        "",
        { bridgeNonce: "nonce-py-55" }
      );
      assert.match(
        pyHtml,
        /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https:\/\/cdn\.jsdelivr\.net blob:;/
      );
      assert.ok(pyHtml.includes('var bridgeNonce = "nonce-py-55"'));
      assert.ok(pyHtml.includes("WORKER_IDLE_TTL_MS = 120000"));
      assert.ok(pyHtml.includes('d.action === "dispose"'));
      assert.ok(pyHtml.includes("flushScreenQueue"));
      assert.ok(pyHtml.includes("terminateIdleWorker"));
    });
  });

  describe("4. consoleBridge runtime VM checks (nonce, window.open, modal cap, REPL guard)", () => {
    test("enforces nonce closure, forces _blank+noopener on window.open, caps alert/confirm/prompt, and rewrites REPL navigation", () => {
      const nonce = "crypt-nonce-abcdef";
      const bridgeHtml = buildConsoleBridgeScript(false, { bridgeNonce: nonce });
      const [scriptCode] = extractInlineScripts(bridgeHtml);
      assert.ok(scriptCode);

      const posted = [];
      const openCalls = [];
      let nativeAlertCount = 0;
      const winListeners = new Map();
      const docListeners = new Map();

      const parentObj = {
        postMessage(msg) {
          posted.push(msg);
        }
      };

      const sandbox = {
        parent: parentObj,
        console: { log() {}, warn() {}, error() {} },
        setInterval: () => 1,
        clearInterval: () => {},
        clearTimeout: () => {},
        alert: () => {
          nativeAlertCount += 1;
        },
        confirm: () => true,
        prompt: () => "ok",
        open: (url, target, features) => {
          openCalls.push({ url, target, features });
          return {};
        },
        location: { hash: "", assign() {}, replace() {} },
        history: { pushState() {}, replaceState() {} },
        document: {
          hidden: false,
          cookie: "",
          getElementById: () => null,
          addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
          }
        },
        addEventListener(type, fn) {
          if (!winListeners.has(type)) winListeners.set(type, []);
          winListeners.get(type).push(fn);
        }
      };
      const vmCtx = vm.createContext(sandbox);
      vm.runInContext("this.window = this; this.self = this; this.globalThis = this;", vmCtx);
      vm.runInContext(scriptCode, vmCtx);

      // Nonce must NOT leak on window
      assert.equal(sandbox.bridgeNonce, undefined);

      // Console log attaches nonce
      sandbox.console.log("hello");
      assert.equal(posted.length, 1);
      assert.equal(posted[0].nonce, nonce);
      assert.equal(posted[0].text, "hello");

      // External window.open forces _blank + noopener,noreferrer (blocks _self)
      sandbox.open("https://example.com/path", "_self", "menubar=yes");
      assert.equal(openCalls.length, 1);
      assert.deepEqual(openCalls[0], {
        url: "https://example.com/path",
        target: "_blank",
        features: "noopener,noreferrer"
      });

      // Blocked schemes in window.open return null without opening
      const blocked = sandbox.open("javascript:alert(1)", "_self");
      assert.equal(blocked, null);
      assert.equal(openCalls.length, 1);

      // Modal DoS rate limit caps alert() calls
      for (let i = 0; i < 10; i += 1) {
        sandbox.alert(`spam ${i}`);
      }
      assert.equal(nativeAlertCount, 5);
      assert.ok(posted.some((m) => m.level === "warn" && /bloqueado por límite de seguridad/i.test(m.text)));

      // REPL message with wrong/missing nonce is ignored
      const msgHandlers = winListeners.get("message") || [];
      assert.ok(msgHandlers.length > 0);
      const beforeCount = posted.length;
      for (const fn of msgHandlers) {
        fn({ source: parentObj, data: { source: "studio-ide-repl", action: "eval", code: "10 + 20", nonce: "wrong" } });
        fn({ source: parentObj, data: { source: "studio-ide-repl", action: "eval", code: "10 + 20" } });
      }
      assert.equal(posted.length, beforeCount);

      // REPL message with valid nonce evaluates and rewrites location.href
      for (const fn of msgHandlers) {
        fn({ source: parentObj, data: { source: "studio-ide-repl", action: "eval", code: 'location.href = "about.html"', nonce } });
      }
      assert.ok(posted.some((m) => m.action === "navigate" && m.href === "about.html" && m.nonce === nonce));
    });
  });

  describe("5. assetResolver: sensitive file exclusion, budget, zero Base64 duplication & MutationObserver filter", () => {
    test("excludes sensitive files, enforces maxChars budget, avoids Base64 duplication in urlIdx and omits style from MutationObserver", () => {
      assert.equal(isSensitivePreviewAssetPath(".env"), true);
      assert.equal(isSensitivePreviewAssetPath("config/.env.production"), true);
      assert.equal(isSensitivePreviewAssetPath("studio-ide-claves.vault.json"), true);
      assert.equal(isSensitivePreviewAssetPath("data/my_secret_config.json"), true);
      assert.equal(isSensitivePreviewAssetPath("auth/credentials.txt"), true);
      assert.equal(isSensitivePreviewAssetPath("certs/server.pem"), true);
      assert.equal(isSensitivePreviewAssetPath("certs/private.key"), true);
      assert.equal(isSensitivePreviewAssetPath("data/products.json"), false);

      const fakeImg = { path: "img/Logo.png", isBinary: true, base64: "iVBORw0KGgoAAAANSUhEUg==" };
      const fileMap = buildWorkspaceAssetMap([
        { path: ".env", content: "API_KEY=12345" },
        { path: ".env.local", content: "TOKEN=xyz" },
        { path: "backup.vault.json", content: '{"ciphertext":"abc"}' },
        { path: "secrets.json", content: '{"pwd":"abc"}' },
        { path: "credentials.txt", content: "user:pass" },
        { path: "tls/cert.pem", isBinary: true, base64: "AAAA" },
        { path: "tls/priv.key", isBinary: true, base64: "BBBB" },
        { path: "data/public.json", content: '{"ok":true}' },
        fakeImg
      ]);

      const bridge = buildRuntimeAssetsBridgeScript(
        "",
        fileMap,
        true,
        (entry) => (entry.base64 ? `data:image/png;base64,${entry.base64}` : null),
        undefined,
        { maxChars: 1024 * 1024 }
      );

      assert.ok(bridge.includes("data/public.json"));
      assert.ok(bridge.includes("img/Logo.png"));
      assert.ok(!bridge.includes("API_KEY=12345"));
      assert.ok(!bridge.includes("backup.vault.json"));
      assert.ok(!bridge.includes("secrets.json"));
      assert.ok(!bridge.includes("credentials.txt"));
      assert.ok(!bridge.includes("cert.pem"));
      assert.ok(!bridge.includes("priv.key"));

      // No Base64 duplication in urlIdx: lowerToKey stores canonical keys, not values
      assert.ok(bridge.includes("lowerToKey[lk] = k;"));
      assert.ok(!bridge.includes("lower[lk] = map[k];"));

      // MutationObserver attributeFilter must NOT watch "style"
      assert.ok(bridge.includes('attributeFilter: ["src", "srcset", "poster"]'));
      assert.ok(!bridge.includes('"poster", "style"'));
    });
  });

  describe("6. clangWorker, cRunner & sqlRunner iPadOS optimizations", () => {
    test("clangWorker defaults to -O1 instead of -O2", async () => {
      let capturedArgs = null;
      await compileAndRunWithClang({
        isC: true,
        mainFileName: "main.c",
        files: { "main.c": "int main(){return 0;}" },
        runClangFn: async (args) => {
          capturedArgs = args;
          const exitErr = new Error("stop");
          exitErr.code = 1;
          throw exitErr;
        }
      });
      assert.ok(Array.isArray(capturedArgs));
      assert.ok(capturedArgs.includes("-O1"), `expected -O1 in ${capturedArgs.join(" ")}`);
      assert.ok(!capturedArgs.includes("-O2"), `did not expect -O2 in ${capturedArgs.join(" ")}`);
    });

    test("cRunner places buildWandboxPayload JSDoc properly, terminates worker when document.hidden, and caps sessionInputs", async () => {
      const cRunnerSrc = fs.readFileSync(path.join(ROOT_DIR, "js/preview/cRunner.js"), "utf8");
      const cCompilerClientSrc = fs.readFileSync(path.join(ROOT_DIR, "js/preview/c/cCompilerClient.js"), "utf8");
      assert.match(cCompilerClientSrc, /\*\/\s*\nexport function buildWandboxPayload\(/);
      assert.ok(cCompilerClientSrc.includes("if (typeof document !== \"undefined\" && document.hidden) {\n        terminateWorker();"));
      assert.ok(cRunnerSrc.includes("const MAX_SESSION_INPUTS = 200;"));
      assert.ok(cRunnerSrc.includes("const MAX_TERM_BODY_NODES = 300;"));

      // Verify lazy wasmPayload: when Wandbox succeeds, wasmFn is not invoked
      let wasmCalled = false;
      const host = document.createElement("div");
      const runner = mountCRunnerView(host, {
        activeFile: { path: "main.c", shortName: "main.c", content: "int main(){return 0;}" },
        initialMode: COMPILER_MODES.WANDBOX,
        fetchFn: async () => ({
          ok: true,
          json: async () => ({ status: "0", program_output: "ok\n", program_error: "", compiler_output: "", compiler_error: "" })
        }),
        wasmFn: async () => {
          wasmCalled = true;
          return { status: 0, success: true, stdout: "", stderr: "", compilerOut: "", compilerErr: "" };
        }
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(wasmCalled, false);
      runner.destroy();
    });

    test("sqlRunner applies EXPORT_MAX_ROWS on non-paginated exports, embeds bridgeNonce, avoids alert() and supports dispose", () => {
      const sqlHtml = buildSqlRunnerPreview(
        { path: "demo.sql", shortName: "demo.sql", content: "SELECT 1;" },
        { bridgeNonce: "nonce-sql-42" }
      );
      assert.ok(sqlHtml.includes('var bridgeNonce = "nonce-sql-42"'));
      assert.ok(sqlHtml.includes("applyExportRowCap(lastResults)"));
      assert.ok(sqlHtml.includes('action: "download"'));
      assert.ok(sqlHtml.includes('d.action === "dispose"'));
      assert.ok(!sqlHtml.includes('alert("No hay resultados'));
    });
  });

  describe("7. livePreviewModal: dynamic sandbox, cryptographic nonce, dispose handshake & single close cleanup", () => {
    function buildPreviewDom() {
      document.body.children = [];
      const host = document.createElement("div");
      const dialog = document.createElement("dialog");
      dialog.id = "preview-dialog";
      dialog.open = false;
      dialog.showModal = function () { this.open = true; };
      dialog.close = function () {
        if (!this.open) return;
        this.open = false;
        this.dispatchEvent(new Event("close"));
      };

      const closeBtn = document.createElement("button");
      closeBtn.id = "btn-close-preview";
      const titleEl = document.createElement("h2");
      titleEl.id = "preview-dialog-title";
      const badgeEl = document.createElement("span");
      badgeEl.id = "preview-file-badge";
      const iframe = document.createElement("iframe");
      iframe.id = "preview-iframe";
      const postedToIframe = [];
      iframe.contentWindow = {
        postMessage(msg) {
          postedToIframe.push(msg);
        }
      };
      const consolePanel = document.createElement("section");
      consolePanel.id = "preview-console-panel";
      const consoleTitle = document.createElement("span");
      consoleTitle.id = "preview-console-title";
      const consoleList = document.createElement("div");
      consoleList.id = "preview-console-list";
      const replForm = document.createElement("form");
      replForm.id = "preview-repl-form";
      const replInput = document.createElement("input");
      replInput.id = "preview-repl-input";
      const cRunnerBox = document.createElement("div");
      cRunnerBox.id = "preview-c-runner";

      replForm.appendChild(replInput);
      consolePanel.append(consoleTitle, consoleList, replForm);
      dialog.append(closeBtn, titleEl, badgeEl, iframe, cRunnerBox, consolePanel);
      host.appendChild(dialog);
      document.body.appendChild(host);
      return { host, dialog, closeBtn, iframe, consoleList, replForm, replInput, postedToIframe };
    }

    test("sets mode-specific sandbox, validates nonce on messages, disposes iframe on close and runs onClosePreview only once", async () => {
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

      const dom = buildPreviewDom();
      let activeFileId = "index.html";
      let includeHtml = true;
      let closeCount = 0;
      let nonceCounter = 0;
      let preloadedIds = [];

      const manyImages = Array.from({ length: 40 }, (_, i) => ({
        path: i < 5 ? `img/pic-${i}.png` : `other/far-${i}.png`,
        shortName: `pic-${i}.png`,
        isBinary: true,
        isLoaded: false,
        blobSha: `sha-${i}`
      }));

      const modal = initLivePreviewModal({
        bindOpenButton: false,
        generateBridgeNonce: () => `test-nonce-${++nonceCounter}`,
        onClosePreview: () => {
          closeCount += 1;
        },
        ensureFilesLoaded: async (list) => {
          preloadedIds = list.map((f) => f.path);
        },
        getWorkspaceSnapshot: () => ({
          projectId: "proj-sec",
          activeFileId,
          files: [
            ...(includeHtml ? [{ path: "index.html", shortName: "index.html", content: "<h1>Hola</h1>" }] : []),
            { path: "README.md", shortName: "README.md", content: "# Doc" },
            { path: "main.py", shortName: "main.py", content: "print(1)" },
            { path: "query.sql", shortName: "query.sql", content: "SELECT 1;" },
            { path: "pic.png", shortName: "pic.png", isBinary: true, base64: "iVBORw0KGgo=" },
            ...manyImages
          ]
        })
      });

      try {
        // 1. HTML preview -> web sandbox (allows scripts + forms + popups; no allow-same-origin, no allow-modals, no allow-downloads, no allow-top-navigation) + capped image preloads
        await modal.openPreview();
        const webSandbox = dom.iframe.getAttribute("sandbox");
        assert.equal(webSandbox, "allow-scripts allow-forms allow-popups");
        assert.equal(webSandbox.includes("allow-popups-to-escape-sandbox"), false);
        assert.equal(webSandbox.includes("allow-forms"), true);
        assert.equal(webSandbox.includes("allow-same-origin"), false);
        assert.equal(webSandbox.includes("allow-modals"), false);
        assert.equal(webSandbox.includes("allow-downloads"), false);
        assert.equal(webSandbox.includes("allow-top-navigation"), false);
        assert.ok(preloadedIds.length <= 24, `expected <= 24 eager image preloads, got ${preloadedIds.length}`);
        assert.ok(dom.iframe.srcdoc.includes('var bridgeNonce = "test-nonce-1"'));

        // Forged / missing nonce message must be rejected
        for (const fn of msgListeners) {
          fn({ origin: "null", source: dom.iframe.contentWindow, data: { source: "studio-ide-preview", level: "log", text: "no-nonce" } });
          fn({ origin: "null", source: dom.iframe.contentWindow, data: { source: "studio-ide-preview", level: "log", text: "bad-nonce", nonce: "wrong" } });
        }
        assert.equal(dom.consoleList.children.length, 0);

        // Matching nonce message is accepted
        for (const fn of msgListeners) {
          fn({ origin: "null", source: dom.iframe.contentWindow, data: { source: "studio-ide-preview", level: "log", text: "ok-nonce", nonce: "test-nonce-1" } });
        }
        assert.equal(dom.consoleList.children.length, 1);
        assert.equal(dom.consoleList.children[0].textContent, "ok-nonce");

        // Outgoing REPL message includes nonce
        dom.replInput.value = "2 + 2";
        dom.replForm.dispatchEvent(new Event("submit", { cancelable: true }));
        assert.deepEqual(dom.postedToIframe[0], {
          source: "studio-ide-repl",
          action: "eval",
          code: "2 + 2",
          nonce: "test-nonce-1"
        });

        // Closing via closeBtn fires dialog.close too -> onClosePreview runs ONCE and sends dispose message with nonce
        dom.closeBtn.click();
        assert.equal(closeCount, 1);
        assert.ok(
          dom.postedToIframe.some((m) => m.source === "studio-ide-repl" && m.action === "dispose" && m.nonce === "test-nonce-1")
        );

        // 2. Markdown preview -> strictest empty sandbox ""
        activeFileId = "README.md";
        await modal.openPreview();
        assert.equal(dom.iframe.hasAttribute("sandbox"), true);
        const mdSandbox = dom.iframe.attributes.get("sandbox");
        assert.equal(mdSandbox, "");
        dom.dialog.close();

        // 3. Python preview -> "allow-scripts"
        activeFileId = "main.py";
        await modal.openPreview();
        const pySandbox = dom.iframe.getAttribute("sandbox");
        assert.equal(pySandbox, "allow-scripts");
        dom.dialog.close();

        // 4. SQL preview -> "allow-scripts"
        activeFileId = "query.sql";
        await modal.openPreview();
        const sqlSandbox = dom.iframe.getAttribute("sandbox");
        assert.equal(sqlSandbox, "allow-scripts");
        dom.dialog.close();

        // 5. Standalone image preview -> "allow-scripts"
        includeHtml = false;
        activeFileId = "pic.png";
        await modal.openPreview();
        const imgSandbox = dom.iframe.getAttribute("sandbox");
        assert.equal(imgSandbox, "allow-scripts");
        dom.dialog.close();

        // Explicit cross-mode security invariants:
        // markdown / python / sql / image must NOT have allow-forms, and NO mode may ever have allow-same-origin
        for (const [mode, val] of [
          ["markdown", mdSandbox],
          ["python", pySandbox],
          ["sql", sqlSandbox],
          ["image", imgSandbox]
        ]) {
          assert.equal(val.includes("allow-forms"), false, `${mode} sandbox must not include allow-forms`);
          assert.equal(val.includes("allow-same-origin"), false, `${mode} sandbox must not include allow-same-origin`);
        }
        for (const [mode, val] of [
          ["web", webSandbox],
          ["markdown", mdSandbox],
          ["python", pySandbox],
          ["sql", sqlSandbox],
          ["image", imgSandbox]
        ]) {
          assert.equal(val.includes("allow-same-origin"), false, `${mode} sandbox must not include allow-same-origin`);
        }
      } finally {
        modal.destroy();
        window.addEventListener = origAdd;
        window.removeEventListener = origRemove;
      }
    });
  });
});
