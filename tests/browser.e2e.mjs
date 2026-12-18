import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json"
};

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return null;
}

describe("Studio IDE — Pruebas E2E Reales en Navegador (Chromium/Edge)", () => {
  let server;
  let baseUrl;
  let browser;
  let tempUserDataDir;

  before(async () => {
    const executablePath = findBrowserExecutable();
    assert.ok(executablePath, "No se encontró ningún ejecutable Chrome/Chromium/Edge en el sistema.");

    server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      const relPath = cleanUrl === "/" ? "index.html" : decodeURIComponent(cleanUrl.replace(/^\/+/, ""));
      const resolved = path.resolve(ROOT_DIR, relPath);
      if (!resolved.startsWith(ROOT_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(resolved)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const stat = fs.statSync(resolved);
      const target = stat.isDirectory() ? path.join(resolved, "index.html") : resolved;
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": "no-cache"
      });
      fs.createReadStream(target).pipe(res);
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const puppeteerPath = path.join(
      ROOT_DIR,
      "tests",
      "node_modules",
      "puppeteer-core",
      "lib",
      "puppeteer",
      "puppeteer-core.js"
    );
    const { default: puppeteer } = await import(pathToFileURL(puppeteerPath).href);

    tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-ide-e2e-"));
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      userDataDir: tempUserDataDir,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--window-size=1280,820"
      ]
    });
  });

  after(async () => {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempUserDataDir && fs.existsSync(tempUserDataDir)) {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    }
  });

  test("Arranque sin errores, IndexedDB, Service Worker, Formateo + Recarga, TS/JSX Offline + REPL y Bóveda AES-GCM", async () => {
    const page = await browser.newPage();
    const pageErrors = [];
    const coldBootRequests = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    const onColdRequest = (req) => coldBootRequests.push(req.url());
    page.on("request", onColdRequest);

    await page.setViewport({ width: 1280, height: 820 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 15000 });

    // 1. Verificar arranque completo y semilla inicial en Explorador + Editor
    await page.waitForSelector(".editor-tab-item", { timeout: 20000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });
    page.off("request", onColdRequest);

    const eagerHeavyDownloads = coldBootRequests.filter((url) =>
      /pyodide|sql\.js|sql-wasm|wandbox|typescript/i.test(url)
    );
    assert.deepEqual(
      eagerHeavyDownloads,
      [],
      "En arranque frío no debe descargarse ningún runtime pesado (Pyodide/SQLite/tsc)"
    );

    // Verificar sw.js accesible, versión v57 y API de Cache Storage activa en localhost
    const swAssetOk = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator) || !("caches" in window)) return false;
      const res = await fetch("./sw.js");
      if (!res.ok) return false;
      const text = await res.text();
      return text.includes("studio-ide-shell-v57");
    });
    assert.equal(swAssetOk, true, "sw.js debe responder HTTP 200 con studio-ide-shell-v57");

    // 2. Crear archivos E2E vía IndexedDB, recargar, abrir desde árbol, formatear y comprobar persistencia
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "e2e_demo.tsx", {
        isFolder: false,
        content:
          "const titulo: string = 'E2E TSX OK';\nconst Card = ({ txt }: { txt: string }) => <div className='card'><span>{txt}</span></div>;\nconst node = <Card txt={titulo} />;\nconsole.log(titulo, node.tagName);"
      });
      await dbMod.upsertEntry("espacio-local", "e2e_fmt.js", {
        isFolder: false,
        content: "function suma(a,b){\nreturn a+b;\n}"
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    // Abrir e2e_fmt.js desde el árbol
    const clickedFmt = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll(".tree-node-btn"));
      const target = items.find((el) => (el.textContent || "").includes("e2e_fmt.js"));
      if (!target) return false;
      target.click();
      return true;
    });
    assert.equal(clickedFmt, true, "e2e_fmt.js debe aparecer en el Explorador");
    await new Promise((r) => setTimeout(r, 400));

    // Formatear con botón #btn-editor-format y esperar autoguardado IndexedDB
    await page.click("#btn-editor-format");
    await new Promise((r) => setTimeout(r, 600));

    const formattedContent = await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      const entries = await dbMod.getProjectEntries("espacio-local");
      return entries.find((e) => e.path === "e2e_fmt.js")?.content || "";
    });
    assert.equal(formattedContent, "function suma(a,b){\n  return a+b;\n}\n");

    // Probar Deshacer (#btn-editor-undo) después de formatear en editor real
    await page.click("#btn-editor-undo");
    await new Promise((r) => setTimeout(r, 450));
    const revertedContent = await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      const entries = await dbMod.getProjectEntries("espacio-local");
      return entries.find((e) => e.path === "e2e_fmt.js")?.content || "";
    });
    assert.equal(revertedContent, "function suma(a,b){\nreturn a+b;\n}");

    // 3. Abrir e2e_demo.tsx, iniciar Live Preview offline y ejecutar expresión en el Mini-REPL
    const clickedTsx = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll(".tree-node-btn"));
      const target = items.find((el) => (el.textContent || "").includes("e2e_demo.tsx"));
      if (!target) return false;
      target.click();
      return true;
    });
    assert.equal(clickedTsx, true, "e2e_demo.tsx debe abrirse desde el Explorador");
    await new Promise((r) => setTimeout(r, 400));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => {
        const list = document.getElementById("preview-console-list");
        return list && (list.textContent || "").includes("E2E TSX OK");
      },
      { timeout: 12000 }
    );

    const previewConsoleText = await page.evaluate(
      () => document.getElementById("preview-console-list")?.textContent || ""
    );
    assert.match(previewConsoleText, /E2E TSX OK DIV/);

    // Probar Mini-REPL enviando expresión real al iframe
    await page.type("#preview-repl-input", "20 + 22");
    await page.click("#btn-preview-repl-run");
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("42"),
      { timeout: 8000 }
    );

    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 300));

    // 3b. Multi-archivo ES Modules (.ts/.json/.css) en Live Preview sin blob: ni errores CSP
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "mod_e2e/cfg.json", {
        isFolder: false,
        content: '{"brand":"StudioWeb"}'
      });
      await dbMod.upsertEntry("espacio-local", "mod_e2e/styles.css", {
        isFolder: false,
        content: ".e2e-banner { color: rgb(16, 185, 129); }"
      });
      await dbMod.upsertEntry("espacio-local", "mod_e2e/util.ts", {
        isFolder: false,
        content: 'export const SCALE = 3;\nexport default function mkTag(s: string) { return "[" + s + "]"; }'
      });
      await dbMod.upsertEntry("espacio-local", "mod_e2e/entry.ts", {
        isFolder: false,
        content:
          'import mkTag, { SCALE } from "./util.js";\nimport cfg from "./cfg.json";\nimport "./styles.css";\nconst el = document.createElement("div");\nel.className = "e2e-banner";\nel.textContent = mkTag(cfg.brand) + ":" + (SCALE * 4);\ndocument.body.appendChild(el);\nconsole.log("MULTI_MOD_OK", el.textContent, getComputedStyle(el).color);'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    const modFolderPresent = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("mod_e2e")
      );
      if (btn && btn.getAttribute("aria-expanded") === "false") {
        btn.click();
      }
      return Boolean(btn);
    });
    assert.equal(modFolderPresent, true, "Carpeta mod_e2e debe aparecer en el Explorador");
    await new Promise((r) => setTimeout(r, 300));

    const clickedEntryTs = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("entry.ts")
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(clickedEntryTs, true, "mod_e2e/entry.ts debe abrirse en el Explorador");
    await new Promise((r) => setTimeout(r, 400));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("MULTI_MOD_OK"),
      { timeout: 12000 }
    );
    const multiConsoleText = await page.evaluate(
      () => document.getElementById("preview-console-list")?.textContent || ""
    );
    assert.match(multiConsoleText, /MULTI_MOD_OK \[StudioWeb\]:12 rgb\(16, 185, 129\)/);
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 300));

    // Ahora agregar HTML con <script type="module" src="./dom_entry.ts"> en <head> y verificar disponibilidad DOM
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "mod_e2e/app.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><script type="module" src="./dom_entry.ts"></script></head><body><div id="mount-box">DOM_READY</div></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "mod_e2e/dom_entry.ts", {
        isFolder: false,
        content:
          'import mkTag from "./util";\nconst txt = document.getElementById("mount-box")?.textContent || "MISS";\nconsole.log("HTML_MOD_OK", mkTag(txt));'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    const clickedAppHtml = await page.evaluate(() => {
      const folderBtn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("mod_e2e")
      );
      if (folderBtn && folderBtn.getAttribute("aria-expanded") === "false") {
        folderBtn.click();
      }
      const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
        (el.textContent || "").includes("app.html")
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(clickedAppHtml, true, "mod_e2e/app.html debe abrirse en el Explorador");
    await new Promise((r) => setTimeout(r, 400));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("HTML_MOD_OK"),
      { timeout: 12000 }
    );
    const htmlModConsole = await page.evaluate(
      () => document.getElementById("preview-console-list")?.textContent || ""
    );
    assert.match(htmlModConsole, /HTML_MOD_OK \[DOM_READY\]/);
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 300));

    // 3c. Tienda multipágina real en #preview-iframe: navegación A / location.href, SPA tab, catálogo JSON + imágenes, cero Script error y layout visible
    const samplePngB64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await page.evaluate(async (pngB64) => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "tienda/img/logo.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "tienda/img/productos/zapato.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "tienda/img/productos/campera.png", {
        isFolder: false,
        isBinary: true,
        content: "",
        base64: pngB64
      });
      await dbMod.upsertEntry("espacio-local", "tienda/data/productos.json", {
        isFolder: false,
        content: JSON.stringify([
          { name: "Zapato", img: "productos/zapato.png" },
          { name: "Campera", img: "img/productos/campera.png" }
        ])
      });
      await dbMod.upsertEntry("espacio-local", "tienda/js/catalogo.js", {
        isFolder: false,
        content:
          'fetch("productos.json").then(function(r){return r.json();}).then(function(items){' +
          'var grid=document.getElementById("catalog-grid");' +
          'grid.innerHTML=items.map(function(p){return "<article><img class=\\"prod-img\\" src=\\""+p.img+"\\" alt=\\""+p.name+"\\"></article>";}).join("");' +
          'console.log("CATALOG_LOADED", items.length);' +
          '});'
      });
      await dbMod.upsertEntry("espacio-local", "tienda/index.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><title>Inicio</title></head><body>' +
          '<header><img id="logo-home" src="img/logo.png"><nav>' +
          '<a id="go-catalog" href="productos.html">Catálogo</a>' +
          '<a id="go-spa-tab" href="productos.html">Tab SPA</a>' +
          '</nav></header><h1 id="home-title">BIENVENIDO_TIENDA</h1><div id="spa-msg"></div>' +
          '<script>document.getElementById("go-spa-tab").addEventListener("click",function(e){e.preventDefault();document.getElementById("spa-msg").textContent="SPA_OK";});</script>' +
          '</body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "tienda/productos.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><title>Catálogo</title></head><body>' +
          '<header><img id="logo-prod" src="img/logo.png"><nav>' +
          '<a id="go-home-link" href="./">Inicio A</a>' +
          '<button id="go-home-btn" onclick="location.href=\'index.html\'">Inicio Btn</button>' +
          '</nav></header><h1 id="cat-title">CATALOGO_TIENDA</h1><div id="catalog-grid"></div>' +
          '<script src="js/catalogo.js" defer></script></body></html>'
      });
    }, samplePngB64);

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    const tiendaExpanded = await page.evaluate(() => {
      const folderBtn = document.querySelector('.tree-row[data-path="tienda"] .tree-node-btn');
      if (folderBtn && folderBtn.getAttribute("aria-expanded") === "false") {
        folderBtn.click();
      }
      return Boolean(folderBtn);
    });
    assert.equal(tiendaExpanded, true, "Carpeta tienda debe aparecer en el Explorador");
    await new Promise((r) => setTimeout(r, 250));

    const openedTiendaHome = await page.evaluate(() => {
      const btn = document.querySelector('.tree-row[data-path="tienda/index.html"] .tree-node-btn');
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.equal(openedTiendaHome, true, "tienda/index.html debe abrirse en el Explorador");
    await new Promise((r) => setTimeout(r, 400));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });

    const getPreviewFrame = async () => {
      const handle = await page.$("#preview-iframe");
      return handle ? handle.contentFrame() : null;
    };

    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("tienda/index.html"),
      { timeout: 8000 }
    );
    let pFrame = await getPreviewFrame();
    assert.ok(pFrame, "Debe existir contentFrame del preview");
    await pFrame.waitForSelector("#home-title", { timeout: 8000 });

    // Comprobar que el iframe no colapsa con la consola abierta en iPad
    await page.setViewport({ width: 820, height: 1180 });
    await new Promise((r) => setTimeout(r, 200));
    const iframeRect = await page.evaluate(() => {
      const r = document.getElementById("preview-iframe")?.getBoundingClientRect();
      return r ? { width: r.width, height: r.height } : { width: 0, height: 0 };
    });
    assert.ok(iframeRect.height >= 200 && iframeRect.width >= 300, `Iframe colapsado: ${JSON.stringify(iframeRect)}`);
    await page.setViewport({ width: 1280, height: 820 });
    await new Promise((r) => setTimeout(r, 150));

    // Tab SPA con e.preventDefault() NO debe navegar fuera de tienda/index.html
    await pFrame.click("#go-spa-tab");
    await pFrame.waitForFunction(() => document.getElementById("spa-msg")?.textContent === "SPA_OK", { timeout: 5000 });
    assert.equal(
      await page.evaluate(() => document.getElementById("preview-file-badge")?.textContent || ""),
      "tienda/index.html"
    );

    // Navegar a productos.html mediante <a href="productos.html">
    await pFrame.click("#go-catalog");
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("tienda/productos.html"),
      { timeout: 10000 }
    );
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("CATALOG_LOADED 2"),
      { timeout: 10000 }
    );

    pFrame = await getPreviewFrame();
    await pFrame.waitForSelector(".prod-img", { timeout: 8000 });
    await pFrame.waitForFunction(
      () => {
        const imgs = Array.from(document.querySelectorAll("img"));
        return imgs.length === 3 && imgs.every((im) => im.complete && im.naturalWidth > 0);
      },
      { timeout: 8000 }
    );

    // Volver a inicio vía <a href="./">
    await pFrame.click("#go-home-link");
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("tienda/index.html"),
      { timeout: 10000 }
    );
    pFrame = await getPreviewFrame();
    await pFrame.waitForSelector("#home-title", { timeout: 8000 });
    assert.equal(await pFrame.$("#btn-live-preview"), null, "Studio IDE nunca debe cargarse dentro de #preview-iframe");

    // Volver al catálogo y probar retorno vía button onclick="location.href='index.html'"
    await pFrame.click("#go-catalog");
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("tienda/productos.html"),
      { timeout: 10000 }
    );
    pFrame = await getPreviewFrame();
    await pFrame.waitForSelector("#go-home-btn", { timeout: 8000 });
    await pFrame.click("#go-home-btn");
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("tienda/index.html"),
      { timeout: 10000 }
    );
    pFrame = await getPreviewFrame();
    await pFrame.waitForSelector("#home-title", { timeout: 8000 });

    const storeConsoleErrors = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#preview-console-list .is-error")).map((el) => el.textContent)
    );
    assert.deepEqual(storeConsoleErrors, [], `Consola JS reportó errores inesperados: ${storeConsoleErrors.join("; ")}`);

    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 300));

    // 4. Bóveda Cifrada AES-GCM 256 en el navegador real (Settings -> Almacenamiento)
    const vaultRoundTripOk = await page.evaluate(async () => {
      const providers = await import("./js/ai/providers.js");
      const cryptoMod = await import("./js/security/keyVaultCrypto.js");
      const fixtureKey = ["AI", "zaSyBrowserE2EVaultKey1234567890"].join("");
      providers.saveApiKey("gemini", fixtureKey);
      const bundle = providers.exportKeysBundle();
      const encrypted = await cryptoMod.encryptKeysPayload(bundle, "PassBrowser99!", { iterations: 20000 });
      providers.clearApiKey("gemini");
      let rejectedWrong = false;
      try {
        await cryptoMod.decryptKeysPayload(encrypted, "WrongPass99!");
      } catch (_) {
        rejectedWrong = true;
      }
      const decrypted = await cryptoMod.decryptKeysPayload(encrypted, "PassBrowser99!");
      providers.importKeysBundle(decrypted);
      return rejectedWrong && providers.getApiKey("gemini") === fixtureKey;
    });
    assert.equal(vaultRoundTripOk, true, "Web Crypto AES-GCM debe funcionar en navegador real");

    // Abrir diálogo de Configuración -> pestaña Almacenamiento y comprobar UI de bóveda
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 5000 });
    await page.click('.settings-tab-btn[data-tab="storage"]');
    await page.waitForSelector("#vault-passphrase-input", { visible: true, timeout: 5000 });
    await page.type("#vault-passphrase-input", "123");
    await page.click("#btn-export-keys-encrypted");
    await page.waitForFunction(
      () => (document.getElementById("vault-transfer-status")?.textContent || "").includes("al menos 10 caracteres"),
      { timeout: 5000 }
    );
    await page.click("#btn-close-settings");
    await new Promise((r) => setTimeout(r, 200));

    // 5. Probar rotación responsive iPadOS (820x1180 <-> 1180x820) sin desbordes ni errores
    await page.setViewport({ width: 820, height: 1180 });
    await new Promise((r) => setTimeout(r, 250));
    const portraitOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(portraitOverflow, false, "No debe haber desborde horizontal en iPad vertical (820px)");
    await page.setViewport({ width: 1180, height: 820 });
    await new Promise((r) => setTimeout(r, 250));
    const landscapeOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    assert.equal(landscapeOverflow, false, "No debe haber desborde horizontal en iPad horizontal (1180px)");

    assert.deepEqual(pageErrors, [], `Se detectaron errores JS en navegador: ${pageErrors.join("; ")}`);
  });

  test("v1.6.1 Hardening: IDB v2 cifrado, Modo offline estricto, MessageChannel efímero, LoopGuard y SQLite Worker UI", async () => {
    const page = await browser.newPage();
    const pageErrors = [];
    const outboundExampleRequests = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const u = req.url();
      if (u.startsWith("https://example.test/")) {
        outboundExampleRequests.push(u);
        req.abort("blockedbyclient");
        return;
      }
      if (u.includes("sql-wasm.js")) {
        req.respond({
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
        req.respond({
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
      req.continue();
    });

    await page.setViewport({ width: 1280, height: 820 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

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

    // Preparar archivos para Modo Offline Estricto, MessageChannel (HTML/SQL/Python) y SQLite Worker
    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "e2e_strict.html", {
        isFolder: false,
        content: '<!DOCTYPE html><html><head></head><body><h1>Strict</h1><img src="https://example.test/ext.png"></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "e2e_strict.md", {
        isFolder: false,
        content: "# Doc\n\n![Externa](https://example.test/md.png)\n"
      });
      await dbMod.upsertEntry("espacio-local", "e2e_mc.html", {
        isFolder: false,
        content: '<!DOCTYPE html><html><body><h1 id="mc-ok">MC</h1><script>console.log("MC_HTML_READY");</script></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "e2e_mc.sql", {
        isFolder: false,
        content: "SELECT 1 AS ok;"
      });
      await dbMod.upsertEntry("espacio-local", "e2e_mc.py", {
        isFolder: false,
        content: 'print("PY_MC_CHANNEL_OK")'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    const openFileInTree = async (name) => {
      const ok = await page.evaluate((targetName) => {
        const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
          (el.textContent || "").includes(targetName)
        );
        if (!btn) return false;
        btn.click();
        return true;
      }, name);
      assert.equal(ok, true, `${name} debe abrirse desde el Explorador`);
      await new Promise((r) => setTimeout(r, 250));
    };

    // 2. Strict Offline Preview toggle (#settings-strict-offline-preview)
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 5000 });
    await page.click('.settings-tab-btn[data-tab="editor"]');
    await page.waitForSelector("#settings-strict-offline-preview", { visible: true, timeout: 5000 });
    const checkedBefore = await page.$eval("#settings-strict-offline-preview", (el) => el.checked);
    if (!checkedBefore) {
      await page.click("#settings-strict-offline-preview");
    }
    await page.click("#btn-close-settings");
    await new Promise((r) => setTimeout(r, 150));

    await openFileInTree("e2e_strict.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const strictHtmlSrcdoc = await page.$eval("#preview-iframe", (el) => el.getAttribute("srcdoc") || "");
    assert.ok(strictHtmlSrcdoc.includes("connect-src 'none'"));
    assert.ok(strictHtmlSrcdoc.includes("img-src data: blob:;"));
    assert.equal(outboundExampleRequests.length, 0, "HTML en modo offline estricto no debe lanzar peticiones a example.test");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    await openFileInTree("e2e_strict.md");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const strictMdSrcdoc = await page.$eval("#preview-iframe", (el) => el.getAttribute("srcdoc") || "");
    assert.ok(strictMdSrcdoc.includes("[Imagen externa bloqueada — Modo offline estricto]"));
    assert.ok(strictMdSrcdoc.includes("img-src data:; base-uri 'none'"));
    assert.equal(outboundExampleRequests.length, 0, "Markdown en modo offline estricto no debe lanzar peticiones a example.test");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    // Desactivar Strict Offline Preview y verificar restauración
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 5000 });
    await page.click('.settings-tab-btn[data-tab="editor"]');
    await page.click("#settings-strict-offline-preview");
    await page.click("#btn-close-settings");
    await new Promise((r) => setTimeout(r, 150));

    await openFileInTree("e2e_strict.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    const normalHtmlSrcdoc = await page.$eval("#preview-iframe", (el) => el.getAttribute("srcdoc") || "");
    assert.equal(normalHtmlSrcdoc.includes("connect-src 'none'"), false, "Al desactivar modo offline estricto debe restaurarse la CSP normal");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    // 3. MessageChannel efímero en HTML (sin leak de channelPort y document.open() corta el canal)
    await openFileInTree("e2e_mc.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("MC_HTML_READY"),
      { timeout: 10000 }
    );
    const htmlIframeHandle = await page.$("#preview-iframe");
    const htmlFrame = await htmlIframeHandle.contentFrame();
    const htmlPortLeaked = await htmlFrame.evaluate(() => ("channelPort" in window) || ("channelPort" in document));
    assert.equal(htmlPortLeaked, false, "channelPort no debe exponerse en window ni document");

    await htmlFrame.evaluate(() => {
      document.open();
      document.write('<!DOCTYPE html><html><body><p>reloaded</p><script>console.log("AFTER_DOC_OPEN_LEAK");<\/script></body></html>');
      document.close();
    });
    await new Promise((r) => setTimeout(r, 300));
    const consoleAfterDocOpen = await page.$eval("#preview-console-list", (el) => el.textContent || "");
    assert.equal(consoleAfterDocOpen.includes("AFTER_DOC_OPEN_LEAK"), false, "document.open() debe invalidar el canal del iframe");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    // 3b & 5. MessageChannel en SQL + SQLite Blob Worker UI (#btn-stop-sql)
    await openFileInTree("e2e_mc.sql");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("SQL ejecutado"),
      { timeout: 10000 }
    );
    const sqlIframeHandle = await page.$("#preview-iframe");
    const sqlFrame = await sqlIframeHandle.contentFrame();
    await sqlFrame.waitForSelector("#btn-stop-sql", { timeout: 8000 });
    const sqlMeta = await sqlFrame.evaluate(() => ({
      portLeak: ("channelPort" in window) || ("channelPort" in document),
      stopText: document.getElementById("btn-stop-sql")?.textContent?.trim() || ""
    }));
    assert.equal(sqlMeta.portLeak, false, "SQL preview no debe exponer channelPort");
    assert.equal(sqlMeta.stopText, "Detener");

    await sqlFrame.type("#interactive-sql", "SELECT HANG_E2E;");
    await sqlFrame.click("#btn-run-query");
    await sqlFrame.waitForFunction(
      () => {
        const b = document.getElementById("btn-stop-sql");
        return Boolean(b && b.disabled === false);
      },
      { timeout: 5000 }
    );
    await sqlFrame.click("#btn-stop-sql");
    await sqlFrame.waitForFunction(
      () => (document.getElementById("engine-status")?.textContent || "").includes("Ejecución SQL detenida por el usuario."),
      { timeout: 5000 }
    );
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    // 3c. MessageChannel en Python preview
    await openFileInTree("e2e_mc.py");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("PY_MC_CHANNEL_OK"),
      { timeout: 10000 }
    );
    const pyIframeHandle = await page.$("#preview-iframe");
    const pyFrame = await pyIframeHandle.contentFrame();
    const pyPortLeaked = await pyFrame.evaluate(() => ("channelPort" in window) || ("channelPort" in document));
    assert.equal(pyPortLeaked, false, "Python preview no debe exponer channelPort");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    // 4. LoopGuard en navegador real: microtasks, ReDoS, Array.from iterable infinito y Function.prototype.constructor + with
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
    assert.equal(loopGuardAudit.micro, true, "LoopGuard debe cortar tormentas de microtasks en navegador");
    assert.equal(loopGuardAudit.redos, true, "LoopGuard debe bloquear ReDoS en navegador");
    assert.equal(loopGuardAudit.iter, true, "LoopGuard debe cortar Array.from iterable infinito en navegador");
    assert.equal(loopGuardAudit.withTamper, true, "LoopGuard debe resistir Function.prototype.constructor + with(...) en navegador");

    assert.deepEqual(pageErrors, [], `Se detectaron errores JS en v1.6.1 hardening E2E: ${pageErrors.join("; ")}`);
  });

  test("v1.7.0 Simulador Realista de Dispositivos (iPhone X / Pro Max, Notch, Island, Rotación, Safari Bar y C++)", async () => {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewport({ width: 1280, height: 820 });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    await page.evaluate(async () => {
      const dbMod = await import("./js/storage/workspaceDb.js");
      await dbMod.upsertEntry("espacio-local", "e2e_frame.html", {
        isFolder: false,
        content:
          '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
          '<body style="margin:0"><main id="frame-box" style="padding:12px">DEVICE_FRAME_E2E</main></body></html>'
      });
      await dbMod.upsertEntry("espacio-local", "e2e_frame.c", {
        isFolder: false,
        content: '#include <stdio.h>\nint main(void){ puts("ok"); return 0; }\n'
      });
    });

    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForSelector(".tree-node-btn", { timeout: 15000 });

    const openFileInTree = async (name) => {
      const ok = await page.evaluate((targetName) => {
        const btn = Array.from(document.querySelectorAll(".tree-node-btn")).find((el) =>
          (el.textContent || "").includes(targetName)
        );
        if (!btn) return false;
        btn.click();
        return true;
      }, name);
      assert.equal(ok, true, `${name} debe abrirse desde el Explorador`);
      await new Promise((r) => setTimeout(r, 250));
    };

    await openFileInTree("e2e_frame.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("e2e_frame.html"),
      { timeout: 8000 }
    );

    const getIframeDims = async () => {
      const handle = await page.$("#preview-iframe");
      const frame = await handle.contentFrame();
      await frame.waitForSelector("#frame-box", { timeout: 8000 });
      return frame.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    };

    // 1. Seleccionar iPhone X (Notch 375x812)
    await page.select("#preview-device-model", "iphone-x");
    await new Promise((r) => setTimeout(r, 200));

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
    assert.equal(xState.isFramed, true, "Debe activar .preview-device-stage.is-framed");
    assert.equal(xState.model, "iphone-x");
    assert.notEqual(xState.notchDisplay, "none", "El notch debe ser visible en iPhone X");
    assert.match(xState.metrics, /^375×812 · (\d+)%$/);
    const xScalePct = Number(xState.metrics.match(/· (\d+)%$/)?.[1] || "999");
    assert.ok(xScalePct > 0 && xScalePct <= 100, `Escala iPhone X fuera de rango: ${xState.metrics}`);
    assert.equal(xState.overflow, false, "No debe haber desborde horizontal en el documento");

    const xDims = await getIframeDims();
    assert.equal(xDims.width, 375, "window.innerWidth interno debe ser 375 en iPhone X");

    // 2. Cambiar a iPhone Pro Max (Dynamic Island 440x956) y verificar que el stage escalado quepa completo
    await page.select("#preview-device-model", "iphone-pro-max");
    await new Promise((r) => setTimeout(r, 250));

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
    assert.notEqual(pmState.islandDisplay, "none", "Dynamic Island debe ser visible en iPhone Pro Max");
    assert.equal(
      pmState.fitsInside,
      true,
      `El marco escalado debe caber dentro de #preview-iframe-wrapper: stage=${JSON.stringify(pmState.sr)} wrapper=${JSON.stringify(pmState.wr)}`
    );
    const pmDims = await getIframeDims();
    assert.equal(pmDims.width, 440, "window.innerWidth interno debe ser 440 en iPhone Pro Max");

    // 3. Rotar a horizontal (landscape: 956x440)
    await page.click("#btn-preview-rotate");
    await new Promise((r) => setTimeout(r, 250));
    const landscapeState = await page.evaluate(() => ({
      orientation: document.getElementById("preview-device-stage")?.dataset?.orientation,
      metrics: document.getElementById("preview-device-metrics")?.textContent || ""
    }));
    assert.equal(landscapeState.orientation, "landscape");
    assert.match(landscapeState.metrics, /^956×440 · \d+%$/);
    const landscapeDims = await getIframeDims();
    assert.equal(landscapeDims.width, 956, "window.innerWidth interno en landscape debe ser 956");

    // 4. Activar barra inferior de Safari (#preview-safari-bar-bottom) -> height encoge a 388
    await page.click("#btn-preview-safari-bar");
    await new Promise((r) => setTimeout(r, 200));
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
    assert.notEqual(safariState.display, "none", "La barra inferior de Safari debe estar visible");
    assert.ok(safariState.urlText.includes("e2e_frame.html"), `URL Safari inesperada: ${safariState.urlText}`);
    const safariDims = await getIframeDims();
    assert.equal(safariDims.height, 388, "window.innerHeight debe reducirse a 388 con Safari bar activa");

    // 5. Volver a Escritorio (100%)
    await page.click('.preview-device-btn[data-device="desktop"]');
    await new Promise((r) => setTimeout(r, 200));
    const desktopState = await page.evaluate(() => {
      const stage = document.getElementById("preview-device-stage");
      return {
        isDesktop: stage?.classList.contains("is-desktop"),
        isFramed: stage?.classList.contains("is-framed")
      };
    });
    assert.equal(desktopState.isDesktop, true);
    assert.equal(desktopState.isFramed, false);

    // 6. Activar iPhone Pro Max, abrir C/C++ (debe ocultar controles de dispositivo) y regresar a HTML (debe restaurar marco)
    await page.select("#preview-device-model", "iphone-pro-max");
    await new Promise((r) => setTimeout(r, 150));
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    await openFileInTree("e2e_frame.c");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForSelector("#preview-c-runner:not([hidden])", { timeout: 8000 });
    const cModeHidden = await page.evaluate(() => ({
      switcherHidden: document.querySelector(".preview-device-switcher")?.hidden,
      modelHidden: document.getElementById("preview-device-model")?.hidden
    }));
    assert.equal(cModeHidden.switcherHidden, true, "Modo C/C++ debe ocultar .preview-device-switcher");
    assert.equal(cModeHidden.modelHidden, true, "Modo C/C++ debe ocultar #preview-device-model");
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 200));

    await openFileInTree("e2e_frame.html");
    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-file-badge")?.textContent || "").includes("e2e_frame.html"),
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
    assert.equal(restoredState.isFramed, true, "Volver a HTML debe restaurar el dispositivo enmarcado");
    assert.equal(restoredState.model, "iphone-pro-max");

    await page.click("#btn-close-preview");
    assert.deepEqual(pageErrors, [], `Errores JS en Device Frame E2E: ${pageErrors.join("; ")}`);
  });
});
