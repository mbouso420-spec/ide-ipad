import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  parseConsoleErrorLocation,
  resolveErrorTargetFile,
  buildErrorFixPrompt
} from "../js/preview/consoleErrorParser.js";
import {
  buildStandaloneJsPreview,
  buildWorkspaceAssetMap,
  bundleHtmlWithFolderAssets
} from "../js/preview/htmlBundler.js";
import { splitSqlStatementsWithLines } from "../js/preview/sqlRunner.js";
import { COMPILER_MODES, mountCRunnerView } from "../js/preview/cRunner.js";
import { initDiagnosticsPanel } from "../js/ui/diagnosticsPanel.js";
import { initChatController } from "../js/ai/chatController.js";
import { clearApiKey, saveApiKey, saveProviderId } from "../js/ai/providers.js";
import { resetAuthSecurityState } from "../js/security/credentialGuard.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";

function makeSyntheticGeminiKey() {
  return ["AI", "za", "Sy", "V16TestGeminiKey_1234567890abcdef1234"].join("");
}

function makeSyntheticGithubToken() {
  return ["ghp", "_", "1234567890abcdef1234567890abcdef1234"].join("");
}

function makeSyntheticGroqKey() {
  return ["gsk", "_", "V16TestGroqKey1234567890abcdef1234567890"].join("");
}

function buildChatDomFixture() {
  const panel = document.createElement("aside");
  panel.id = "panel-assistant";

  const settingsDrawer = document.createElement("div");
  settingsDrawer.id = "chat-settings-drawer";
  const providerSelect = document.createElement("select");
  providerSelect.id = "ai-provider-select";
  const modelSelect = document.createElement("select");
  modelSelect.id = "ai-model-select";
  const apiKeyInput = document.createElement("input");
  apiKeyInput.id = "ai-api-key-input";
  apiKeyInput.type = "password";
  const providerHelpEl = document.createElement("p");
  providerHelpEl.id = "ai-provider-help";
  const keyStatusBtn = document.createElement("button");
  keyStatusBtn.id = "chat-key-status-btn";
  const clearKeyBtn = document.createElement("button");
  clearKeyBtn.id = "ai-clear-key-btn";
  const clearChatBtn = document.createElement("button");
  clearChatBtn.id = "btn-ai-clear-chat";

  settingsDrawer.append(providerSelect, modelSelect, apiKeyInput, providerHelpEl, clearKeyBtn);

  const extraTabsBar = document.createElement("div");
  extraTabsBar.id = "chat-extra-tabs";
  extraTabsBar.hidden = true;

  const scrollBody = document.createElement("div");
  scrollBody.id = "chat-scroll-body";
  const streamContainer = document.createElement("div");
  streamContainer.id = "chat-stream";
  scrollBody.appendChild(streamContainer);

  const composerForm = document.createElement("form");
  composerForm.id = "chat-composer-form";
  const promptInput = document.createElement("textarea");
  promptInput.id = "chat-prompt-input";
  const submitBtn = document.createElement("button");
  submitBtn.id = "chat-submit-btn";
  const tokenCounterEl = document.createElement("span");
  tokenCounterEl.id = "chat-token-counter";
  composerForm.append(promptInput, submitBtn, tokenCounterEl);

  panel.append(keyStatusBtn, clearChatBtn, settingsDrawer, extraTabsBar, scrollBody, composerForm);

  const byId = new Map([
    ["panel-assistant", panel],
    ["chat-settings-drawer", settingsDrawer],
    ["ai-provider-select", providerSelect],
    ["ai-model-select", modelSelect],
    ["ai-api-key-input", apiKeyInput],
    ["ai-provider-help", providerHelpEl],
    ["chat-key-status-btn", keyStatusBtn],
    ["ai-clear-key-btn", clearKeyBtn],
    ["btn-ai-clear-chat", clearChatBtn],
    ["chat-extra-tabs", extraTabsBar],
    ["chat-scroll-body", scrollBody],
    ["chat-stream", streamContainer],
    ["chat-composer-form", composerForm],
    ["chat-prompt-input", promptInput],
    ["chat-submit-btn", submitBtn],
    ["chat-token-counter", tokenCounterEl]
  ]);

  const origGetById = document.getElementById;
  document.getElementById = (id) => byId.get(id) || origGetById.call(document, id);

  return {
    panel,
    settingsDrawer,
    promptInput,
    streamContainer,
    restore() {
      document.getElementById = origGetById;
    }
  };
}

function makeGeminiSseResponse(replyText) {
  const chunk = `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text: replyText }] } }]
  })}\n\n`;
  const bytes = new TextEncoder().encode(chunk);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      }
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}

