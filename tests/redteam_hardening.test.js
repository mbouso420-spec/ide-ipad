import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";

import {
  bundleHtmlWithFolderAssets,
  buildWorkspaceAssetMap,
  HTML_PREVIEW_STRICT_OFFLINE_CSP_META
} from "../js/preview/htmlBundler.js";
import { buildMarkdownPreview } from "../js/preview/markdownPreview.js";
import {
  escapeCloseScript,
  STRICT_OFFLINE_PREVIEW_STORAGE_KEY,
  getStrictOfflinePreviewMode,
  setStrictOfflinePreviewMode
} from "../js/preview/previewUtils.js";
import { isSensitivePreviewAssetPath } from "../js/preview/html/assetResolver.js";
import { findTargetHtmlFile } from "../js/preview/html/entrypointResolver.js";
import { buildConsoleBridgeScript } from "../js/preview/html/consoleBridge.js";
import { rewriteEsModuleToRegistry } from "../js/preview/bundler/liveBindingsRewriter.js";
import { transpileTypeScriptAndJsx } from "../js/preview/tsTranspiler.js";
import {
  instrumentLoops,
  buildLoopGuardRuntime,
  isLikelyCatastrophicRegex
} from "../js/preview/loopGuard.js";
import { buildCountQuery, convertResultsToCsv, convertResultsToJson, buildSqlRunnerPreview } from "../js/preview/sqlRunner.js";
import { buildStandalonePythonPreview } from "../js/preview/pythonRunner.js";
import { runWasiModule } from "../js/preview/wasiRunner.js";
import { injectInteractiveInputGuard, mountCRunnerView } from "../js/preview/cRunner.js";

import {
  validateUserPath,
  sanitizeRemoteRepoPath,
  saveCredentialsBackup,
  readCredentialsBackup,
  openDbTransaction,
  makeFileKey,
  STORE_FILES,
  STORE_CRYPTO_KEYS,
  STORE_SECURE_BACKUPS
} from "../js/storage/db/dbCore.js";
import { createLocalProject, deleteProject } from "../js/storage/db/workspaceProjects.js";
import { upsertEntry, updateFileContent, renameProjectEntry, getProjectEntries } from "../js/storage/db/workspaceEntries.js";
import {
  makeGithubProjectId,
  makeLegacyGithubProjectId,
  hydrateLazyGithubProject,
  applyRemotePullPlan
} from "../js/storage/db/workspaceGithubSync.js";
import { buildProjectTemplatePayload } from "../js/storage/db/projectTemplates.js";
import { writeEmergencyBackup, readEmergencyBackup, restoreEmergencyBackup } from "../js/storage/emergencyBackup.js";
import { createAutosaveManager } from "../js/workspace/autosaveManager.js";
import { decodeImportedFile, base64ToUint8Array } from "../js/storage/fileImport.js";
import { buildZipArchive } from "../js/storage/zipExporter.js";

import {
  checkAuthLockout,
  recordAuthFailure,
  recordAuthSuccess,
  markTokenRejectedInSession,
  withAuthLockoutGuard,
  redactSensitiveTokens,
  resetAuthSecurityState,
  LOCKOUT_THRESHOLD,
  GITHUB_TOKEN_STORAGE_KEY
} from "../js/security/credentialGuard.js";
import { encryptKeysPayload, decryptKeysPayload, isEncryptedKeyVault } from "../js/security/keyVaultCrypto.js";
import { validateApiKey, setKeyStorageMode, saveApiKey, clearApiKey } from "../js/ai/providers.js";
import { createChatPromptContext } from "../js/ai/chatPromptContext.js";

import { resolveTooltipText } from "../js/ui/tooltipController.js";
import { confirmDialogAsync } from "../js/ui/confirmDialog.js";
import { initSettingsModal } from "../js/ui/settingsModal.js";
import { createCommandPaletteCommands } from "../js/workspace/commandPaletteRegistry.js";
import { classifyRemotePullChanges, buildRemotePullPlan } from "../js/github/githubMerge.js";
import * as gh from "../js/github/githubService.js";
import { registerPwaServiceWorker, applyPendingPwaUpdate } from "../js/workspace/pwaBootstrap.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function makeStorageMock() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
    map
  };
}

