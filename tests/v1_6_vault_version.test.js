import "./setup.js";
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PBKDF2_ITERATIONS,
  encryptKeysPayload,
  decryptKeysPayload
} from "../js/security/keyVaultCrypto.js";
import {
  APP_VERSION,
  resolveInstalledAppVersionInfo,
  initSettingsModal
} from "../js/ui/settingsModal.js";
import { keyboardRouter } from "../js/ui/keyboardRouter.js";
import { APP_VERSION as META_APP_VERSION, RUNTIME_CACHE, SHELL_CACHE, SW_CACHE_VERSION } from "./helpers/appMeta.js";

function buildStorageSettingsDom() {
  const dialog = document.createElement("dialog");
  dialog.id = "settings-dialog";
  dialog.open = false;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };

  const storagePanel = document.createElement("div");
  storagePanel.id = "settings-panel-storage";
  storagePanel.setAttribute("data-tab", "storage");

  const pwaBlock = document.createElement("div");
  pwaBlock.className = "setting-info-block";

  const title = document.createElement("span");
  title.className = "setting-info-title";
  title.textContent = "Actualizaciones de la app (PWA)";

  const row = document.createElement("div");
  row.className = "field-row";

  const btnCheck = document.createElement("button");
  btnCheck.id = "btn-pwa-check-update";
  const btnReload = document.createElement("button");
  btnReload.id = "btn-pwa-reload-app";
  row.append(btnCheck, btnReload);

  const statusEl = document.createElement("p");
  statusEl.id = "pwa-update-status";
  statusEl.hidden = true;

  pwaBlock.append(title, row, statusEl);
  storagePanel.appendChild(pwaBlock);
  dialog.appendChild(storagePanel);
  document.body.appendChild(dialog);

  return { dialog, storagePanel, pwaBlock, statusEl };
}

describe("Bóveda OWASP 2023 (600k PBKDF2) e Indicador de Versión PWA", () => {
  const hadCaches = "caches" in globalThis;
  const originalCaches = globalThis.caches;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    keyboardRouter.modalStack = [];
    document.body.children = [];
  });

  afterEach(() => {
    if (hadCaches) {
      globalThis.caches = originalCaches;
    } else {
      delete globalThis.caches;
    }
  });

  test("Nuevas bóvedas usan 600_000 iteraciones PBKDF2-HMAC-SHA256 por defecto (OWASP 2023)", async () => {
    assert.equal(DEFAULT_PBKDF2_ITERATIONS, 600_000);

    const payload = JSON.stringify({ gemini: "AIzaSyOwasp2023TestKey1234567890" });
    const vaultJson = await encryptKeysPayload(payload, "PassphraseOwasp!2026");
    const parsed = JSON.parse(vaultJson);

    assert.equal(parsed.iterations, 600_000);
    assert.equal(parsed.kdf, "PBKDF2-SHA256");
    assert.equal(parsed.cipher, "AES-GCM-256");

    const decrypted = await decryptKeysPayload(vaultJson, "PassphraseOwasp!2026", {
      withMetadata: true
    });
    assert.equal(decrypted.plainJson, payload);
    assert.equal(decrypted.iterations, 600_000);
    assert.equal(decrypted.legacyNoAad, false);
  });

  test("Bóvedas legado de 310_000 iteraciones siguen descifrándose sin error", async () => {
    const payload = JSON.stringify({ groq: "gsk_legacy310kVaultTestKey123456" });
    const legacyVaultJson = await encryptKeysPayload(payload, "ClaveLegado310k!2025", {
      iterations: 310_000
    });
    const parsed = JSON.parse(legacyVaultJson);
    assert.equal(parsed.iterations, 310_000);

    const decrypted = await decryptKeysPayload(legacyVaultJson, "ClaveLegado310k!2025", {
      withMetadata: true
    });
    assert.equal(decrypted.plainJson, payload);
    assert.equal(decrypted.iterations, 310_000);
    assert.equal(decrypted.legacyNoAad, false);
  });

  test("Indicador de versión en Configuración → Almacenamiento renderiza versión y caché SW activa", async () => {
    assert.equal(APP_VERSION, META_APP_VERSION);

    globalThis.caches = {
      keys: async () => [
        RUNTIME_CACHE,
        "studio-ide-shell-v44",
        SHELL_CACHE
      ]
    };

    const { pwaBlock } = buildStorageSettingsDom();
    const modal = initSettingsModal({ editor: null });
    const info = await modal.refreshAppVersionInfo();

    const badge = document.getElementById("pwa-app-version");
    assert.ok(badge, "Debe crear el indicador #pwa-app-version dentro del bloque PWA");
    assert.equal(badge.parentElement, pwaBlock);
    assert.equal(info.version, META_APP_VERSION);
    assert.equal(info.swCacheVersion, SW_CACHE_VERSION);
    assert.equal(badge.textContent, `Studio IDE v${META_APP_VERSION} · Caché SW ${SW_CACHE_VERSION}`);
    assert.equal(badge.getAttribute("data-app-version"), META_APP_VERSION);
    assert.equal(badge.getAttribute("data-sw-cache"), SW_CACHE_VERSION);

    modal.destroy();
  });

  test(`Indicador de versión maneja ausencia de caches y errores de caches.keys() con fallback limpio a v${META_APP_VERSION}`, async () => {
    delete globalThis.caches;

    const fallbackInfo = await resolveInstalledAppVersionInfo();
    assert.equal(fallbackInfo.version, META_APP_VERSION);
    assert.equal(fallbackInfo.swCacheVersion, null);
    assert.equal(fallbackInfo.label, `Studio IDE v${META_APP_VERSION}`);

    const { pwaBlock } = buildStorageSettingsDom();
    const modal = initSettingsModal({ editor: null });
    await modal.refreshAppVersionInfo();

    const badge = document.getElementById("pwa-app-version");
    assert.ok(badge);
    assert.equal(badge.parentElement, pwaBlock);
    assert.equal(badge.textContent, `Studio IDE v${META_APP_VERSION}`);
    assert.equal(badge.getAttribute("data-sw-cache"), null);

    // También debe recuperarse limpiamente si caches.keys() rechaza
    globalThis.caches = {
      keys: async () => {
        throw new Error("CacheStorage bloqueado en modo privado");
      }
    };
    const errorFallback = await modal.refreshAppVersionInfo();
    assert.equal(errorFallback.swCacheVersion, null);
    assert.equal(badge.textContent, `Studio IDE v${META_APP_VERSION}`);

    modal.destroy();
  });
});
