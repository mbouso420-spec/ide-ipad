import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildWandboxPayload, parseGccErrors } from "../js/preview/cRunner.js";
import { compileAndRunWithClang } from "../js/preview/clangWorker.js";
import { initDiagnosticsPanel } from "../js/ui/diagnosticsPanel.js";
import { initSettingsModal } from "../js/ui/settingsModal.js";
import { keyboardRouter } from "../js/ui/keyboardRouter.js";
import { getPersistentStorageStatus } from "../js/storage/storageQuota.js";
import {
  readSessionTabsFallback,
  writeSessionTabsFallback
} from "../js/workspace/tabManager.js";
import {
  computeTooltipPosition,
  initTooltipController,
  resolveTooltipText
} from "../js/ui/tooltipController.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

describe("v1.5.2: Errores de C, Panel de Diagnósticos, Cuotas Multi-IA, Persistencia y Tooltips", () => {
  const originalNavigatorStorage = navigator.storage;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    keyboardRouter.modalStack = [];
    document.body.children = [];
  });

  afterEach(() => {
    Object.defineProperty(navigator, "storage", {
      value: originalNavigatorStorage,
      configurable: true,
      writable: true
    });
  });

  test("C/C++ limita cascada de errores (-fmax-errors=5 / -ferror-limit=5) y parseGccErrors filtra líneas de contexto", async () => {
    const payload = buildWandboxPayload({
      activeFile: { path: "main.c", content: "int main() { return 0 }\n" }
    });
    assert.ok(payload["compiler-option-raw"].includes("-fmax-errors=5"));

    let capturedArgs = null;
    await compileAndRunWithClang({
      isC: true,
      mainFileName: "main.c",
      files: { "main.c": "int main() { return 0; }" },
      runClangFn: async (args) => {
        capturedArgs = args;
        return {};
      }
    });
    assert.ok(Array.isArray(capturedArgs) && capturedArgs.includes("-ferror-limit=5"));

    const noisyGccStderr = [
      "main.c:4:1: In function 'main':",
      "main.c:5:12: error: expected ';' before '}' token",
      "main.c:5:12: each undeclared identifier is reported only once for each function it appears in",
      "main.c:5:12: note: suggested alternative: 'printf'",
      "main.c:5:12: compilation terminated due to -fmax-errors=5.",
      "main.c:2:5: warning: unused variable 'x' [-Wunused-variable]"
    ].join("\n");

    const parsed = parseGccErrors(noisyGccStderr);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].line, 5);
    assert.equal(parsed[0].severity, "error");
    assert.equal(parsed[1].line, 2);
    assert.equal(parsed[1].severity, "warning");
  });

  test("css/editor.css oculta el cartel flotante .cm-error-line::after por defecto para no tapar código en Split Screen", async () => {
    const editorCss = await fs.readFile(path.join(ROOT_DIR, "css", "editor.css"), "utf-8");
    assert.match(editorCss, /\.cm-error-line::after\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/s);
    assert.match(editorCss, /@media\s*\(hover:\s*hover\)\s*and\s*\(min-width:\s*1080px\)\s*\{\s*\.cm-error-line:hover::after/);
  });

  test("initDiagnosticsPanel ofrece botón Limpiar que borra marcadores del editor y X que oculta el panel", () => {
    const panelEl = document.createElement("section");
    panelEl.id = "diagnostics-panel";
    panelEl.hidden = true;
    const statusBtnEl = document.createElement("button");
    statusBtnEl.id = "status-diagnostics-btn";
    document.body.append(panelEl, statusBtnEl);

    let clearedCount = 0;
    const panel = initDiagnosticsPanel({
      panelEl,
      statusBtnEl,
      onClearDiagnostics() {
        clearedCount += 1;
      }
    });

    panel.update([{ line: 5, column: 1, severity: "error", message: "expected ';'" }], "main.c");
    panel.open();
    assert.equal(panel.isOpen(), true);
    assert.equal(panelEl.hidden, false);

    const clearBtn = panelEl.querySelector(".diagnostics-clear-btn");
    assert.ok(clearBtn, "Debe renderizar el botón Limpiar cuando hay diagnósticos");
    clearBtn.click();
    assert.equal(clearedCount, 1);
    assert.equal(panel.isOpen(), false);
    assert.equal(panelEl.hidden, true);

    panel.update([{ line: 8, column: 2, severity: "warning", message: "unused var" }], "main.c");
    panel.open();
    const closeBtn = panelEl.querySelector(".diagnostics-close-btn");
    assert.ok(closeBtn, "Debe renderizar el botón X para ocultar el panel");
    closeBtn.click();
    assert.equal(clearedCount, 1, "Cerrar con X no debe disparar onClearDiagnostics");
    assert.equal(panel.isOpen(), false);
    assert.equal(panelEl.hidden, true);

    panel.destroy();
  });

  test("Configuración → Modelos muestra horario de restablecimiento en TODOS los proveedores IA (sin API key)", () => {
    const dialog = document.createElement("dialog");
    dialog.id = "settings-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };

    const modelsPanel = document.createElement("div");
    modelsPanel.id = "settings-panel-models";
    modelsPanel.setAttribute("data-tab", "models");
    const modelsList = document.createElement("div");
    modelsList.id = "settings-active-models-list";
    modelsPanel.appendChild(modelsList);
    dialog.appendChild(modelsPanel);
    document.body.appendChild(dialog);

    const modal = initSettingsModal({ editor: null });
    modal.open();

    for (const providerId of ["gemini", "groq", "openrouter", "mistral"]) {
      assert.ok(
        modelsList.innerHTML.includes(`data-quota-reset-el="${providerId}"`),
        `Debe mostrar horario/ventana de reset para ${providerId}`
      );
    }
    assert.equal(localStorage.length, 0, "No debe contaminar localStorage");
    modal.close();
    modal.destroy();
  });

  test("Persistencia: getPersistentStorageStatus y espejo de pestañas de sesión en localStorage", async () => {
    Object.defineProperty(navigator, "storage", {
      value: { persisted: async () => true },
      configurable: true,
      writable: true
    });
    const status = await getPersistentStorageStatus();
    assert.deepEqual(status, { supported: true, persisted: true });

    writeSessionTabsFallback("espacio-local", ["src/main.c", "src/test.c"], "src/test.c");
    const restored = readSessionTabsFallback("espacio-local");
    assert.deepEqual(restored, {
      openTabIds: ["src/main.c", "src/test.c"],
      activeFileId: "src/test.c"
    });
  });

  test("tooltipController muestra tooltip con mouse, ignora touch, evita doble title y clampa en viewport", () => {
    const btn = document.createElement("button");
    btn.id = "btn-new-file";
    btn.setAttribute("title", "Nuevo archivo");
    btn.getBoundingClientRect = () => ({
      left: 10,
      top: 10,
      right: 42,
      bottom: 42,
      width: 32,
      height: 32
    });
    document.body.appendChild(btn);

    assert.equal(resolveTooltipText(btn), "Nuevo archivo");

    const pos = computeTooltipPosition(
      { left: 2, top: 750, right: 34, bottom: 782, width: 32, height: 32 },
      { width: 200, height: 30 },
      { width: 420, height: 790 }
    );
    assert.equal(pos.placement, "top");
    assert.ok(pos.left >= 8 && pos.left + 200 <= 412);

    const ctrl = initTooltipController({ rootDoc: document, showDelayMs: 0 });
    const tip = document.getElementById("ide-hover-tooltip");
    assert.ok(tip);
    assert.equal(tip.hidden, true);

    // Touch no debe abrir tooltip
    btn.dispatchEvent({ type: "pointerover", bubbles: true, target: btn, pointerType: "touch" });
    assert.equal(tip.hidden, true);

    // Mouse debe abrir tooltip y guardar temporalmente el title nativo
    btn.dispatchEvent({ type: "pointerover", bubbles: true, target: btn, pointerType: "mouse" });
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, "Nuevo archivo");
    assert.equal(btn.getAttribute("title"), null);

    // Al destruir debe restaurar el title nativo y remover el elemento
    ctrl.destroy();
    assert.equal(btn.getAttribute("title"), "Nuevo archivo");
    assert.equal(document.getElementById("ide-hover-tooltip"), null);
  });

  test("Warnings GCC conservan severidad/columna y replaceEntireDocument aísla el historial de Undo", async () => {
    const previewSrc = await fs.readFile(path.join(ROOT_DIR, "js", "ui", "livePreviewModal.js"), "utf-8");
    assert.match(previewSrc, /onErrorMarker\(err\.line,\s*err\.message,\s*\{\s*severity:\s*err\.severity,\s*column:\s*err\.column\s*\}\)/);

    const editorSrc = await fs.readFile(path.join(ROOT_DIR, "js", "editor", "editorManager.js"), "utf-8");
    assert.match(editorSrc, /isolateHistory:\s*cmdMod\.isolateHistory/);
    assert.match(editorSrc, /annotations:\s*isolateHistory\.of\("full"\)/);
  });

  test("compileAndRunWandboxWithRetry reintenta errores transitorios, cambia a clang-head-c en último intento y respeta AbortError", async () => {
    const { compileAndRunWandboxWithRetry, isRetryableWandboxError } = await import("../js/preview/cRunner.js");
    assert.equal(isRetryableWandboxError(new TypeError("Load failed")), true);
    const err503 = Object.assign(new Error("HTTP 503"), { status: 503 });
    assert.equal(isRetryableWandboxError(err503), true);
    const abortErr = Object.assign(new Error("Aborted"), { name: "AbortError" });
    assert.equal(isRetryableWandboxError(abortErr), false);

    const seenCompilers = [];
    const seenRawOpts = [];
    const retryEvents = [];
    let attemptNum = 0;
    const flakyFetch = async (_url, init) => {
      attemptNum += 1;
      const body = JSON.parse(init.body);
      seenCompilers.push(body.compiler);
      seenRawOpts.push(body["compiler-option-raw"]);
      if (attemptNum === 1) {
        throw new TypeError("Load failed");
      }
      if (attemptNum === 2) {
        return { ok: false, status: 503, statusText: "Service Unavailable" };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "0", program_output: "OK-C\n" })
      };
    };

    const res = await compileAndRunWandboxWithRetry(
      {
        compiler: "gcc-head-c",
        code: "int main(){return 0;}",
        options: "c17,warning",
        "compiler-option-raw": "-O2\n-Wall\n-fmax-errors=5\n-lm"
      },
      {
        fetchFn: flakyFetch,
        maxRetries: 2,
        baseDelayMs: 1,
        onRetry: (info) => retryEvents.push(info)
      }
    );

    assert.equal(res.success, true);
    assert.equal(res.stdout, "OK-C\n");
    assert.deepEqual(seenCompilers, ["gcc-head-c", "gcc-head-c", "clang-head-c"]);
    assert.ok(seenRawOpts[2].includes("-ferror-limit=5"), "Fallback a clang-head-c debe traducir -fmax-errors a -ferror-limit");
    assert.equal(retryEvents.length, 2);

    // AbortError no debe reintentarse
    let abortCalls = 0;
    await assert.rejects(
      () =>
        compileAndRunWandboxWithRetry(
          { compiler: "gcc-head-c", code: "int main(){}" },
          {
            fetchFn: async () => {
              abortCalls += 1;
              throw abortErr;
            },
            maxRetries: 2,
            baseDelayMs: 1
          }
        ),
      /Aborted/
    );
    assert.equal(abortCalls, 1);
  });

  test("LANGUAGE_SYMBOLS incluye símbolos rápidos < y > en TODOS los lenguajes de código/marcado", async () => {
    const { LANGUAGE_SYMBOLS } = await import("../js/ui/symbolBar.js");
    for (const lang of ["cpp", "rust", "go", "java", "csharp", "ts", "js", "python", "sql", "html", "css", "markdown", "text"]) {
      const keys = LANGUAGE_SYMBOLS[lang]?.keys || [];
      assert.ok(
        keys.some((k) => k.label === "<" && k.insert === "<" && k.cursorBack === 0),
        `Falta botón '<' en ${lang}`
      );
      assert.ok(
        keys.some((k) => k.label === ">" && (k.insert === ">" || k.insert === "> ") && k.cursorBack === 0),
        `Falta botón '>' en ${lang}`
      );
    }
  });

  test("selectAutoCompilerEngine y buildWandboxPayload: usa -O0 y elige motor según red, latencia y caché WASM", async () => {
    const {
      selectAutoCompilerEngine,
      compileAndRunWithFallback,
      COMPILER_MODES
    } = await import("../js/preview/cRunner.js");

    const payload = buildWandboxPayload({
      activeFile: { path: "main.c", content: "int main(){return 0;}" }
    });
    assert.ok(payload["compiler-option-raw"].includes("-O0"), "Wandbox C/C++ debe compilar con -O0 para menor latencia");
    assert.ok(!payload["compiler-option-raw"].includes("-O2"), "No debe usar -O2 en compilación interactiva");

    assert.equal(selectAutoCompilerEngine({ isOnline: false }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, connection: { effectiveType: "2g" } }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, connection: { rtt: 1800 } }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, connection: { saveData: true } }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, wasmWarm: true }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, wandboxAvgMs: 6200 }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, wandboxRecentFailureAt: 1000, now: 30000 }).prefer, "wasm");
    assert.equal(selectAutoCompilerEngine({ isOnline: true, connection: { effectiveType: "4g", rtt: 80 }, wandboxAvgMs: 1400 }).prefer, "wandbox");

    // Si AUTO elige WASM por red lenta pero WASM falla estando online, cae limpiamente a Wandbox
    let wandboxCalls = 0;
    const fallbackToWandbox = await compileAndRunWithFallback({
      mode: COMPILER_MODES.AUTO,
      isOnline: true,
      connection: { effectiveType: "2g" },
      isCppFamily: true,
      wandboxPayload: payload,
      wasmPayload: {},
      wasmFn: async () => { throw new Error("WASM no cacheado"); },
      wandboxFn: async () => {
        wandboxCalls += 1;
        return { status: 0, success: true, stdout: "OK-WB", stderr: "", compilerOut: "", compilerErr: "" };
      }
    });
    assert.equal(wandboxCalls, 1);
    assert.equal(fallbackToWandbox.engine, "wandbox");
    assert.equal(fallbackToWandbox.stdout, "OK-WB");

    // Si AUTO elige WASM pero falla por limitación del toolchain WASI (ej. __cxa_throw / exceptions disabled),
    // cae automáticamente a Wandbox cuando hay red; en cambio un error de sintaxis común NO dispara fallback redundante.
    let wbLimitationCalls = 0;
    const toolchainFallback = await compileAndRunWithFallback({
      mode: COMPILER_MODES.AUTO,
      isOnline: true,
      wasmWarm: true,
      isCppFamily: true,
      wandboxPayload: payload,
      wasmPayload: {},
      wasmFn: async () => ({
        status: 1,
        success: false,
        stdout: "",
        stderr: "",
        compilerOut: "",
        compilerErr: "wasm-ld: error: /tmp/app.o: undefined symbol: __cxa_allocate_exception"
      }),
      wandboxFn: async () => {
        wbLimitationCalls += 1;
        return { status: 0, success: true, stdout: "OK-CPP-WB", stderr: "", compilerOut: "", compilerErr: "" };
      }
    });
    assert.equal(wbLimitationCalls, 1);
    assert.equal(toolchainFallback.engine, "wandbox");
    assert.equal(toolchainFallback.stdout, "OK-CPP-WB");

    let wbSyntaxCalls = 0;
    const syntaxNoFallback = await compileAndRunWithFallback({
      mode: COMPILER_MODES.AUTO,
      isOnline: true,
      wasmWarm: true,
      isCppFamily: true,
      wandboxPayload: payload,
      wasmPayload: {},
      wasmFn: async () => ({
        status: 1,
        success: false,
        stdout: "",
        stderr: "",
        compilerOut: "",
        compilerErr: "main.cpp:3:5: error: expected ';' after expression"
      }),
      wandboxFn: async () => {
        wbSyntaxCalls += 1;
        return { status: 0, success: true, stdout: "", stderr: "", compilerOut: "", compilerErr: "" };
      }
    });
    assert.equal(wbSyntaxCalls, 0);
    assert.equal(syntaxNoFallback.engine, "wasm-clang");
    assert.equal(syntaxNoFallback.success, false);

    // clangWorker pasa -std=c++20 y -fno-exceptions para C++ (y -std=c17 sin -fno-exceptions para C)
    let cppArgs = null;
    await compileAndRunWithClang({
      isC: false,
      mainFileName: "app.cpp",
      files: { "app.cpp": "int main(){return 0;}" },
      runClangFn: async (args) => {
        cppArgs = args;
        const err = new Error("stop");
        err.code = 1;
        throw err;
      }
    });
    assert.ok(cppArgs.includes("-std=c++20"), `esperaba -std=c++20 en ${cppArgs.join(" ")}`);
    assert.ok(cppArgs.includes("-fno-exceptions"), `esperaba -fno-exceptions en ${cppArgs.join(" ")}`);

    let cArgs = null;
    await compileAndRunWithClang({
      isC: true,
      mainFileName: "app.c",
      files: { "app.c": "int main(){return 0;}" },
      runClangFn: async (args) => {
        cArgs = args;
        const err = new Error("stop");
        err.code = 1;
        throw err;
      }
    });
    assert.ok(cArgs.includes("-std=c17"), `esperaba -std=c17 en ${cArgs.join(" ")}`);
    assert.equal(cArgs.includes("-fno-exceptions"), false);
  });

  test("clangWorker cachea binario program.wasm para reutilizarlo entre ejecuciones con distinto stdin", async () => {
    const { clearCompiledBinaryCache } = await import("../js/preview/clangWorker.js");
    clearCompiledBinaryCache();

    // Módulo WASM mínimo válido que exporta memory y _start() (no-op)
    const minimalWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
      0x03, 0x02, 0x01, 0x00,
      0x05, 0x03, 0x01, 0x00, 0x01,
      0x07, 0x13, 0x02,
      0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
      0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x00,
      0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b
    ]);

    let compileCalls = 0;
    const mockClang = async () => {
      compileCalls += 1;
      return { "program.wasm": minimalWasm };
    };

    try {
      const phases1 = [];
      const r1 = await compileAndRunWithClang({
        isC: true,
        mainFileName: "main.c",
        files: { "main.c": "int main(){return 0;}" },
        stdin: "10\n",
        useCache: true,
        onPhase: (p) => phases1.push(p),
        runClangFn: mockClang
      });
      assert.equal(r1.success, true);
      assert.equal(r1.cachedBinary, false);
      assert.equal(compileCalls, 1);
      assert.ok(phases1.includes("compiling"));

      const phases2 = [];
      const r2 = await compileAndRunWithClang({
        isC: true,
        mainFileName: "main.c",
        files: { "main.c": "int main(){return 0;}" },
        stdin: "20\n",
        useCache: true,
        onPhase: (p) => phases2.push(p),
        runClangFn: mockClang
      });
      assert.equal(r2.success, true);
      assert.equal(r2.cachedBinary, true);
      assert.equal(compileCalls, 1, "El segundo run con mismo código debe saltar compilación");
      assert.deepEqual(phases2, ["running-cached"]);
    } finally {
      clearCompiledBinaryCache();
    }
  });

  test("Paridad multi-lenguaje: caché Wandbox (Rust/Go/Java/C#/TS/C/C++), preconnect y reintentos en Python y SQL", async () => {
    const { compileAndRunWandboxWithRetry, clearWandboxResultCache } = await import("../js/preview/cRunner.js");
    const { buildStandalonePythonPreview } = await import("../js/preview/pythonRunner.js");
    const { buildSqlRunnerPreview } = await import("../js/preview/sqlRunner.js");
    const { ensureOriginPreconnect } = await import("../js/preview/previewUtils.js");

    // 1. Preconnect seguro solo acepta orígenes HTTPS válidos
    assert.equal(ensureOriginPreconnect("http://evil.example"), false);
    assert.equal(ensureOriginPreconnect("javascript:alert(1)"), false);

    // 2. Caché de ejecución Wandbox aplica a TODOS los lenguajes compilados (ej. Rust, Go, Java, C#)
    clearWandboxResultCache();
    let remoteCalls = 0;
    const mockFetch = async () => {
      remoteCalls += 1;
      return { ok: true, status: 200, json: async () => ({ status: "0", program_output: "hello rust\n" }) };
    };
    try {
      const rustPayload = { compiler: "rust-head", code: 'fn main(){println!("hello rust");}', stdin: "" };
      const r1 = await compileAndRunWandboxWithRetry(rustPayload, { fetchFn: mockFetch, useCache: true });
      const r2 = await compileAndRunWandboxWithRetry(rustPayload, { fetchFn: mockFetch, useCache: true });
      const r3 = await compileAndRunWandboxWithRetry(rustPayload, { fetchFn: mockFetch, useCache: true, forceFresh: true });
      assert.equal(r1.success, true);
      assert.equal(r2.cachedRemote, true, "Segunda corrida idéntica en Rust debe reusar caché reciente");
      assert.equal(r3.cachedRemote, undefined, "forceFresh debe saltar la caché y recompilar en servidor");
      assert.equal(remoteCalls, 2);
    } finally {
      clearWandboxResultCache();
    }

    // 3. Python Pyodide y SQLite WASM comparten preconnect, TTL WASM unificado (120 s) y reintento automático de CDN
    const pyHtml = buildStandalonePythonPreview({ path: "main.py", content: "print(1)" }, []);
    assert.ok(pyHtml.includes('<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>'));
    assert.ok(pyHtml.includes("WORKER_IDLE_TTL_MS = 120000"), "Python debe compartir TTL WASM de 120 s con Clang WASM");
    assert.ok(pyHtml.includes("for (var attempt = 1; attempt <= 2; attempt += 1)"), "Python debe reintentar carga de Pyodide ante microcorte CDN");

    const sqlHtml = buildSqlRunnerPreview({ path: "schema.sql", content: "SELECT 1;" });
    assert.ok(sqlHtml.includes('<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>'));
    assert.ok(sqlHtml.includes("Reintentando carga de SQLite WebAssembly"), "SQL debe reintentar inicialización de sql.js ante microcorte CDN");
  });
});
