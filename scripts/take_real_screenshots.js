/* global document */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startStaticServer } from "../tests/helpers/staticServer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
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
  server = await startStaticServer(ROOT_DIR);
  const { baseUrl } = server;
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
  await page.waitForSelector(".editor-tab-item", { timeout: 15000 });
  await page.waitForSelector(".tree-node-btn", { timeout: 15000 });
  await page.waitForFunction(() => document.fonts ? document.fonts.status === "loaded" : true, { timeout: 5000 }).catch(() => undefined);

  const waitForDialogClosed = (selector) =>
    page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return !el || !el.open;
      },
      { timeout: 5000 },
      selector
    ).catch(() => undefined);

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

  const waitForActiveTabExt = (extensions) =>
    page.waitForFunction(
      (exts) => {
        const activeTab = document.querySelector("#editor-tabs .editor-tab-item.is-active .editor-tab-trigger, #editor-tabs .editor-tab-trigger[aria-selected='true']");
        const label = (activeTab?.textContent || "").trim().toLowerCase();
        return exts.some((ext) => label.endsWith(ext));
      },
      { timeout: 6000 },
      extensions
    ).catch(() => undefined);

  // 1. CAPTURE MAIN OVERVIEW
  if (shouldCapture("01")) {
    console.log("Capturing 01-studio-ide-overview.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "01-studio-ide-overview.png") });
  }

  // 2. CAPTURE LIVE PREVIEW (WEB + SIMULADOR REALISTA DE DISPOSITIVOS)
  if (shouldCapture("02")) {
    console.log("Opening web preview with realistic iPhone Pro Max frame...");
    await clickEntryByExtension([".html"]);
    await waitForActiveTabExt([".html"]);

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
    await page.waitForSelector("#preview-device-model", { timeout: 5000 });
    await page.select("#preview-device-model", "iphone-pro-max");
    const safariPressed = await page.$eval(
      "#btn-preview-safari-bar",
      (el) => el.getAttribute("aria-pressed") === "true"
    );
    if (!safariPressed) {
      await page.click("#btn-preview-safari-bar");
    }
    await page.waitForSelector("#preview-iframe", { timeout: 8000 });
    await page.waitForFunction(() => {
      const iframe = document.getElementById("preview-iframe");
      return Boolean(iframe && (iframe.getAttribute("srcdoc") || iframe.getAttribute("src")));
    }, { timeout: 5000 }).catch(() => undefined);

    console.log("Capturing 02-live-preview-responsive.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "02-live-preview-responsive.png") });

    // Restaurar modo escritorio (100%) y ocultar barra Safari para no alterar capturas posteriores
    await page.click("#btn-preview-safari-bar").catch(() => undefined);
    await page.click('.preview-device-btn[data-device="desktop"]').catch(() => undefined);
    await page.click("#btn-close-preview");
    await waitForDialogClosed("#preview-dialog");
  }

  // 3. CAPTURE C/C++ RUNNER PREVIEW
  if (shouldCapture("03")) {
    console.log("Opening C/C++ runner preview...");
    await clickEntryByExtension([".cpp", ".c"]);
    await waitForActiveTabExt([".cpp", ".c"]);

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
    await page.waitForSelector("#preview-iframe, .c-runner-panel", { timeout: 8000 });

    console.log("Capturing 03-c-runner-interactive.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "03-c-runner-interactive.png") });

    await page.click("#btn-close-preview");
    await waitForDialogClosed("#preview-dialog");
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
    await page.waitForSelector("#chat-mention-popover:not([hidden]), .mention-popover:not([hidden])", { timeout: 3000 }).catch(() => undefined);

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
    await page.waitForSelector("#github-dialog .dialog-body, #github-dialog input, #github-dialog button", { timeout: 5000 }).catch(() => undefined);

    console.log("Capturing 05-github-branches-sync.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "05-github-branches-sync.png") });

    await page.click("#btn-close-github");
    await waitForDialogClosed("#github-dialog");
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
    await page.waitForSelector("#quick-open-list [role='option'], #quick-open-list .quick-open-item, #quick-open-empty:not([hidden])", { timeout: 3000 }).catch(() => undefined);

    console.log("Capturing 06-quick-open.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "06-quick-open.png") });

    await page.click("#btn-close-quick-open").catch(() => undefined);
    await waitForDialogClosed("#quick-open-dialog");
  }

  // 7-9. CAPTURE SETTINGS (APPEARANCE / MODELS / STORAGE & PWA)
  if (shouldCapture("07") || shouldCapture("08") || shouldCapture("09")) {
    console.log("Opening Settings...");
    await page.click("#btn-open-settings");
    await page.waitForSelector("#settings-dialog[open]", { timeout: 8000 });

    if (shouldCapture("07")) {
      await page.click("#settings-tab-appearance");
      await page.waitForSelector("#settings-panel-appearance:not([hidden])", { timeout: 5000 });
      console.log("Capturing 07-themes-and-appearance.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "07-themes-and-appearance.png") });
    }

    if (shouldCapture("08")) {
      await page.click("#settings-tab-models");
      await page.waitForSelector("#settings-panel-models:not([hidden])", { timeout: 5000 });
      console.log("Capturing 08-ai-quotas-and-models.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "08-ai-quotas-and-models.png") });
    }

    if (shouldCapture("09")) {
      await page.click("#settings-tab-storage");
      await page.waitForSelector("#settings-panel-storage:not([hidden])", { timeout: 5000 });
      console.log("Capturing 09-storage-vault-pwa.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "09-storage-vault-pwa.png") });
    }

    await page.click("#btn-close-settings");
    await waitForDialogClosed("#settings-dialog");
  }

  // 10. CAPTURE SQLITE WASM LIVE RUNNER
  if (shouldCapture("10")) {
    console.log("Opening SQLite live preview...");
    const clickedSql = await clickEntryByExtension([".sql"]);
    if (clickedSql) {
      await waitForActiveTabExt([".sql"]);
      await page.click("#btn-live-preview");
      await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });
      await page.waitForSelector("#preview-iframe", { timeout: 8000 });
      await page.waitForFunction(() => {
        const iframe = document.getElementById("preview-iframe");
        return Boolean(iframe && (iframe.getAttribute("srcdoc") || iframe.getAttribute("src")));
      }, { timeout: 5000 }).catch(() => undefined);

      console.log("Capturing 10-sql-runner-interactive.png...");
      await page.screenshot({ path: path.join(OUT_DIR, "10-sql-runner-interactive.png") });

      await page.click("#btn-close-preview").catch(() => undefined);
      await waitForDialogClosed("#preview-dialog");
    }
  }

  // 11. CAPTURE LIVE PREVIEW DOCK + CONSOLE JUMP-TO-LINE + AI FIX
  if (shouldCapture("11")) {
    console.log("Preparing Live Preview Dock + Console Error Jump/AI screenshot...");
    // Ocultar panel lateral derecho de IA para dar máxima nitidez al Editor + Live Preview Dock lado a lado
    await page.click("#btn-close-right").catch(() => undefined);
    await new Promise((r) => setTimeout(r, 250));

    // Abrir un archivo .js del proyecto e introducir un error de referencia real para mostrar salto exacto + Corregir con IA
    await clickEntryByExtension([".js"]);
    await page.waitForSelector("#editor-mount .cm-line, #editor-mount textarea, .fallback-textarea", { timeout: 8000 });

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
    await new Promise((r) => setTimeout(r, 350));

    await page.click("#btn-live-preview");
    await page.waitForSelector("#preview-dialog[open]", { timeout: 8000 });

    await page.click("#btn-preview-dock");
    await page.waitForSelector("#preview-dock-panel:not([hidden])", { timeout: 8000 });
    await page.waitForFunction(
      () => (document.getElementById("preview-console-list")?.textContent || "").includes("impuestoPendiente"),
      { timeout: 8000 }
    ).catch(() => undefined);

    // Dar ancho cómodo al dock y asegurar visibilidad completa de las acciones de consola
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
    await new Promise((r) => setTimeout(r, 250));

    console.log("Capturing 11-live-preview-dock-and-ai-fix.png...");
    await page.screenshot({ path: path.join(OUT_DIR, "11-live-preview-dock-and-ai-fix.png") });

    await page.click("#btn-close-preview").catch(() => undefined);
    await waitForDialogClosed("#preview-dialog");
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
    await server.close();
  }
  if (tempUserDataDir) {
    try {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    } catch {
      // Ignorar limpieza residual en Windows si Chrome aún libera handles
    }
  }
}
