import "./setup.js";
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as acorn from "acorn";

import { replaceInProjectFiles, searchInFiles } from "../js/search/projectSearch.js";
import { createErrorMarkersController } from "../js/editor/errorMarkersController.js";
import { createFallbackEditor } from "../js/editor/fallbackEditor.js";
import { formatCode } from "../js/editor/codeFormatter.js";
import { getLanguageCompletions } from "../js/editor/autocompleteCatalog.js";
import { isLiveLintablePath, lintDocument } from "../js/editor/liveLinter.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";

import {
  buildVirtualModuleBundle,
  inspectModuleUsage,
  rewriteEsModuleToRegistry
} from "../js/preview/moduleBundler.js";
import {
  buildConsoleBridgeScript,
  rewriteProgrammaticNavigation
} from "../js/preview/html/consoleBridge.js";
import { buildRuntimeAssetsBridgeScript } from "../js/preview/html/assetResolver.js";
import { buildStandalonePythonPreview } from "../js/preview/pythonRunner.js";
import { findTargetHtmlFile } from "../js/preview/html/entrypointResolver.js";
import {
  buildStandaloneJsPreview,
  buildStandaloneTsPreview,
  buildWorkspaceAssetMap,
  bundleHtmlWithFolderAssets
} from "../js/preview/htmlBundler.js";
import { buildLoopGuardRuntime, instrumentLoops } from "../js/preview/loopGuard.js";
import {
  buildProjectHistoryStorageKey,
  loadBoundedStorageHistory,
  saveBoundedStorageHistoryEntry
} from "../js/preview/previewUtils.js";
import {
  getCStdinHistoryKey,
  loadCStdinHistory,
  saveCStdinHistoryEntry
} from "../js/preview/cRunner.js";
import {
  getSqlHistoryKey,
  loadSqlQueryHistory,
  saveSqlQueryHistoryEntry
} from "../js/preview/sqlRunner.js";
import { OBJECT_LITERAL_BEFORE_PUNCT } from "../js/preview/jsTokenUtils.js";
import { transpileTypeScriptAndJsx } from "../js/preview/tsTranspiler.js";

import {
  createLocalProject,
  deleteProject,
  getProjectEntries,
  renameProjectEntry,
  updateFileContent,
  upsertEntry
} from "../js/storage/workspaceDb.js";
import { sanitizeRemoteRepoPath } from "../js/storage/db/dbCore.js";

import {
  SecretLeakError,
  compareRemoteCommits,
  createRepoBranch,
  publishProjectAsNewRepository,
  pushAtomicCommit,
  saveProjectToGist,
  scanEntriesForSecrets,
  toSafeGithubHtmlUrl
} from "../js/github/githubService.js";
import { scanEntriesForConflictMarkers } from "../js/github/githubMerge.js";

import {
  clearApiKey,
  getApiKey,
  recordProviderRateLimitFromResponse,
  saveApiKey,
  setKeyStorageMode
} from "../js/ai/providers.js";

