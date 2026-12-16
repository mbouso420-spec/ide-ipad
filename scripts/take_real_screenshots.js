/* global document */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const REAL_ROOT_DIR = fs.realpathSync(ROOT_DIR);
const ROOT_PREFIX = REAL_ROOT_DIR.endsWith(path.sep) ? REAL_ROOT_DIR : REAL_ROOT_DIR + path.sep;
const OUT_DIR = path.join(ROOT_DIR, "docs", "screenshots");
const onlyArg = process.argv.find((arg) => arg.startsWith("--only="));
const onlyShots = onlyArg
  ? new Set(
      onlyArg
        .slice("--only=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
  : null;
const shouldCapture = (id) => !onlyShots || onlyShots.has(id);

const puppeteerModulePath = path.join(
  ROOT_DIR,
  "tests",
  "node_modules",
  "puppeteer-core",
  "lib",
  "puppeteer",
  "puppeteer-core.js"
);
const { default: puppeteer } = await import(pathToFileURL(puppeteerModulePath).href);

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
  const envCandidates = [process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH].filter(Boolean);
  for (const candidate of envCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const platformCandidates = {
    win32: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
    ],
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    ],
    linux: [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium"
    ]
  };

  for (const candidate of platformCandidates[process.platform] || []) {
    if (fs.existsSync(candidate)) return candidate;
  }

  if (process.platform !== "win32") {
    for (const bin of ["google-chrome", "chromium-browser", "chromium"]) {
      try {
        const resolved = execFileSync("which", [bin], { encoding: "utf8" }).trim();
        if (resolved && fs.existsSync(resolved)) return resolved;
      } catch {
        // Probar siguiente candidato en PATH
      }
    }
  }

  throw new Error(
    "No se encontró Chrome, Chromium ni Edge. Definí CHROME_PATH o PUPPETEER_EXECUTABLE_PATH."
  );
}

let server = null;
let browser = null;
let tempUserDataDir = null;

