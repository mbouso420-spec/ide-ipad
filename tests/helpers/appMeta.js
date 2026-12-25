import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const TESTS_DIR = path.resolve(HELPERS_DIR, "..");
export const ROOT_DIR = path.resolve(TESTS_DIR, "..");

/**
 * Lee y analiza dinámicamente las constantes principales de `sw.js`
 * sin hardcodear números de versión en los tests.
 */
export function readSwMeta(rootDir = ROOT_DIR) {
  const swPath = path.join(rootDir, "sw.js");
  const swCode = fs.readFileSync(swPath, "utf8");

  const shellMatch = swCode.match(/const\s+SHELL_CACHE\s*=\s*"([^"]+)"/);
  const runtimeMatch = swCode.match(/const\s+RUNTIME_CACHE\s*=\s*"([^"]+)"/);
  const wasmMatch = swCode.match(/const\s+WASM_RUNTIME_CACHE\s*=\s*"([^"]+)"/);
  const appShellMatch = swCode.match(/const\s+APP_SHELL_URLS\s*=\s*(\[[\s\S]*?\]);/);
  const importMapMatch = swCode.match(/const\s+IMPORTMAP_CDN_URLS\s*=\s*(\[[\s\S]*?\]);/);
  const acornMatch = swCode.match(/const\s+ACORN_CDN_URL\s*=\s*"([^"]+)"/);

  if (!shellMatch) {
    throw new Error("No se encontró const SHELL_CACHE en sw.js");
  }
  if (!runtimeMatch) {
    throw new Error("No se encontró const RUNTIME_CACHE en sw.js");
  }
  if (!appShellMatch) {
    throw new Error("No se encontró const APP_SHELL_URLS en sw.js");
  }

  const shellCache = shellMatch[1];
  const swCacheVersion = shellCache.replace(/^studio-ide-shell-/, "");
  const runtimeCache = runtimeMatch[1];
  const wasmRuntimeCache = wasmMatch ? wasmMatch[1] : null;
  const appShellUrls = JSON.parse(appShellMatch[1]);
  const importMapCdnUrls = importMapMatch ? JSON.parse(importMapMatch[1]) : [];
  const acornCdnUrl = acornMatch ? acornMatch[1] : null;

  return {
    swCode,
    shellCache,
    swCacheVersion,
    runtimeCache,
    wasmRuntimeCache,
    appShellUrls,
    importMapCdnUrls,
    acornCdnUrl
  };
}

/**
 * Obtiene la versión `APP_VERSION` declarada en `js/ui/settingsModal.js`
 * sin disparar efectos secundarios de navegador al cargar helpers Node/E2E.
 */
export function readAppVersion(rootDir = ROOT_DIR) {
  const settingsPath = path.join(rootDir, "js/ui/settingsModal.js");
  const src = fs.readFileSync(settingsPath, "utf8");
  const match = src.match(/export\s+const\s+APP_VERSION\s*=\s*"([^"]+)"/);
  if (!match) {
    throw new Error("No se encontró export const APP_VERSION en js/ui/settingsModal.js");
  }
  return match[1];
}

/**
 * Importa dinámicamente `APP_VERSION` desde el módulo real `js/ui/settingsModal.js`
 * (pensado para tests que ya inicializaron `tests/setup.js`).
 */
export async function importAppVersion() {
  const mod = await import("../../js/ui/settingsModal.js");
  return mod.APP_VERSION;
}

export const SW_META = readSwMeta();
export const SHELL_CACHE = SW_META.shellCache;
export const SW_CACHE_VERSION = SW_META.swCacheVersion;
export const RUNTIME_CACHE = SW_META.runtimeCache;
export const WASM_RUNTIME_CACHE = SW_META.wasmRuntimeCache;
export const APP_SHELL_URLS = SW_META.appShellUrls;
export const APP_VERSION = readAppVersion();