describe("Regresiones Auditoría 14 Agentes — Fase 1 (w3..w9)", () => {
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setKeyStorageMode("local");
    clearApiKey("groq");
    clearApiKey("mistral");
    clearApiKey("gemini");
  });

  describe("w3 — Editor, Búsqueda Global, Formateo y Linter", () => {
    test("searchInFiles y replaceInProjectFiles omiten binarios base64 sin extensión vía isBinaryFile", () => {
      const files = [
        { path: "assets/raw_blob", encoding: "base64", content: "needle_token" },
        { path: "assets/raw_blob_2", base64: "bmVlZGxlX3Rva2Vu", content: "needle_token" },
        { path: "src/app.js", content: "const x = 'needle_token';" }
      ];

      const searchRes = searchInFiles(files, "needle_token", { isRegex: false });
      assert.equal(searchRes.error, null);
      assert.equal(searchRes.totalMatches, 1);
      assert.equal(searchRes.filesMatched, 1);
      assert.equal(searchRes.results[0].path, "src/app.js");

      const replaceRes = replaceInProjectFiles(files, "needle_token", "safe_value", { isRegex: false });
      assert.equal(replaceRes.error, null);
      assert.equal(replaceRes.filesAffected, 1);
      assert.equal(replaceRes.totalReplacements, 1);
      assert.equal(replaceRes.changes[0].path, "src/app.js");
      assert.equal(replaceRes.changes[0].newContent, "const x = 'safe_value';");
    });

    test("replaceInProjectFiles con regex anclado ^/$ y CRLF mantiene paridad con searchInFiles y preserva \\r\\n", () => {
      const crlfContent = "foo\r\nbar\r\nfoo\r\nbaz foo";
      const files = [{ path: "notes.txt", content: crlfContent }];

      const searchFull = searchInFiles(files, "^foo$", { isRegex: true });
      assert.equal(searchFull.totalMatches, 2);

      const replaceFull = replaceInProjectFiles(files, "^foo$", "REPLACED", { isRegex: true });
      assert.equal(replaceFull.error, null);
      assert.equal(replaceFull.totalReplacements, 2);
      assert.equal(replaceFull.changes[0].newContent, "REPLACED\r\nbar\r\nREPLACED\r\nbaz foo");

      const replaceEnd = replaceInProjectFiles(files, "foo$", "END", { isRegex: true });
      assert.equal(replaceEnd.totalReplacements, 3);
      assert.equal(replaceEnd.changes[0].newContent, "END\r\nbar\r\nEND\r\nbaz END");
    });

    test("errorMarkersController.addMarker deduplica y reporta isDuplicate con precisión", () => {
      const ctrl = createErrorMarkersController();
      const first = ctrl.addMarker("main.c", 12, "expected ';'");
      assert.equal(first.isDuplicate, false);
      assert.equal(first.isFirstForFile, true);
      assert.equal(ctrl.getMarkers("main.c").length, 1);

      const dup = ctrl.addMarker("main.c", 12, "expected ';'");
      assert.equal(dup.isDuplicate, true);
      assert.equal(dup.isFirstForFile, false);
      assert.equal(ctrl.getMarkers("main.c").length, 1);

      const second = ctrl.addMarker("main.c", 15, "undeclared identifier");
      assert.equal(second.isDuplicate, false);
      assert.equal(second.isFirstForFile, false);
      assert.equal(ctrl.getMarkers("main.c").length, 2);
    });

    test("codeFormatter preserva bloques de texto Java \"\"\"...\"\"\" y cadenas verbatim interpoladas C# @$\"...\"", () => {
      const javaSrc = [
        "class Demo {",
        "void run() {",
        'String json = """',
        '{',
        '  "key": "value"',
        '}',
        '""";',
        "int after = 1;",
        "}",
        "}"
      ].join("\n");

      const javaRes = formatCode(javaSrc, "java");
      assert.equal(javaRes.ok, true);
      assert.equal(javaRes.formatted.includes('"""\n{\n  "key": "value"\n}\n"""'), true);
      assert.match(javaRes.formatted, /\n {8}int after = 1;/);

      const csharpSrc = [
        "class Program {",
        "void Main() {",
        'var single = @$"Hola ""{name}"" {{raw}}";',
        'var multi = @$"linea1 {{',
        'linea2 ""cita""',
        '}}";',
        "var ok = true;",
        "}",
        "}"
      ].join("\n");

      const csharpRes = formatCode(csharpSrc, "csharp");
      assert.equal(csharpRes.ok, true);
      assert.equal(csharpRes.formatted.includes('@$"Hola ""{name}"" {{raw}}";'), true);
      assert.equal(csharpRes.formatted.includes('@$"linea1 {{\nlinea2 ""cita""\n}}";'), true);
      assert.match(csharpRes.formatted, /\n {8}var ok = true;/);
    });

    test("getLanguageCompletions normaliza alias de lenguajes (py, c++, rs, cs, jsx, golang, htm)", () => {
      const cases = [
        { alias: "py", query: "pri", expected: "print" },
        { alias: "c++", query: "std::c", expected: "std::cout" },
        { alias: "rs", query: "pri", expected: "println!" },
        { alias: "cs", query: "Con", expected: "Console.WriteLine" },
        { alias: "jsx", query: "fun", expected: "function" },
        { alias: "golang", query: "fmt", expected: "fmt.Println" },
        { alias: "htm", query: "sec", expected: "section" }
      ];

      for (const { alias, query, expected } of cases) {
        const items = getLanguageCompletions(alias, query, 20);
        assert.ok(
          items.some((item) => item.label === expected),
          `Alias "${alias}" debe sugerir "${expected}" para consulta "${query}"`
        );
      }
    });

    test("liveLinter soporta .jsx con etiqueta [JSX] en errores y 0 errores en JSX válido", async () => {
      assert.equal(isLiveLintablePath("src/Button.jsx"), true);

      const validIssues = await lintDocument(
        "src/Button.jsx",
        "export function Button({ label }) {\n  return <button type=\"button\">{label}</button>;\n}\n",
        { parseJsFn: acorn.parse }
      );
      assert.deepEqual(validIssues, []);

      const brokenIssues = await lintDocument(
        "src/Button.jsx",
        "export function Button() {\n  return <div><span></div>;\n}\n",
        { parseJsFn: acorn.parse }
      );
      assert.ok(brokenIssues.length >= 1, "Debe detectar etiqueta JSX desbalanceada");
      assert.equal(brokenIssues[0].severity, "error");
      assert.ok(brokenIssues[0].message.startsWith("[JSX]"), `Esperaba prefijo [JSX], recibió: ${brokenIssues[0].message}`);
    });
  });

  describe("w4 — Bundlers, Transpilación, Navigation Rewrite y Preview HTML", () => {
    test("export default con comentario de línea al final no produce SyntaxError al empaquetar", () => {
      const source = "export default 42 // trailing comment";
      const rewritten = rewriteEsModuleToRegistry(source, "mod.js", () => null);
      assert.doesNotThrow(() => {
        acorn.parse(rewritten.code, { ecmaVersion: "latest", sourceType: "script" });
      }, "La reescritura de export default con comentario final debe ser JS válido");

      const exactMap = new Map([
        ["main.js", { path: "main.js", content: "import val from './mod.js'; console.log(val);" }],
        ["mod.js", { path: "mod.js", content: source }]
      ]);
      const bundle = buildVirtualModuleBundle({
        entryPath: "main.js",
        entryCode: exactMap.get("main.js").content,
        exactMap
      });
      assert.equal(typeof bundle.modulesCode, "string");
      assert.ok(bundle.modulesCode.length > 0);
      assert.doesNotThrow(() => {
        acorn.parse(bundle.modulesCode, { ecmaVersion: "latest", sourceType: "script" });
      });
    });

    test("ASI tras arrow concisa antes de top-level await detecta hasTopLevelAwait y emite factory async", () => {
      const tlaSrc = "const f = async () => 1\nawait init()";
      const usageTla = inspectModuleUsage(tlaSrc);
      assert.equal(usageTla.hasTopLevelAwait, true);

      const rewritten = rewriteEsModuleToRegistry(tlaSrc, "entry.js", () => null);
      assert.equal(rewritten.hasTopLevelAwait, true);

      const exactMap = new Map([["entry.js", { path: "entry.js", content: tlaSrc }]]);
      const bundle = buildVirtualModuleBundle({
        entryPath: "entry.js",
        entryCode: tlaSrc,
        exactMap
      });
      assert.equal(bundle.isAsync, true);
      assert.equal(typeof bundle.modulesCode, "string");
      assert.equal(bundle.modulesCode.includes("async function"), true);
      assert.doesNotThrow(() => {
        acorn.parse(bundle.modulesCode, { ecmaVersion: "latest", sourceType: "script" });
      });

      const nonTlaSrc = "const g = async () =>\n  await init()";
      const usageNonTla = inspectModuleUsage(nonTlaSrc);
      assert.equal(usageNonTla.hasTopLevelAwait, false);
    });

    test("rewriteProgrammaticNavigation maneja ?? dentro de ternario sin tragar la rama : fallback", () => {
      const code = "const out = cond ? location.href = a ?? b : fallback;";
      const rewritten = rewriteProgrammaticNavigation(code);
      assert.equal(rewritten.includes("window.__ideNavigate(a ?? b)"), true);
      assert.equal(rewritten.includes(": fallback"), true);
      assert.doesNotThrow(() => {
        acorn.parse(rewritten, { ecmaVersion: "latest", sourceType: "script" });
      }, `JS inválido tras reescritura: ${rewritten}`);
    });

    test("bridgeNonce usa escapeJsonForInlineScript en consoleBridge, assetResolver y pythonRunner", () => {
      const hostileNonce = "</script><img src=x onerror=alert(1)>";

      const consoleScript = buildConsoleBridgeScript(true, { bridgeNonce: hostileNonce });
      assert.equal(consoleScript.includes(hostileNonce), false);
      assert.equal(consoleScript.includes("\\u003c/script>"), true);

      const assetScript = buildRuntimeAssetsBridgeScript(
        "",
        new Map(),
        false,
        () => null,
        undefined,
        { bridgeNonce: hostileNonce, hasUnresolvedMedia: true }
      );
      assert.equal(assetScript.includes(hostileNonce), false);
      assert.equal(assetScript.includes("\\u003c/script>"), true);

      const pyHtml = buildStandalonePythonPreview(
        { path: "main.py", content: "print('ok')" },
        [],
        "",
        { bridgeNonce: hostileNonce }
      );
      assert.equal(pyHtml.includes(hostileNonce), false);
      assert.equal(pyHtml.includes("\\u003c/script>"), true);
    });

    test("findTargetHtmlFile resuelve enlaces NFC hacia archivos NFD de macOS/iPadOS", () => {
      const nfdRoot = { path: "pa\u0301gina.html", shortName: "pa\u0301gina.html", content: "<h1>1</h1>" };
      const nfdNested = { path: "seccio\u0301n/detalle.html", shortName: "detalle.html", content: "<h1>2</h1>" };
      const files = [
        { path: "index.html", shortName: "index.html", content: "<h1>0</h1>" },
        nfdRoot,
        nfdNested
      ];

      assert.equal(findTargetHtmlFile(files, "index.html", "página.html"), nfdRoot);
      assert.equal(findTargetHtmlFile(files, "index.html", "página"), nfdRoot);
      assert.equal(findTargetHtmlFile(files, "index.html", "sección/detalle.html"), nfdNested);
      assert.equal(findTargetHtmlFile(files, "index.html", "PA\u0301GINA.HTML"), nfdRoot);
    });

    test("bundleHtmlWithFolderAssets interpreta <base> con entidades HTML y '>' en atributos previos", () => {
      const assets = buildWorkspaceAssetMap([
        { path: "sub&dir/app.js", shortName: "app.js", content: "window.__BASE_RESOLVED__ = 123;" }
      ]);
      const rawHtml = [
        "<!DOCTYPE html><html><head>",
        '<base data-expr="1>2" href="sub&amp;dir/">',
        "</head><body>",
        '<script src="app.js"></script>',
        "</body></html>"
      ].join("\n");

      const bundled = bundleHtmlWithFolderAssets("index.html", rawHtml, assets);
      assert.equal(bundled.includes("__BASE_RESOLVED__ = 123"), true);
      assert.equal(/<base\b/i.test(bundled), false, "La etiqueta <base> debe retirarse del bundle final");
    });

    test("buildStandaloneJsPreview y buildStandaloneTsPreview reescriben navegación programática", () => {
      const jsHtml = buildStandaloneJsPreview({
        path: "app.js",
        shortName: "app.js",
        content: 'if (go) { location.href = "otra.html"; } else { location.reload(); }'
      });
      assert.equal(jsHtml.includes('window.__ideNavigate("otra.html")'), true);
      assert.equal(jsHtml.includes("window.__ideReload()"), true);

      const tsHtml = buildStandaloneTsPreview({
        path: "app.ts",
        shortName: "app.ts",
        content: 'const target: string = "destino.html";\nlocation.href = target;'
      });
      assert.equal(tsHtml.includes("window.__ideNavigate(target)"), true);
      assert.equal(tsHtml.includes(": string"), false);
    });
  });

  describe("w5 — Runtimes y LoopGuard en segundo plano (document.hidden)", () => {
    function createLoopGuardSandbox(limitMs = 50, initiallyHidden = true) {
      let nowMs = 1000;
      let nextTimerId = 1;
      const timeouts = new Map();
      const intervals = new Map();
      const docListeners = new Map();
      const winListeners = new Map();

      const fakeDate = function FakeDate() {
        return { valueOf: () => nowMs };
      };
      fakeDate.now = () => nowMs;

      const sandbox = {
        Date: fakeDate,
        Error,
        console: { error: () => {} },
        document: {
          hidden: initiallyHidden,
          addEventListener: (type, fn) => {
            docListeners.set(type, fn);
          }
        },
        setTimeout: (fn) => {
          const id = nextTimerId++;
          timeouts.set(id, fn);
          return id;
        },
        clearTimeout: (id) => {
          timeouts.delete(id);
        },
        setInterval: (fn) => {
          const id = nextTimerId++;
          intervals.set(id, fn);
          return id;
        },
        clearInterval: (id) => {
          intervals.delete(id);
        },
        addEventListener: (type, fn) => {
          winListeners.set(type, fn);
        },
        advanceClock: (deltaMs) => {
          nowMs += deltaMs;
        },
        drainTimeouts: () => {
          const pending = Array.from(timeouts.entries());
          timeouts.clear();
          for (const [, fn] of pending) {
            fn();
          }
        },
        getPendingTimeoutCount: () => timeouts.size
      };
      sandbox.window = sandbox;
      sandbox.globalThis = sandbox;

      vm.runInNewContext(buildLoopGuardRuntime(limitMs), sandbox);
      return sandbox;
    }

    test("document.hidden === true permite múltiples callbacks legítimos separados por >limitMs sin falsos positivos", () => {
      const sb = createLoopGuardSandbox(50, true);
      const instrumented = instrumentLoops(
        "function shortJob() { let s = 0; for (let i = 0; i < 40; i++) { s += i; } return s; }",
        acorn
      );
      assert.equal(instrumented.instrumented, true);
      vm.runInNewContext(instrumented.code, sb);

      // Primer callback tras 200ms (> 50ms) en segundo plano: usa gracia y agenda reset setTimeout(..., 0)
      sb.advanceClock(200);
      assert.equal(vm.runInNewContext("shortJob()", sb), 780);
      assert.equal(sb.getPendingTimeoutCount(), 1);

      // El event loop cede (se ejecuta el timeout de renovación de gracia)
      sb.drainTimeouts();

      // Segundo callback tras otros 250ms (> 50ms) todavía en segundo plano: NO debe dar falso positivo
      sb.advanceClock(250);
      assert.equal(vm.runInNewContext("shortJob()", sb), 780);
    });

    test("document.hidden === true sigue cortando bucles infinitos reales (while y for) con isLoopGuardError", () => {
      const sbWhile = createLoopGuardSandbox(50, true);
      const whileInst = instrumentLoops("while (true) { advanceClock(5); }", acorn);
      assert.equal(whileInst.instrumented, true);
      assert.throws(
        () => vm.runInNewContext(whileInst.code, sbWhile),
        (err) => Boolean(err && err.isLoopGuardError === true)
      );

      const sbFor = createLoopGuardSandbox(50, true);
      const forInst = instrumentLoops("for (;;) { advanceClock(5); }", acorn);
      assert.equal(forInst.instrumented, true);
      assert.throws(
        () => vm.runInNewContext(forInst.code, sbFor),
        (err) => Boolean(err && err.isLoopGuardError === true)
      );
    });
  });

  describe("w6 — Persistencia IndexedDB y Saneamiento de Rutas", () => {
    const MALICIOUS_PATHS = [
      "../etc/passwd",
      "src/../../secret.txt",
      "__proto__/pollute.js",
      "src/constructor/evil.js",
      "prototype/index.js",
      "null\u0000byte.js",
      "\\\\server\\share\\file.js",
      "//etc/passwd",
      "bad::separator.js",
      "C:/Windows/win.ini"
    ];

    test("upsertEntry rechaza traversal, prototype pollution, null-byte y UNC/doble barra", async () => {
      const project = await createLocalProject("QA W6 Upsert", "blank");
      try {
        for (const badPath of MALICIOUS_PATHS) {
          await assert.rejects(
            () => upsertEntry(project.id, badPath, { isFolder: false, content: "x" }),
            `upsertEntry debe rechazar ruta maliciosa: ${JSON.stringify(badPath)}`
          );
        }
        const entries = await getProjectEntries(project.id);
        assert.equal(entries.some((e) => e.path.includes("pollute") || e.path.includes("passwd")), false);
      } finally {
        await deleteProject(project.id);
      }
    });

    test("updateFileContent rechaza traversal, prototype pollution, null-byte y UNC", async () => {
      const project = await createLocalProject("QA W6 Update", "blank");
      try {
        for (const badPath of MALICIOUS_PATHS) {
          await assert.rejects(
            () => updateFileContent(project.id, badPath, "malicious"),
            `updateFileContent debe rechazar ruta maliciosa: ${JSON.stringify(badPath)}`
          );
        }
      } finally {
        await deleteProject(project.id);
      }
    });

    test("renameProjectEntry rechaza destinos traversal/prototype/null-byte/UNC preservando el origen", async () => {
      const project = await createLocalProject("QA W6 Rename", "blank");
      try {
        await upsertEntry(project.id, "safe.js", { isFolder: false, content: "const ok = 1;" });
        for (const badTarget of MALICIOUS_PATHS) {
          await assert.rejects(
            () => renameProjectEntry(project.id, "safe.js", badTarget),
            `renameProjectEntry debe rechazar destino malicioso: ${JSON.stringify(badTarget)}`
          );
        }
        const entries = await getProjectEntries(project.id);
        const safe = entries.find((e) => e.path === "safe.js");
        assert.ok(safe, "El archivo original safe.js debe permanecer intacto");
        assert.equal(safe.content, "const ok = 1;");
      } finally {
        await deleteProject(project.id);
      }
    });

    test("sanitizeRemoteRepoPath rechaza UNC, doble barra, traversal, prototype y null-byte", () => {
      for (const badPath of MALICIOUS_PATHS) {
        assert.equal(
          sanitizeRemoteRepoPath(badPath),
          "",
          `sanitizeRemoteRepoPath debe devolver "" para: ${JSON.stringify(badPath)}`
        );
      }
      assert.equal(sanitizeRemoteRepoPath("src/app.js"), "src/app.js");
      assert.equal(sanitizeRemoteRepoPath("/src/app.js"), "src/app.js");
      assert.equal(sanitizeRemoteRepoPath("src\\utils\\math.js"), "src/utils/math.js");
    });
  });

  describe("w7 — GitHub Secret Scanner, Conflict Markers y Validación Estricta", () => {
    test("scanEntriesForSecrets detecta tokens reales, permite baja entropía y bloquea push/gist/publish antes de red", async () => {
      // Fixtures sintéticos ensamblados en runtime para evitar falsos positivos de GitHub Secret Scanning
      const ghToken = ["ghp", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("");
      const geminiKey = ["AI", "za", "Sy9x8W7v6U5t4S3r2Q1p0O9n8M7l6K5j4H3"].join("");
      const sessionSecret = "customSessionSecretToken_XYZ987654321";
      const fakePemHeader = ["-----BEGIN ", "RSA ", "PRIVATE", " KEY-----"].join("");

      const realFindings = scanEntriesForSecrets(
        [
          { path: "config.js", content: `const gh = "${ghToken}";\nconst g = "${geminiKey}";` },
          { path: "key.pem", content: `${fakePemHeader}\nMIIE...` },
          { path: "env.txt", content: `ACTIVE=${sessionSecret}` }
        ],
        { knownSecrets: [sessionSecret] }
      );
      assert.equal(realFindings.length, 4);

      const err = new SecretLeakError(realFindings);
      assert.equal(err.name, "SecretLeakError");
      assert.equal(err.code, "ERR_SECRET_DETECTED");
      assert.equal(err.message.includes(ghToken), false, "El mensaje nunca debe filtrar el secreto");
      assert.equal(err.message.includes(geminiKey), false);
      assert.equal(err.message.includes(sessionSecret), false);

      // Baja entropía (placeholders) y entradas eliminadas/binarias deben permitirse
      const lowEntropyGh = ["ghp", "_", "a".repeat(36)].join("");
      const lowEntropyGemini = ["AI", "za", "Sy", "0".repeat(33)].join("");
      const safeFindings = scanEntriesForSecrets([
        { path: "README.md", content: `${lowEntropyGh}\n${lowEntropyGemini}` },
        { path: "deleted.js", status: "deleted", content: ghToken },
        { path: "img.png", isBinary: true, content: ghToken }
      ]);
      assert.deepEqual(safeFindings, []);

      // pushAtomicCommit, saveProjectToGist y publishProjectAsNewRepository deben bloquear antes de abrir red
      const origFetch = globalThis.fetch;
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls += 1;
        throw new Error("No debería invocarse fetch cuando hay fuga de secretos");
      };
      try {
        const callerToken = ["ghp", "_", "CallerTokenValidFormat0123456789abcd"].join("");
        const leakyEntry = { path: "leak.js", content: `const k = "${geminiKey}";`, status: "added" };

        await assert.rejects(
          () =>
            pushAtomicCommit({
              token: callerToken,
              owner: "user",
              repo: "demo",
              branch: "main",
              message: "test",
              changes: [leakyEntry]
            }),
          (e) => e instanceof SecretLeakError
        );
        await assert.rejects(
          () => saveProjectToGist(callerToken, { projectName: "demo", entries: [leakyEntry] }),
          (e) => e instanceof SecretLeakError
        );
        await assert.rejects(
          () => publishProjectAsNewRepository(callerToken, { repoName: "demo", entries: [leakyEntry] }),
          (e) => e instanceof SecretLeakError
        );
        assert.equal(fetchCalls, 0, "SecretLeakError debe dispararse antes de cualquier llamada de red");
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    test("scanEntriesForConflictMarkers detecta conflictos completos sin falso positivo en Markdown Setext", () => {
      const mdSetext = "Título Principal\n=======\nPárrafo normal sin conflicto.";
      const partialOnly = "<<<<<<< HEAD\nsin cierre todavía\n=======\n";
      const realConflict = [
        "const a = 1;",
        "<<<<<<< HEAD",
        "const b = 2;",
        "=======",
        "const b = 3;",
        ">>>>>>> origin/main"
      ].join("\n");

      const findings = scanEntriesForConflictMarkers([
        { path: "README.md", content: mdSetext },
        { path: "draft.txt", content: partialOnly },
        { path: "src/app.js", content: realConflict },
        { path: "bin.dat", isBinary: true, content: realConflict },
        { path: "old.js", status: "deleted", content: realConflict }
      ]);

      assert.deepEqual(findings, [{ path: "src/app.js", line: 2 }]);
    });

    test("createRepoBranch y compareRemoteCommits validan parámetros estrictamente antes de abrir red", async () => {
      const origFetch = globalThis.fetch;
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls += 1;
        throw new Error("No debería abrir red con parámetros inválidos");
      };
      const token = ["ghp", "_", "ValidTokenForValidationTests01234567"].join("");
      try {
        const invalidBranches = ["", "feat#1", "a//b", "-leading", "trailing.", "name.lock", "a@{b}", "/slash"];
        for (const branchName of invalidBranches) {
          await assert.rejects(
            () => createRepoBranch({ token, owner: "user", repo: "demo", branchName, fromSha: "a1b2c3d" }),
            `createRepoBranch debe rechazar rama inválida: ${JSON.stringify(branchName)}`
          );
        }
        await assert.rejects(() =>
          createRepoBranch({ token, owner: "../bad", repo: "demo", branchName: "feat", fromSha: "a1b2c3d" })
        );
        await assert.rejects(() =>
          createRepoBranch({ token, owner: "user", repo: "demo", branchName: "feat", fromSha: "heads/main" })
        );

        await assert.rejects(() =>
          compareRemoteCommits({ token, owner: "user", repo: "demo", base: "", head: "main" })
        );
        await assert.rejects(() =>
          compareRemoteCommits({ token, owner: "user", repo: "demo", base: "a..b", head: "main" })
        );
        await assert.rejects(() =>
          compareRemoteCommits({ token, owner: "user", repo: "demo", base: "origin/main", head: "main" })
        );
        await assert.rejects(() =>
          compareRemoteCommits({ token, owner: "user/bad", repo: "demo", base: "abc1234", head: "def5678" })
        );
        assert.equal(fetchCalls, 0);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    test("toSafeGithubHtmlUrl acepta solo URLs https://github.com/ sin credenciales ni caracteres de control", () => {
      assert.equal(
        toSafeGithubHtmlUrl("https://github.com/owner/repo/commit/abcdef1"),
        "https://github.com/owner/repo/commit/abcdef1"
      );
      assert.equal(toSafeGithubHtmlUrl("http://github.com/owner/repo"), "");
      assert.equal(toSafeGithubHtmlUrl("https://evil.com/owner/repo"), "");
      assert.equal(toSafeGithubHtmlUrl("https://github.com.evil.com/owner/repo"), "");
      assert.equal(toSafeGithubHtmlUrl("https://user:pass@github.com/owner/repo"), "");
      assert.equal(toSafeGithubHtmlUrl("javascript:alert(1)"), "");
      assert.equal(toSafeGithubHtmlUrl("https://github.com/owner/repo\nX-Inject: 1"), "");
    });
  });

  describe("w8 — Asistente IA: Orden de Eventos saveApiKey y Cuotas Mistral", () => {
    test("saveApiKey limpia rateLimit/localUsage y actualiza clave ANTES de emitir studio-quota-updated", () => {
      const oldKey = ["gsk", "_", "OldGroqKey1234567890abcdefghij"].join("");
      const newKey = ["gsk", "_", "NewGroqKey9876543210zyxwvutsrq"].join("");
      saveApiKey("groq", oldKey);
      localStorage.setItem("ide.ai.rateLimit.groq", JSON.stringify({ limitRequests: 100, remainingRequests: 5 }));
      localStorage.setItem("ide.ai.localUsage.groq", JSON.stringify({ requests: 42, dayUtc: "2026-12-12" }));

      const observed = [];
      const origDispatch = window.dispatchEvent;
      window.dispatchEvent = (evt) => {
        observed.push({
          type: evt?.type,
          keyDuringEvent: getApiKey("groq"),
          rateLimitRaw: localStorage.getItem("ide.ai.rateLimit.groq"),
          localUsageRaw: localStorage.getItem("ide.ai.localUsage.groq")
        });
        return true;
      };

      try {
        saveApiKey("groq", newKey);
        assert.deepEqual(
          observed.map((o) => o.type),
          ["studio-quota-updated", "studio-credentials-updated"]
        );
        assert.equal(observed[0].keyDuringEvent, newKey);
        assert.equal(observed[0].rateLimitRaw, null);
        assert.equal(observed[0].localUsageRaw, null);

        observed.length = 0;
        localStorage.setItem("ide.ai.localUsage.groq", JSON.stringify({ requests: 7 }));
        clearApiKey("groq");
        assert.deepEqual(
          observed.map((o) => o.type),
          ["studio-quota-updated", "studio-credentials-updated"]
        );
        assert.equal(observed[0].keyDuringEvent, "");
        assert.equal(observed[0].localUsageRaw, null);
      } finally {
        window.dispatchEvent = origDispatch;
      }
    });

    test("recordProviderRateLimitFromResponse prioriza reset mensual de tokens Mistral cuando la cuota mensual se agota", () => {
      const fixedNow = Date.UTC(2026, 11, 12, 12, 0, 0);

      // Cuota mensual agotada (0) con ambas cabeceras reset-month y reset-minute presentes
      const exhaustedMonthlyRes = new Response("{}", {
        status: 429,
        headers: {
          "x-ratelimit-limit-tokens-minute": "500000",
          "x-ratelimit-remaining-tokens-minute": "450000",
          "x-ratelimit-reset-tokens-minute": "60",
          "x-ratelimit-limit-tokens-month": "1000000000",
          "x-ratelimit-remaining-tokens-month": "0",
          "x-ratelimit-reset-tokens-month": "86400"
        }
      });
      const recMonthly = recordProviderRateLimitFromResponse("mistral", exhaustedMonthlyRes, null, fixedNow);
      assert.equal(recMonthly.limitTokens, 1000000000);
      assert.equal(recMonthly.remainingTokens, 0);
      assert.equal(recMonthly.resetTokensAt, fixedNow + 86_400_000);

      // Cuando la cuota mensual NO está agotada y hay cuota por minuto, usa el reset por minuto
      const minuteRes = new Response("{}", {
        status: 200,
        headers: {
          "x-ratelimit-limit-tokens-minute": "500000",
          "x-ratelimit-remaining-tokens-minute": "300000",
          "x-ratelimit-reset-tokens-minute": "45",
          "x-ratelimit-limit-tokens-month": "1000000000",
          "x-ratelimit-remaining-tokens-month": "900000000",
          "x-ratelimit-reset-tokens-month": "86400"
        }
      });
      const recMinute = recordProviderRateLimitFromResponse("mistral", minuteRes, null, fixedNow);
      assert.equal(recMinute.limitTokens, 500000);
      assert.equal(recMinute.remainingTokens, 300000);
      assert.equal(recMinute.resetTokensAt, fixedNow + 45_000);
    });
  });

  describe("w9 — Higiene y Consolidaciones Intra-Dominio js/preview/", () => {
    test("helpers consolidados de historial en previewUtils mantienen paridad con wrappers de cRunner y sqlRunner", () => {
      assert.equal(buildProjectHistoryStorageKey("ide.test", "proj-1"), "ide.test.proj-1");
      assert.equal(buildProjectHistoryStorageKey("ide.test", "   "), "ide.test.default");
      assert.equal(getCStdinHistoryKey("p1"), "ide.preview.cStdinHistory.p1");
      assert.equal(getSqlHistoryKey("p1"), "ide.preview.sqlHistory.p1");

      // Deduplicación consecutiva, orden LIFO y tope maxItems/maxChars
      const key = buildProjectHistoryStorageKey("ide.test.hist", "p1");
      saveBoundedStorageHistoryEntry(key, "  primero  ", localStorage, 2, 20);
      saveBoundedStorageHistoryEntry(key, "primero", localStorage, 2, 20);
      saveBoundedStorageHistoryEntry(key, "segundo", localStorage, 2, 20);
      saveBoundedStorageHistoryEntry(key, "tercero", localStorage, 2, 20);
      saveBoundedStorageHistoryEntry(key, "x".repeat(25), localStorage, 2, 20);
      assert.deepEqual(loadBoundedStorageHistory(key, localStorage, 2, 20), ["tercero", "segundo"]);

      // Tolerancia a JSON corrupto y QuotaExceededError
      localStorage.setItem(key, "{corrupto");
      assert.deepEqual(loadBoundedStorageHistory(key, localStorage), []);
      const throwingStorage = {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        }
      };
      assert.deepEqual(saveBoundedStorageHistoryEntry(key, "ok", throwingStorage), ["ok"]);

      // Wrappers públicos de C y SQL
      assert.deepEqual(saveCStdinHistoryEntry("projC", "10 20", localStorage), ["10 20"]);
      assert.deepEqual(saveCStdinHistoryEntry("projC", "10 20", localStorage), ["10 20"]);
      assert.deepEqual(loadCStdinHistory("projC", localStorage), ["10 20"]);

      assert.deepEqual(saveSqlQueryHistoryEntry("projSql", "SELECT 1;", localStorage), ["SELECT 1;"]);
      assert.deepEqual(saveSqlQueryHistoryEntry("projSql", "SELECT 2;", localStorage), ["SELECT 2;", "SELECT 1;"]);
      assert.deepEqual(loadSqlQueryHistory("projSql", localStorage), ["SELECT 2;", "SELECT 1;"]);
    });

    test("OBJECT_LITERAL_BEFORE_PUNCT en jsTokenUtils consolida los 27 operadores usados por TS y bundler", () => {
      assert.equal(OBJECT_LITERAL_BEFORE_PUNCT instanceof Set, true);
      assert.equal(OBJECT_LITERAL_BEFORE_PUNCT.size, 27);
      for (const op of ["=", "??", "??=", "&&=", "||=", "...", "+=", "?", ":"]) {
        assert.equal(OBJECT_LITERAL_BEFORE_PUNCT.has(op), true, `Falta operador ${op} en OBJECT_LITERAL_BEFORE_PUNCT`);
      }

      const tsCode = "export const cfg: Record<string, boolean> = fallback ?? { enabled: true };";
      const transpiled = transpileTypeScriptAndJsx(tsCode, { jsx: false, fileName: "cfg.ts" });
      assert.equal(transpiled.code.includes("fallback ?? { enabled: true }"), true);
      const rewritten = rewriteEsModuleToRegistry(transpiled.code, "cfg.js", () => null);
      assert.doesNotThrow(() => {
        acorn.parse(rewritten.code, { ecmaVersion: "latest", sourceType: "script" });
      });
    });
  });

  describe("Fase 2 E2E Fixes — fallbackEditor (#36) y livePreviewModal (#37)", () => {
    function createTestFallbackEditor(onDocChange = () => {}) {
      const mountEl = document.createElement("div");
      document.body.appendChild(mountEl);
      const editor = createFallbackEditor({
        mountEl,
        initialWrap: true,
        initialFontSize: 14,
        prefKeys: { wrap: "test.wrap", fontSize: "test.font", hardwareKeyboard: "test.hw" },
        clampFontSize: (v) => v,
        applyFontSize: () => {},
        applyHardwareKeyboardAttributes: () => {},
        wrapTextWithDelimiters: (pair, text) => ({
          text: `${pair[0]}${text}${pair[1] || ""}`,
          selectFrom: 1,
          selectTo: 1 + text.length
        }),
        onDocChange,
        onSelectionChange: () => {},
        enableMinimap: false,
        enableGlobalRuler: false,
        enableAutocomplete: false
      });
      return { editor, mountEl };
    }

    test("fallbackEditor: replaceEntireDocument (formateo) y replaceSelection soportan triggerUndo y triggerRedo", () => {
      const changes = [];
      const { editor, mountEl } = createTestFallbackEditor((fileId, val) => changes.push({ fileId, val }));
      try {
        const rawCode = "function f(x){\nreturn x+1;\n}";
        const formattedCode = formatCode(rawCode, "js").formatted;
        assert.notEqual(formattedCode, rawCode);

        editor.openFile({ id: "app.js", path: "app.js", lang: "js", content: rawCode });
        editor.replaceEntireDocument(formattedCode);
        assert.equal(editor.getValue(), formattedCode);

        // Undo tras formatear debe restaurar exactamente rawCode y notificar onDocChange
        assert.equal(editor.triggerUndo(), true);
        assert.equal(editor.getValue(), rawCode);
        assert.deepEqual(changes[changes.length - 1], { fileId: "app.js", val: rawCode });

        // Redo debe volver a formattedCode
        assert.equal(editor.triggerRedo(), true);
        assert.equal(editor.getValue(), formattedCode);
        assert.deepEqual(changes[changes.length - 1], { fileId: "app.js", val: formattedCode });

        // replaceSelection + undo/redo
        const ta = mountEl.querySelector("textarea");
        assert.ok(ta);
        ta.selectionStart = 0;
        ta.selectionEnd = 8; // "function"
        editor.replaceSelection("export function");
        const afterSelectionReplace = editor.getValue();
        assert.equal(afterSelectionReplace.startsWith("export function"), true);

        assert.equal(editor.triggerUndo(), true);
        assert.equal(editor.getValue(), formattedCode);
        assert.equal(editor.triggerRedo(), true);
        assert.equal(editor.getValue(), afterSelectionReplace);
      } finally {
        editor.destroy();
        mountEl.remove?.();
      }
    });

    test("fallbackEditor: syncDoc no contamina la pila undo y dropFileState/destroy limpian el historial", () => {
      const { editor, mountEl } = createTestFallbackEditor();
      try {
        editor.openFile({ id: "sync.js", path: "sync.js", lang: "js", content: "const a = 1;" });
        // syncDoc desde Split View / sincronización externa NO debe empujar snapshot a undo
        editor.syncDoc("sync.js", "const a = 2;");
        assert.equal(editor.getValue(), "const a = 2;");
        assert.equal(editor.triggerUndo(), false, "syncDoc no debe crear una entrada en la pila undo");
        assert.equal(editor.getValue(), "const a = 2;");

        // Edición programática real sí se guarda en undo, luego dropFileState la limpia
        editor.replaceEntireDocument("const a = 3;");
        assert.equal(editor.getValue(), "const a = 3;");
        editor.dropFileState("sync.js", false);

        // Reabrir archivo tras dropFileState inicia con pila limpia
        editor.openFile({ id: "sync.js", path: "sync.js", lang: "js", content: "const a = 3;" });
        assert.equal(editor.triggerUndo(), false, "dropFileState debe purgar el historial previo del archivo");

        // destroy limpia el estado y no lanza al invocar triggerUndo/triggerRedo después
        editor.replaceEntireDocument("const a = 4;");
        editor.destroy();
        assert.equal(editor.triggerUndo(), false);
        assert.equal(editor.triggerRedo(), false);
      } finally {
        mountEl.remove?.();
      }
    });

    function createPreviewModalDom() {
      const prevBody = document.body.innerHTML;
      document.body.innerHTML = "";
      const mk = (tag, id, extra = {}) => {
        const el = document.createElement(tag);
        if (id) el.id = id;
        Object.assign(el, extra);
        document.body.appendChild(el);
        return el;
      };
      const openBtn = mk("button", "btn-live-preview");
      const dialog = mk("dialog", "preview-dialog");
      dialog.open = false;
      dialog.showModal = () => {
        dialog.open = true;
      };
      dialog.close = () => {
        dialog.open = false;
        dialog.dispatchEvent(new Event("close"));
      };
      const titleEl = mk("h2", "preview-dialog-title");
      const badgeEl = mk("span", "preview-file-badge");
      mk("button", "btn-preview-js-mode");
      const closeBtn = mk("button", "btn-close-preview");
      mk("button", "btn-preview-reload");
      mk("button", "btn-preview-console");
      mk("button", "btn-preview-clear-console");
      mk("div", "preview-unavailable-state", { hidden: true });
      mk("div", "preview-unavailable-title");
      mk("div", "preview-unavailable-desc");
      mk("div", "preview-console-panel");
      mk("div", "preview-console-title");
      mk("div", "preview-console-list");
      mk("form", "preview-repl-form");
      mk("input", "preview-repl-input");
      const iframeWrapper = mk("div", "preview-iframe-wrapper");
      const iframeEl = document.createElement("iframe");
      iframeEl.id = "preview-iframe";
      iframeWrapper.appendChild(iframeEl);
      mk("div", "preview-c-runner");
      mk("select", "preview-page-select");
      mk("button", "btn-preview-back");
      mk("button", "btn-preview-forward");

      return {
        openBtn,
        closeBtn,
        dialog,
        titleEl,
        badgeEl,
        iframeWrapper,
        iframeEl,
        restore: () => {
          document.body.innerHTML = prevBody;
        }
      };
    }

    test("livePreviewModal: abrir .sql tras .py actualiza título/badge antes de showModal() sin destello obsoleto", async () => {
      const dom = createPreviewModalDom();
      const snapshotState = {
        projectId: "proj-sql-py",
        activeFileId: "py/main.py",
        files: [
          { path: "py/main.py", shortName: "main.py", content: "print('hola')", contentLoaded: true },
          { path: "db/report.sql", shortName: "report.sql", content: "SELECT 1;", contentLoaded: true }
        ]
      };

      const headerAtShowModal = [];
      dom.dialog.showModal = () => {
        dom.dialog.open = true;
        headerAtShowModal.push({
          title: dom.titleEl.textContent,
          badge: dom.badgeEl.textContent
        });
      };

      const modal = initLivePreviewModal({
        getWorkspaceSnapshot: () => ({ ...snapshotState }),
        onBeforePreview: async () => {},
        onErrorMarker: () => {},
        onClearErrorMarkers: () => {},
        onGoToLine: () => {},
        ensureFilesLoaded: async () => {}
      });

      try {
        // 1. Abrir Python primero
        await modal.openPreview();
        assert.equal(headerAtShowModal[0].title, "Vista previa de Python");
        assert.equal(headerAtShowModal[0].badge, "py/main.py");
        dom.closeBtn.click();

        // 2. Cambiar a .sql y abrir: al momento de showModal() (previo a await loadSqlRunner) ya debe ser SQL
        snapshotState.activeFileId = "db/report.sql";
        await modal.openPreview();
        assert.equal(headerAtShowModal[1].title, "Vista previa de SQL (SQLite)");
        assert.equal(headerAtShowModal[1].badge, "db/report.sql");
      } finally {
        modal.destroy();
        dom.restore();
      }
    });

    test("livePreviewModal: transición C -> Markdown -> HTML preserva sandbox estricto sin allow-same-origin", async () => {
      const dom = createPreviewModalDom();
      const snapshotState = {
        projectId: "proj-c-md",
        activeFileId: "native/main.c",
        files: [
          { path: "native/main.c", shortName: "main.c", content: "#include <stdio.h>\nint main(){return 0;}", contentLoaded: true },
          { path: "docs/readme.md", shortName: "readme.md", content: "# Hola\n\nTexto seguro", contentLoaded: true },
          { path: "index.html", shortName: "index.html", content: "<h1>Web</h1>", contentLoaded: true }
        ]
      };

      const modal = initLivePreviewModal({
        getWorkspaceSnapshot: () => ({ ...snapshotState }),
        onBeforePreview: async () => {},
        onErrorMarker: () => {},
        onClearErrorMarkers: () => {},
        onGoToLine: () => {},
        ensureFilesLoaded: async () => {}
      });

      try {
        // 1. Abrir C (oculta iframe y muestra cRunnerContainer)
        await modal.openPreview();
        assert.equal(dom.iframeWrapper.hidden, true);
        assert.equal(dom.iframeEl.hidden, true);
        dom.closeBtn.click();

        // 2. Abrir Markdown tras C: iframe visible con sandbox="" (sin allow-same-origin ni allow-scripts)
        snapshotState.activeFileId = "docs/readme.md";
        await modal.openPreview();
        const mdIframe = document.getElementById("preview-iframe");
        assert.ok(mdIframe);
        assert.equal(dom.iframeWrapper.hidden, false);
        assert.equal(mdIframe.hidden, false);
        assert.equal(mdIframe.getAttribute("sandbox"), "");
        assert.equal((mdIframe.getAttribute("sandbox") || "").includes("allow-same-origin"), false);
        assert.equal(mdIframe.srcdoc.includes("Hola"), true);
        dom.closeBtn.click();

        // 3. Abrir HTML tras Markdown: sandbox web con allow-scripts pero NUNCA allow-same-origin
        snapshotState.activeFileId = "index.html";
        await modal.openPreview();
        const webIframe = document.getElementById("preview-iframe");
        const webSandbox = webIframe.getAttribute("sandbox") || "";
        assert.equal(webSandbox.includes("allow-scripts"), true);
        assert.equal(webSandbox.includes("allow-same-origin"), false);
      } finally {
        modal.destroy();
        dom.restore();
      }
    });
  });
});