try {
  server = http.createServer((req, res) => {
    let decodedPath;
    try {
      decodedPath = decodeURIComponent((req.url || "/").split("?")[0]);
    } catch {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }

    const relativePath = decodedPath.replace(/^\/+/, "") || "index.html";
    let filePath = path.resolve(REAL_ROOT_DIR, relativePath);

    if (filePath !== REAL_ROOT_DIR && !filePath.startsWith(ROOT_PREFIX)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    let realFilePath;
    try {
      realFilePath = fs.realpathSync(filePath);
    } catch {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    if (realFilePath !== REAL_ROOT_DIR && !realFilePath.startsWith(ROOT_PREFIX)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    let stat = fs.statSync(realFilePath);
    if (stat.isDirectory()) {
      const indexPath = path.join(realFilePath, "index.html");
      if (!fs.existsSync(indexPath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      realFilePath = fs.realpathSync(indexPath);
      if (!realFilePath.startsWith(ROOT_PREFIX)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      stat = fs.statSync(realFilePath);
    }

    if (!stat.isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(realFilePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(realFilePath).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 8088;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`Local HTTP server running at ${baseUrl}`);

  const executablePath = findBrowserExecutable();
  console.log("Launching browser from:", executablePath);

  tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-ide-chrome-"));

  const launchArgs = [
    ...(process.platform === "linux" ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--window-size=1280,820"
  ];

  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: tempUserDataDir,
    args: launchArgs
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 2 });

  console.log("Navigating to Studio IDE...");
  await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle0", timeout: 15000 });

  await page.waitForSelector(".ide-workspace", { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 2500));

  if (!fs.existsSync(OUT_DIR)) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
  }

  const clickEntryByExtension = async (extensions) =>
    page.evaluate((exts) => {
      const candidates = Array.from(
        document.querySelectorAll("#file-tree .tree-node-btn, #editor-tabs .editor-tab-trigger")
      );
      const match = candidates.find((el) => {
        const nameEl = el.querySelector(".file-tree-name") || el;
        const label = (nameEl.textContent || "").trim().toLowerCase();
        return exts.some((ext) => label.endsWith(ext));
      });
      if (!match) return false;
      match.click();
      return true;
    }, extensions);

  // 1. CAPTURE MAIN OVERVIEW
  if (shouldCapture("01")) {
    console.log("Capturing 01-studio-ide-overview.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "01-studio-ide-overview.png") });
  }

  // 2. CAPTURE LIVE PREVIEW (WEB + SIMULADOR REALISTA DE DISPOSITIVOS)
  if (shouldCapture("02")) {
    console.log("Opening web preview with realistic iPhone Pro Max frame...");
    await clickEntryByExtension([".html"]);
    await new Promise((r) => setTimeout(r, 800));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
    await page.waitForSelector("#preview-device-model", { timeout: 5000 });
    await page.select("#preview-device-model", "iphone-pro-max");
    await new Promise((r) => setTimeout(r, 300));
    const safariPressed = await page.$eval(
      "#btn-preview-safari-bar",
      (el) => el.getAttribute("aria-pressed") === "true"
    );
    if (!safariPressed) {
      await page.click("#btn-preview-safari-bar");
    }
    await new Promise((r) => setTimeout(r, 2200));

    console.log("Capturing 02-live-preview-responsive.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "02-live-preview-responsive.png") });

    // Restaurar modo escritorio (100%) y ocultar barra Safari para no alterar capturas posteriores
    await page.click("#btn-preview-safari-bar").catch(() => undefined);
    await page.click('.preview-device-btn[data-device="desktop"]').catch(() => undefined);
    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 800));
  }

  // 3. CAPTURE C/C++ RUNNER PREVIEW
  if (shouldCapture("03")) {
    console.log("Opening C/C++ runner preview...");
    await clickEntryByExtension([".cpp", ".c"]);
    await new Promise((r) => setTimeout(r, 800));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 2500));

    console.log("Capturing 03-c-runner-interactive.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "03-c-runner-interactive.png") });

    await page.click("#btn-close-preview");
    await new Promise((r) => setTimeout(r, 800));
  }

  // 4. CAPTURE AI ASSISTANT IN ACTION
  if (shouldCapture("04")) {
    console.log("Preparing AI Assistant chat panel...");
    await page.evaluate(() => {
      const extraTabBtn = document.querySelector("#chat-extra-tabs .context-chip");
      if (extraTabBtn && extraTabBtn.getAttribute("aria-pressed") !== "true" && !extraTabBtn.classList.contains("is-mention")) {
        extraTabBtn.click();
      }
      const chatInput = document.getElementById("chat-prompt-input");
      if (chatInput) {
        chatInput.focus();
        chatInput.value = "Optimizá este código usando @";
        chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
        chatInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await new Promise((r) => setTimeout(r, 900));

    console.log("Capturing 04-ai-assistant.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "04-ai-assistant.png") });

    await page.evaluate(() => {
      const chatInput = document.getElementById("chat-prompt-input");
      if (chatInput) {
        chatInput.value = "";
        chatInput.dispatchEvent(new Event("input", { bubbles: true }));
        chatInput.blur();
      }
    });
  }

  // 5. CAPTURE GITHUB DIALOG
  if (shouldCapture("05")) {
    console.log("Opening GitHub dialog...");
    await page.click("#btn-open-github");
    await page.waitForSelector("#github-dialog[open]", { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 1200));

    console.log("Capturing 05-github-branches-sync.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "05-github-branches-sync.png") });

    await page.click("#btn-close-github");
    await new Promise((r) => setTimeout(r, 800));
  }

  // 6. CAPTURE QUICK OPEN PALETTE (Cmd+P)
  if (shouldCapture("06")) {
    console.log("Opening Quick Open palette...");
    await page.click("#btn-quick-open");
    await page.waitForSelector("#quick-open-dialog[open]", { timeout: 8000 });
    await page.evaluate(() => {
      const input = document.getElementById("quick-open-input");
      if (input) {
        input.value = ":15";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await new Promise((r) => setTimeout(r, 800));

    console.log("Capturing 06-quick-open.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "06-quick-open.png") });

    await page.click("#btn-close-quick-open").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 600));
  }

  // 7-9. CAPTURE SETTINGS (APPEARANCE / MODELS / STORAGE & PWA)
  if (shouldCapture("07") || shouldCapture("08") || shouldCapture("09")) {
    console.log("Opening Settings...");
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 8000 });

    if (shouldCapture("07")) {
      await page.click("#settings-tab-appearance");
      await new Promise((r) => setTimeout(r, 800));
      console.log("Capturing 07-themes-and-appearance.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "07-themes-and-appearance.png") });
    }

    if (shouldCapture("08")) {
      await page.click("#settings-tab-models");
      await new Promise((r) => setTimeout(r, 900));
      console.log("Capturing 08-ai-quotas-and-models.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "08-ai-quotas-and-models.png") });
    }

    if (shouldCapture("09")) {
      await page.click("#settings-tab-storage");
      await new Promise((r) => setTimeout(r, 900));
      console.log("Capturing 09-storage-vault-pwa.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "09-storage-vault-pwa.png") });
    }

    await page.click("#btn-close-settings");
    await new Promise((r) => setTimeout(r, 700));
  }

  // 10. CAPTURE SQLITE WASM LIVE RUNNER
  if (shouldCapture("10")) {
    console.log("Opening SQLite live preview...");
    const clickedSql = await clickEntryByExtension([".sql"]);
    if (clickedSql) {
      await new Promise((r) => setTimeout(r, 800));
      await page.click("#btn-live-preview");
      await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
      await new Promise((r) => setTimeout(r, 3500));

      console.log("Capturing 10-sql-runner-interactive.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "10-sql-runner-interactive.png") });

      await page.click("#btn-close-preview").catch(() => undefined);
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  // 11. CAPTURE v1.6.0 LIVE PREVIEW DOCK + CONSOLE JUMP-TO-LINE + CORREGIR CON IA
  if (shouldCapture("11")) {
    console.log("Preparing v1.6.0 Live Preview Dock + Console Error Jump/AI screenshot...");
    // Ocultar panel lateral derecho de IA para dar máxima nitidez al Editor + Live Preview Dock lado a lado
    await page.click("#btn-close-right").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));

    // Abrir web/app.js e introducir una línea de error real para mostrar salto exacto + Corregir con IA
    await clickEntryByExtension([".js"]);
    await new Promise((r) => setTimeout(r, 800));

    const cmLine = await page.$("#editor-mount .cm-line:last-child, .cm-content .cm-line:last-child");
    if (cmLine) {
      await cmLine.click();
      await page.keyboard.press("End");
      await page.keyboard.type("console.log(impuestoPendiente);");
    } else {
      await page.evaluate(() => {
        const fallback = document.querySelector("#editor-mount textarea, .fallback-textarea");
        if (fallback) {
          fallback.value = `${fallback.value.trimEnd()}\nconsole.log(impuestoPendiente);\n`;
          fallback.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
    }
    await new Promise((r) => setTimeout(r, 700));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 1200));

    await page.click("#btn-preview-dock");
    await page.waitForSelector("#preview-dock-panel:not([hidden])", { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 1800));

    // Dar ancho cómodo al dock y asegurar visibilidad completa de los botones Ir a L6 + Corregir con IA
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--preview-dock-w", "500px");
      const consolePanel = document.getElementById("preview-console-panel");
      if (consolePanel) {
        consolePanel.style.height = "210px";
      }
      const list = document.getElementById("preview-console-list");
      if (list) {
        list.scrollTop = list.scrollHeight;
      }
    });
    await new Promise((r) => setTimeout(r, 300));

    console.log("Capturing 11-live-preview-dock-and-ai-fix.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "11-live-preview-dock-and-ai-fix.png") });

    await page.click("#btn-close-preview").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
  }

  console.log("All real browser screenshots captured successfully!");
} catch (err) {
  console.error("Error capturing screenshots:", err);
  process.exitCode = 1;
} finally {
  if (browser) {
    await browser.close().catch(() => undefined);
  }
  if (server) {
    server.close();
  }
  if (tempUserDataDir) {
    try {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    } catch {
      // Ignorar limpieza residual en Windows si Chrome aún libera handles
    }
  }
}
