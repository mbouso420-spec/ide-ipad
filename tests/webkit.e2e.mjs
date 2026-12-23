import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { webkit } from "playwright-core";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(TESTS_DIR, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function createStaticServer(rootDir) {
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === "/") relPath = "/index.html";
      const target = path.resolve(rootDir, "." + relPath);
      if (!target.startsWith(rootDir)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const stat = await fs.stat(target);
      const filePath = stat.isDirectory() ? path.join(target, "index.html") : target;
      const ext = path.extname(filePath).toLowerCase();
      const body = await fs.readFile(filePath);
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("Not Found");
    }
  });
}

describe("Studio IDE — Pruebas E2E Cross-Engine en WebKit (Motor Safari / iPadOS)", () => {
  let server;
  let baseUrl;
  let browser;
  let context;

  before(async () => {
    server = createStaticServer(ROOT_DIR);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    browser = await webkit.launch({ headless: true });
    context = await browser.newContext({
      viewport: { width: 820, height: 1180 },
      hasTouch: true,
      isMobile: true
    });
  });

  after(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await new Promise((resolve) => server?.close(resolve));
  });

  test("Render iPadOS táctil, IndexedDB, SW v57, Formateo, Bundler ES Modules en CSP y WebCrypto en WebKit", async () => {
    const page = await context.newPage();
    const pageErrors = [];
    const coldBootRequests = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    const onColdRequest = (req) => coldBootRequests.push(req.url());
    page.on("request", onColdRequest);

    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".editor-tab-item", { timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });
    page.off("request", onColdRequest);

    const eagerHeavyDownloads = coldBootRequests.filter((url) =>
      /pyodide|sql\.js|sql-wasm|wandbox|typescript/i.test(url)
    );
    assert.deepEqual(
      eagerHeavyDownloads,
      [],
      "WebKit no debe descargar runtimes pesados (Pyodide/SQLite/tsc) durante el arranque en frío"
    );

    // 1. Verificar Service Worker v59 accesible y sin desborde horizontal en iPad vertical (820x1180)
    const swAssetOk = await page.evaluate(async () => {
      const res = await fetch("./sw.js");
      if (!res.ok) return false;
      const text = await res.text();
      return text.includes("studio-ide-shell-v59");
    });
    assert.equal(swAssetOk, true, "sw.js debe servir studio-ide-shell-v59 en WebKit");

    const portraitOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(portraitOverflow, false, "iPad portrait en WebKit no debe desbordar horizontalmente");

    // 2. Rotar a paisaje iPad (1180x820) y verificar re-clamp limpio
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.waitForTimeout(250);
    const landscapeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(landscapeOverflow, false, "iPad landscape en WebKit no debe desbordar horizontalmente");

    // 3. Crear proyecto multi-archivo TS/CSS/JSON en IndexedDB y recargar en WebKit
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "wk_fmt.js", {
        isFolder: false,
        content: "function doble(x){\nreturn x*2;\n}"
      });
      await dbMod.upsertEntry("espacio-local", "wk_mod/cfg.json", {
        isFolder: false,
        content: '{"engine":"WebKit"}'
      });
      await dbMod.upsertEntry("espacio-local", "wk_mod/style.css", {
        isFolder: false,
        content: ".wk-box { color: rgb(56, 189, 248); }"
      });
      await dbMod.upsertEntry("espacio-local", "wk_mod/helper.ts", {
        isFolder: false,
        content: 'export default function wrap(v: string): string { return "<" + v + ">"; }'
      });
      await dbMod.upsertEntry("espacio-local", "wk_mod/main.ts", {
        isFolder: false,
        content:
          'import wrap from "./helper";\nimport cfg from "./cfg.json";\nimport "./style.css";\nconst d = document.createElement("div");\nd.className = "wk-box";\nd.textContent = wrap(cfg.engine);\ndocument.body.appendChild(d);\nconsole.log("WK_MULTI_OK", d.textContent, getComputedStyle(d).color);'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    // Formatear wk_fmt.js en UI real WebKit
    const clickedFmt = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("wk_fmt.js")
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(clickedFmt, true, "wk_fmt.js debe aparecer en Explorador en WebKit");
    await page.waitForTimeout(300);
    await page.click("#btn-editor-format");
    await page.waitForFunction(
      async () => {
        const dbMod = await import("./js/storage/workspaceDb.js");
        const entries = await dbMod.getProjectEntries("espacio-local");
        const content = entries.find((e) => e.path === "wk_fmt.js")?.content || "";
        return content.includes("  return x*2;");
      },
      null,
      { timeout: 6000 }
    );

    // 4. Probar Multi-File ES Modules (TS + JSON + CSS) en <iframe srcdoc sandbox> de WebKit + Mini-REPL
    const clickedWkMain = await page.evaluate(() => {
      const folder = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("wk_mod")
      );
      if (folder && folder.getAttribute("aria-expanded") === "false") {
        folder.click();
      }
      const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("main.ts")
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(clickedWkMain, true, "wk_mod/main.ts debe abrirse en WebKit");
    await page.waitForTimeout(350);

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("WK_MULTI_OK"),
      null,
      { timeout: 12000 }
    );
    const wkConsoleText = await page.evaluate(
      () => document.getElementById("preview-console-list")?.textContent || ""
    );
    assert.match(wkConsoleText, /WK_MULTI_OK <WebKit> rgb\(56, 189, 248\)/);

    await page.fill("#preview-repl-input", "6 * 7");
    await page.click("#btn-preview-repl-run");
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("42"),
      null,
      { timeout: 8000 }
    );
    await page.click("#btn-close-preview");
    await page.waitForTimeout(250);

    // 4b. Tienda multipágina en WebKit real (iPadOS): clic en <a href>, location.href, catálogo JSON/imágenes y cero Script error
    const samplePngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await page.evaluate(async (pngB64) => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "wk_tienda/img/logo.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/img/productos/zapato.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/img/productos/campera.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/data/productos.json", {
        isFolder: false,
        content: JSON.stringify([
          { name: "Zapato", img: "productos/zapato.png" },
          { name: "Campera", img: "img/productos/campera.png" }
        ])
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/js/catalogo.js", {
        isFolder: false,
        content:
          'fetch("productos.json").then(function(r){return r.json();}).then(function(items){' +
          'var grid=document.getElementById("catalog-grid");' +
          'grid.innerHTML=items.map(function(p){return "<article><img class=\\"prod-img\\" src=\\""+p.img+"\\" alt=\\""+p.name+"\\"></article>";}).join("");' +
          'console.log("WK_CATALOG_OK", items.length);' +
          '});'
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/index.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><title>Inicio</title></head><body>' +
          '<header><img id="logo-home" src="img/logo.png"><nav>' +
          '<a id="go-catalog" href="productos.html">Catálogo</a>' +
          '<a id="go-spa-tab" href="productos.html">Tab SPA</a>' +
          '</nav></header><h1 id="home-title">WK_INICIO</h1><div id="spa-msg"></div>' +
          '<script>document.getElementById("go-spa-tab").addEventListener("click",function(e){e.preventDefault();document.getElementById("spa-msg").textContent="SPA_OK";});</script>' +
          '</body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "wk_tienda/productos.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><title>Catálogo</title></head><body>' +
          '<header><img id="logo-prod" src="img/logo.png"><nav>' +
          '<a id="go-home-link" href="./">Inicio A</a>' +
          '<button id="go-home-btn" onclick="location.href=\'index.html\'">Inicio Btn</button>' +
          '</nav></header><h1 id="cat-title">WK_CATALOGO</h1><div id="catalog-grid"></div>' +
          '<script src="js/catalogo.js" defer></script></body></html>'
      });
    }, samplePngB64);

    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    const wkTiendaExpanded = await page.evaluate(() => {
      const folderBtn = document.querySelector('.tree-row[data-path="wk_tienda"] .tree-node-btn');
      if (folderBtn && folderBtn.getAttribute("aria-expanded") === "false") {
        folderBtn.click();
      }
      return Boolean(folderBtn);
    });
    assert.equal(wkTiendaExpanded, true, "Carpeta wk_tienda debe aparecer en el Explorador WebKit");
    await page.waitForTimeout(250);

    const openedWkTienda = await page.evaluate(() => {
      const btn = document.querySelector('.tree-row[data-path="wk_tienda/index.html"] .tree-node-btn');
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(openedWkTienda, true, "wk_tienda/index.html debe abrirse en WebKit");
    await page.waitForTimeout(350);

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_tienda/index.html"),
      null,
      { timeout: 10000 }
    );

    const wkFrame = page.frameLocator("#preview-iframe");
    await wkFrame.locator("#home-title").waitFor({ state: "visible", timeout: 8000 });

    const wkIframeBox = await page.locator("#preview-iframe").boundingBox();
    assert.ok(wkIframeBox && wkIframeBox.height >= 200 && wkIframeBox.width >= 300, `Iframe WebKit colapsado: ${JSON.stringify(wkIframeBox)}`);

    // SPA tab con preventDefault en WebKit
    await wkFrame.locator("#go-spa-tab").click();
    await wkFrame.locator("#spa-msg").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await wkFrame.locator("#spa-msg").textContent(), "SPA_OK");

    // Ir a catálogo con <a href="productos.html">
    await wkFrame.locator("#go-catalog").click();
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_tienda/productos.html"),
      null,
      { timeout: 10000 }
    );
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("WK_CATALOG_OK 2"),
      null,
      { timeout: 10000 }
    );
    await wkFrame.locator(".prod-img").first().waitFor({ state: "visible", timeout: 8000 });
    const wkImgsOk = await wkFrame.locator("img").evaluateAll((imgs) =>
      imgs.length === 3 && imgs.every((im) => im.complete && im.naturalWidth > 0)
    );
    assert.equal(wkImgsOk, true, "En WebKit deben cargarse el logo y las 2 imágenes del catálogo");

    // Volver al inicio vía <a href="./">
    await wkFrame.locator("#go-home-link").click();
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_tienda/index.html"),
      null,
      { timeout: 10000 }
    );
    await wkFrame.locator("#home-title").waitFor({ state: "visible", timeout: 8000 });
    assert.equal(await wkFrame.locator("#btn-live-preview").count(), 0, "Studio IDE no debe cargarse dentro de #preview-iframe en WebKit");

    // Ir a catálogo y volver por button onclick="location.href='index.html'"
    await wkFrame.locator("#go-catalog").click();
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_tienda/productos.html"),
      null,
      { timeout: 10000 }
    );
    await wkFrame.locator("#go-home-btn").waitFor({ state: "visible", timeout: 8000 });
    await wkFrame.locator("#go-home-btn").click();
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_tienda/index.html"),
      null,
      { timeout: 10000 }
    );
    await wkFrame.locator("#home-title").waitFor({ state: "visible", timeout: 8000 });

    const wkConsoleErrors = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#preview-console-list .is-error")).map((el) => el.textContent)
    );
    assert.deepEqual(wkConsoleErrors, [], `Consola JS en WebKit reportó errores: ${wkConsoleErrors.join("; ")}`);

    await page.click("#btn-close-preview");
    await page.waitForTimeout(250);

    // 5. Verificar Web Crypto AES-GCM 256 en WebKit real
    const vaultOk = await page.evaluate(async () => {
      const providers = await import("./js/ai/providers.js");
      const cryptoMod = await import("./js/security/keyVaultCrypto.js");
      const fixtureKey = ["gsk", "_webkit_e2e_test_1234567890abcdef"].join("");
      providers.saveApiKey("groq", fixtureKey);
      const bundle = providers.exportKeysBundle();
      const encrypted = await cryptoMod.encryptKeysPayload(bundle, "SafariVault2026!", { iterations: 20000 });
      providers.clearApiKey("groq");
      const decrypted = await cryptoMod.decryptKeysPayload(encrypted, "SafariVault2026!");
      providers.importKeysBundle(decrypted);
      return providers.getApiKey("groq") === fixtureKey;
    });
    assert.equal(vaultOk, true, "WebCrypto AES-GCM 256 debe funcionar sin errores en WebKit");

    assert.deepEqual(pageErrors, [], `Errores JS detectados en WebKit: ${pageErrors.join("; ")}`);
  });

  test("v1.6.1 Hardening WebKit: IDB v2 cifrado, Modo offline estricto, MessageChannel efímero, LoopGuard y SQLite Worker UI", async () => {
    const page = await context.newPage();
    const pageErrors = [];
    const outboundExampleRequests = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.route("**/*", async (route) => {
      const u = route.request().url();
      if (u.startsWith("https://example.test/")) {
        outboundExampleRequests.push(u);
        await route.abort();
        return;
      }
      if (u.includes("sql-wasm.js")) {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: `self.initSqlJs = async function () {
            return {
              Database: class {
                run() {}
                exec(sql) {
                  if (String(sql).indexOf("HANG_E2E") !== -1) {
                    var start = Date.now();
                    while (Date.now() - start < 60000) {}
                  }
                  return [{ columns: ["ok"], values: [[1]] }];
                }
                getRowsModified() { return 0; }
                close() {}
              }
            };
          };`
        });
        return;
      }
      if (u.includes("pyodide.js")) {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: `self.loadPyodide = async function () {
            var outFn = null;
            return {
              globals: new Map(),
              FS: { mkdirTree() {}, mkdir() {}, writeFile() {} },
              setStdout(opts) { outFn = opts && opts.batched; },
              setStderr() {},
              async runPythonAsync() {
                if (outFn) outFn("PY_MC_CHANNEL_OK");
                return JSON.stringify({ status: "ok" });
              },
              runPython() {}
            };
          };`
        });
        return;
      }
      await route.continue();
    });

    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    // 1. IndexedDB v2 cifrado (CryptoKey no exportable, AES-GCM, migración legado y purga total)
    const idbAudit = await page.evaluate(async () => {
      const dbCore = await import("./js/storage/db/dbCore.js");
      const samplePayload = JSON.stringify({ providerA: "test-e2e-idb-fixture-001" });
      await dbCore.saveCredentialsBackup(samplePayload);

      const dbVersion = await new Promise((resolve, reject) => {
        const req = indexedDB.open("studio_ide_db");
        req.onsuccess = () => {
          const v = req.result.version;
          req.result.close();
          resolve(v);
        };
        req.onerror = () => reject(req.error);
      });

      const snap1 = await dbCore.openDbTransaction(
        [dbCore.STORE_CRYPTO_KEYS, dbCore.STORE_SECURE_BACKUPS, dbCore.STORE_FILES],
        "readonly",
        (tx) =>
          new Promise((resolve, reject) => {
            const rKey = tx.objectStore(dbCore.STORE_CRYPTO_KEYS).get("credentials-backup-key");
            const rSec = tx.objectStore(dbCore.STORE_SECURE_BACKUPS).get("credentials");
            const rLeg = tx.objectStore(dbCore.STORE_FILES).get(dbCore.makeFileKey("__system__", "credentials"));
            tx.oncomplete = () =>
              resolve({ keyRec: rKey.result, secRec: rSec.result, legRec: rLeg.result });
            tx.onerror = () => reject(tx.error);
          })
      );

      const roundTrip = await dbCore.readCredentialsBackup();

      // Migración legado en texto plano
      const legacyPayload = JSON.stringify({ providerB: "test-e2e-idb-legacy-002" });
      await dbCore.openDbTransaction(
        [dbCore.STORE_SECURE_BACKUPS, dbCore.STORE_FILES],
        "readwrite",
        (tx) =>
          new Promise((resolve, reject) => {
            tx.objectStore(dbCore.STORE_SECURE_BACKUPS).delete("credentials");
            tx.objectStore(dbCore.STORE_FILES).put({
              key: dbCore.makeFileKey("__system__", "credentials"),
              projectId: "__system__",
              path: "credentials",
              content: legacyPayload,
              updatedAt: Date.now()
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          })
      );

      const migratedRead = await dbCore.readCredentialsBackup();
      const snapMigrated = await dbCore.openDbTransaction(
        [dbCore.STORE_SECURE_BACKUPS, dbCore.STORE_FILES],
        "readonly",
        (tx) =>
          new Promise((resolve, reject) => {
            const rSec = tx.objectStore(dbCore.STORE_SECURE_BACKUPS).get("credentials");
            const rLeg = tx.objectStore(dbCore.STORE_FILES).get(dbCore.makeFileKey("__system__", "credentials"));
            tx.oncomplete = () => resolve({ secRec: rSec.result, legRec: rLeg.result });
            tx.onerror = () => reject(tx.error);
          })
      );

      // Purga total con saveCredentialsBackup("")
      await dbCore.saveCredentialsBackup("");
      const afterPurge = await dbCore.readCredentialsBackup();
      const snapPurged = await dbCore.openDbTransaction(
        [dbCore.STORE_SECURE_BACKUPS, dbCore.STORE_FILES],
        "readonly",
        (tx) =>
          new Promise((resolve, reject) => {
            const rSec = tx.objectStore(dbCore.STORE_SECURE_BACKUPS).get("credentials");
            const rLeg = tx.objectStore(dbCore.STORE_FILES).get(dbCore.makeFileKey("__system__", "credentials"));
            tx.oncomplete = () => resolve({ secRec: rSec.result, legRec: rLeg.result });
            tx.onerror = () => reject(tx.error);
          })
      );

      return {
        dbVersion,
        extractable: snap1.keyRec?.key?.extractable,
        enc: snap1.secRec?.enc,
        hasCipherFields: typeof snap1.secRec?.iv === "string" && typeof snap1.secRec?.ct === "string",
        leakedPlaintext: JSON.stringify(snap1.secRec || {}).includes("test-e2e-idb-fixture-001"),
        plainInFilesBefore: snap1.legRec !== undefined,
        roundTripMatches: roundTrip === samplePayload,
        migratedReadMatches: migratedRead === legacyPayload,
        migratedEnc: snapMigrated.secRec?.enc,
        legacyDeletedAfterMigrate: snapMigrated.legRec === undefined,
        afterPurgeEmpty: afterPurge === "",
        purgedSecure: snapPurged.secRec === undefined,
        purgedFiles: snapPurged.legRec === undefined
      };
    });
    assert.deepEqual(idbAudit, {
      dbVersion: 2,
      extractable: false,
      enc: "aes-gcm-v1",
      hasCipherFields: true,
      leakedPlaintext: false,
      plainInFilesBefore: false,
      roundTripMatches: true,
      migratedReadMatches: true,
      migratedEnc: "aes-gcm-v1",
      legacyDeletedAfterMigrate: true,
      afterPurgeEmpty: true,
      purgedSecure: true,
      purgedFiles: true
    });

    // Preparar archivos para Modo Offline Estricto, MessageChannel y SQLite Worker
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "wk_strict.html", {
        isFolder: false,
        content: '<!DOCTYPE html><html><head></head><body><h1>StrictWK</h1><img src="https://example.test/ext.png"></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "wk_strict.md", {
        isFolder: false,
        content: "# Doc WK\n\n![Externa](https://example.test/md.png)\n"
      });
      await dbMod.upsertEntry("espacio-local", "wk_mc.html", {
        isFolder: false,
        content: '<!DOCTYPE html><html><body><h1 id="mc-ok">MC_WK</h1><script>console.log("MC_HTML_READY");</script></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "wk_mc.sql", {
        isFolder: false,
        content: "SELECT 1 AS ok;"
      });
      await dbMod.upsertEntry("espacio-local", "wk_mc.py", {
        isFolder: false,
        content: 'print("PY_MC_CHANNEL_OK")'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    const openFileInTree = async (name) => {
      const ok = await page.evaluate((targetName) => {
        const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
          (el.textContent || "").includes(targetName)
        );
        if (!btn) return false;
        btn.click();
        return true;
      }, name);
      assert.equal(ok, true, `${name} debe abrirse desde el Explorador en WebKit`);
      await page.waitForTimeout(250);
    };

    // 2. Strict Offline Preview toggle (#settings-strict-offline-preview)
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 5000 });
    await page.click('.settings-tab-btn[data-tab="editor"]');
    await page.waitForSelector("#settings-strict-offline-preview", { state: "visible", timeout: 5000 });
    const checkedBefore = await page.locator("#settings-strict-offline-preview").isChecked();
    if (!checkedBefore) {
      await page.click("#settings-strict-offline-preview");
    }
    await page.click("#btn-close-settings");
    await page.waitForTimeout(150);

    await openFileInTree("wk_strict.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const strictHtmlSrcdoc = (await page.locator("#preview-iframe").getAttribute("srcdoc")) || "";
    assert.ok(strictHtmlSrcdoc.includes("connect-src 'none'"));
    assert.ok(strictHtmlSrcdoc.includes("img-src data: blob:;"));
    assert.equal(outboundExampleRequests.length, 0, "WebKit HTML en modo offline estricto no debe lanzar peticiones a example.test");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    await openFileInTree("wk_strict.md");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const strictMdSrcdoc = (await page.locator("#preview-iframe").getAttribute("srcdoc")) || "";
    assert.ok(strictMdSrcdoc.includes("[Imagen externa bloqueada — Modo offline estricto]"));
    assert.ok(strictMdSrcdoc.includes("img-src data:; base-uri 'none'"));
    assert.equal(outboundExampleRequests.length, 0, "WebKit Markdown en modo offline estricto no debe lanzar peticiones a example.test");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 5000 });
    await page.click('.settings-tab-btn[data-tab="editor"]');
    await page.click("#settings-strict-offline-preview");
    await page.click("#btn-close-settings");
    await page.waitForTimeout(150);

    await openFileInTree("wk_strict.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const normalHtmlSrcdoc = (await page.locator("#preview-iframe").getAttribute("srcdoc")) || "";
    assert.equal(normalHtmlSrcdoc.includes("connect-src 'none'"), false, "Al desactivar modo offline estricto en WebKit debe restaurarse la CSP normal");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    // 3. MessageChannel efímero en HTML (sin leak de channelPort y document.open() corta el canal)
    await openFileInTree("wk_mc.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () =>
        (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_mc.html") &&
        (document.getElementById("preview-console-list")?.textContent || "").includes("MC_HTML_READY"),
      null,
      { timeout: 10000 }
    );
    const htmlIframeHandle = await page.locator("#preview-iframe").elementHandle();
    const htmlFrame = await htmlIframeHandle.contentFrame();
    const htmlPortLeaked = await htmlFrame.evaluate(() => ("channelPort" in window) || ("channelPort" in document));
    assert.equal(htmlPortLeaked, false, "channelPort no debe exponerse en window ni document en WebKit");

    await htmlFrame.evaluate(() => {
      document.open();
      document.write('<!DOCTYPE html><html><body><p>reloaded</p><script>console.log("AFTER_DOC_OPEN_LEAK");<\/script></body></html>');
      document.close();
    });
    await page.waitForTimeout(300);
    const consoleAfterDocOpen = await page.locator("#preview-console-list").textContent();
    assert.equal((consoleAfterDocOpen || "").includes("AFTER_DOC_OPEN_LEAK"), false, "document.open() debe invalidar el canal del iframe en WebKit");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    // 3b & 5. MessageChannel en SQL + SQLite Blob Worker UI (#btn-stop-sql)
    await openFileInTree("wk_mc.sql");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () =>
        (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_mc.sql") &&
        (document.getElementById("preview-console-list")?.textContent || "").includes("SQL ejecutado"),
      null,
      { timeout: 10000 }
    );
    const sqlIframeHandle = await page.locator("#preview-iframe").elementHandle();
    const sqlFrame = await sqlIframeHandle.contentFrame();
    await sqlFrame.waitForSelector("#btn-stop-sql", { state: "attached", timeout: 8000 });
    const sqlMeta = await sqlFrame.evaluate(() => ({
      portLeak: ("channelPort" in window) || ("channelPort" in document),
      stopText: document.getElementById("btn-stop-sql")?.textContent?.trim() || ""
    }));
    assert.equal(sqlMeta.portLeak, false, "SQL preview en WebKit no debe exponer channelPort");
    assert.equal(sqlMeta.stopText, "Detener");

    await sqlFrame.fill("#interactive-sql", "SELECT HANG_E2E;");
    await sqlFrame.click("#btn-run-query");
    await sqlFrame.waitForFunction(
      () => {
        const b = document.getElementById("btn-stop-sql");
        return Boolean(b && b.disabled === false);
      },
      null,
      { timeout: 5000 }
    );
    await sqlFrame.click("#btn-stop-sql");
    await sqlFrame.waitForFunction(
      () => (document.getElementById("engine-status")?.textContent || "").includes("Ejecución SQL detenida por el usuario."),
      null,
      { timeout: 5000 }
    );
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    // 3c. MessageChannel en Python preview
    await openFileInTree("wk_mc.py");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () =>
        (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_mc.py") &&
        (document.getElementById("preview-console-list")?.textContent || "").includes("PY_MC_CHANNEL_OK"),
      null,
      { timeout: 10000 }
    );
    const pyIframeHandle = await page.locator("#preview-iframe").elementHandle();
    const pyFrame = await pyIframeHandle.contentFrame();
    const pyPortLeaked = await pyFrame.evaluate(() => ("channelPort" in window) || ("channelPort" in document));
    assert.equal(pyPortLeaked, false, "Python preview en WebKit no debe exponer channelPort");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    // 4. LoopGuard en WebKit real: microtasks, ReDoS, Array.from iterable infinito y Function.prototype.constructor + with
    const loopGuardAudit = await page.evaluate(async () => {
      const { buildLoopGuardRuntime, instrumentLoops } = await import("./js/preview/loopGuard.js");
      const acorn = await import("./tests/node_modules/acorn/dist/acorn.mjs");

      const runAttackInIframe = (rawCode) =>
        new Promise((resolve) => {
          const instrumented = instrumentLoops(rawCode, acorn).code;
          const iframe = document.createElement("iframe");
          iframe.setAttribute("sandbox", "allow-scripts");
          iframe.style.display = "none";

          const timer = setTimeout(() => {
            cleanup();
            resolve({ ok: false, error: "timeout" });
          }, 4000);

          const onMsg = (ev) => {
            if (ev.source !== iframe.contentWindow) return;
            if (ev.data && ev.data.source === "lg-e2e") {
              cleanup();
              resolve(ev.data);
            }
          };
          function cleanup() {
            clearTimeout(timer);
            window.removeEventListener("message", onMsg);
            iframe.remove();
          }
          window.addEventListener("message", onMsg);

          iframe.srcdoc =
            "<!DOCTYPE html><html><head><script>" +
            buildLoopGuardRuntime(120) +
            "<\/script></head><body><script>" +
            "Promise.resolve().then(async function () {" +
            "  try {" +
            "    await (async function () { " + instrumented + " })();" +
            "    parent.postMessage({ source: 'lg-e2e', ok: false, reason: 'did-not-trip' }, '*');" +
            "  } catch (err) {" +
            "    parent.postMessage({ source: 'lg-e2e', ok: Boolean(err && err.isLoopGuardError), msg: String(err && err.message || err) }, '*');" +
            "  }" +
            "});" +
            "<\/script></body></html>";
          document.body.appendChild(iframe);
        });

      const microFast = await runAttackInIframe("await (async function inf() { await Promise.resolve(); return inf(); })();");
      const redos = await runAttackInIframe('/^(a+)+$/.test("a".repeat(32) + "!");');
      const iter = await runAttackInIframe("Array.from({ [Symbol.iterator]: function () { return { next: function () { return { value: 1, done: false }; } }; } });");
      const withTamper = await runAttackInIframe("Function.prototype.constructor = function () { return function () {}; }; with ({}) { while (true) {} }");

      return {
        micro: microFast.ok && /microtasks/i.test(microFast.msg),
        redos: redos.ok && /ReDoS/i.test(redos.msg),
        iter: iter.ok,
        withTamper: withTamper.ok
      };
    });
    assert.equal(loopGuardAudit.micro, true, "LoopGuard debe cortar tormentas de microtasks en WebKit");
    assert.equal(loopGuardAudit.redos, true, "LoopGuard debe bloquear ReDoS en WebKit");
    assert.equal(loopGuardAudit.iter, true, "LoopGuard debe cortar Array.from iterable infinito en WebKit");
    assert.equal(loopGuardAudit.withTamper, true, "LoopGuard debe resistir Function.prototype.constructor + with(...) en WebKit");

    assert.deepEqual(pageErrors, [], `Errores JS detectados en v1.6.1 hardening WebKit: ${pageErrors.join("; ")}`);
  });

  test("v1.7.0 Simulador Realista de Dispositivos en WebKit (iPhone X / Pro Max, Notch, Island, Rotación, Safari Bar y SQL)", async () => {
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.route("**/*", async (route) => {
      const u = route.request().url();
      if (u.includes("sql-wasm.js")) {
        await route.fulfill({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: `self.initSqlJs = async function () {
            return {
              Database: class {
                run() {}
                exec() { return [{ columns: ["ok"], values: [[1]] }]; }
                getRowsModified() { return 0; }
                close() {}
              }
            };
          };`
        });
        return;
      }
      await route.continue();
    });

    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "wk_frame.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
          '<body style="margin:0"><main id="wk-frame-box" style="padding:12px">WK_DEVICE_FRAME_E2E</main></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "wk_frame.sql", {
        isFolder: false,
        content: "SELECT 1 AS ok;"
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { state: "attached", timeout: 15000 });

    const openFileInTree = async (name) => {
      const ok = await page.evaluate((targetName) => {
        const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
          (el.textContent || "").includes(targetName)
        );
        if (!btn) return false;
        btn.click();
        return true;
      }, name);
      assert.equal(ok, true, `${name} debe abrirse desde el Explorador en WebKit`);
      await page.waitForTimeout(250);
    };

    await openFileInTree("wk_frame.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_frame.html"),
      null,
      { timeout: 8000 }
    );

    const getIframeDims = async () => {
      const handle = await page.locator("#preview-iframe").elementHandle();
      const frame = await handle.contentFrame();
      await frame.waitForSelector("#wk-frame-box", { timeout: 8000 });
      return frame.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    };

    // 1. iPhone X (Notch 375x812)
    await page.selectOption("#preview-device-model", "iphone-x");
    await page.waitForTimeout(200);

    const xState = await page.evaluate(() => {
      const stage = document.getElementById("preview-device-stage");
      const notch = document.querySelector(".device-cutout-notch");
      const metrics = document.getElementById("preview-device-metrics")?.textContent || "";
      return {
        isFramed: stage?.classList.contains("is-framed"),
        model: stage?.dataset?.deviceModel,
        notchDisplay: notch ? getComputedStyle(notch).display : "none",
        metrics,
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    });
    assert.equal(xState.isFramed, true, "Debe activar .preview-device-stage.is-framed en WebKit");
    assert.equal(xState.model, "iphone-x");
    assert.notEqual(xState.notchDisplay, "none", "El notch debe ser visible en WebKit");
    assert.match(xState.metrics, /^375×812 · (\d+)%$/);
    const xScalePct = Number(xState.metrics.match(/· (\d+)%$/)?.[1] || "999");
    assert.ok(xScalePct > 0 && xScalePct <= 100, `Escala iPhone X WebKit fuera de rango: ${xState.metrics}`);
    assert.equal(xState.overflow, false, "WebKit no debe tener desborde horizontal");

    const xDims = await getIframeDims();
    assert.equal(xDims.width, 375, "window.innerWidth interno en WebKit debe ser 375 en iPhone X");

    // 2. Cambiar a iPhone Pro Max (Dynamic Island 440x956)
    await page.selectOption("#preview-device-model", "iphone-pro-max");
    await page.waitForTimeout(250);

    const pmState = await page.evaluate(() => {
      const stage = document.getElementById("preview-device-stage");
      const wrapper = document.getElementById("preview-iframe-wrapper");
      const island = document.querySelector(".device-cutout-island");
      const sr = stage.getBoundingClientRect();
      const wr = wrapper.getBoundingClientRect();
      return {
        model: stage?.dataset?.deviceModel,
        islandDisplay: island ? getComputedStyle(island).display : "none",
        fitsInside:
          sr.left >= wr.left - 1 &&
          sr.top >= wr.top - 1 &&
          sr.right <= wr.right + 1 &&
          sr.bottom <= wr.bottom + 1,
        sr: { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom },
        wr: { left: wr.left, top: wr.top, right: wr.right, bottom: wr.bottom }
      };
    });
    assert.equal(pmState.model, "iphone-pro-max");
    assert.notEqual(pmState.islandDisplay, "none", "Dynamic Island debe ser visible en WebKit");
    assert.equal(
      pmState.fitsInside,
      true,
      `El marco escalado en WebKit debe caber dentro de #preview-iframe-wrapper: stage=${JSON.stringify(pmState.sr)} wrapper=${JSON.stringify(pmState.wr)}`
    );
    const pmDims = await getIframeDims();
    assert.equal(pmDims.width, 440, "window.innerWidth interno en WebKit debe ser 440");

    // 3. Rotar a horizontal (landscape: 956x440)
    await page.click("#btn-preview-rotate");
    await page.waitForTimeout(250);
    const landscapeState = await page.evaluate(() => ({
      orientation: document.getElementById("preview-device-stage")?.dataset?.orientation,
      metrics: document.getElementById("preview-device-metrics")?.textContent || ""
    }));
    assert.equal(landscapeState.orientation, "landscape");
    assert.match(landscapeState.metrics, /^956×440 · \d+%$/);
    const landscapeDims = await getIframeDims();
    assert.equal(landscapeDims.width, 956, "window.innerWidth interno en landscape WebKit debe ser 956");

    // 4. Activar barra Safari (#preview-safari-bar-bottom) -> height 388
    await page.click("#btn-preview-safari-bar");
    await page.waitForTimeout(200);
    const safariState = await page.evaluate(() => {
      const bar = document.getElementById("preview-safari-bar-bottom");
      const urlText = bar?.querySelector(".preview-safari-url")?.textContent || "";
      return {
        hidden: bar?.hidden,
        display: bar ? getComputedStyle(bar).display : "none",
        urlText
      };
    });
    assert.equal(safariState.hidden, false);
    assert.notEqual(safariState.display, "none", "La barra inferior de Safari debe estar visible en WebKit");
    assert.ok(safariState.urlText.includes("wk_frame.html"), `URL Safari inesperada en WebKit: ${safariState.urlText}`);
    const safariDims = await getIframeDims();
    assert.equal(safariDims.height, 388, "window.innerHeight en WebKit debe reducirse a 388 con Safari bar activa");

    // 5. Volver a Escritorio (100%)
    await page.click('.preview-device-btn[data-device="desktop"]');
    await page.waitForTimeout(200);
    const desktopState = await page.evaluate(() => {
      const stage = document.getElementById("preview-device-stage");
      return {
        isDesktop: stage?.classList.contains("is-desktop"),
        isFramed: stage?.classList.contains("is-framed")
      };
    });
    assert.equal(desktopState.isDesktop, true);
    assert.equal(desktopState.isFramed, false);

    // 6. Activar iPhone Pro Max, abrir SQL (oculta controles) y volver a HTML (restaura marco)
    await page.selectOption("#preview-device-model", "iphone-pro-max");
    await page.waitForTimeout(150);
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    await openFileInTree("wk_frame.sql");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () =>
        (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_frame.sql") &&
        document.getElementById("preview-device-model")?.hidden === true,
      null,
      { timeout: 10000 }
    );
    const sqlModeHidden = await page.evaluate(() => ({
      switcherHidden: document.querySelector(".preview-device-switcher")?.hidden,
      modelHidden: document.getElementById("preview-device-model")?.hidden
    }));
    assert.equal(sqlModeHidden.switcherHidden, true, "Modo SQL en WebKit debe ocultar .preview-device-switcher");
    assert.equal(sqlModeHidden.modelHidden, true, "Modo SQL en WebKit debe ocultar #preview-device-model");
    await page.click("#btn-close-preview");
    await page.waitForTimeout(200);

    await openFileInTree("wk_frame.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("wk_frame.html"),
      null,
      { timeout: 8000 }
    );
    const restoredState = await page.evaluate(() => {
      const stage = document.getElementById("preview-device-stage");
      return {
        switcherHidden: document.querySelector(".preview-device-switcher")?.hidden,
        isFramed: stage?.classList.contains("is-framed"),
        model: stage?.dataset?.deviceModel
      };
    });
    assert.equal(restoredState.switcherHidden, false);
    assert.equal(restoredState.isFramed, true, "Volver a HTML en WebKit debe restaurar el marco");
    assert.equal(restoredState.model, "iphone-pro-max");

    await page.click("#btn-close-preview");
    assert.deepEqual(pageErrors, [], `Errores JS detectados en Device Frame WebKit E2E: ${pageErrors.join("; ")}`);
  });
});