function buildLivePreviewDomFixture() {
  document.body.children = [];
  if (!document.body.dataset) document.body.dataset = {};

  const dialog = document.createElement("dialog");
  dialog.id = "preview-dialog";
  dialog.open = false;
  dialog.showModal = function () {
    this.open = true;
  };
  dialog.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };

  const shell = document.createElement("div");
  shell.className = "preview-dialog-shell";

  const titleEl = document.createElement("h2");
  titleEl.id = "preview-dialog-title";
  const fileBadgeEl = document.createElement("span");
  fileBadgeEl.id = "preview-file-badge";
  const dockBtn = document.createElement("button");
  dockBtn.id = "btn-preview-dock";
  const dockBtnLabel = document.createElement("span");
  dockBtnLabel.textContent = "Acoplar";
  dockBtn.appendChild(dockBtnLabel);
  const autoReloadBtn = document.createElement("button");
  autoReloadBtn.id = "btn-preview-autoreload";
  autoReloadBtn.hidden = true;
  const closeBtn = document.createElement("button");
  closeBtn.id = "btn-close-preview";

  const iframeWrapper = document.createElement("div");
  iframeWrapper.id = "preview-iframe-wrapper";
  const iframe = document.createElement("iframe");
  iframe.id = "preview-iframe";
  iframe.contentWindow = { postMessage() {} };
  iframeWrapper.appendChild(iframe);

  const cRunnerContainer = document.createElement("div");
  cRunnerContainer.id = "preview-c-runner";
  cRunnerContainer.hidden = true;

  const consolePanel = document.createElement("div");
  consolePanel.id = "preview-console-panel";
  const consoleList = document.createElement("div");
  consoleList.id = "preview-console-list";
  consolePanel.appendChild(consoleList);

  shell.append(titleEl, fileBadgeEl, dockBtn, autoReloadBtn, closeBtn, iframeWrapper, cRunnerContainer, consolePanel);
  dialog.appendChild(shell);

  const dockResizer = document.createElement("div");
  dockResizer.id = "resizer-preview-dock";
  dockResizer.hidden = true;

  const dockPanel = document.createElement("section");
  dockPanel.id = "preview-dock-panel";
  dockPanel.hidden = true;

  document.body.append(dialog, dockResizer, dockPanel);

  return {
    dialog,
    shell,
    dockPanel,
    dockResizer,
    dockBtn,
    autoReloadBtn,
    closeBtn,
    iframe,
    cRunnerContainer,
    consoleList
  };
}