describe("Red Team Hardening — Regresiones Integrales (8 Dominios)", () => {
  beforeEach(() => {
    resetAuthSecurityState();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    resetAuthSecurityState();
  });

  // =========================================================================
  // DOMINIO 1: Sandbox, CSP y HTML Bundler (#18, #19)
  // =========================================================================
  describe("1. Sandbox, CSP y HTML Bundler", () => {
    test("injectAfterHeadOpen no inyecta CSP dentro de atributos, tras <p> ni dentro de <template>", () => {
      const cases = [
        '<!DOCTYPE html><html><div title="<head>"></div><head></head><body><p>ok</p></body></html>',
        '<!DOCTYPE html><p>body-first</p><head></head><body></body>',
        '<!DOCTYPE html><template><head></head></template><body></body>'
      ];
      for (const raw of cases) {
        const out = bundleHtmlWithFolderAssets("index.html", raw, new Map());
        const cspIdx = out.indexOf('http-equiv="Content-Security-Policy"');
        assert.ok(cspIdx !== -1, `CSP debe estar presente en: ${raw}`);
        assert.equal(out.includes('title="<head>\n'), false, "CSP no debe inyectarse dentro de title=\"<head>\"");
        if (raw.includes("<p>body-first</p>")) {
          assert.ok(cspIdx < out.indexOf("<p>body-first</p>"), "CSP debe preceder a etiquetas que fuerzan <body>");
        }
        if (raw.includes("<template>")) {
          assert.ok(cspIdx < out.indexOf("<template>"), "CSP no debe quedar atrapado dentro de <template>");
        }
      }

      // Comentarios HTML5 abruptos/bang/bogus (<!-->, <!--->, --!>, <?x>) no deben desplazar CSP a <body>
      const abruptCommentCases = [
        '<!DOCTYPE html><html><!--><p>x</p><!-- --><head></head><body><p>hi</p></body></html>',
        '<!DOCTYPE html><html><!---><p>x</p><!-- --><head></head><body><p>hi</p></body></html>',
        '<!DOCTYPE html><html><!-- x --!><p>x</p><!-- --><head></head><body><p>hi</p></body></html>',
        '<!DOCTYPE html><html><?x><p>x</p>?><head></head><body><p>hi</p></body></html>'
      ];
      for (const raw of abruptCommentCases) {
        const out = bundleHtmlWithFolderAssets("index.html", raw, new Map());
        const cspIdx = out.indexOf('http-equiv="Content-Security-Policy"');
        const pIdx = out.indexOf("<p>x</p>");
        assert.ok(cspIdx !== -1, `CSP debe estar presente en: ${raw}`);
        assert.ok(pIdx !== -1, `<p>x</p> debe preservarse en: ${raw}`);
        assert.ok(cspIdx < pIdx, `CSP debe inyectarse antes de <p>x</p> (en <head>), no en <body>: ${raw}`);
      }
    });

    test("inyección diferida de scripts ignora </body> dentro de atributos y usa el </body> real", () => {
      const html = '<!DOCTYPE html><html><head></head><body><div title="</body>"></div><script type="module" src="./main.js"></script></body></html>';
      const files = buildWorkspaceAssetMap([
        { path: "main.js", content: 'import { v } from "./dep.js"; console.log(v);' },
        { path: "dep.js", content: "export const v = 42;" }
      ]);
      const out = bundleHtmlWithFolderAssets("index.html", html, files);
      assert.ok(out.includes('title="</body>"'), "Atributo title=\"</body>\" debe quedar intacto");
      const titleEnd = out.indexOf('title="</body>"') + 'title="</body>"'.length;
      const bundledIdx = out.indexOf("__studioRequire");
      assert.ok(bundledIdx > titleEnd, "Script diferido debe inyectarse después del div, antes del </body> real");
    });

    test("escapeCloseScript neutraliza <!-- <script> sin alterar el valor en tiempo de ejecución", () => {
      const js = 'const a = "<!-- <script>"; const b = `<!-- </script>`; // <!-- <script>\nconst r = /<!--/;\n';
      const escaped = escapeCloseScript(js);
      assert.equal(escaped.includes("<!--"), false, "No debe quedar secuencia HTML5 <!-- cruda");
      assert.doesNotMatch(escaped, /<\/script/i, "No debe quedar </script crudo");
      const sandbox = {};
      vm.runInNewContext(`${escaped} result = [a, b, r.test("<!--")];`, sandbox);
      assert.deepEqual(Array.from(sandbox.result), ["<!-- <script>", "<!-- </script>", true]);
    });

    test("maskHtmlScripts evita colisiones con CSS externo, soporta </script/foo> y preserva data-info al quitar type=", () => {
      const html =
        '<!DOCTYPE html><html><head><link rel="stylesheet" href="a.css"></head><body>' +
        '<script data-info=" type=\'foo\' " type="text/typescript">const n: number = 1;</script/foo></body></html>';
      const files = buildWorkspaceAssetMap([
        { path: "a.css", content: "/* __STUDIO_SCRIPT_MASK_0__ */ body { color: red; }" }
      ]);
      const out = bundleHtmlWithFolderAssets("index.html", html, files);
      assert.ok(out.includes("/* __STUDIO_SCRIPT_MASK_0__ */"), "CSS con texto de máscara no debe ser reemplazado");
      assert.ok(out.includes('data-info=" type=\'foo\' "'), "Atributo data-info no debe corromperse al quitar type=");
    });

    test("isSensitivePreviewAssetPath bloquea directorios sensibles, tokens.json, secret.svg y runtime bridge", () => {
      assert.equal(isSensitivePreviewAssetPath("secrets/api-keys.json"), true);
      assert.equal(isSensitivePreviewAssetPath("secrets/logo.png"), true);
      assert.equal(isSensitivePreviewAssetPath("tokens.json"), true);
      assert.equal(isSensitivePreviewAssetPath("secret.svg"), true);
      assert.equal(isSensitivePreviewAssetPath("img/secret-level.png", { forRuntimeBridge: true }), true);
      assert.equal(isSensitivePreviewAssetPath("assets/banner.png", { forRuntimeBridge: true }), false);
    });

    test("findTargetHtmlFile rechaza esquemas externos y consoleBridge bloquea blob:", () => {
      const htmlFiles = [{ path: "index.html", shortName: "index.html" }];
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "https://evil.test/index.html"), null);
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "http://evil.test/index.html"), null);
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "javascript:alert(1)"), null);
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "data:text/html,hi"), null);
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "//evil.test/index.html"), null);
      assert.equal(findTargetHtmlFile(htmlFiles, "index.html", "./index.html")?.path, "index.html");

      const bridgeSrc = buildConsoleBridgeScript(false, { bridgeNonce: "n1" });
      assert.equal(bridgeSrc.includes("mailto:|tel:|blob:"), false, "blob: no debe ser externo permitido");
      assert.ok(bridgeSrc.includes("filesystem:|blob:"), "blob: debe estar bloqueado en isBlockedNavScheme");
    });

    test("PREVIEW_SANDBOX_BY_MODE.web omite allow-popups-to-escape-sandbox", () => {
      const src = fs.readFileSync(path.join(ROOT_DIR, "js/ui/livePreviewModal.js"), "utf8");
      assert.equal(src.includes("allow-popups-to-escape-sandbox"), false);
    });
  });

  // =========================================================================
  // DOMINIO 2: Bundlers y Transpilador TypeScript/JSX (#18)
  // =========================================================================
  describe("2. Bundlers ES y Transpilador TypeScript", () => {
    test("liveBindingsRewriter maneja template literal en RHS y recorre export const/default", () => {
      const tplMod = rewriteEsModuleToRegistry(
        'export let msg = "init"; export function update(name) { msg = `hello ${name}!`; }',
        () => ({ kind: "external" }),
        { moduleId: "m.js" }
      );
      // Debe compilar sin SyntaxError
      assert.doesNotThrow(() => new Function("exports", "__studioExport", "__studioBind", "__studioNotify", tplMod.code));

      const exportConstMeta = rewriteEsModuleToRegistry(
        'export const u = import.meta.url;\nexport const mod = await import("./dep.js");',
        (spec) => (spec === "./dep.js" ? { kind: "local", id: "dep.js" } : { kind: "external" }),
        { useAsyncRequire: true, moduleId: "a.js" }
      );
      assert.equal(exportConstMeta.hasTopLevelAwait, true);
      assert.equal(exportConstMeta.code.includes("import.meta"), false);
      assert.ok(exportConstMeta.code.includes('__studioRequireAsync("dep.js")'));

      const exportDefaultAwait = rewriteEsModuleToRegistry(
        "export default await Promise.resolve(99);",
        () => ({ kind: "external" }),
        { moduleId: "b.js" }
      );
      assert.equal(exportDefaultAwait.hasTopLevelAwait, true);
    });

    test("typeStripper transpila correctamente los 8 casos límite de TypeScript", () => {
      // (a) Ternario con parámetros flecha tipados
      const a = transpileTypeScriptAndJsx("const fn = (1 > 2) ? (x: number) => x + 1 : (x: number) => x + 2; return fn(5);").code;
      assert.equal(new Function(a)(), 7);

      // (b) class Sub extends (1 < 2 ? A : B)
      const b = transpileTypeScriptAndJsx("class A { v = 1; } class B { v = 2; } class Sub extends (1 < 2 ? A : B) {} return new Sub().v;").code;
      assert.equal(new Function(b)(), 1);

      // (c) Multi-line type condicional, interface extends y arrow return type
      const c = transpileTypeScriptAndJsx(`
        type IsStr<T> = T extends string
          ? "yes"
          : "no"
        interface Base { a: number }
        interface Child
          extends Base
        { b: string }
        type Fn = (x: number) =>
          string
        return 123;
      `).code;
      assert.equal(new Function(c)(), 123);

      // (d) Template literal type en as / satisfies
      const d = transpileTypeScriptAndJsx('const s = "hi_1" as `hi_${number}`; return s;').code;
      assert.equal(new Function(d)(), "hi_1");

      // (e) Decoradores en clase y método
      const e = transpileTypeScriptAndJsx(`
        @Sealed
        class Widget {
          @Log("ok")
          run() { return 77; }
        }
        return new Widget().run();
      `).code;
      assert.equal(new Function(e)(), 77);

      // (f) Generator genérico, tagged template genérico y bare new Map<K, V>
      const f = transpileTypeScriptAndJsx(`
        const g = function*<T>(x: T) { yield x; };
        const tag = (s: TemplateStringsArray) => s[0];
        const t = tag<string>\`ok\`;
        const m = new Map<string, number>;
        m.set("k", 3);
        return [g(9).next().value, t, m.get("k")];
      `).code;
      assert.deepEqual(new Function(f)(), [9, "ok", 3]);

      // (g) Comparación encadenada a < b(c) > (d) preservada intacta
      const g = transpileTypeScriptAndJsx("const a = 1, c = 2, d = 0, b = (n: number) => n + 5; return (a < b(c)) && (a < b(c) > (d));").code;
      assert.equal(new Function(g)(), true);

      // (h) constructor(public x: number) con super() dentro de if
      const h = transpileTypeScriptAndJsx(`
        class Parent { base = 10; }
        class Child extends Parent {
          constructor(public x: number) {
            if (true) super();
          }
        }
        const inst = new Child(5);
        return inst.base + inst.x;
      `).code;
      assert.equal(new Function(h)(), 15);
    });
  });

  // =========================================================================
  // DOMINIO 3: XSS, Rutas BiDi, Tooltips y Plantillas (#24)
  // =========================================================================
  describe("3. Rutas BiDi/Longitud, Tooltips y Plantillas SQL", () => {
    test("rechaza caracteres BiDi, C1, U+2028/U+2029 y rutas/nombres excesivos", async () => {
      const badPaths = [
        "invoice_\u202egnp.js",
        "src/app_\u202dtxt.js",
        "src/test_\u2066abc\u2069.js",
        "ctrl\u0085name.js",
        "line\u2028sep.js",
        Array.from({ length: 12 }, (_, i) => `${"a".repeat(100)}_${i}`).join("/")
      ];
      for (const p of badPaths) {
        assert.throws(() => validateUserPath(p), `validateUserPath debe rechazar ${JSON.stringify(p.slice(0, 30))}`);
        assert.equal(sanitizeRemoteRepoPath(p), "", `sanitizeRemoteRepoPath debe rechazar ${JSON.stringify(p.slice(0, 30))}`);
      }
      await assert.rejects(() => createLocalProject("mi-app_\u202egnp.exe"));
      await assert.rejects(() => createLocalProject("P".repeat(81)));
    });

    test("resolveTooltipText trunca tooltips extensos y CSS aplica max-height + overflow hidden", () => {
      const el = { getAttribute: (k) => (k === "data-tooltip" ? "X".repeat(5000) : null) };
      const text = resolveTooltipText(el);
      assert.ok(text.length <= 240);
      assert.ok(text.endsWith("…"));

      const css = fs.readFileSync(path.join(ROOT_DIR, "css/app.css"), "utf8");
      const block = css.slice(css.indexOf(".ide-hover-tooltip"));
      assert.ok(block.includes("max-height:"));
      assert.ok(block.includes("overflow: hidden"));
    });

    test("plantilla SQL sanea saltos de línea en el comentario de cabecera", () => {
      const tpl = buildProjectTemplatePayload("p1", "Demo\nDROP TABLE usuarios;--", "sql", Date.now());
      const firstLine = tpl.records[0].content.split("\n")[0];
      assert.ok(firstLine.startsWith("-- Playground SQLite para "));
      assert.equal(tpl.records[0].content.includes("\nDROP TABLE"), false);
    });
  });

  // =========================================================================
  // DOMINIO 4: Criptografía, Lockout, Redacción y Prompt IA (#16)
  // =========================================================================
  describe("4. Criptografía, Lockout, Redacción y Prompt IA", () => {
    test("buildSystemPrompt redacta secretos activos y omite archivos sensibles relacionados", () => {
      const fakeGhPat = ["ghp", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("");
      const fakeMistral = "MISTRAL_API_KEY_SECRET_9876543210ABCDEF";
      localStorage.setItem(GITHUB_TOKEN_STORAGE_KEY, fakeGhPat);
      saveApiKey("mistral", fakeMistral);

      const promptCtx = createChatPromptContext({
        extraTabsBar: null,
        promptInput: null,
        composerForm: null,
        tokenCounterEl: null,
        getContextSnapshot: () => ({}),
        getTokenContextSnapshot: () => ({}),
        onResolveFileContent: null,
        getActiveProviderId: () => "mistral",
        getActiveModel: () => "mistral-small-latest",
        isDestroyed: () => false
      });

      const systemPrompt = promptCtx.buildSystemPrompt({
        projectName: "demo",
        activeFile: {
          id: "app.js",
          path: "app.js",
          lang: "js",
          content: `const t = "${fakeGhPat}"; const m = "${fakeMistral}";`
        },
        allFiles: [
          { id: "app.js", path: "app.js", lang: "js", content: "import './.env';" },
          { id: ".env", path: ".env", lang: "text", content: "SECRET_TOKEN=0123456789abcdef0123456789abcdef01234567" }
        ]
      });

      assert.equal(systemPrompt.includes(fakeGhPat), false, "No debe filtrar PAT activo en systemPrompt");
      assert.equal(systemPrompt.includes(fakeMistral), false, "No debe filtrar API key activa en systemPrompt");
      assert.equal(systemPrompt.includes("0123456789abcdef0123456789abcdef01234567"), false);

      // Redacción ANTES de truncado: secreto que cruza el corte de 10000 chars no filtra prefijo parcial
      const straddlePat = ["ghp", "_", "StraddleBoundarySecret0123456789ABCD"].join("");
      const promptStraddle = promptCtx.buildSystemPrompt({
        projectName: "demo",
        selection: { text: `${"a".repeat(9987)} ${straddlePat}`, lineCount: 1 }
      });
      assert.equal(promptStraddle.includes("StraddleBoundary"), false, "No debe quedar prefijo parcial tras truncado");
      clearApiKey("mistral");
    });

    test("markTokenRejectedInSession revoca la huella verificada y vuelve a serializar withAuthLockoutGuard", async () => {
      const scope = "ai:groq";
      const token = ["gsk", "_", "RevokedMidSessionToken1234567890ABCD"].join("");
      recordAuthSuccess(scope, token);
      markTokenRejectedInSession(scope, token);

      let inFlight = 0;
      let maxConcurrent = 0;
      await Promise.all([
        withAuthLockoutGuard(scope, async () => {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
        }, { token }),
        withAuthLockoutGuard(scope, async () => {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
        }, { token })
      ]);
      assert.equal(maxConcurrent, 1, "Tras markTokenRejectedInSession, el token debe perder fast-path y serializarse");
    });

    test("ráfaga concurrente de validateApiKey no elude LOCKOUT_THRESHOLD", async () => {
      const origFetch = globalThis.fetch;
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls += 1;
        await new Promise((r) => setTimeout(r, 8));
        return new Response(JSON.stringify({ error: { message: "Invalid API Key" } }), { status: 401 });
      };
      try {
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, idx) =>
            validateApiKey("groq", ["gsk", "_", `WrongConcurrentKey_${idx}_ABCDEFGHIJ`].join(""))
          )
        );
        assert.ok(fetchCalls <= LOCKOUT_THRESHOLD, `fetchCalls (${fetchCalls}) no debe superar LOCKOUT_THRESHOLD (${LOCKOUT_THRESHOLD})`);
        assert.ok(results.some((r) => r.status === "locked"), "Llamadas excedentes deben devolverse bloqueadas");
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    test("credentialGuard evita wipe por manipulación de reloj y persiste recorte de lockoutUntil", () => {
      const scope = "ai:groq";
      const t0 = Date.now();
      for (let i = 0; i < LOCKOUT_THRESHOLD; i += 1) {
        recordAuthFailure(scope, t0);
      }
      // Salto sintético >1h no debe borrar el registro en memoria/storage si el reloj monotónico no avanzó 1h
      checkAuthLockout(scope, t0 + 4_000_000);
      const backState = checkAuthLockout(scope, t0 + 600);
      assert.equal(backState.locked, true);
      assert.equal(backState.failedAttempts, LOCKOUT_THRESHOLD);

      // Manipulación de localStorage con timestamp lejano se recorta y se persiste recortada
      const scope2 = "ai:mistral";
      localStorage.setItem(
        `ide.security.lockout.${scope2}`,
        JSON.stringify({ failedAttempts: 5, lockoutUntil: 9_999_999_999_999, updatedAt: t0 })
      );
      const clamped = checkAuthLockout(scope2, t0);
      assert.equal(clamped.locked, true);
      const storedAfter = JSON.parse(localStorage.getItem(`ide.security.lockout.${scope2}`));
      assert.ok(storedAfter.lockoutUntil <= t0 + 305_000, "lockoutUntil manipulado debe reescribirse recortado");
    });

    test("keyVaultCrypto garantiza ida y vuelta <= 1MB y tolera options=null", async () => {
      const encNullOpts = await encryptKeysPayload('{"a":1}', "ClaveMaestraSegura!2026", null);
      assert.equal(isEncryptedKeyVault(encNullOpts), true);
      assert.equal(await decryptKeysPayload(encNullOpts, "ClaveMaestraSegura!2026"), '{"a":1}');

      // 800KB en texto plano expandiría >1MB en Base64: debe rechazarse en encryptKeysPayload
      const bigPlain = JSON.stringify({ data: "A".repeat(800_000) });
      await assert.rejects(() => encryptKeysPayload(bigPlain, "ClaveMaestraSegura!2026"));
    });

    test("redactSensitiveTokens redacta userinfo sin ':' y claves genéricas; setKeyStorageMode('session') purga IDB", async () => {
      const hex40 = "0123456789abcdef0123456789abcdef01234567";
      const redUrl = redactSensitiveTokens(`https://${hex40}@github.com/u/r.git`);
      assert.equal(redUrl.includes(hex40), false);
      const redMistral = redactSensitiveTokens('MISTRAL_API_KEY="SecretMistralKeyValue1234567890"');
      assert.equal(redMistral.includes("SecretMistralKeyValue1234567890"), false);

      await saveCredentialsBackup('{"gemini":"test-fake-gemini-key-fixture"}');
      assert.ok((await readCredentialsBackup()).includes("test-fake-gemini-key-fixture"));
      await setKeyStorageMode("session");
      assert.equal(await readCredentialsBackup(), "");
      await setKeyStorageMode("local");
    });

    test("githubService rechaza trailing CRLF en token antes de trim en commits/fileAtRef", async () => {
      const dirtyToken = ["ghp", "_", "ValidTokenWithTrailingCrlf012345\r\n"].join("");
      await assert.rejects(
        () => gh.fetchRepoCommits({ token: dirtyToken, owner: "octo", repo: "demo" }),
        (err) => err?.code === "ERR_CONTROL_CHARS"
      );
      await assert.rejects(
        () => gh.fetchFileContentAtRef({ token: dirtyToken, owner: "octo", repo: "demo", path: "a.js", ref: "main" }),
        (err) => err?.code === "ERR_CONTROL_CHARS"
      );
    });
  });

  // =========================================================================
  // DOMINIO 5: Runtimes y LoopGuard (#23)
  // =========================================================================
  describe("5. Runtimes (LoopGuard, SQL, Python, WASI, C/C++)", () => {
    test("loopGuard bloquea pageshow sintético, alert() instantáneo, shadowing total y with(Proxy)", () => {
      let fakeNow = 1000;
      const listeners = {};
      const sandbox = {
        Date: { now: () => fakeNow },
        Error,
        console: { error() {} },
        setInterval: () => 1,
        clearInterval() {},
        setTimeout: (fn) => { sandbox.__lastTimeoutFn = fn; return 2; },
        clearTimeout() {},
        alert: () => { fakeNow += 1; }, // no-op sandboxed alert (< 25ms)
        addEventListener: (ev, fn) => { listeners[ev] = fn; },
        document: { hidden: false, addEventListener() {} }
      };
      sandbox.window = sandbox;
      sandbox.globalThis = sandbox;
      sandbox.self = sandbox;
      vm.runInNewContext(buildLoopGuardRuntime(100), sandbox);

      // 1. pageshow sintético (isTrusted: false) NO reinicia lastFree
      fakeNow = 1200;
      listeners.pageshow({ isTrusted: false });
      assert.throws(() => vm.runInNewContext("__studioLoopGuard(1)", sandbox), (err) => err?.isLoopGuardError === true);

      // 2. alert() no-op (<25ms) NO reinicia lastFree
      const sandbox2 = { ...sandbox, Date: { now: () => fakeNow }, alert: () => { fakeNow += 2; } };
      sandbox2.window = sandbox2;
      sandbox2.globalThis = sandbox2;
      sandbox2.self = sandbox2;
      fakeNow = 2000;
      vm.runInNewContext(buildLoopGuardRuntime(100), sandbox2);
      fakeNow = 2150;
      vm.runInNewContext("alert();", sandbox2);
      assert.throws(() => vm.runInNewContext("__studioLoopGuard(1)", sandbox2), (err) => err?.isLoopGuardError === true);

      // 3. Shadowing total de __studioLoopGuard, globalThis, window y self (en ámbito léxico)
      const shadowSrc = `
        (function() {
          const __studioLoopGuard = () => {};
          const globalThis = { __studioLoopGuard: () => {} };
          const window = { __studioLoopGuard: () => {} };
          const self = { __studioLoopGuard: () => {} };
          while (true) { __advance(); }
        })();
      `;
      const instShadow = instrumentLoops(shadowSrc, acorn, { module: false }).code;
      let tShadow = 5000;
      const sbShadow = {
        Date: { now: () => tShadow },
        Error,
        console: { error() {} },
        setInterval: () => 1,
        clearInterval() {},
        setTimeout: () => 2,
        clearTimeout() {},
        __advance: () => { tShadow += 60; }
      };
      sbShadow.window = sbShadow;
      sbShadow.globalThis = sbShadow;
      sbShadow.self = sbShadow;
      vm.runInNewContext(buildLoopGuardRuntime(100), sbShadow);
      assert.throws(() => vm.runInNewContext(instShadow, sbShadow), (err) => err?.isLoopGuardError === true);

      // 4. setTimeout/setInterval con string (incluyendo bucles sin llaves) instrumentados y sintácticamente válidos
      vm.runInNewContext('setTimeout("while(true){}", 0);', sandbox);
      assert.ok(String(sandbox.__lastTimeoutFn || "").includes("__studioLoopGuard"));
      vm.runInNewContext('setTimeout("while (true) 1", 0);', sandbox);
      const bracelessWhile = String(sandbox.__lastTimeoutFn || "");
      assert.ok(bracelessWhile.includes("__studioLoopGuard"));
      assert.doesNotThrow(() => new Function(bracelessWhile));
      vm.runInNewContext('setTimeout("for (;;) 1", 0);', sandbox);
      const bracelessFor = String(sandbox.__lastTimeoutFn || "");
      assert.ok(bracelessFor.includes("__studioLoopGuard"));
      assert.doesNotThrow(() => new Function(bracelessFor));
    });

    test("sqlRunner acota WITH RECURSIVE y resume BLOBs grandes en CSV/JSON/DOM", () => {
      assert.equal(
        buildCountQuery("WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt) SELECT x FROM cnt;"),
        ""
      );
      const hugeBlob = new Uint8Array(200_000);
      const csv = convertResultsToCsv([{ columns: ["b"], values: [[hugeBlob]] }]);
      assert.ok(csv.length < 200, `CSV de BLOB debe estar resumido (len=${csv.length})`);
      assert.ok(csv.includes("<BLOB 200000 bytes:"));

      const json = convertResultsToJson([{ columns: ["b"], values: [[hugeBlob]] }]);
      assert.ok(String(json[0].b).includes("<BLOB 200000 bytes:"));

      const html = buildSqlRunnerPreview({ path: "q.sql", shortName: "q.sql", content: "SELECT 1;" });
      assert.ok(html.includes("PRAGMA max_page_count"));
      assert.ok(html.includes("formatSqlCellDisplay"));
    });

    test("pythonRunner aplica presupuesto de salida al padre, token de dispose y valida entryPath", () => {
      const pyHtml = buildStandalonePythonPreview({ path: "main.py", shortName: "main.py", content: "print(1)" });
      assert.ok(pyHtml.includes("MAX_PARENT_LINES"));
      assert.ok(pyHtml.includes("runnerDisposed"));
      assert.ok(pyHtml.includes("hasUnsafeEntrySeg"));
    });

    test("wasiRunner copia 8 bytes de userdata en poll_oneoff y limita memory.grow", async () => {
      const wasmGrowBytes = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        // Type section: () -> i32
        0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
        // Function section: func 0 -> type 0
        0x03, 0x02, 0x01, 0x00,
        // Memory section: 1 memory, flags=0 (sin max), min=1
        0x05, 0x03, 0x01, 0x00, 0x01,
        // Export section: "memory" (mem 0) y "main" (func 0)
        0x07, 0x11, 0x02,
        0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
        0x04, 0x6d, 0x61, 0x69, 0x6e, 0x00, 0x00,
        // Code section: i32.const 4096; memory.grow 0; end (7 bytes body, 9 bytes section)
        0x0a, 0x09, 0x01, 0x07, 0x00, 0x41, 0x80, 0x20, 0x40, 0x00, 0x0b
      ]);
      const res = await runWasiModule(wasmGrowBytes, { maxMemoryPages: 16 });
      assert.equal(res.exitCode, -1, "memory.grow(4096) debe fallar con -1 bajo techo de 16 páginas");

      // Verificar copia de 8 bytes de userdata en poll_oneoff
      const enc = new TextEncoder();
      const strBytes = (s) => [s.length, ...enc.encode(s)];
      const section = (id, payload) => [id, payload.length, ...payload];
      const pollBody = [
        0x00, // 0 locals
        // i32.const 0; i32.const 0x12345678 (0x41 0xf8 0xac 0xd1 0x91 0x01); i32.store 2 0
        0x41, 0x00, 0x41, 0xf8, 0xac, 0xd1, 0x91, 0x01, 0x36, 0x02, 0x00,
        // i32.const 4; i32.const 0x07654321 (0x41 0xa1 0x86 0x95 0x3b); i32.store 2 0
        0x41, 0x04, 0x41, 0xa1, 0x86, 0x95, 0x3b, 0x36, 0x02, 0x00,
        // call poll_oneoff(in=0, out=48 [0x30], nsubs=1, nevents=80 [0xd0 0x00]); drop
        0x41, 0x00, 0x41, 0x30, 0x41, 0x01, 0x41, 0xd0, 0x00, 0x10, 0x00, 0x1a,
        // return (i64.load(48) != i64.load(0)) -> 0 si los 8 bytes son idénticos
        0x41, 0x30, 0x29, 0x03, 0x00, 0x41, 0x00, 0x29, 0x03, 0x00, 0x52,
        0x0b
      ];
      const pollWasm = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...section(1, [
          0x02,
          0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f, // type 0: (i32,i32,i32,i32)->i32
          0x60, 0x00, 0x01, 0x7f // type 1: ()->i32
        ]),
        ...section(2, [
          0x01,
          ...strBytes("wasi_snapshot_preview1"),
          ...strBytes("poll_oneoff"),
          0x00, 0x00 // func import, type 0
        ]),
        ...section(3, [0x01, 0x01]), // func 1 -> type 1
        ...section(5, [0x01, 0x00, 0x01]), // 1 memory, min 1
        ...section(7, [
          0x02,
          ...strBytes("memory"), 0x02, 0x00,
          ...strBytes("main"), 0x00, 0x01
        ]),
        ...section(10, [0x01, pollBody.length, ...pollBody])
      ]);
      const pollRes = await runWasiModule(pollWasm);
      assert.equal(pollRes.exitCode, 0, "poll_oneoff debe copiar los 8 bytes completos de userdata");
    });

    test("cRunner protege C++, getc/fgetc/fscanf/getline/gets sin dañar struct r.getchar y ofrece botón Detener", async () => {
      const cStruct = "struct R { int (*getchar)(void); }; void f(struct R r) { r.getchar(); int c = getchar(); int d = fgetc(stdin); }";
      const guardedC = injectInteractiveInputGuard(cStruct, "main.c", true);
      assert.ok(guardedC.includes("int (*getchar)(void);"), "No debe corromper puntero a función en struct");
      assert.ok(guardedC.includes("r.getchar();"), "No debe corromper acceso a miembro r.getchar()");
      assert.ok(guardedC.includes("__studio_getchar()"), "Debe proteger llamada libre getchar()");
      assert.ok(guardedC.includes("__studio_fgetc(stdin)"), "Debe proteger fgetc()");
      assert.equal(guardedC.includes("#define getchar"), false, "No debe usar macro global #define getchar");

      const cppSrc =
        '#include <iostream>\nint main(){ std::cin.tie(nullptr); int x, y; std::cin >> x; std::cin >> y; if (std::cin.fail()) std::cin.clear(); std::string s; std::getline(std::cin, s); char c; std::cin.get(c); }';
      const guardedCpp = injectInteractiveInputGuard(cppSrc, "main.cpp", false);
      assert.ok(guardedCpp.includes("__studio_check_cin_eof(bool skipWs = false)"));
      assert.ok(guardedCpp.includes("std::cin >> std::ws;"), "cin >> debe consumir whitespace pendiente antes de comprobar EOF");
      assert.ok(guardedCpp.includes("(__studio_check_cin_eof(true), std::cin) >> x;"), "std::cin >> debe pasar skipWs=true");
      assert.ok(guardedCpp.includes("(__studio_check_cin_eof(false), std::cin).get(c);"), "std::cin.get debe pasar skipWs=false");
      assert.ok(guardedCpp.includes("std::cin.tie(nullptr);"), "No debe interceptar métodos de configuración como std::cin.tie");
      assert.ok(guardedCpp.includes("std::cin.fail()"), "No debe interceptar std::cin.fail()");
      assert.ok(guardedCpp.includes("std::cin.clear()"), "No debe interceptar std::cin.clear()");
      assert.ok(guardedCpp.includes("__studio_cpp_getline"));
      assert.ok(
        guardedCpp.includes("static_cast<const void*>(&is) == static_cast<const void*>(&std::cin)"),
        "__studio_cpp_getline debe comparar punteros vía static_cast<const void*>"
      );

      const host = document.createElement("div");
      const runner = mountCRunnerView(host, {
        activeFile: { path: "main.c", shortName: "main.c", content: "int main(){return 0;}" },
        fetchFn: (_u, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          })
      });
      const stopBtn = host.querySelector(".btn-c-stop");
      assert.ok(stopBtn, "mountCRunnerView debe renderizar botón dedicado Detener (.btn-c-stop)");
      assert.equal(stopBtn.textContent, "Detener");
      runner.destroy();

      const runtimeErrHost = document.createElement("div");
      const runtimeRunner = mountCRunnerView(runtimeErrHost, {
        activeFile: { path: "main.cpp", shortName: "main.cpp", content: "int main(){return 1;}" },
        initialMode: "wandbox",
        fetchFn: async () =>
          new Response(JSON.stringify({ status: "1", program_output: "", program_error: "", compiler_error: "", compiler_output: "" }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
      });
      await new Promise((r) => setTimeout(r, 30));
      const errBlockText = runtimeErrHost.querySelector(".c-term-comp-err")?.textContent || "";
      assert.ok(
        errBlockText.includes("tiempo de ejecución") && errBlockText.includes("1"),
        `Salida runtime no-cero sin stderr debe reportar código de salida real, obtenido: ${errBlockText}`
      );
      assert.equal(errBlockText.includes("Error de compilación desconocido"), false);
      runtimeRunner.destroy();
    });
  });

  // =========================================================================
  // DOMINIO 6: Storage, Emergency Backup, Import y ZIP (#22)
  // =========================================================================
  describe("6. Storage, Emergency Backup, FileImport y ZIP", () => {
    test("emergencyBackup aísla ítem envenenado y limpia respaldo obsoleto si >2MB", async () => {
      const storage = makeStorageMock();
      const pid = "proj-eb-hardening";
      storage.setItem(
        `studio_ide_emergency_backup_${pid}_tab1`,
        JSON.stringify({
          savedAt: Date.now(),
          projectId: pid,
          items: [
            { projectId: pid, filePath: "good1.js", content: "V1" },
            { projectId: pid, filePath: "../../evil.js", content: "EVIL" },
            { projectId: pid, filePath: "good2.js", content: "V2" }
          ]
        })
      );
      const written = new Map();
      const dbMock = {
        entryExists: async (_p, fp) => fp === "good1.js" || fp === "good2.js",
        updateFileContent: async (_p, fp, content) => {
          written.set(fp, content);
          return { path: fp, content };
        }
      };
      const count = await restoreEmergencyBackup(dbMock, storage, pid);
      assert.equal(count, 2);
      assert.equal(written.get("good1.js"), "V1");
      assert.equal(written.get("good2.js"), "V2");
      assert.equal(written.has("../../evil.js"), false);

      // >2MB limpia el respaldo pequeño previo
      assert.equal(writeEmergencyBackup([{ projectId: pid, filePath: "a.js", content: "STALE" }], storage, pid, "t1"), true);
      assert.equal(writeEmergencyBackup([{ projectId: pid, filePath: "a.js", content: "X".repeat(2_100_000) }], storage, pid, "t1"), false);
      assert.equal(readEmergencyBackup(storage, pid, "t1").length, 0);

      // clearTimersForProject limpia el respaldo huérfano
      const am = createAutosaveManager({
        getActiveProjectId: () => pid,
        updateFileContent: async () => ({}),
        setAutosaveStatus: () => {},
        refreshStorageIndicator: () => {},
        refreshTopbarBadge: () => {}
      });
      am.scheduleAutosave(pid, "dirty.js", "DIRTY_CONTENT");
      am.clearTimersForProject(pid, (fp) => fp === "dirty.js");
      assert.equal(readEmergencyBackup(localStorage, pid).length, 0);
      am.destroy();
    });

    test("renameProjectEntry + updateFileContent concurrente no resucita archivo local y tolera path: null en IDB", async () => {
      const proj = await createLocalProject("Race Rename Local");
      try {
        await upsertEntry(proj.id, "race_target.js", { isFolder: false, content: "INIT" });
        // Inyectar registro corrupto con path: null en STORE_FILES y verificar que renameProjectEntry no aborta IDB
        await openDbTransaction(
          STORE_FILES,
          "readwrite",
          (tx) =>
            new Promise((resolve, reject) => {
              tx.objectStore(STORE_FILES).put({
                key: `${proj.id}::corrupt_null`,
                projectId: proj.id,
                path: null,
                isFolder: false,
                content: "x"
              });
              tx.oncomplete = () => resolve();
              tx.onerror = (ev) => reject(ev?.target?.error || new Error("put failed"));
            })
        );
        await renameProjectEntry(proj.id, "race_target.js", "race_renamed.js", false);
        await updateFileContent(proj.id, "race_target.js", "ZOMBIE_WRITE");
        const entries = await getProjectEntries(proj.id);
        const paths = entries.map((e) => e.path);
        assert.ok(paths.includes("race_renamed.js"));
        assert.equal(paths.includes("race_target.js"), false, "No debe resucitar el archivo renombrado");
      } finally {
        await deleteProject(proj.id);
      }
    });

    test("fileImport bloquea polyglots, padding >1024, firmas binarias falsas y NUL tras 8000 bytes", () => {
      const enc = new TextEncoder();
      const paddedPng = enc.encode(`${" ".repeat(1025)}<script>alert(1)</script>`);
      assert.equal(decodeImportedFile(paddedPng, "padded.png", { allowBinaryAssets: true }).ok, false);

      const gifPoly = enc.encode("GIF89a<script>alert(1)</script>");
      assert.equal(decodeImportedFile(gifPoly, "poly.gif", { allowBinaryAssets: true }).ok, false);

      const peAsPng = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
      assert.equal(decodeImportedFile(peAsPng, "fake.png", { allowBinaryAssets: true }).ok, false);

      const nulAfter8k = new Uint8Array(8010);
      nulAfter8k.fill(0x61);
      nulAfter8k[8005] = 0x00;
      assert.equal(decodeImportedFile(nulAfter8k, "nullafter8k.html").ok, false);

      assert.throws(() => base64ToUint8Array("!!!CORRUPT_BASE64!!!", { strict: true }));
    });

    test("zipExporter rechaza __proto__/constructor y desambigua colisiones de mayúsculas/minúsculas", () => {
      assert.throws(() => buildZipArchive([{ path: "__proto__/evil.js", content: "x" }]));
      assert.throws(() => buildZipArchive([{ path: "src/constructor/evil.js", content: "x" }]));

      const bytes = buildZipArchive([
        { path: "App.js", content: "UPPER" },
        { path: "app.js", content: "LOWER" }
      ]);
      const joined = new TextDecoder().decode(bytes);
      assert.ok(joined.includes("App.js"));
      assert.ok(joined.includes("app (2).js"));
    });
  });

  // =========================================================================
  // DOMINIO 7: UI Modals, ConfirmDialog, Command Palette y Layout (#26)
  // =========================================================================
  describe("7. UI Modals, ConfirmDialog, Command Palette y Layout", () => {
    test("confirmDialogAsync concurrente resuelve promesas desplazadas a false sin fuga", async () => {
      const dialog = document.createElement("dialog");
      dialog.id = "confirm-dialog";
      dialog.open = false;
      dialog.showModal = function () { this.open = true; };
      dialog.close = function () { this.open = false; };
      const titleEl = document.createElement("h2");
      titleEl.id = "confirm-dialog-title";
      const msgEl = document.createElement("p");
      msgEl.id = "confirm-dialog-message";
      const cancelBtn = document.createElement("button");
      cancelBtn.id = "btn-confirm-cancel";
      const actionBtn = document.createElement("button");
      actionBtn.id = "btn-confirm-action";
      const closeBtn = document.createElement("button");
      closeBtn.id = "btn-close-confirm";
      dialog.append(titleEl, msgEl, cancelBtn, actionBtn, closeBtn);
      document.body.appendChild(dialog);

      try {
        const p1 = confirmDialogAsync({ title: "T1", message: "M1" });
        const p2 = confirmDialogAsync({ title: "T2", message: "M2" });
        const p3 = confirmDialogAsync({ title: "T3", message: "M3" });
        cancelBtn.click();
        const settled = await Promise.all([p1, p2, p3]);
        assert.deepEqual(settled, [false, false, false]);
      } finally {
        dialog.remove();
      }
    });

    test("commandPalette new-file / new-folder sale de Zen Mode y abre Explorador antes de hacer click", () => {
      let zen = true;
      let leftOpen = false;
      let clicked = false;
      const btn = document.createElement("button");
      btn.id = "btn-new-file";
      btn.addEventListener("click", () => { clicked = true; });
      document.body.appendChild(btn);
      try {
        const cmds = createCommandPaletteCommands({
          layout: {
            isZenMode: () => zen,
            toggleZenMode: () => { zen = !zen; },
            isLeftPanelOpen: () => leftOpen,
            toggleLeftPanel: () => { leftOpen = !leftOpen; },
            isRightPanelOpen: () => false,
            toggleRightPanel: () => {}
          },
          formatActiveDocument: () => {},
          getGlobalSearchModal: () => null,
          getSettingsModal: () => null,
          removeStoredValue: () => {},
          saveStoredValue: () => {}
        });
        cmds.find((c) => c.id === "new-file").run();
        assert.equal(zen, false);
        assert.equal(leftOpen, true);
        assert.equal(clicked, true);
      } finally {
        btn.remove();
      }
    });
  });

  // =========================================================================
  // DOMINIO 8: GitHub Sync, Service Worker v57 y PWA Bootstrap (#14)
  // =========================================================================
  describe("8. GitHub Sync, Service Worker v57 y PWA Bootstrap", () => {
    test("githubMerge + applyRemotePullPlan impide que keepLocalRebases pise una carpeta creada por updates", async () => {
      const cls = classifyRemotePullChanges({
        localEntries: [{ path: "sub", isFolder: false }],
        localPendingChanges: [{ path: "sub", status: "modified" }],
        remoteDiffFiles: [
          { path: "sub", status: "removed", blobSha: null },
          { path: "sub/file.js", status: "added", blobSha: "sha_child" },
          { path: "__proto__/bad.js", status: "added", blobSha: "sha_bad" }
        ]
      });
      assert.equal(cls.safeUpdates.some((u) => u.path.includes("__proto__")), false);

      // Simular plan donde keepLocalRebases intenta rebasar "sub" mientras updates crea "sub/file.js"
      const proj = await hydrateLazyGithubProject({
        owner: "rt",
        repo: "tree-collision",
        branch: "main",
        commitSha: "SHA1",
        entries: [{ path: "sub", blobSha: "sha_old", mode: "100644" }]
      });
      try {
        const plan = await buildRemotePullPlan({
          project: proj,
          localEntries: [{ path: "sub", isFolder: false, contentLoaded: true }],
          classification: {
            safeUpdates: [],
            safeDeletions: [],
            conflicts: [
              { path: "sub", remoteStatus: "removed", localStatus: "modified", resolution: "keep-local" },
              {
                path: "sub/file.js",
                remoteStatus: "added",
                localStatus: "file-conflict",
                blobSha: "sha_child",
                collidingPaths: ["sub"],
                resolution: "take-remote"
              }
            ]
          },
          newCommitSha: "SHA2",
          fetchBlob: async () => ({ content: "export const ok = 1;", isBinary: false, base64: null })
        });
        assert.equal(plan.keepLocalRebases.some((r) => r.path === "sub"), false);
        await applyRemotePullPlan(proj.id, plan);
        const entries = await getProjectEntries(proj.id);
        const subRec = entries.find((e) => e.path === "sub");
        assert.equal(subRec?.isFolder, true, "sub debe permanecer como carpeta íntegra");
        assert.ok(entries.some((e) => e.path === "sub/file.js" && !e.isFolder));
      } finally {
        await deleteProject(proj.id);
      }
    });

    test("makeGithubProjectId evita colisiones y mantiene compatibilidad con proyectos legado", async () => {
      assert.notEqual(
        makeGithubProjectId("a-b", "c", "main"),
        makeGithubProjectId("a", "b-c", "main")
      );
      assert.notEqual(
        makeGithubProjectId("owner", "repo", "feat/α"),
        makeGithubProjectId("owner", "repo", "feat/β")
      );
      assert.equal(makeLegacyGithubProjectId("a-b", "c", "main"), "gh-a-b-c-main");
    });

    test("githubService: 422 non-fast-forward -> RemoteAheadError, {} blob rechazado, # permitido y 200 no-JSON controlado", async () => {
      const origFetch = globalThis.fetch;
      const tok = ["ghp", "_", "ValidGithubTokenForRedTeamTests012345"].join("");

      // 1. 200 no-JSON -> error controlado en español (no SyntaxError crudo)
      globalThis.fetch = async () => new Response("<html>Bad Gateway</html>", { status: 200 });
      try {
        await assert.rejects(
          () => gh.fetchGithubUser(tok),
          (err) => !(err instanceof SyntaxError) && /no JSON/i.test(err.message)
        );
      } finally {
        globalThis.fetch = origFetch;
      }

      // 2. Empty {} blob rechazado
      globalThis.fetch = async () => new Response("{}", { status: 200 });
      try {
        await assert.rejects(
          () => gh.fetchSingleRepoBlob({ token: tok, owner: "octo", repo: "demo", blobSha: "abc1234", path: "a.js" }),
          /blob inválido|vacío/i
        );
      } finally {
        globalThis.fetch = origFetch;
      }

      // 3. 422 non-fast-forward en PATCH /git/refs -> RemoteAheadError
      globalThis.fetch = async (url, init = {}) => {
        const u = new URL(url);
        if (u.pathname.endsWith("/branches/main")) {
          return new Response(JSON.stringify({ commit: { sha: "BASE1", commit: { tree: { sha: "TREE1" } } } }), { status: 200 });
        }
        if (init.method === "POST" && u.pathname.endsWith("/git/trees")) {
          return new Response(JSON.stringify({ sha: "TREE2" }), { status: 201 });
        }
        if (init.method === "POST" && u.pathname.endsWith("/git/commits")) {
          return new Response(JSON.stringify({ sha: "COMMIT2" }), { status: 201 });
        }
        if (init.method === "PATCH" && u.pathname.includes("/git/refs/")) {
          return new Response(JSON.stringify({ message: "Update is not a fast forward" }), { status: 422 });
        }
        return new Response("{}", { status: 200 });
      };
      try {
        await assert.rejects(
          () => gh.pushAtomicCommit({
            token: tok,
            owner: "octo",
            repo: "demo",
            branch: "main",
            message: "test",
            changes: [{ path: "a.js", status: "modified", content: "1" }]
          }),
          (err) => err instanceof gh.RemoteAheadError
        );
      } finally {
        globalThis.fetch = origFetch;
      }

      // 4. '#' permitido en path y branch (codificado como %23)
      let seenUrl = "";
      globalThis.fetch = async (url) => {
        seenUrl = String(url);
        return new Response(JSON.stringify({ type: "file", size: 2, encoding: "base64", content: "b2s=" }), { status: 200 });
      };
      try {
        const fileRes = await gh.fetchFileContentAtRef({
          token: tok,
          owner: "octo",
          repo: "demo",
          path: "C#/Program.cs",
          ref: "feature/#123"
        });
        assert.equal(fileRes.content, "ok");
        assert.ok(seenUrl.includes("C%23/Program.cs"));
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    test("sw.js (v59) evita envenenamiento de caché en navigate no-HTML y bloquea redirección CDN externa", async () => {
      const swCode = fs.readFileSync(path.join(ROOT_DIR, "sw.js"), "utf8");
      assert.ok(swCode.includes('const SHELL_CACHE = "studio-ide-shell-v59";'));

      const listeners = new Map();
      const cacheStore = new Map();
      const fakeCache = {
        match: async (k) => cacheStore.get(typeof k === "string" ? k : k?.url),
        put: async (k, v) => { cacheStore.set(typeof k === "string" ? k : k?.url, v); },
        keys: async () => Array.from(cacheStore.keys()),
        delete: async (k) => cacheStore.delete(k)
      };
      const sandbox = {
        self: null,
        location: { origin: "https://ide.local", href: "https://ide.local/sw.js" },
        URL,
        Headers,
        Request: class FakeReq {
          constructor(url, init = {}) {
            this.url = url;
            this.method = init.method || "GET";
            this.mode = init.mode || "cors";
            this.cache = init.cache || "default";
          }
        },
        Response,
        AbortController,
        setTimeout,
        clearTimeout,
        console: { warn() {}, error() {}, log() {} },
        caches: { open: async () => fakeCache, keys: async () => ["studio-ide-shell-v59"], delete: async () => true },
        fetch: async (input) => {
          const u = typeof input === "string" ? input : input.url;
          if (u.endsWith("/manifest.json")) {
            return new Response('{"name":"Studio"}', {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          if (u.includes("evil-redirect")) {
            return {
              ok: true,
              status: 200,
              type: "cors",
              url: "https://attacker.invalid/pwn.js",
              headers: new Headers({ "content-type": "application/javascript" }),
              clone() { return this; }
            };
          }
          return new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } });
        }
      };
      sandbox.self = sandbox;
      sandbox.self.addEventListener = (type, fn) => listeners.set(type, fn);
      vm.runInNewContext(swCode, sandbox);

      const fetchHandler = listeners.get("fetch");
      let navManifestPromise;
      fetchHandler({
        request: { method: "GET", mode: "navigate", url: "https://ide.local/manifest.json" },
        respondWith: (p) => { navManifestPromise = p; }
      });
      await navManifestPromise;
      assert.equal(cacheStore.has("./"), false, "navigate a /manifest.json no debe envenenar './'");
      assert.equal(cacheStore.has("./index.html"), false, "navigate a /manifest.json no debe envenenar './index.html'");

      let cdnPromise;
      fetchHandler({
        request: { method: "GET", mode: "cors", url: "https://esm.sh/evil-redirect.js" },
        respondWith: (p) => { cdnPromise = p; }
      });
      const cdnRes = await cdnPromise;
      assert.equal(cdnRes.status, 502, "Redirección CDN a origen no confiable debe responder 502");
    });

    test("pwaBootstrap revierte updateRequested tras fallo de postMessage y no duplica controllerchange", async () => {
      const origSw = navigator.serviceWorker;
      const origLocation = window.location;
      const origEnable = window.__STUDIO_ENABLE_SW__;
      const origReadyStateDesc = Object.getOwnPropertyDescriptor(document, "readyState");
      const activeControllerListeners = new Set();
      let shouldThrow = true;
      let postCalls = 0;
      const waitingWorker = {
        postMessage() {
          postCalls += 1;
          if (shouldThrow) throw new Error("worker gone");
        }
      };
      const fakeSwContainer = {
        controller: {},
        addEventListener(ev, fn, opts) {
          if (ev === "controllerchange") {
            activeControllerListeners.add(fn);
            opts?.signal?.addEventListener?.("abort", () => { activeControllerListeners.delete(fn); });
          }
        },
        removeEventListener(ev, fn) {
          if (ev === "controllerchange") activeControllerListeners.delete(fn);
        },
        register: async () => ({ waiting: waitingWorker, addEventListener() {}, update: async () => {} })
      };

      Object.defineProperty(navigator, "serviceWorker", { value: fakeSwContainer, configurable: true });
      Object.defineProperty(document, "readyState", { value: "complete", configurable: true });
      window.location = { protocol: "https:", hostname: "ide.local", search: "", reload() {} };
      window.__STUDIO_ENABLE_SW__ = true;
      try {
        registerPwaServiceWorker();
        registerPwaServiceWorker();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(activeControllerListeners.size, 1, "No debe registrar listeners controllerchange duplicados");

        assert.equal(applyPendingPwaUpdate(), false, "Primer intento falla en postMessage");
        shouldThrow = false;
        assert.equal(applyPendingPwaUpdate(), true, "Debe permitir reintento tras rollback de updateRequested");
        assert.equal(postCalls, 2);
      } finally {
        Object.defineProperty(navigator, "serviceWorker", { value: origSw, configurable: true });
        if (origReadyStateDesc) Object.defineProperty(document, "readyState", origReadyStateDesc);
        else delete document.readyState;
        window.location = origLocation;
        window.__STUDIO_ENABLE_SW__ = origEnable;
        document.getElementById("pwa-update-banner")?.remove();
      }
    });
  });

  // =========================================================================
  // DOMINIO 9: Endurecimiento v1.6.1 (SQLite Worker, IDB Cifrado, LoopGuard,
  //            MessageChannel Efímero y Modo Offline Estricto)
  // =========================================================================
  describe("9. Endurecimiento v1.6.1 (5 Upgrades de Seguridad)", () => {
    test("9.1 SQLite Worker (sqlRunner.js): Blob Worker, #btn-stop-sql, timeout 15s, CSP worker-src blob:, lifecycle y fallback sin Worker", async () => {
      const html = buildSqlRunnerPreview(
        { path: "db.sql", shortName: "db.sql", content: "SELECT 1 AS n;" },
        { bridgeNonce: "sql-nonce-1" }
      );

      assert.ok(html.includes('id="btn-stop-sql"'), "Debe incluir #btn-stop-sql");
      assert.ok(html.includes(">Detener</button>"), "El botón debe etiquetarse 'Detener'");
      assert.ok(html.includes("worker-src blob:"), "CSP debe permitir worker-src blob:");
      assert.ok(html.includes("SQL_EXEC_TIMEOUT_MS = 15000"), "Debe definir timeout de 15000 ms");
      assert.ok(html.includes("Tiempo máximo de ejecución SQL excedido (15s). Consulta detenida."));
      assert.ok(html.includes('document.addEventListener("visibilitychange"'));
      assert.ok(html.includes('window.addEventListener("pagehide", disposeDb)'));

      for (const action of ['"init"', '"exec"', '"queryPage"', '"exportAll"', '"reset"', '"dispose"']) {
        assert.ok(html.includes(action), `sqlWorkerEntry debe soportar acción ${action}`);
      }

      // Verificar fallback gracioso cuando Worker no está disponible en el entorno
      const scriptMatch = html.match(/<script>([\s\S]*)<\/script>\s*<\/body>/);
      assert.ok(scriptMatch, "Debe extraer el script cliente de sqlRunner");
      const clientScript = scriptMatch[1];

      const makeEl = (id) => {
        const listeners = {};
        return {
          id,
          value: "",
          textContent: "",
          innerHTML: "",
          disabled: false,
          hidden: false,
          className: "",
          style: {},
          dataset: {},
          children: [],
          classList: { add() {}, remove() {}, toggle() {} },
          addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
          dispatch(ev, payload = {}) {
            for (const fn of listeners[ev] || []) fn({ preventDefault() {}, target: this, ...payload });
          },
          focus() {},
          appendChild(child) { this.children.push(child); },
          querySelector() { return makeEl("q"); },
          querySelectorAll() { return []; }
        };
      };
      const elements = new Map();
      const docListeners = {};
      const winListeners = {};
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      };
      let executedSql = "";
      const posted = [];
      const fallbackSandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: (fn, ms) => (ms === 0 ? (fn(), 1) : 1),
        clearTimeout() {},
        URL: { createObjectURL() { return "blob:unused"; }, revokeObjectURL() {} },
        Blob: function FakeBlob(parts) { this.parts = parts; },
        parent: { postMessage: (msg) => posted.push(msg) },
        localStorage: makeStorageMock(),
        initSqlJs: async () => ({
          Database: class FakeDb {
            run(sql) { executedSql += sql; }
            exec(sql) {
              executedSql += sql;
              return [{ columns: ["n"], values: [[1]] }];
            }
            getRowsModified() { return 0; }
            close() {}
          }
        }),
        document: {
          hidden: false,
          head: { appendChild() {} },
          getElementById: getEl,
          createElement: () => makeEl("dyn"),
          addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); }
        },
        addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
        navigator: {},
        JSON,
        Math,
        Date,
        Promise,
        Error,
        Object,
        Array,
        String,
        Number,
        Boolean,
        RegExp,
        Uint8Array,
        ArrayBuffer,
        encodeURIComponent
      };
      fallbackSandbox.window = fallbackSandbox;
      fallbackSandbox.self = fallbackSandbox;
      // Sin global Worker => debe caer limpiamente al hilo principal
      vm.runInNewContext(clientScript, fallbackSandbox);
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(executedSql.includes("SELECT 1 AS n;"), "Sin Worker debe ejecutar el script inicial en hilo principal");
      assert.equal(getEl("engine-status").textContent, "Listo para consultas");

      // Verificar modo Worker activo + botón Detener + limpieza en visibilitychange/pagehide
      const workerInstances = [];
      const revokedUrls = [];
      class FakeWorker {
        constructor(url) {
          this.url = url;
          this.terminated = false;
          this.messages = [];
          this.onmessage = null;
          this.onerror = null;
          workerInstances.push(this);
        }
        postMessage(msg) {
          this.messages.push(msg);
          if (msg.type === "init") {
            queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, ok: true } }));
          } else if (msg.type === "exec") {
            if (String(msg.sql || "").includes("HANG_FOREVER")) {
              // No responder para simular consulta bloqueada y probar Detener
              return;
            }
            queueMicrotask(() => this.onmessage?.({
              data: { id: msg.id, ok: true, results: [{ columns: ["n"], values: [[1]] }], rowsModified: 0 }
            }));
          }
        }
        terminate() {
          this.terminated = true;
        }
      }
      const wElements = new Map();
      const wDocListeners = {};
      const wWinListeners = {};
      const getWEl = (id) => {
        if (!wElements.has(id)) wElements.set(id, makeEl(id));
        return wElements.get(id);
      };
      const workerSandbox = {
        ...fallbackSandbox,
        Worker: FakeWorker,
        URL: {
          createObjectURL: () => "blob:sql-worker-1",
          revokeObjectURL: (u) => revokedUrls.push(u)
        },
        document: {
          hidden: false,
          head: { appendChild() {} },
          getElementById: getWEl,
          createElement: () => makeEl("dyn"),
          addEventListener(ev, fn) { (wDocListeners[ev] ||= []).push(fn); }
        },
        addEventListener(ev, fn) { (wWinListeners[ev] ||= []).push(fn); }
      };
      workerSandbox.window = workerSandbox;
      workerSandbox.self = workerSandbox;
      vm.runInNewContext(clientScript, workerSandbox);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(workerInstances.length, 1);
      assert.equal(workerInstances[0].messages[0].type, "init");

      // Lanzar consulta colgada y pulsar #btn-stop-sql
      getWEl("interactive-sql").value = "SELECT HANG_FOREVER;";
      getWEl("btn-run-query").dispatch("click");
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(getWEl("btn-stop-sql").disabled, false, "#btn-stop-sql debe habilitarse durante ejecución");
      getWEl("btn-stop-sql").dispatch("click");
      assert.equal(workerInstances[0].terminated, true, "Botón Detener debe terminar el Worker");
      assert.ok(getWEl("engine-status").textContent.includes("Ejecución SQL detenida por el usuario."));

      // Re-ejecutar una consulta normal para respawnear worker y probar pagehide
      getWEl("interactive-sql").value = "SELECT 2;";
      getWEl("btn-run-query").dispatch("click");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(workerInstances.length, 2, "Debe respawnear un nuevo Worker tras Detener");
      for (const fn of wWinListeners.pagehide || []) fn();
      assert.equal(workerInstances[1].terminated, true, "pagehide debe terminar el Worker activo");
      assert.ok(revokedUrls.includes("blob:sql-worker-1"));
    });

    test("9.2 IndexedDB v2 cifrado (dbCore.js): clave no exportable, AES-GCM, migración legado y purga total", async () => {
      assert.equal(STORE_CRYPTO_KEYS, "crypto_keys");
      assert.equal(STORE_SECURE_BACKUPS, "secure_backups");

      const secretPayload = JSON.stringify({
        groq: "test-encrypted-idb-groq-fixture-0001",
        githubToken: "test-encrypted-idb-gh-fixture-0002"
      });
      await saveCredentialsBackup(secretPayload);

      // Verificar versión 2 de IndexedDB y clave CryptoKey no exportable
      const dbVersion = await new Promise((resolve, reject) => {
        const req = indexedDB.open("studio_ide_db");
        req.onsuccess = () => {
          const v = req.result.version;
          req.result.close();
          resolve(v);
        };
        req.onerror = () => reject(req.error);
      });
      assert.equal(dbVersion, 2);

      const { keyRecord, secureRecord, legacyAfterSave } = await openDbTransaction(
        [STORE_CRYPTO_KEYS, STORE_SECURE_BACKUPS, STORE_FILES],
        "readonly",
        (tx) => new Promise((resolve, reject) => {
          const r1 = tx.objectStore(STORE_CRYPTO_KEYS).get("credentials-backup-key");
          const r2 = tx.objectStore(STORE_SECURE_BACKUPS).get("credentials");
          const r3 = tx.objectStore(STORE_FILES).get(makeFileKey("__system__", "credentials"));
          tx.oncomplete = () => resolve({
            keyRecord: r1.result,
            secureRecord: r2.result,
            legacyAfterSave: r3.result
          });
          tx.onerror = () => reject(tx.error);
        })
      );

      assert.ok(keyRecord?.key, "Debe existir CryptoKey en STORE_CRYPTO_KEYS");
      assert.equal(keyRecord.key.extractable, false, "CryptoKey no debe ser exportable");
      assert.equal(secureRecord?.enc, "aes-gcm-v1");
      assert.equal(typeof secureRecord?.iv, "string");
      assert.equal(typeof secureRecord?.ct, "string");
      assert.equal(JSON.stringify(secureRecord).includes("test-encrypted-idb-groq-fixture-0001"), false);
      assert.equal(legacyAfterSave, undefined, "No debe quedar texto plano en STORE_FILES");

      const decrypted = await readCredentialsBackup();
      assert.equal(decrypted, secretPayload);

      // Migración transparente de registro legado en texto plano en STORE_FILES
      const legacyPayload = JSON.stringify({ gemini: "test-legacy-plaintext-migration-fixture" });
      await openDbTransaction(
        [STORE_SECURE_BACKUPS, STORE_FILES],
        "readwrite",
        (tx) => new Promise((resolve, reject) => {
          tx.objectStore(STORE_SECURE_BACKUPS).delete("credentials");
          tx.objectStore(STORE_FILES).put({
            key: makeFileKey("__system__", "credentials"),
            projectId: "__system__",
            path: "credentials",
            content: legacyPayload,
            updatedAt: Date.now()
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        })
      );

      const migratedRead = await readCredentialsBackup();
      assert.equal(migratedRead, legacyPayload);

      const { migratedSecure, migratedLegacy } = await openDbTransaction(
        [STORE_SECURE_BACKUPS, STORE_FILES],
        "readonly",
        (tx) => new Promise((resolve, reject) => {
          const r1 = tx.objectStore(STORE_SECURE_BACKUPS).get("credentials");
          const r2 = tx.objectStore(STORE_FILES).get(makeFileKey("__system__", "credentials"));
          tx.oncomplete = () => resolve({ migratedSecure: r1.result, migratedLegacy: r2.result });
          tx.onerror = () => reject(tx.error);
        })
      );
      assert.equal(migratedSecure?.enc, "aes-gcm-v1", "Registro legado debe migrarse a cifrado AES-GCM");
      assert.equal(migratedLegacy, undefined, "Registro legado en texto plano debe eliminarse tras migrar");

      // Purga completa en modo sesión
      await saveCredentialsBackup("");
      const afterPurge = await readCredentialsBackup();
      assert.equal(afterPurge, "");

      const { purgedSecure, purgedLegacy } = await openDbTransaction(
        [STORE_SECURE_BACKUPS, STORE_FILES],
        "readonly",
        (tx) => new Promise((resolve, reject) => {
          const r1 = tx.objectStore(STORE_SECURE_BACKUPS).get("credentials");
          const r2 = tx.objectStore(STORE_FILES).get(makeFileKey("__system__", "credentials"));
          tx.oncomplete = () => resolve({ purgedSecure: r1.result, purgedLegacy: r2.result });
          tx.onerror = () => reject(tx.error);
        })
      );
      assert.equal(purgedSecure, undefined);
      assert.equal(purgedLegacy, undefined);
    });

    test("9.3 LoopGuard Hardening (loopGuard.js): tormentas de microtasks, ReDoS, Array.from infinito y bypass Function.prototype.constructor", async () => {
      // 9.3.a Analizador ReDoS estático
      assert.equal(isLikelyCatastrophicRegex("(a+)+$"), true);
      assert.equal(isLikelyCatastrophicRegex("(a|aa)+$"), true);
      assert.equal(isLikelyCatastrophicRegex("^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$"), false);

      const runtimeSrc = buildLoopGuardRuntime(100);
      const makeGuardCtx = (customNowFn = null) => {
        const ctx = vm.createContext({
          console: { error() {}, log() {}, warn() {} },
          setInterval: () => 999,
          clearInterval() {},
          setTimeout,
          clearTimeout
        });
        vm.runInContext("this.globalThis = this; this.window = this;", ctx);
        if (customNowFn) {
          ctx.__customNow = customNowFn;
          vm.runInContext("Date.now = function () { return __customNow(); };", ctx);
        }
        vm.runInContext(runtimeSrc, ctx);
        return ctx;
      };

      // 9.3.b Tormenta de microtasks (.then e async) cortada, pero cadena normal de 200 pasos pasa
      const microCtx = makeGuardCtx();
      const okChain = await vm.runInContext(`
        (async () => {
          let p = Promise.resolve(0);
          for (let i = 0; i < 200; i++) p = p.then((v) => v + 1);
          return await p;
        })();
      `, microCtx);
      assert.equal(okChain, 200, "Cadena normal de 200 promesas debe resolverse");

      const stormCtx = makeGuardCtx();
      await assert.rejects(
        () => vm.runInContext(`
          (async function inf() {
            await Promise.resolve();
            return inf();
          })();
        `, stormCtx),
        (err) => err?.isLoopGuardError === true && /microtasks/i.test(err.message)
      );

      // 9.3.c ReDoS en RegExp.prototype.test / exec sobre >=24 chars bloqueado; entradas cortas y regex seguros pasan
      const redosCtx = makeGuardCtx();
      assert.equal(vm.runInContext('/(a+)+$/.test("aaaa")', redosCtx), true, "Entrada corta (<24 chars) no debe disparar ReDoS");
      assert.equal(vm.runInContext('/^[a-z]+$/.test("a".repeat(40))', redosCtx), true, "Regex seguro en >=24 chars debe pasar");
      assert.throws(
        () => vm.runInContext('/(a+)+$/.test("a".repeat(25) + "!")', redosCtx),
        (err) => err?.isLoopGuardError === true && /ReDoS/i.test(err.message)
      );
      assert.throws(
        () => vm.runInContext('/(a+)+$/.exec("a".repeat(25) + "!")', redosCtx),
        (err) => err?.isLoopGuardError === true && /ReDoS/i.test(err.message)
      );

      // 9.3.d Array.from con iterable infinito detenido; iterables finitos y arrays pasan
      const iterCtx = makeGuardCtx();
      const finiteArr = vm.runInContext(`
        Array.from({
          [Symbol.iterator]() {
            let n = 0;
            return { next() { return n < 4 ? { value: n++, done: false } : { done: true }; } };
          }
        });
      `, iterCtx);
      assert.deepEqual(Array.from(finiteArr), [0, 1, 2, 3]);

      let fakeNow = 1000;
      const infIterCtx = makeGuardCtx(() => (fakeNow += 20));
      assert.throws(
        () => vm.runInContext(`
          Array.from({
            [Symbol.iterator]() {
              return { next() { return { value: 1, done: false }; } };
            }
          });
        `, infIterCtx),
        (err) => err?.isLoopGuardError === true
      );

      // 9.3.e Sobrescritura de Function.prototype.constructor antes de with(...) no evade LoopGuard
      const tamperCtx = makeGuardCtx();
      const instrumentedWith = instrumentLoops("with ({}) { while (true) {} }", acorn).code;
      assert.throws(
        () => vm.runInContext(`
          Function.prototype.constructor = function () { return function () {}; };
          ${instrumentedWith}
        `, tamperCtx),
        (err) => err?.isLoopGuardError === true
      );
    });

    test("9.4 MessageChannel Efímero (livePreviewModal.js + consoleBridge.js): handshake por nonce, buffer temprano, canal privado y cierre", async () => {
      const bridgeHtml = buildConsoleBridgeScript(false, { bridgeNonce: "nonce-mc-v161" });
      const scriptMatch = bridgeHtml.match(/<script>([\s\S]*)<\/script>/);
      assert.ok(scriptMatch);
      const bridgeJs = scriptMatch[1];

      const winListeners = {};
      const dispatched = [];
      const fallbackPosts = [];
      const sandbox = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        parent: { postMessage: (msg) => fallbackPosts.push(msg) },
        MessageChannel,
        MessageEvent: function FakeMessageEvent(type, init = {}) {
          this.type = type;
          Object.assign(this, init);
        },
        addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
        dispatchEvent(ev) { dispatched.push(ev); },
        document: {
          addEventListener() {}
        },
        location: { hash: "" },
        setTimeout,
        clearTimeout
      });
      vm.runInContext("this.window = this; this.globalThis = this;", sandbox);
      vm.runInContext(bridgeJs, sandbox);

      assert.equal("channelPort" in sandbox, false, "channelPort no debe exponerse en window");
      assert.equal("channelPort" in sandbox.document, false, "channelPort no debe exponerse en document");

      // Log temprano previo al handshake se encola en earlyBuffer
      sandbox.console.log("early-buffered-msg");
      assert.equal(fallbackPosts.length, 0, "Logs tempranos deben quedar en earlyBuffer si MessageChannel existe");

      const mc = new MessageChannel();
      const received = [];
      mc.port1.onmessage = (ev) => received.push(ev.data);
      mc.port1.start?.();

      try {
        // Handshake con nonce incorrecto debe ignorarse
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "wrong-nonce" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(received.length, 0);

        // Handshake válido transfiere port2, vacía earlyBuffer y emite channel-ready
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "nonce-mc-v161" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 40));

        assert.ok(received.some((m) => m.level === "log" && typeof m.text === "string" && m.text.includes("early-buffered-msg")));
        assert.ok(received.some((m) => m.source === "studio-ide-preview" && m.action === "channel-ready"));

        // Nonce debe limpiarse tras conectar (no replay por window.postMessage)
        const countBeforeReplay = received.length;
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-repl", action: "eval", code: "40 + 2", nonce: "nonce-mc-v161" }
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(received.length, countBeforeReplay, "Mensajes directos con el nonce usado deben ignorarse tras conectar");

        // REPL eval y resolve-asset-result por channelPort
        mc.port1.postMessage({ source: "studio-ide-repl", action: "eval", code: "40 + 2" });
        mc.port1.postMessage({ source: "studio-ide-repl", action: "resolve-asset-result", id: 99, ok: true });
        await new Promise((r) => setTimeout(r, 40));

        assert.ok(received.some((m) => m.level === "log" && m.text === "42"));
        assert.ok(dispatched.some((ev) => ev?.data?.action === "resolve-asset-result" && ev?.data?.id === 99));
      } finally {
        mc.port1.close();
        mc.port2.close();
      }

      // Verificar cierre de canal en livePreviewModal.js
      const modalSrc = fs.readFileSync(path.join(ROOT_DIR, "js/ui/livePreviewModal.js"), "utf8");
      assert.ok(modalSrc.includes("function closeActiveChannelPort()"));
      assert.ok(modalSrc.includes('action: "init-channel"'));
      assert.ok(modalSrc.includes("closeActiveChannelPort()"));
    });

    test("9.5 Modo Offline Estricto en Vista Previa (previewUtils, htmlBundler, markdownPreview, index.html, settingsModal, livePreviewModal)", () => {
      assert.equal(STRICT_OFFLINE_PREVIEW_STORAGE_KEY, "ide.preview.strictOfflineMode");
      assert.equal(getStrictOfflinePreviewMode(), false);
      assert.equal(setStrictOfflinePreviewMode(true), true);
      assert.equal(getStrictOfflinePreviewMode(), true);
      assert.equal(localStorage.getItem(STRICT_OFFLINE_PREVIEW_STORAGE_KEY), "1");
      assert.equal(setStrictOfflinePreviewMode(false), false);
      assert.equal(getStrictOfflinePreviewMode(), false);

      assert.ok(HTML_PREVIEW_STRICT_OFFLINE_CSP_META.includes("connect-src 'none'"));
      assert.ok(HTML_PREVIEW_STRICT_OFFLINE_CSP_META.includes("img-src data: blob:;"));
      assert.equal(HTML_PREVIEW_STRICT_OFFLINE_CSP_META.includes("https:"), false);

      const htmlOut = bundleHtmlWithFolderAssets(
        "index.html",
        "<!DOCTYPE html><html><head></head><body><h1>Hola</h1></body></html>",
        new Map(),
        { strictOffline: true }
      );
      assert.ok(htmlOut.includes(HTML_PREVIEW_STRICT_OFFLINE_CSP_META));

      const mdOut = buildMarkdownPreview(
        {
          path: "README.md",
          shortName: "README.md",
          content: "![Externa](https://evil.example/pic.png)\n![Local](data:image/png;base64,AAAA)"
        },
        new Map(),
        { strictOffline: true }
      );
      assert.ok(mdOut.includes("img-src data:; base-uri 'none'"), "Markdown estricto no debe permitir https: en img-src");
      assert.ok(mdOut.includes("[Imagen externa bloqueada — Modo offline estricto]"));
      assert.equal(mdOut.includes("https://evil.example/pic.png"), false);

      const indexHtml = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
      assert.ok(indexHtml.includes('id="settings-strict-offline-preview"'));

      // Integración UI en settingsModal + evento studio:preview-settings-changed
      const dialog = document.createElement("dialog");
      dialog.id = "settings-dialog";
      dialog.showModal = function () { this.open = true; };
      dialog.close = function () { this.open = false; };
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.id = "settings-strict-offline-preview";
      dialog.appendChild(chk);
      document.body.appendChild(dialog);

      const origDispatch = window.dispatchEvent;
      const events = [];
      window.dispatchEvent = (ev) => { events.push(ev); };
      const modal = initSettingsModal({ editor: null });
      try {
        chk.checked = true;
        chk.dispatchEvent({ type: "change" });
        assert.equal(getStrictOfflinePreviewMode(), true);
        assert.ok(events.some((ev) => ev?.type === "studio:preview-settings-changed" && ev?.detail?.strictOffline === true));
      } finally {
        modal.destroy();
        dialog.remove();
        window.dispatchEvent = origDispatch;
        setStrictOfflinePreviewMode(false);
      }

      const livePreviewSrc = fs.readFileSync(path.join(ROOT_DIR, "js/ui/livePreviewModal.js"), "utf8");
      assert.ok(livePreviewSrc.includes("getStrictOfflinePreviewMode"));
      assert.ok(livePreviewSrc.includes("studio:preview-settings-changed"));
    });
  });

  // =========================================================================
  // DOMINIO 10: Paridad MessageChannel (SQL + Python) y Modularización
  // =========================================================================
  describe("10. Paridad MessageChannel (SQL + Python), Fachadas Modulares y Grafo Acíclico", () => {
    function makeRunnerDomMocks() {
      const elements = new Map();
      const docListeners = {};
      const winListeners = {};
      const makeEl = (id) => {
        const listeners = {};
        return {
          id,
          value: "",
          textContent: "",
          innerHTML: "",
          disabled: false,
          hidden: false,
          className: "",
          style: {},
          dataset: {},
          children: [],
          classList: { add() {}, remove() {}, toggle() {} },
          addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
          dispatch(ev, payload = {}) {
            for (const fn of listeners[ev] || []) fn({ preventDefault() {}, target: this, ...payload });
          },
          focus() {},
          appendChild(child) { this.children.push(child); },
          removeChild(child) {
            const idx = this.children.indexOf(child);
            if (idx >= 0) this.children.splice(idx, 1);
          },
          get firstChild() { return this.children[0] || null; },
          querySelector() { return makeEl("q"); },
          querySelectorAll() { return []; }
        };
      };
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      };
      return { elements, docListeners, winListeners, makeEl, getEl };
    }

    test("10.1 sqlRunner.js implementa MessageChannel efímero (init-channel, channel-ready, earlyBuffer, bridgeNonce='', dispose)", async () => {
      const html = buildSqlRunnerPreview(
        { path: "q.sql", shortName: "q.sql", content: "SELECT 1 AS ok;" },
        { bridgeNonce: "nonce-sql-mc-10" }
      );
      const scriptMatch = html.match(/<script>([\s\S]*)<\/script>\s*<\/body>/);
      assert.ok(scriptMatch, "Debe extraer el script cliente de sqlRunner");

      const { docListeners, winListeners, makeEl, getEl } = makeRunnerDomMocks();
      const fallbackPosts = [];
      const workerInstances = [];
      class FakeSqlWorker {
        constructor() {
          this.terminated = false;
          this.onmessage = null;
          workerInstances.push(this);
        }
        postMessage(msg) {
          if (msg.type === "init") {
            queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, ok: true } }));
          } else if (msg.type === "exec") {
            queueMicrotask(() => this.onmessage?.({
              data: { id: msg.id, ok: true, results: [{ columns: ["ok"], values: [[1]] }], rowsModified: 0 }
            }));
          }
        }
        terminate() { this.terminated = true; }
      }

      const sandbox = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        URL: { createObjectURL: () => "blob:sql-mc-1", revokeObjectURL() {} },
        Blob: function FakeBlob(parts) { this.parts = parts; },
        Worker: FakeSqlWorker,
        MessageChannel,
        parent: { postMessage: (msg) => fallbackPosts.push(msg) },
        localStorage: makeStorageMock(),
        document: {
          hidden: false,
          head: { appendChild() {} },
          getElementById: getEl,
          createElement: () => makeEl("dyn"),
          createDocumentFragment: () => makeEl("frag"),
          addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); }
        },
        addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
        navigator: {},
        JSON,
        Math,
        Date,
        Promise,
        Error,
        Object,
        Array,
        String,
        Number,
        Boolean,
        RegExp,
        Uint8Array,
        ArrayBuffer,
        encodeURIComponent
      });
      sandbox.window = sandbox;
      sandbox.self = sandbox;
      vm.runInNewContext(scriptMatch[1], sandbox);

      await new Promise((r) => setTimeout(r, 30));

      assert.equal("channelPort" in sandbox, false, "channelPort no debe exponerse en window");
      assert.equal("channelPort" in sandbox.document, false, "channelPort no debe exponerse en document");
      // El log de ejecución inicial previo al handshake queda retenido en earlyBuffer (no sale vía parent.postMessage)
      assert.equal(
        fallbackPosts.some((m) => m.level === "log" && String(m.text || "").includes("SQL ejecutado")),
        false,
        "Logs previos al handshake deben retenerse en earlyBuffer"
      );

      const mc = new MessageChannel();
      const received = [];
      mc.port1.onmessage = (ev) => received.push(ev.data);
      mc.port1.start?.();

      try {
        // Nonce inválido ignorado
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "wrong-sql-nonce" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(received.length, 0);

        // Handshake válido: vacía earlyBuffer, emite channel-ready y limpia bridgeNonce
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "nonce-sql-mc-10" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 40));

        assert.ok(received.some((m) => m.source === "studio-ide-preview" && m.action === "channel-ready"));
        assert.ok(received.some((m) => m.level === "log" && String(m.text || "").includes("SQL ejecutado")));
        assert.ok(received.every((m) => m.nonce === undefined), "Mensajes por MessageChannel no deben incluir nonce");

        // Anti-replay: window.postMessage con el nonce ya usado no debe surtir efecto
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-repl", action: "dispose", nonce: "nonce-sql-mc-10" }
          });
        }
        assert.equal(workerInstances[0].terminated, false, "Nonce ya consumido no debe disparar dispose por window.postMessage");

        // Dispose legítimo por channelPort sí termina el Worker
        mc.port1.postMessage({ source: "studio-ide-host", action: "dispose" });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(workerInstances[0].terminated, true, "dispose por MessageChannel debe terminar el Worker SQL");
      } finally {
        mc.port1.close();
        mc.port2.close();
      }
    });

    test("10.2 pythonRunner.js implementa MessageChannel efímero (init-channel, channel-ready, earlyBuffer, eval, dispose)", async () => {
      const html = buildStandalonePythonPreview(
        { path: "app.py", shortName: "app.py", content: "print('py-ok')" },
        [],
        "",
        { bridgeNonce: "nonce-py-mc-10" }
      );
      const payloadMatch = html.match(/<script id="__py_payload" type="application\/json">([\s\S]*?)<\/script>/);
      const runnerMatch = html.match(/<script id="__py_runner_src" type="text\/plain">([\s\S]*?)<\/script>/);
      const clientMatch = html.match(/<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>\s*<\/body>/);
      assert.ok(payloadMatch && runnerMatch && clientMatch, "Debe extraer payload, runnerSrc y script cliente de pythonRunner");

      const { docListeners, winListeners, makeEl, getEl } = makeRunnerDomMocks();
      getEl("__py_payload").textContent = payloadMatch[1];
      getEl("__py_runner_src").textContent = runnerMatch[1];

      const fallbackPosts = [];
      const pyWorkers = [];
      class FakePyWorker {
        constructor() {
          this.terminated = false;
          this.messages = [];
          this.onmessage = null;
          pyWorkers.push(this);
        }
        postMessage(msg) {
          this.messages.push(msg);
          if (msg.type === "run") {
            queueMicrotask(() => {
              this.onmessage?.({ data: { type: "out", level: "log", text: "early-py-line" } });
              this.onmessage?.({ data: { type: "result", outcome: { status: "ok" } } });
            });
          } else if (msg.type === "eval") {
            queueMicrotask(() => {
              this.onmessage?.({ data: { type: "out", level: "log", text: "2" } });
              this.onmessage?.({ data: { type: "eval_done", outcome: { status: "ok" } } });
            });
          }
        }
        terminate() { this.terminated = true; }
      }

      const sandbox = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
        URL: { createObjectURL: () => "blob:py-mc-1", revokeObjectURL() {} },
        Blob: function FakeBlob(parts) { this.parts = parts; },
        Worker: FakePyWorker,
        MessageChannel,
        parent: { postMessage: (msg) => fallbackPosts.push(msg) },
        document: {
          hidden: false,
          head: { appendChild() {} },
          querySelector: () => null,
          getElementById: getEl,
          createElement: () => makeEl("dyn"),
          createDocumentFragment: () => makeEl("frag"),
          addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); }
        },
        addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
        JSON,
        Math,
        Date,
        Promise,
        Error,
        Object,
        Array,
        String,
        Number,
        Boolean
      });
      sandbox.window = sandbox;
      sandbox.self = sandbox;
      vm.runInNewContext(clientMatch[1], sandbox);

      await new Promise((r) => setTimeout(r, 30));

      assert.equal("channelPort" in sandbox, false, "channelPort no debe exponerse en window");
      assert.equal("channelPort" in sandbox.document, false, "channelPort no debe exponerse en document");
      assert.equal(
        fallbackPosts.some((m) => m.level === "log" && m.text === "early-py-line"),
        false,
        "Salida stdout temprana debe quedar en earlyBuffer hasta init-channel"
      );

      const mc = new MessageChannel();
      const received = [];
      mc.port1.onmessage = (ev) => received.push(ev.data);
      mc.port1.start?.();

      try {
        // Nonce incorrecto ignorado
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "wrong-py-nonce" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(received.length, 0);

        // Handshake válido
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-host", action: "init-channel", nonce: "nonce-py-mc-10" },
            ports: [mc.port2]
          });
        }
        await new Promise((r) => setTimeout(r, 40));

        assert.ok(received.some((m) => m.source === "studio-ide-preview" && m.action === "channel-ready"));
        assert.ok(received.some((m) => m.level === "log" && m.text === "early-py-line"));
        assert.ok(received.every((m) => m.nonce === undefined), "Mensajes por MessageChannel no deben incluir nonce");

        // Anti-replay: window.postMessage con nonce gastado ignorado
        const prevMsgs = pyWorkers[0].messages.length;
        for (const fn of winListeners.message || []) {
          fn({
            source: sandbox.parent,
            data: { source: "studio-ide-repl", action: "eval", code: "99", nonce: "nonce-py-mc-10" }
          });
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(pyWorkers[0].messages.length, prevMsgs, "Nonce gastado en window.postMessage debe ignorarse");

        // REPL eval por channelPort sí ejecuta
        mc.port1.postMessage({ source: "studio-ide-repl", action: "eval", code: "1 + 1" });
        await new Promise((r) => setTimeout(r, 40));
        assert.ok(received.some((m) => m.level === "log" && m.text === ">>> 1 + 1"));
        assert.ok(received.some((m) => m.level === "log" && m.text === "2"));

        // Dispose por channelPort termina el Worker Python
        mc.port1.postMessage({ source: "studio-ide-host", action: "dispose" });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(pyWorkers[0].terminated, true, "dispose por MessageChannel debe terminar el Worker Python");
      } finally {
        mc.port1.close();
        mc.port2.close();
      }
    });

    test("10.3 Paridad de exportaciones en las 6 fachadas modularizadas y cero ciclos estáticos de importación", async () => {
      const [
        providersFacade,
        credStoreMod,
        quotaTrackerMod,
        sqlFacade,
        sqlQueryUtilsMod,
        cFacade,
        cInputGuardMod,
        cCompilerClientMod,
        ghServiceFacade,
        ghSecAuthMod,
        ghGistMod,
        ghControllerFacade,
        ghSyncUiMod,
        livePreviewFacade,
        previewConsolePanelMod
      ] = await Promise.all([
        import("../js/ai/providers.js"),
        import("../js/ai/providers/credentialsStore.js"),
        import("../js/ai/providers/quotaTracker.js"),
        import("../js/preview/sqlRunner.js"),
        import("../js/preview/sql/sqlQueryUtils.js"),
        import("../js/preview/cRunner.js"),
        import("../js/preview/c/cInputGuard.js"),
        import("../js/preview/c/cCompilerClient.js"),
        import("../js/github/githubService.js"),
        import("../js/github/service/githubSecurityAndAuth.js"),
        import("../js/github/service/githubGistService.js"),
        import("../js/github/githubController.js"),
        import("../js/github/controller/githubSyncUi.js"),
        import("../js/ui/livePreviewModal.js"),
        import("../js/ui/preview/previewConsolePanel.js")
      ]);

      // 1. providers.js
      const providerFacadeOwn = [
        "AI_PROVIDERS", "PROVIDER_SHORT_NAMES", "getProviderModels", "getModelContextWindow",
        "isAbortError", "validateApiKey", "fetchLiveFreeModels", "streamAiCompletion"
      ];
      for (const k of providerFacadeOwn) {
        assert.ok(k in providersFacade, `providers.js debe exportar ${k}`);
      }
      const credReexports = [
        "clearApiKey", "exportKeysBundle", "getAiContextBudget", "getAiTemperature",
        "getAiThinkingSpeed", "getApiKey", "getKeyStorageMode", "getSavedModel",
        "getSavedProviderId", "getSyncCredentialsBackupPayload", "getThinkingBudget",
        "hasStoredCredentials", "importKeysBundle", "notifyCredentialsUpdated",
        "saveApiKey", "saveModel", "saveProviderId", "setAiContextBudget",
        "setAiTemperature", "setAiThinkingSpeed", "setKeyStorageMode", "syncCredentialsBackup"
      ];
      for (const k of credReexports) {
        assert.equal(providersFacade[k], credStoreMod[k], `providers.js -> credentialsStore.js: ${k}`);
      }
      const quotaReexports = [
        "evaluateQuotaRecord", "formatQuotaResetLabel", "getNextOfficialQuotaResetAt",
        "getProviderLocalUsage", "getProviderQuotaStatus", "getUtcDayKey",
        "parseRateLimitResetDurationMs", "recordProviderLocalUsage", "recordProviderRateLimitFromResponse"
      ];
      for (const k of quotaReexports) {
        assert.equal(providersFacade[k], quotaTrackerMod[k], `providers.js -> quotaTracker.js: ${k}`);
      }

      // 2. sqlRunner.js
      assert.equal(typeof sqlFacade.buildSqlRunnerPreview, "function");
      const sqlReexports = [
        "escapeCsvField", "convertResultsToCsv", "stripSqlCommentsSafe",
        "hasMultipleSqlStatements", "splitSqlStatementsWithLines", "serializeSqlCellForJson",
        "convertResultsToJson", "isWithSelectStatement", "isSelectQuery", "hasLimitClause",
        "applySqlPagination", "buildCountQuery", "getSqlHistoryKey",
        "loadSqlQueryHistory", "saveSqlQueryHistoryEntry"
      ];
      for (const k of sqlReexports) {
        assert.equal(sqlFacade[k], sqlQueryUtilsMod[k], `sqlRunner.js -> sqlQueryUtils.js: ${k}`);
      }

      // 3. cRunner.js
      assert.equal(typeof cFacade.mountCRunnerView, "function");
      const cGuardReexports = [
        "WAIT_INPUT_MARKER", "hasMainFunction", "sanitizeLoopOutput", "extractNewOutputDelta",
        "trimInitialMenuOutput", "trimPrematureMenuRepeat", "createTerminalHistory",
        "injectInteractiveInputGuard", "parseGccErrors", "getCStdinHistoryKey",
        "loadCStdinHistory", "saveCStdinHistoryEntry"
      ];
      for (const k of cGuardReexports) {
        assert.equal(cFacade[k], cInputGuardMod[k], `cRunner.js -> cInputGuard.js: ${k}`);
      }
      const cClientReexports = [
        "COMPILER_MODES", "buildWandboxPayload", "buildClangWasmPayload", "clearWandboxResultCache",
        "selectAutoCompilerEngine", "compileAndRunWithFallback", "isRetryableWandboxError",
        "compileAndRunWandboxWithRetry", "compileAndRunWandbox"
      ];
      for (const k of cClientReexports) {
        assert.equal(cFacade[k], cCompilerClientMod[k], `cRunner.js -> cCompilerClient.js: ${k}`);
      }

      // 4. githubService.js
      for (const k of ["fetchUserRepositories", "fetchRepositoryBranches", "fetchRepoBranches", "pushAtomicCommit", "fetchFileContentAtRef"]) {
        assert.equal(typeof ghServiceFacade[k], "function", `githubService.js debe exportar ${k}`);
      }
      const ghSecReexports = [
        "clearGithubToken", "fetchGithubUser", "getCachedGithubUserLogin", "getCachedUserRepositories",
        "getGithubToken", "isValidGithubRepoSegment", "parseRepoFullName", "RemoteAheadError",
        "saveGithubToken", "scanEntriesForSecrets", "SecretLeakError", "toSafeGithubHtmlUrl", "verifyGithubToken"
      ];
      for (const k of ghSecReexports) {
        assert.equal(ghServiceFacade[k], ghSecAuthMod[k], `githubService.js -> githubSecurityAndAuth.js: ${k}`);
      }
      const ghGistReexports = [
        "fetchGistBackupContent", "fetchUserGistBackups", "parseGistIdInput",
        "resolveGistIdInput", "saveProjectToGist"
      ];
      for (const k of ghGistReexports) {
        assert.equal(ghServiceFacade[k], ghGistMod[k], `githubService.js -> githubGistService.js: ${k}`);
      }

      // 5. githubController.js + githubSyncUi.js
      assert.equal(typeof ghControllerFacade.initGithubController, "function");
      assert.ok(ghSyncUiMod.CHANGE_STATUS_MAP && typeof ghSyncUiMod.renderPendingChangesList === "function");

      // 6. livePreviewModal.js + previewConsolePanel.js
      assert.equal(typeof livePreviewFacade.initLivePreviewModal, "function");
      assert.equal(typeof livePreviewFacade.bundleHtmlWithFolderAssets, "function");
      assert.equal(typeof previewConsolePanelMod.createPreviewConsolePanel, "function");
      assert.equal(typeof previewConsolePanelMod.formatSafeConsoleText, "function");

      // 7. Grafo estático de dependencias bajo js/ libre de ciclos
      const jsRoot = path.join(ROOT_DIR, "js");
      const allJsFiles = [];
      function walkJs(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walkJs(full);
          else if (entry.name.endsWith(".js")) allJsFiles.push(full);
        }
      }
      walkJs(jsRoot);

      const graph = new Map();
      for (const filePath of allJsFiles) {
        const src = fs.readFileSync(filePath, "utf8");
        const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "module" });
        const deps = [];
        for (const node of ast.body) {
          if (
            (node.type === "ImportDeclaration" ||
              node.type === "ExportAllDeclaration" ||
              node.type === "ExportNamedDeclaration") &&
            node.source &&
            typeof node.source.value === "string" &&
            node.source.value.startsWith(".")
          ) {
            deps.push(path.resolve(path.dirname(filePath), node.source.value));
          }
        }
        graph.set(filePath, deps);
      }

      const state = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
      const cycles = [];
      const stack = [];
      function dfs(node) {
        state.set(node, 1);
        stack.push(node);
        for (const dep of graph.get(node) || []) {
          const depState = state.get(dep);
          if (depState === 1) {
            const idx = stack.indexOf(dep);
            cycles.push(stack.slice(idx).concat(dep).map((p) => path.relative(ROOT_DIR, p)));
          } else if (!depState && graph.has(dep)) {
            dfs(dep);
          }
        }
        stack.pop();
        state.set(node, 2);
      }
      for (const filePath of graph.keys()) {
        if (!state.get(filePath)) dfs(filePath);
      }
      assert.deepEqual(cycles, [], `Se detectaron ciclos de importación estática: ${JSON.stringify(cycles)}`);
    });
  });
});