describe("v1.6.0 — Pilar 1: consoleErrorParser.js multi-lenguaje, resolución y prompts redactados", () => {
  test("parseConsoleErrorLocation cubre V8, Safari/WebKit, Firefox, TSX, about:srcdoc, Python/Pyodide, SQL y compiladores", () => {
    const v8 = parseConsoleErrorLocation("TypeError: x is not a function\n    at render (src/app.js:42:13)");
    assert.equal(v8?.filePath, "src/app.js");
    assert.equal(v8?.line, 42);
    assert.equal(v8?.column, 13);

    const safari = parseConsoleErrorLocation("render@src/view.js:18:4");
    assert.equal(safari?.filePath, "src/view.js");
    assert.equal(safari?.line, 18);
    assert.equal(safari?.column, 4);

    const firefox = parseConsoleErrorLocation("handleClick@src/ui/button.js:88:9");
    assert.equal(firefox?.filePath, "src/ui/button.js");
    assert.equal(firefox?.line, 88);
    assert.equal(firefox?.column, 9);

    const tsx = parseConsoleErrorLocation("Error de transpilación [TSX] L3:38: Unexpected token", "src/App.tsx");
    assert.equal(tsx?.filePath, "src/App.tsx");
    assert.equal(tsx?.line, 3);
    assert.equal(tsx?.column, 38);

    const srcdoc = parseConsoleErrorLocation("Uncaught ReferenceError: foo is not defined at about:srcdoc:19:7", "index.html");
    assert.equal(srcdoc?.filePath, "index.html");
    assert.equal(srcdoc?.line, 19);
    assert.equal(srcdoc?.column, 7);

    const pyUser = parseConsoleErrorLocation(
      [
        "Traceback (most recent call last):",
        '  File "/lib/python3.11/site-packages/pyodide/_base.py", line 499, in eval_code',
        '  File "/project/utils/calc.py", line 17, in divide',
        '  File "/lib/python3.11/decimal.py", line 220, in __truediv__',
        "ZeroDivisionError: division by zero"
      ].join("\n"),
      "main.py"
    );
    assert.equal(pyUser?.filePath, "utils/calc.py");
    assert.equal(pyUser?.line, 17);
    assert.equal(pyUser?.column, null);

    const pyExec = parseConsoleErrorLocation('  File "<exec>", line 9, in <module>\nNameError: name "x" is not defined', "script.py");
    assert.equal(pyExec?.filePath, "script.py");
    assert.equal(pyExec?.line, 9);

    const sql = parseConsoleErrorLocation('Error SQL: near "FROM": syntax error (línea 7)', "schema.sql");
    assert.equal(sql?.filePath, "schema.sql");
    assert.equal(sql?.line, 7);

    const cErr = parseConsoleErrorLocation("main.c:14:9: error: expected ';' before 'return'");
    assert.equal(cErr?.filePath, "main.c");
    assert.equal(cErr?.line, 14);
    assert.equal(cErr?.column, 9);

    const cppErr = parseConsoleErrorLocation("src/engine.cpp:52:3: error: 'vec' was not declared in this scope");
    assert.equal(cppErr?.filePath, "src/engine.cpp");
    assert.equal(cppErr?.line, 52);
    assert.equal(cppErr?.column, 3);

    const rustErr = parseConsoleErrorLocation("error[E0425]: cannot find value `x`\n --> src/main.rs:21:5");
    assert.equal(rustErr?.filePath, "src/main.rs");
    assert.equal(rustErr?.line, 21);
    assert.equal(rustErr?.column, 5);

    const goErr = parseConsoleErrorLocation("./main.go:33:12: undefined: fmt.Printl");
    assert.equal(goErr?.filePath, "main.go");
    assert.equal(goErr?.line, 33);
    assert.equal(goErr?.column, 12);

    const javaErr = parseConsoleErrorLocation("Main.java:10: error: ';' expected");
    assert.equal(javaErr?.filePath, "Main.java");
    assert.equal(javaErr?.line, 10);
    assert.equal(javaErr?.column, null);

    const csharpErr = parseConsoleErrorLocation("Program.cs(12,4): error CS1002: ; expected");
    assert.equal(csharpErr?.filePath, "Program.cs");
    assert.equal(csharpErr?.line, 12);
    assert.equal(csharpErr?.column, 4);
  });

  test("parseConsoleErrorLocation es inmune a URLs, timestamps y console.log(12, 4)", () => {
    assert.equal(parseConsoleErrorLocation("Cargando https://api.example.com:8443/v1/items:12"), null);
    assert.equal(parseConsoleErrorLocation("Recurso en blob:https://studio.example.org/abc:10:2"), null);
    assert.equal(parseConsoleErrorLocation("Hora actual 12:34:56 — evento procesado"), null);
    assert.equal(parseConsoleErrorLocation("console.log(12, 4)"), null);
    assert.equal(parseConsoleErrorLocation("   "), null);
  });

  test("resolveErrorTargetFile soporta coincidencia exacta, NFC/NFD, sufijo único, basename único y fallback", () => {
    const nfcName = "src/m\u00f3dulo.js";
    const nfdName = "src/mo\u0301dulo.js";
    const files = [
      { path: "src/app.js", content: "" },
      { path: nfcName, content: "" },
      { path: "pkg/ui/button.js", content: "" },
      { path: "lib/uniqueHelper.py", content: "" },
      { path: "a/common.js", content: "" },
      { path: "b/common.js", content: "" }
    ];

    assert.equal(resolveErrorTargetFile(files, "src/app.js")?.path, "src/app.js");
    assert.equal(resolveErrorTargetFile(files, nfdName)?.path, nfcName);
    assert.equal(resolveErrorTargetFile(files, "ui/button.js")?.path, "pkg/ui/button.js");
    assert.equal(resolveErrorTargetFile(files, "uniqueHelper.py")?.path, "lib/uniqueHelper.py");
    assert.equal(resolveErrorTargetFile(files, "common.js"), null, "Basename ambiguo debe devolver null");
    assert.equal(resolveErrorTargetFile(files, "<exec>", "src/app.js")?.path, "src/app.js");
    assert.equal(resolveErrorTargetFile(files, "about:srcdoc", "pkg/ui/button.js")?.path, "pkg/ui/button.js");
    assert.equal(resolveErrorTargetFile(files, null, "lib/uniqueHelper.py")?.path, "lib/uniqueHelper.py");
  });

  test("buildErrorFixPrompt acota ±25 líneas, respeta tope 4000 chars preservando >> y redacta secretos", () => {
    const totalLines = 120;
    const codeLines = Array.from({ length: totalLines }, (_, idx) => `const v${idx + 1} = ${idx + 1};`);
    const promptWindow = buildErrorFixPrompt({
      filePath: "src/calc.js",
      line: 60,
      column: 7,
      message: "ReferenceError: total is not defined",
      code: codeLines.join("\n")
    });
    assert.ok(promptWindow.includes("líneas 35-85"), "Debe acotar a ±25 líneas alrededor de la línea 60");
    assert.ok(promptWindow.includes(">> 60 | const v60 = 60;"), "Debe marcar la línea exacta con >>");
    assert.ok(!promptWindow.includes("const v34 = 34;"));
    assert.ok(!promptWindow.includes("const v86 = 86;"));

    // Tope de 4000 caracteres preservando siempre la línea marcada con >>
    const hugeLines = Array.from({ length: 60 }, (_, idx) =>
      idx === 29
        ? "const TARGET_ERR_LINE = brokenCall();"
        : `const line_${idx + 1} = "${"x".repeat(180)}";`
    );
    const hugePrompt = buildErrorFixPrompt({
      filePath: "src/huge.js",
      line: 30,
      message: "ReferenceError: brokenCall is not defined",
      code: hugeLines.join("\n")
    });
    const fenceMatch = hugePrompt.match(/```javascript\n([\s\S]*?)\n```/);
    assert.ok(fenceMatch, "Debe incluir bloque fenced con el fragmento");
    assert.ok(fenceMatch[1].length <= 4000, `Fragmento debe medir <= 4000 chars (midió ${fenceMatch[1].length})`);
    assert.ok(fenceMatch[1].includes(">> 30 | const TARGET_ERR_LINE = brokenCall();"), "Debe preservar la línea >> tras truncar");
    assert.ok(fenceMatch[1].includes("[fragmento truncado]"));

    // Redacción de secretos ensamblados dinámicamente en runtime
    const fakeGemini = makeSyntheticGeminiKey();
    const fakeGh = makeSyntheticGithubToken();
    const fakeGroq = makeSyntheticGroqKey();
    const secretPrompt = buildErrorFixPrompt({
      filePath: "src/auth.js",
      line: 2,
      message: `Auth failed for token ${fakeGh}`,
      code: `const k1 = "${fakeGemini}";\nconst k2 = "${fakeGroq}";\nthrow new Error("boom");`
    });
    assert.ok(!secretPrompt.includes(fakeGemini), "Debe redactar claves Gemini");
    assert.ok(!secretPrompt.includes(fakeGh), "Debe redactar tokens GitHub");
    assert.ok(!secretPrompt.includes(fakeGroq), "Debe redactar claves Groq");
    assert.match(secretPrompt, /\[REDACTED/i);
  });

  test("Regresión srcdoc JS standalone: SCRIPT_LINE_MAP + consoleBridge mapean error en v16_err.js L5 exactamente a v16_err.js:5:3", () => {
    const jsCode = [
      "function calcular() {",
      "  const a = 1;",
      "  const b = 2;",
      "  // línea 4 comentario",
      "  return variableInexistenteV16 + a + b;",
      "}",
      "calcular();"
    ].join("\n");

    const html = buildStandaloneJsPreview(
      { path: "v16_err.js", shortName: "v16_err.js", content: jsCode },
      (c) => c,
      { bridgeNonce: "nonce-linemap-js" }
    );

    const lines = html.split("\n");
    const rawLineIdx = lines.findIndex((l) => l.includes("variableInexistenteV16"));
    assert.ok(rawLineIdx > 50, "El código de usuario debe estar desplazado tras el bridge inyectado");
    const srcdocLineOfL5 = rawLineIdx + 1;

    const firstScriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
    assert.ok(firstScriptMatch, "Debe existir el bloque <script> del consoleBridge");

    const posted = [];
    const errorListeners = [];
    const sandbox = {
      parent: { postMessage: (msg) => posted.push(msg) },
      document: {
        getElementById: () => null,
        createElement: () => ({ className: "", textContent: "" }),
        addEventListener() {}
      },
      console: { log() {}, warn() {}, error() {}, info() {}, clear() {} },
      addEventListener(type, fn, capture) {
        if (type === "error" && !capture) errorListeners.push(fn);
      },
      setTimeout,
      clearTimeout
    };
    sandbox.window = sandbox;

    const ctx = vm.createContext(sandbox);
    vm.runInContext(firstScriptMatch[1], ctx);
    assert.ok(errorListeners.length >= 1, "consoleBridge debe registrar listener window error");

    // 1. console.error con stack apuntando a about:srcdoc:<offset+4>:3 (mismo realm VM para instanceof Error)
    vm.runInContext(
      `var __err = new ReferenceError("variableInexistenteV16 is not defined");
       __err.stack = "ReferenceError: variableInexistenteV16 is not defined\\n    at calcular (about:srcdoc:${srcdocLineOfL5}:3)";
       console.error(__err);`,
      ctx
    );

    const consoleMsg = posted.find((m) => m.level === "error" && String(m.text).includes("calcular"));
    assert.ok(consoleMsg, "console.error debe publicar al padre");
    assert.ok(consoleMsg.text.includes("v16_err.js:5:3"), `Debe reescribir stack a v16_err.js:5:3 (recibido: ${consoleMsg.text})`);
    assert.ok(!consoleMsg.text.includes(`about:srcdoc:${srcdocLineOfL5}`), "No debe conservar la línea cruda de srcdoc");
    const parsedStack = parseConsoleErrorLocation(consoleMsg.text, "v16_err.js");
    assert.equal(parsedStack?.filePath, "v16_err.js");
    assert.equal(parsedStack?.line, 5);
    assert.equal(parsedStack?.column, 3);

    // 2. window error event con lineno crudo de srcdoc
    errorListeners[0]({
      message: "Uncaught ReferenceError: variableInexistenteV16 is not defined",
      filename: "about:srcdoc",
      lineno: srcdocLineOfL5,
      colno: 3
    });
    const evMsg = posted[posted.length - 1];
    assert.ok(evMsg.text.includes("(v16_err.js:5:3)"), `window error debe mapear a (v16_err.js:5:3) (recibido: ${evMsg.text})`);
    const parsedEv = parseConsoleErrorLocation(evMsg.text, "v16_err.js");
    assert.equal(parsedEv?.filePath, "v16_err.js");
    assert.equal(parsedEv?.line, 5);
    assert.equal(parsedEv?.column, 3);
  });

  test("Regresión srcdoc HTML bundler: <script src=\"v16_err.js\"> y <script> inline mapean al archivo y línea exactos", () => {
    const extJsCode = [
      "function calcular() {",
      "  const a = 1;",
      "  const b = 2;",
      "  // comentario",
      "  return variableInexistenteV16 + a + b;",
      "}"
    ].join("\n");

    const htmlCode = [
      "<!DOCTYPE html>",
      "<html>",
      "<body>",
      '  <script src="v16_err.js"></script>',
      "  <script>",
      "    const x = 10;",
      "    // línea 7",
      "    inlineBoomV16(x);",
      "  </script>",
      "</body>",
      "</html>"
    ].join("\n");

    const assetMap = buildWorkspaceAssetMap([
      { path: "v16_html_err.html", content: htmlCode },
      { path: "v16_err.js", content: extJsCode }
    ]);

    const bundledHtml = bundleHtmlWithFolderAssets(
      "v16_html_err.html",
      htmlCode,
      assetMap,
      null,
      (c) => c,
      null,
      true,
      { bridgeNonce: "nonce-linemap-html" }
    );

    const lines = bundledHtml.split("\n");
    const extRawLine = lines.findIndex((l) => l.includes("variableInexistenteV16")) + 1;
    const inlineRawLine = lines.findIndex((l) => l.includes("inlineBoomV16")) + 1;
    assert.ok(extRawLine > 50, "Script externo inlined debe aparecer tras el consoleBridge");
    assert.ok(inlineRawLine > extRawLine, "Script inline debe aparecer tras el script externo");

    const firstScriptMatch = bundledHtml.match(/<script>([\s\S]*?)<\/script>/i);
    assert.ok(firstScriptMatch);

    const posted = [];
    const errorListeners = [];
    const sandbox = {
      parent: { postMessage: (msg) => posted.push(msg) },
      document: {
        getElementById: () => null,
        createElement: () => ({ className: "", textContent: "" }),
        addEventListener() {}
      },
      console: { log() {}, warn() {}, error() {}, info() {}, clear() {} },
      addEventListener(type, fn, capture) {
        if (type === "error" && !capture) errorListeners.push(fn);
      },
      setTimeout,
      clearTimeout
    };
    sandbox.window = sandbox;

    vm.runInNewContext(firstScriptMatch[1], sandbox);

    // Error dentro de <script src="v16_err.js"> -> debe atribuirse a v16_err.js:5:3 (no a v16_html_err.html)
    errorListeners[0]({
      message: "Uncaught ReferenceError: variableInexistenteV16 is not defined",
      filename: "about:srcdoc",
      lineno: extRawLine,
      colno: 3
    });
    const extMsg = posted[posted.length - 1];
    assert.ok(extMsg.text.includes("(v16_err.js:5:3)"), `Debe mapear script externo a (v16_err.js:5:3) (recibido: ${extMsg.text})`);
    const parsedExt = parseConsoleErrorLocation(extMsg.text, "v16_html_err.html");
    assert.equal(parsedExt?.filePath, "v16_err.js");
    assert.equal(parsedExt?.line, 5);
    assert.equal(parsedExt?.column, 3);

    // Error dentro de <script> inline -> debe atribuirse a v16_html_err.html:8:5
    errorListeners[0]({
      message: "Uncaught ReferenceError: inlineBoomV16 is not defined",
      filename: "about:srcdoc",
      lineno: inlineRawLine,
      colno: 5
    });
    const inlineMsg = posted[posted.length - 1];
    assert.ok(
      inlineMsg.text.includes("(v16_html_err.html:8:5)"),
      `Debe mapear script inline a (v16_html_err.html:8:5) (recibido: ${inlineMsg.text})`
    );
    const parsedInline = parseConsoleErrorLocation(inlineMsg.text, "v16_html_err.html");
    assert.equal(parsedInline?.filePath, "v16_html_err.html");
    assert.equal(parsedInline?.line, 8);
    assert.equal(parsedInline?.column, 5);
  });
});

describe("v1.6.0 — Pilar 1b: sqlRunner.js y cRunner.js", () => {
  test("splitSqlStatementsWithLines preserva líneas 1-based con comentarios, cadenas y CREATE TRIGGER ... BEGIN ... END;", () => {
    const script = [
      "-- Comentario inicial de encabezado",
      "/* Bloque multilínea",
      "   con punto y coma ; dentro */",
      "CREATE TABLE logs (id INT, msg TEXT);",
      "",
      "INSERT INTO logs VALUES (1, 'hola; mundo ''escapado''');",
      "CREATE TRIGGER trg_logs AFTER INSERT ON logs",
      "BEGIN",
      "  UPDATE logs SET msg = CASE WHEN NEW.id > 0 THEN 'ok;1' ELSE 'err' END WHERE id = NEW.id;",
      "  INSERT INTO logs VALUES (99, 'audit;row');",
      "END;",
      "-- consulta final",
      "SELECT * FROM logs;"
    ].join("\n");

    const stmts = splitSqlStatementsWithLines(script);
    assert.equal(stmts.length, 4);
    assert.equal(stmts[0].startLine, 4);
    assert.ok(stmts[0].sql.startsWith("CREATE TABLE logs"));

    assert.equal(stmts[1].startLine, 6);
    assert.ok(stmts[1].sql.includes("'hola; mundo ''escapado'''"));

    assert.equal(stmts[2].startLine, 7);
    assert.ok(stmts[2].sql.startsWith("CREATE TRIGGER trg_logs"));
    assert.ok(stmts[2].sql.endsWith("END;"));

    assert.equal(stmts[3].startLine, 13);
    assert.equal(stmts[3].sql, "SELECT * FROM logs;");
  });

  test("cRunner renderiza .c-err-ai-btn invocando onAskAiFix sin disparar onGoToLine y limpia listeners en destroy()", async () => {
    const container = document.createElement("div");
    const jumped = [];
    const asked = [];

    const runner = mountCRunnerView(container, {
      activeFile: { path: "src/main.c", shortName: "main.c", content: "int main(void) {\n  return x\n}\n" },
      initialMode: COMPILER_MODES.WASM,
      projectId: "proj-c-ai-btn",
      onGoToLine: (line) => jumped.push(line),
      onAskAiFix: (payload) => asked.push(payload),
      wasmFn: async () => ({
        success: false,
        status: 1,
        engine: "wasm-clang",
        stdout: "",
        stderr: "",
        compilerOut: "",
        compilerErr: "main.c:2:10: error: use of undeclared identifier 'x'"
      })
    });

    await new Promise((r) => setTimeout(r, 20));

    const errLine = container.querySelector(".c-term-err-line");
    const aiBtn = container.querySelector(".c-err-ai-btn");
    assert.ok(errLine, "Debe renderizar .c-term-err-line");
    assert.ok(aiBtn, "Debe renderizar el botón .c-err-ai-btn cuando se provee onAskAiFix");

    aiBtn.click();
    assert.equal(asked.length, 1, "Clic en .c-err-ai-btn debe invocar onAskAiFix");
    assert.equal(jumped.length, 0, "Clic en .c-err-ai-btn no debe disparar onGoToLine");
    assert.equal(asked[0].line, 2);
    assert.equal(asked[0].column, 10);
    assert.ok(asked[0].message.includes("undeclared identifier"));

    runner.destroy();
    assert.equal(container.innerHTML, "", "destroy() debe limpiar el contenedor de cRunner");
    // Tras destroy(), los listeners abortados no deben disparar más callbacks
    aiBtn.click();
    errLine.click();
    assert.equal(asked.length, 1, "Tras destroy(), .c-err-ai-btn no debe volver a invocar onAskAiFix");
    assert.equal(jumped.length, 0, "Tras destroy(), .c-term-err-line no debe volver a invocar onGoToLine");
  });
});

describe("v1.6.0 — Pilar 2: diagnosticsPanel.js y chatController.js (askAboutError)", () => {
  let chatFixture;
  let origFetch;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    document.body.children = [];
    origFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    chatFixture?.restore();
    chatFixture = null;
  });

  test("diagnosticsPanel renderiza .diagnostics-ai-fix-btn que invoca onAskAiFix sin disparar onJumpToLine", () => {
    const panelEl = document.createElement("section");
    panelEl.id = "diagnostics-panel";
    panelEl.hidden = true;
    const statusBtnEl = document.createElement("button");
    statusBtnEl.id = "status-diagnostics-btn";
    document.body.append(panelEl, statusBtnEl);

    const jumped = [];
    const asked = [];
    const panel = initDiagnosticsPanel({
      panelEl,
      statusBtnEl,
      onJumpToLine: (line, col) => jumped.push({ line, col }),
      onAskAiFix: (diag) => asked.push(diag)
    });

    panel.update(
      [{ line: 14, column: 5, severity: "error", message: "Unexpected token '}'" }],
      "src/app.js"
    );
    panel.open();

    const aiFixBtn = panelEl.querySelector(".diagnostics-ai-fix-btn");
    const itemBtn = panelEl.querySelector(".diagnostics-item");
    assert.ok(aiFixBtn, "Debe renderizar .diagnostics-ai-fix-btn");
    assert.ok(itemBtn, "Debe renderizar .diagnostics-item");

    aiFixBtn.click();
    assert.equal(asked.length, 1);
    assert.equal(jumped.length, 0, "Clic en .diagnostics-ai-fix-btn no debe disparar onJumpToLine");
    assert.deepEqual(asked[0], {
      filePath: "src/app.js",
      line: 14,
      column: 5,
      severity: "error",
      message: "Unexpected token '}'"
    });

    itemBtn.click();
    assert.equal(jumped.length, 1, "Clic en .diagnostics-item debe seguir saltando a la línea");
    assert.deepEqual(jumped[0], { line: 14, col: 5 });

    panel.destroy();
  });

  test("chatController.askAboutError cubre sin API key, autoSend: false, autoSend: true y onEnsurePanelVisible", async () => {
    chatFixture = buildChatDomFixture();
    saveProviderId("gemini");
    clearApiKey("gemini");

    let ensureVisibleCalls = 0;
    const completionUrls = [];
    globalThis.fetch = async (url) => {
      const urlStr = String(url || "");
      if (urlStr.includes("GenerateContent") || urlStr.includes("chat/completions")) {
        completionUrls.push(urlStr);
        return makeGeminiSseResponse("Corregí la variable indefinida declarando `total = 0`.");
      }
      return new Response(JSON.stringify({ models: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    };

    const chat = initChatController({
      getContextSnapshot: () => ({
        projectId: "proj-ask-error",
        activeFile: { path: "src/app.js", content: "function run() {\n  return total + 1;\n}\n" },
        projectFiles: [{ path: "src/app.js", content: "function run() {\n  return total + 1;\n}\n" }]
      }),
      onEnsurePanelVisible: () => {
        ensureVisibleCalls += 1;
      }
    });

    // 1. Sin API key: precarga el prompt y no dispara fetch
    const noKeyRes = chat.askAboutError({
      filePath: "src/app.js",
      line: 2,
      column: 10,
      message: "ReferenceError: total is not defined"
    });
    assert.equal(noKeyRes.sent, false);
    assert.ok(noKeyRes.prompt.includes("src/app.js"));
    assert.ok(noKeyRes.prompt.includes(">>  2 |   return total + 1;"));
    assert.equal(chatFixture.promptInput.value, noKeyRes.prompt);
    assert.equal(ensureVisibleCalls, 1);
    assert.equal(completionUrls.length, 0);

    // 2. Con API key pero autoSend: false: precarga sin enviar
    saveApiKey("gemini", makeSyntheticGeminiKey());
    const draftRes = chat.askAboutError({
      filePath: "src/app.js",
      line: 2,
      message: "ReferenceError: total is not defined",
      autoSend: false
    });
    assert.equal(draftRes.sent, false);
    assert.equal(chatFixture.promptInput.value, draftRes.prompt);
    assert.equal(ensureVisibleCalls, 2);
    assert.equal(completionUrls.length, 0);

    // 3. Con API key y autoSend: true: envía automáticamente y limpia el textarea
    const sentRes = chat.askAboutError({
      filePath: "src/app.js",
      line: 2,
      message: "ReferenceError: total is not defined",
      autoSend: true
    });
    assert.equal(sentRes.sent, true);
    assert.equal(chatFixture.promptInput.value, "");
    assert.equal(ensureVisibleCalls, 3);

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(completionUrls.length, 1, "autoSend: true con API key debe despachar el envío al proveedor IA");

    chat.destroy();
    const afterDestroy = chat.askAboutError({ filePath: "src/app.js", line: 2, message: "boom" });
    assert.deepEqual(afterDestroy, { sent: false, prompt: "" });
  });
});

describe("v1.6.0 — Pilar 3: livePreviewModal.js (Live Preview Dock, auto-recarga y consola accionable)", () => {
  let origAdd;
  let origRemove;
  let origDocAdd;
  let origDocRemove;
  let origInnerWidth;
  let origDocHiddenDesc;
  let windowListeners;
  let docListeners;

  function setViewportWidth(w) {
    Object.defineProperty(window, "innerWidth", {
      value: w,
      configurable: true,
      writable: true
    });
  }

  function setDocumentHidden(hidden) {
    Object.defineProperty(document, "hidden", {
      value: hidden,
      configurable: true
    });
  }

  function emitWindow(type, eventObj = new Event(type)) {
    for (const fn of Array.from(windowListeners.get(type) || [])) {
      fn(eventObj);
    }
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    windowListeners = new Map();
    docListeners = new Map();

    origAdd = window.addEventListener;
    origRemove = window.removeEventListener;
    origDocAdd = document.addEventListener;
    origDocRemove = document.removeEventListener;
    origInnerWidth = window.innerWidth;
    origDocHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");

    window.addEventListener = (type, fn, opts) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
      opts?.signal?.addEventListener?.("abort", () => windowListeners.get(type)?.delete(fn), { once: true });
    };
    window.removeEventListener = (type, fn) => {
      windowListeners.get(type)?.delete(fn);
    };
    document.addEventListener = (type, fn, opts) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
      opts?.signal?.addEventListener?.("abort", () => docListeners.get(type)?.delete(fn), { once: true });
    };
    document.removeEventListener = (type, fn) => {
      docListeners.get(type)?.delete(fn);
    };

    setViewportWidth(1280);
    setDocumentHidden(false);
  });

  afterEach(() => {
    window.addEventListener = origAdd;
    window.removeEventListener = origRemove;
    document.addEventListener = origDocAdd;
    document.removeEventListener = origDocRemove;
    Object.defineProperty(window, "innerWidth", {
      value: origInnerWidth,
      configurable: true,
      writable: true
    });
    if (origDocHiddenDesc) {
      Object.defineProperty(document, "hidden", origDocHiddenDesc);
    } else {
      delete document.hidden;
    }
  });

  test("setDockMode(true/false) mueve .preview-dialog-shell sin duplicar #preview-iframe ni añadir allow-same-origin, persiste en localStorage y auto-desacopla < 900px", async () => {
    const dom = buildLivePreviewDomFixture();
    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-dock-1",
      getWorkspaceSnapshot: () => ({
        projectId: "proj-dock",
        activeFileId: "index.html",
        files: [{ path: "index.html", shortName: "index.html", content: "<h1>Hola Dock</h1>" }]
      })
    });

    try {
      await modal.openPreview();
      assert.equal(modal.isOpen(), true);
      assert.equal(modal.isDocked(), false);
      assert.equal(dom.shell.parentElement, dom.dialog);

      // Acoplar
      const dockedOk = modal.setDockMode(true);
      assert.equal(dockedOk, true);
      assert.equal(modal.isDocked(), true);
      assert.equal(dom.shell.parentElement, dom.dockPanel, ".preview-dialog-shell debe moverse a #preview-dock-panel");
      assert.equal(dom.dockPanel.hidden, false);
      assert.equal(dom.dockResizer.hidden, false);
      assert.equal(dom.dialog.open, false);
      assert.equal(localStorage.getItem("ide.preview.dockMode"), "dock");
      assert.equal(document.querySelectorAll("#preview-iframe").length, 1, "No debe duplicar #preview-iframe");
      assert.ok(
        !String(dom.iframe.getAttribute("sandbox") || "").includes("allow-same-origin"),
        "El iframe jamás debe tener allow-same-origin"
      );

      // Auto-undock al bajar viewport por debajo de 900px
      setViewportWidth(768);
      emitWindow("resize");
      assert.equal(modal.isDocked(), false, "Debe desacoplar automáticamente si el viewport baja de 900px");
      assert.equal(dom.shell.parentElement, dom.dialog);
      assert.equal(dom.dockPanel.hidden, true);
      assert.equal(dom.dialog.open, true);
      assert.equal(localStorage.getItem("ide.preview.dockMode"), "dock", "Auto-undock responsivo no sobrescribe la preferencia persistida");

      // Volver a ancho >= 900px y desacoplar explícitamente
      setViewportWidth(1200);
      assert.equal(modal.setDockMode(true), true);
      assert.equal(modal.setDockMode(false), false);
      assert.equal(modal.isDocked(), false);
      assert.equal(dom.shell.parentElement, dom.dialog);
      assert.equal(localStorage.getItem("ide.preview.dockMode"), "modal");
    } finally {
      modal.destroy();
    }
  });

  test("notifyDocumentChanged hace debounce (650 ms) para HTML/Markdown y se excluye en Python/SQL/C y con document.hidden", async () => {
    const dom = buildLivePreviewDomFixture();
    let htmlContent = "<h1>V1</h1>";
    let mdContent = "# Doc V1";
    let activeFileId = "index.html";

    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-auto-reload",
      getWorkspaceSnapshot: () => ({
        projectId: "proj-autoreload",
        activeFileId,
        files: [
          { path: "index.html", shortName: "index.html", content: htmlContent },
          { path: "README.md", shortName: "README.md", content: mdContent },
          { path: "script.py", shortName: "script.py", content: "print('py')" },
          { path: "schema.sql", shortName: "schema.sql", content: "SELECT 1;" },
          { path: "main.c", shortName: "main.c", content: "int main(void){return 0;}" }
        ]
      })
    });

    try {
      await modal.openPreview();
      assert.equal(modal.setDockMode(true), true);
      assert.ok(dom.iframe.srcdoc.includes("Hola") || dom.iframe.srcdoc.includes("V1"));

      // HTML: debounce coalescente (2 cambios rápidos -> recarga tras 650 ms)
      htmlContent = "<h1>V2-draft</h1>";
      modal.notifyDocumentChanged("index.html");
      htmlContent = "<h1>V3-final</h1>";
      modal.notifyDocumentChanged("index.html");
      assert.ok(!dom.iframe.srcdoc.includes("V3-final"), "No debe recargar síncronamente antes del debounce");
      await new Promise((r) => setTimeout(r, 720));
      assert.ok(dom.iframe.srcdoc.includes("V3-final"), "HTML acoplado debe auto-recargar tras el debounce de 650 ms");

      // Con document.hidden = true: no debe auto-recargar
      setDocumentHidden(true);
      htmlContent = "<h1>V4-hidden</h1>";
      modal.notifyDocumentChanged("index.html");
      await new Promise((r) => setTimeout(r, 720));
      assert.ok(!dom.iframe.srcdoc.includes("V4-hidden"), "No debe auto-recargar cuando document.hidden es true");
      setDocumentHidden(false);

      // Markdown: sí debe auto-recargar
      activeFileId = "README.md";
      await modal.openPreview();
      assert.ok(dom.iframe.srcdoc.includes("Doc V1"));
      mdContent = "# Doc V2";
      modal.notifyDocumentChanged("README.md");
      await new Promise((r) => setTimeout(r, 720));
      assert.ok(dom.iframe.srcdoc.includes("Doc V2"), "Markdown acoplado debe auto-recargar tras el debounce");

      // Python: excluido de auto-recarga
      activeFileId = "script.py";
      await modal.openPreview();
      const pySrcdocBefore = dom.iframe.srcdoc;
      modal.notifyDocumentChanged("script.py");
      await new Promise((r) => setTimeout(r, 720));
      assert.equal(dom.iframe.srcdoc, pySrcdocBefore, "Python no debe auto-recargar en modo dock");
      assert.equal(dom.autoReloadBtn.hidden, true, "El botón Auto debe ocultarse en Python");

      // SQL: excluido de auto-recarga
      activeFileId = "schema.sql";
      await modal.openPreview();
      const sqlSrcdocBefore = dom.iframe.srcdoc;
      modal.notifyDocumentChanged("schema.sql");
      await new Promise((r) => setTimeout(r, 720));
      assert.equal(dom.iframe.srcdoc, sqlSrcdocBefore, "SQL no debe auto-recargar en modo dock");
      assert.equal(dom.autoReloadBtn.hidden, true, "El botón Auto debe ocultarse en SQL");

      // C/C++: excluido de auto-recarga (cRunner sin re-compilación automática al teclear)
      const prevFetch = globalThis.fetch;
      let cFetchCalls = 0;
      globalThis.fetch = async () => {
        cFetchCalls += 1;
        return new Response(
          JSON.stringify({ status: "0", program_output: "ok\n", compiler_error: "" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };
      try {
        activeFileId = "main.c";
        await modal.openPreview();
        await new Promise((r) => setTimeout(r, 30));
        const callsAfterOpen = cFetchCalls;
        assert.equal(dom.autoReloadBtn.hidden, true, "El botón Auto debe ocultarse en C/C++");
        modal.notifyDocumentChanged("main.c");
        await new Promise((r) => setTimeout(r, 720));
        assert.equal(cFetchCalls, callsAfterOpen, "C/C++ no debe auto-recargar/recompilar al editar");
      } finally {
        globalThis.fetch = prevFetch;
      }
    } finally {
      modal.destroy();
    }
  });

  test("Consola renderiza .preview-log-jump-btn y .preview-log-ai-btn invocando callbacks y destroy() limpia estado y listeners", async () => {
    const dom = buildLivePreviewDomFixture();
    const jumped = [];
    const asked = [];

    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-console-16",
      onOpenFileAtLine: (filePath, line, column) => jumped.push({ filePath, line, column }),
      onAskAiFix: (payload) => asked.push(payload),
      getWorkspaceSnapshot: () => ({
        projectId: "proj-console-actions",
        activeFileId: "index.html",
        files: [
          { path: "index.html", shortName: "index.html", content: "<script src=\"src/app.js\"></script>" },
          { path: "src/app.js", shortName: "app.js", content: "const a = 1;\nboom();\n" }
        ]
      })
    });

    await modal.openPreview();
    assert.equal(modal.setDockMode(true), true);

    emitWindow("message", {
      origin: "null",
      source: dom.iframe.contentWindow,
      data: {
        source: "studio-ide-preview",
        nonce: "nonce-console-16",
        level: "error",
        text: "ReferenceError: boom is not defined\n    at run (src/app.js:2:1)"
      }
    });

    const jumpBtn = dom.consoleList.querySelector(".preview-log-jump-btn");
    const aiBtn = dom.consoleList.querySelector(".preview-log-ai-btn");
    assert.ok(jumpBtn, "Debe renderizar .preview-log-jump-btn en errores con ubicación");
    assert.ok(aiBtn, "Debe renderizar .preview-log-ai-btn en errores de consola");

    jumpBtn.click();
    assert.equal(jumped.length, 1);
    assert.deepEqual(jumped[0], { filePath: "src/app.js", line: 2, column: 1 });
    assert.equal(modal.isDocked(), true, "En modo acoplado, saltar a la línea mantiene el dock abierto");

    aiBtn.click();
    assert.equal(asked.length, 1);
    assert.equal(asked[0].filePath, "src/app.js");
    assert.equal(asked[0].line, 2);
    assert.equal(asked[0].column, 1);
    assert.ok(asked[0].message.includes("boom is not defined"));

    // destroy() desmonta dock, limpia consola y aborta listeners
    modal.destroy();
    assert.equal(modal.isDocked(), false);
    assert.equal(modal.isOpen(), false);
    assert.equal(dom.shell.parentElement, dom.dialog, "destroy() debe devolver .preview-dialog-shell a #preview-dialog");
    assert.equal(dom.dockPanel.hidden, true);
    assert.equal(dom.consoleList.children.length, 0);
    assert.equal(windowListeners.get("message")?.size || 0, 0, "destroy() debe liberar listener message");
    assert.equal(windowListeners.get("resize")?.size || 0, 0, "destroy() debe liberar listener resize");
    assert.equal(modal.setDockMode(true), false, "setDockMode tras destroy() debe ser no-op");
  });
});
