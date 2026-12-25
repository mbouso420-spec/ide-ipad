import { keyboardRouter } from "./keyboardRouter.js";
import { getStorageQuotaEstimate, getPersistentStorageStatus, formatStorageBytes } from "../storage/storageQuota.js";
import { broadcastWorkspaceChange } from "../storage/workspaceDb.js";
import { escapeHtml, downloadBlob } from "../utils/dom.js";
import { getLanguage, setLanguageAsync, t } from "../i18n/i18n.js";
import { readStoredValue, saveStoredValue, removeStoredValue } from "../utils/storage.js";
import { estimateTokens } from "../ai/markdownRenderer.js";
import { THEME_STORAGE_KEY, THEME_CATALOG, applyTheme, getThemeLabel, normalizeThemeId } from "./themeManager.js";
import {
  applyPendingPwaUpdate,
  checkForPwaUpdate,
  hasPendingPwaUpdate,
  onPwaUpdateAvailable,
  reloadPwaApp
} from "../workspace/pwaBootstrap.js";
import { AUTOSAVE_STORAGE_KEY } from "../workspace/autosaveManager.js";
import {
  getStrictOfflinePreviewMode,
  setStrictOfflinePreviewMode
} from "../preview/previewUtils.js";
import {
  LEGACY_MIN_PASSPHRASE_LENGTH,
  MIN_PASSPHRASE_LENGTH,
  encryptKeysPayload,
  decryptKeysPayload,
  isEncryptedKeyVault
} from "../security/keyVaultCrypto.js";
import {
  AuthLockoutError,
  CREDENTIALS_UPDATED_EVENT,
  assertNotLockedOut,
  formatSafeErrorMessage,
  recordAuthFailure,
  recordAuthSuccess,
  withAuthLockoutGuard
} from "../security/credentialGuard.js";
import {
  AI_PROVIDERS,
  getKeyStorageMode,
  setKeyStorageMode,
  exportKeysBundle,
  syncCredentialsBackup,
  importKeysBundle,
  hasStoredCredentials,
  getApiKey,
  getSavedModel,
  getSavedProviderId,
  getAiTemperature,
  setAiTemperature,
  getAiContextBudget,
  setAiContextBudget,
  getModelContextWindow,
  getProviderQuotaStatus,
  getProviderLocalUsage,
  getUtcDayKey,
  getNextOfficialQuotaResetAt,
  formatQuotaResetLabel,
  evaluateQuotaRecord,
  validateApiKey,
  fetchLiveFreeModels
} from "../ai/providers.js";

export const APP_VERSION = "1.9.2";
const SW_SHELL_CACHE_PREFIX = "studio-ide-shell-";
const MAX_VAULT_FILE_BYTES = 1024 * 1024;
const QUOTA_TICK_INTERVAL_MS = 1000;

/**
 * Detecta la versión activa de caché del Service Worker (`studio-ide-shell-v*`)
 * consultando `caches.keys()` de forma segura y devuelve el texto formateado.
 * @param {{ keys?: () => Promise<string[]> } | null | undefined} [cachesApi]
 * @returns {Promise<{ version: string, swCacheVersion: string | null, label: string }>}
 */
export async function resolveInstalledAppVersionInfo(
  cachesApi = typeof caches !== "undefined" ? caches : null
) {
  let swCacheVersion = null;
  if (cachesApi && typeof cachesApi.keys === "function") {
    try {
      const keys = await cachesApi.keys();
      if (Array.isArray(keys)) {
        const candidates = [];
        for (const rawKey of keys) {
          if (typeof rawKey !== "string") continue;
          const lower = rawKey.toLowerCase();
          if (!lower.startsWith(SW_SHELL_CACHE_PREFIX)) continue;
          const suffix = rawKey.slice(SW_SHELL_CACHE_PREFIX.length).trim();
          if (!suffix || !/^v\d/i.test(suffix)) continue;
          const numMatch = suffix.match(/^v(\d+)/i);
          candidates.push({
            version: suffix,
            numeric: numMatch ? Number(numMatch[1]) : -1
          });
        }
        if (candidates.length > 0) {
          candidates.sort((a, b) => b.numeric - a.numeric);
          swCacheVersion = candidates[0].version;
        }
      }
    } catch {
      swCacheVersion = null;
    }
  }
  const label = swCacheVersion
    ? t("settings.pwa.versionWithCache", { version: APP_VERSION, cache: swCacheVersion })
    : t("settings.pwa.version", { version: APP_VERSION });
  return { version: APP_VERSION, swCacheVersion, label };
}

export const QUOTA_SIMULATION_PRESETS = Object.freeze([
  Object.freeze({ id: "mixed", label: "Mixto (4 estados)" }),
  Object.freeze({ id: "ready", label: "Disponible" }),
  Object.freeze({ id: "active", label: "Uso activo" }),
  Object.freeze({ id: "warning", label: "Cerca del límite" }),
  Object.freeze({ id: "limited", label: "Agotado" }),
  Object.freeze({ id: "reset", label: "Restablecido" })
]);

function formatUsdAmount(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "";
  return `$${value.toFixed(2)}`;
}

function buildSimulatedQuotaRecords(presetId, baseNow) {
  const dayUtc = getUtcDayKey(baseNow);
  const map = new Map();
  if (presetId === "ready") {
    for (const id of Object.keys(AI_PROVIDERS)) {
      map.set(id, null);
    }
    return map;
  }
  if (presetId === "active") {
    map.set("gemini", {
      limitRequests: 1500,
      remainingRequests: 1210,
      resetRequestsAt: baseNow + 6 * 3_600_000,
      updatedAt: baseNow
    });
    map.set("groq", {
      limitRequests: 14400,
      remainingRequests: 11520,
      resetRequestsAt: baseNow + 3 * 3_600_000,
      limitTokens: 6000,
      remainingTokens: 4500,
      resetTokensAt: baseNow + 42_000,
      updatedAt: baseNow
    });
    map.set("openrouter", {
      limitRequests: 20,
      remainingRequests: 15,
      resetRequestsAt: baseNow + 52_000,
      openRouterUsage: {
        limit: 10,
        limitRemaining: 7.45,
        usageDaily: 0.18,
        limitReset: "Diario 00:00 UTC",
        usageDayUtc: dayUtc
      },
      updatedAt: baseNow
    });
    map.set("mistral", {
      limitTokens: 500000,
      remainingTokens: 410000,
      resetTokensAt: baseNow + 55_000,
      updatedAt: baseNow
    });
    return map;
  }
  if (presetId === "warning") {
    map.set("gemini", {
      limitRequests: 1500,
      remainingRequests: 180,
      resetRequestsAt: baseNow + 4 * 3_600_000,
      updatedAt: baseNow
    });
    map.set("groq", {
      limitRequests: 14400,
      remainingRequests: 2100,
      resetRequestsAt: baseNow + 2 * 3_600_000,
      limitTokens: 6000,
      remainingTokens: 900,
      resetTokensAt: baseNow + 38_000,
      updatedAt: baseNow
    });
    map.set("openrouter", {
      limitRequests: 20,
      remainingRequests: 3,
      resetRequestsAt: baseNow + 40_000,
      openRouterUsage: {
        limit: 5,
        limitRemaining: 0.65,
        usageDaily: 0.85,
        limitReset: "Diario 00:00 UTC",
        usageDayUtc: dayUtc
      },
      updatedAt: baseNow
    });
    map.set("mistral", {
      limitTokens: 500000,
      remainingTokens: 85000,
      resetTokensAt: baseNow + 50_000,
      updatedAt: baseNow
    });
    return map;
  }
  if (presetId === "limited") {
    map.set("gemini", {
      limitRequests: 1500,
      remainingRequests: 0,
      resetRequestsAt: baseNow + 15_000,
      retryAfterAt: baseNow + 15_000,
      updatedAt: baseNow
    });
    map.set("groq", {
      limitRequests: 14400,
      remainingRequests: 1200,
      resetRequestsAt: baseNow + 2 * 3_600_000,
      limitTokens: 6000,
      remainingTokens: 0,
      resetTokensAt: baseNow + 45_000,
      retryAfterAt: baseNow + 45_000,
      updatedAt: baseNow
    });
    map.set("openrouter", {
      limitRequests: 20,
      remainingRequests: 0,
      resetRequestsAt: baseNow + 3 * 60_000,
      retryAfterAt: baseNow + 3 * 60_000,
      updatedAt: baseNow
    });
    map.set("mistral", {
      limitTokens: 500000,
      remainingTokens: 0,
      resetTokensAt: baseNow + 2 * 3_600_000 + 15 * 60_000,
      retryAfterAt: baseNow + 2 * 3_600_000 + 15 * 60_000,
      updatedAt: baseNow
    });
    return map;
  }
  if (presetId === "reset") {
    for (const id of Object.keys(AI_PROVIDERS)) {
      map.set(id, {
        lastResetAt: baseNow - 1000,
        lastResetNoticeUntil: baseNow + 5 * 60_000,
        updatedAt: baseNow - 1000
      });
    }
    return map;
  }
  // Default: "mixed" (muestra los 4 estados clave a la vez, con cuenta regresiva viva de 12 s en Mistral)
  map.set("gemini", null);
  map.set("groq", {
    limitRequests: 14400,
    remainingRequests: 11420,
    resetRequestsAt: baseNow + 2 * 3_600_000 + 15 * 60_000,
    limitTokens: 6000,
    remainingTokens: 4800,
    resetTokensAt: baseNow + 48_000,
    updatedAt: baseNow
  });
  map.set("openrouter", {
    limitRequests: 20,
    remainingRequests: 3,
    resetRequestsAt: baseNow + 45_000,
    openRouterUsage: {
      limit: 10,
      limitRemaining: 1.5,
      usageDaily: 0.42,
      limitReset: "Diario 00:00 UTC",
      usageDayUtc: dayUtc
    },
    updatedAt: baseNow
  });
  map.set("mistral", {
    limitTokens: 500000,
    remainingTokens: 0,
    resetTokensAt: baseNow + 12_000,
    retryAfterAt: baseNow + 12_000,
    updatedAt: baseNow
  });
  return map;
}

export const KEYBOARD_SHORTCUTS = [
  { combo: "Cmd/Ctrl + P", desc: "Apertura rápida de archivo y salto directo a línea (ej. app.js:145)", category: "Navegación" },
  { combo: "Cmd/Ctrl + K", desc: "Abrir Paleta de comandos y acciones rápidas (> )", category: "Navegación" },
  { combo: "Cmd/Ctrl + Shift + F", desc: "Búsqueda global de texto y expresiones regulares en todo el proyecto", category: "Búsqueda" },
  { combo: "Cmd/Ctrl + S", desc: "Forzar guardado inmediato en almacenamiento local IndexedDB", category: "Archivo" },
  { combo: "Cmd/Ctrl + \\", desc: "Alternar vista dividida del editor (Split View)", category: "Editor" },
  { combo: "Shift + Alt + F", desc: "Formatear e indentar el archivo activo (100% offline)", category: "Editor" },
  { combo: "Cmd/Ctrl + W / Alt + W", desc: "Cerrar pestaña activa (Alt+W prioritario en iPad Safari PWA)", category: "Editor" },
  { combo: "Cmd/Ctrl + Alt + Z", desc: "Alternar Modo Zen / enfoque total", category: "Paneles" },
  { combo: "Cmd/Ctrl + B", desc: "Alternar visibilidad del panel lateral del Explorador", category: "Paneles" },
  { combo: "Cmd/Ctrl + J", desc: "Alternar visibilidad del panel lateral del Asistente IA", category: "Paneles" },
  { combo: "Cmd/Ctrl + `", desc: "Alternar consola y problemas", category: "Paneles" },
  { combo: "Cmd/Ctrl + ,", desc: "Abrir ventana de Configuración y Atajos de Teclado", category: "General" },
  { combo: "Escape", desc: "Cerrar diálogo activo, menú o Modo Zen", category: "General" },
  { combo: "Enter", desc: "Confirmar acción en modales y ejecutar búsquedas", category: "General" }
];

/**
 * Inicializa el modal de Configuración y Preferencias del IDE.
 *
 * @param {{
 *   editor: {
 *     getFontSize: () => number,
 *     stepFontSize: (delta: number) => number,
 *     isWordWrapEnabled: () => boolean,
 *     toggleWordWrap: () => boolean,
 *     isMinimapVisible: () => boolean,
 *     toggleMinimap: () => boolean
 *   },
 *   onThemeChange?: (newTheme: string) => void,
 *   getContextSnapshot?: () => { activeFile?: { content?: string }, otherOpenFiles?: Array<{ content?: string }> },
 *   onSelectProvider?: (providerId: string) => void
 * }} config
 */
export function initSettingsModal({
  editor,
  onThemeChange,
  onHardwareKeyboardChange,
  onWordWrapChange,
  onMinimapChange,
  onKeyStorageModeChange,
  getContextSnapshot,
  onSelectProvider
}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  let modelsRenderController = null;
  const verifyControllers = new Map();
  const verifyFeedbackByProvider = new Map();
  const lastRenderedQuotaStates = new Map();
  const lastRenderedUsageRequests = new Map();
  let quotaCountdownTimer = 0;
  let simulationPreset = null;
  let simulationRecords = null;
  let simulationTimeOffsetMs = 0;

  const dialog = document.getElementById("settings-dialog");
  const openBtn = document.getElementById("btn-open-settings");
  const closeBtn = document.getElementById("btn-close-settings");

  const selectTheme = document.getElementById("select-theme");
  const selectLanguage = document.getElementById("setting-language");
  const themeGridEl = document.getElementById("settings-theme-grid");
  const chkWordWrap = document.getElementById("setting-word-wrap");
  const chkMinimap = document.getElementById("setting-minimap");
  const chkHardwareKeyboard = document.getElementById("setting-hardware-keyboard");
  const selectKeyStorage = document.getElementById("setting-key-storage");
  const selectAutosave = document.getElementById("setting-autosave-delay");
  const chkStrictOfflinePreview = document.getElementById("settings-strict-offline-preview");
  const aiTempInput = document.getElementById("setting-ai-temperature");
  const aiTempValueEl = document.getElementById("setting-ai-temperature-value");
  const aiContextBudgetSelect = document.getElementById("setting-ai-context-budget");
  const wasmCacheStatusEl = document.getElementById("wasm-cache-status");
  const btnClearWasmCache = document.getElementById("btn-clear-wasm-cache");
  const modelsListEl = document.getElementById("settings-active-models-list");
  const simToggleBtn = document.getElementById("btn-models-sim-toggle");
  const simBarEl = document.getElementById("models-sim-bar");
  const quotaTextEl = document.getElementById("setting-quota-text");
  const btnPwaApplyUpdate = document.getElementById("btn-pwa-apply-update");
  const btnPwaCheckUpdate = document.getElementById("btn-pwa-check-update");
  const btnPwaReloadApp = document.getElementById("btn-pwa-reload-app");
  const pwaUpdateStatusEl = document.getElementById("pwa-update-status");
  const vaultPassphraseInput = document.getElementById("vault-passphrase-input");
  const btnExportVault = document.getElementById("btn-export-keys-encrypted");
  const btnImportVault = document.getElementById("btn-import-keys-encrypted");
  const vaultFileInput = document.getElementById("vault-import-file");
  const vaultStatusEl = document.getElementById("vault-transfer-status");
  const shortcutsFilter = document.getElementById("setting-shortcuts-filter");
  const shortcutsListEl = document.getElementById("setting-shortcuts-list");

  const tabButtons = dialog?.querySelectorAll(".settings-tab-btn");
  const tabPanels = dialog?.querySelectorAll(".settings-tab-panel");
  const panelModelsEl = dialog?.querySelector?.('.settings-tab-panel[data-tab="models"]') || null;

  function stopQuotaCountdownTimer() {
    if (quotaCountdownTimer) {
      const timerApi = typeof window !== "undefined" ? window : globalThis;
      timerApi.clearInterval(quotaCountdownTimer);
      quotaCountdownTimer = 0;
    }
  }

  function abortAllVerifications() {
    for (const ctrl of verifyControllers.values()) {
      try {
        ctrl?.abort?.();
      } catch {
        // Ignorar abort redundante
      }
    }
    verifyControllers.clear();
    for (const [pid, info] of verifyFeedbackByProvider.entries()) {
      if (info?.status === "checking") {
        verifyFeedbackByProvider.delete(pid);
      }
    }
  }

  function isModelsTabVisible() {
    if (!dialog?.open) return false;
    if (typeof document !== "undefined" && document.hidden) return false;
    if (panelModelsEl && panelModelsEl.hidden) return false;
    return true;
  }

  function getQuotaNowMs() {
    return Date.now() + (simulationPreset ? simulationTimeOffsetMs : 0);
  }

  function getEffectiveQuotaStatus(providerId, hasKey, nowMs = getQuotaNowMs()) {
    if (simulationPreset && simulationRecords) {
      return evaluateQuotaRecord(providerId, simulationRecords.get(providerId) ?? null, nowMs);
    }
    if (!hasKey) return null;
    return getProviderQuotaStatus(providerId, nowMs);
  }

  function exitSimulationMode(shouldRefresh = true) {
    const wasActive = Boolean(simulationPreset);
    simulationPreset = null;
    simulationRecords = null;
    simulationTimeOffsetMs = 0;
    syncSimulationBarUi();
    if (wasActive && shouldRefresh) {
      refreshTokensMeter();
    }
  }

  function activateSimulationPreset(presetId) {
    const valid = QUOTA_SIMULATION_PRESETS.some((p) => p.id === presetId) ? presetId : "mixed";
    const baseNow = Date.now();
    simulationPreset = valid;
    simulationTimeOffsetMs = 0;
    simulationRecords = buildSimulatedQuotaRecords(valid, baseNow);
    syncSimulationBarUi();
    refreshTokensMeter();
  }

  function advanceSimulationReset() {
    if (!simulationPreset || !simulationRecords) return;
    const nowMs = getQuotaNowMs();
    let nearestResetAt = Infinity;
    for (const pid of Object.keys(AI_PROVIDERS)) {
      const st = evaluateQuotaRecord(pid, simulationRecords.get(pid) ?? null, nowMs);
      if (st.resetAt && st.resetAt > nowMs && st.resetAt < nearestResetAt) {
        nearestResetAt = st.resetAt;
      }
    }
    if (Number.isFinite(nearestResetAt)) {
      simulationTimeOffsetMs += nearestResetAt - nowMs + 1000;
      refreshTokensMeter();
    }
  }

  function hasAnyActiveSimulatedCountdown() {
    if (!simulationPreset || !simulationRecords) return false;
    const nowMs = getQuotaNowMs();
    for (const pid of Object.keys(AI_PROVIDERS)) {
      const st = evaluateQuotaRecord(pid, simulationRecords.get(pid) ?? null, nowMs);
      if (st.resetAt && st.resetAt > nowMs) return true;
    }
    return false;
  }

  function syncSimulationBarUi() {
    const active = Boolean(simulationPreset);
    if (simToggleBtn) {
      simToggleBtn.setAttribute("aria-pressed", String(active));
      simToggleBtn.classList.toggle("is-active", active);
    }
    if (!simBarEl) return;
    simBarEl.hidden = !active;
    if (!active) {
      simBarEl.innerHTML = "";
      return;
    }
    simBarEl.innerHTML = "";

    const banner = document.createElement("div");
    banner.className = "models-sim-banner";
    banner.setAttribute("role", "status");
    const bannerText = document.createElement("span");
    bannerText.className = "models-sim-banner-text";
    bannerText.textContent = t("settings.models.simBanner");
    const exitBtn = document.createElement("button");
    exitBtn.type = "button";
    exitBtn.className = "btn btn-ghost btn-sm";
    exitBtn.setAttribute("data-sim-action", "exit");
    exitBtn.textContent = t("settings.models.simExit");
    exitBtn.addEventListener("click", () => exitSimulationMode(true));
    banner.appendChild(bannerText);
    banner.appendChild(exitBtn);

    const presetsRow = document.createElement("div");
    presetsRow.className = "models-sim-presets";
    presetsRow.setAttribute("role", "group");
    presetsRow.setAttribute("aria-label", t("settings.models.simGroupAria"));

    for (const preset of QUOTA_SIMULATION_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = simulationPreset === preset.id;
      btn.className = isSelected ? "models-sim-pill is-active" : "models-sim-pill";
      btn.setAttribute("data-sim-preset", preset.id);
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.textContent = t(`settings.models.simPreset.${preset.id}`);
      btn.addEventListener("click", () => activateSimulationPreset(preset.id));
      presetsRow.appendChild(btn);
    }

    if (hasAnyActiveSimulatedCountdown()) {
      const advanceBtn = document.createElement("button");
      advanceBtn.type = "button";
      advanceBtn.className = "models-sim-pill models-sim-advance";
      advanceBtn.setAttribute("data-sim-action", "advance-reset");
      advanceBtn.textContent = t("settings.models.simAdvance");
      advanceBtn.title = t("settings.models.simAdvance.title");
      advanceBtn.addEventListener("click", () => advanceSimulationReset());
      presetsRow.appendChild(advanceBtn);
    }

    simBarEl.appendChild(banner);
    simBarEl.appendChild(presetsRow);
  }

  function tickQuotaCountdowns() {
    if (!isModelsTabVisible()) {
      stopQuotaCountdownTimer();
      return;
    }
    const nowMs = getQuotaNowMs();
    let anyActiveCountdown = false;
    let stateTransitioned = false;

    for (const p of Object.values(AI_PROVIDERS || {})) {
      const key = getApiKey(p.id);
      const hasKey = Boolean(key && key.trim());
      const quota = getEffectiveQuotaStatus(p.id, hasKey, nowMs);
      const localUsage = !simulationPreset && hasKey ? getProviderLocalUsage(p.id, nowMs) : null;
      const prevState = lastRenderedQuotaStates.get(p.id) || "unconfigured";
      const nextState = quota ? quota.state : "unconfigured";
      const prevReqs = lastRenderedUsageRequests.get(p.id) || 0;
      const nextReqs = localUsage ? localUsage.requests : 0;
      if (nextState !== prevState || (prevReqs > 0 && nextReqs === 0)) {
        stateTransitioned = true;
        break;
      }
      const unconfiguredSchedule = !simulationPreset && !hasKey
        ? getNextOfficialQuotaResetAt(p.id, nowMs)
        : null;
      const effectiveResetAt =
        quota?.resetAt ||
        (!simulationPreset && hasKey
          ? quota?.scheduledResetAt || (localUsage?.periodResetAt > nowMs ? localUsage.periodResetAt : null)
          : unconfiguredSchedule?.resetAt > nowMs
            ? unconfiguredSchedule.resetAt
            : null);
      if (effectiveResetAt && effectiveResetAt > nowMs) {
        anyActiveCountdown = true;
        const resetEl = modelsListEl?.querySelector?.(`[data-quota-reset-el="${p.id}"]`);
        const nextLabel = quota?.resetAt ? quota.resetLabel : formatQuotaResetLabel(effectiveResetAt, nowMs);
        if (resetEl && nextLabel) {
          resetEl.textContent = nextLabel;
        }
      }
    }

    if (stateTransitioned) {
      refreshTokensMeter();
      return;
    }
    if (!anyActiveCountdown) {
      stopQuotaCountdownTimer();
    }
  }

  function syncQuotaCountdownTimer(hasActiveCountdown) {
    if (hasActiveCountdown && isModelsTabVisible()) {
      if (!quotaCountdownTimer) {
        const timerApi = typeof window !== "undefined" ? window : globalThis;
        quotaCountdownTimer = timerApi.setInterval(tickQuotaCountdowns, QUOTA_TICK_INTERVAL_MS);
        if (quotaCountdownTimer && typeof quotaCountdownTimer.unref === "function") {
          quotaCountdownTimer.unref();
        }
      }
    } else {
      stopQuotaCountdownTimer();
    }
  }

  function syncThemeSwatchSelection(activeId) {
    if (!themeGridEl) return;
    const normalized = normalizeThemeId(activeId);
    const cards = themeGridEl.querySelectorAll?.(".theme-swatch-card") || [];
    cards.forEach((card) => {
      const cid = card.dataset?.themeId || card.getAttribute?.("data-theme-id");
      const active = cid === normalized;
      card.classList.toggle("is-active", active);
      card.setAttribute("aria-checked", String(active));
      card.setAttribute("tabindex", active ? "0" : "-1");
    });
  }

  function applySelectedTheme(themeId) {
    const normalized = normalizeThemeId(themeId);
    applyTheme(normalized, {
      persist: true,
      broadcast: true,
      saveStoredValue,
      removeStoredValue,
      broadcastWorkspaceChange,
      onThemeChange
    });
    if (selectTheme) {
      selectTheme.value = normalized;
    }
    syncThemeSwatchSelection(normalized);
  }

  function renderThemeSwatchGrid(activeId = "default") {
    if (!themeGridEl) return;
    const normalized = normalizeThemeId(activeId);
    themeGridEl.innerHTML = "";
    themeGridEl.setAttribute("role", "radiogroup");
    themeGridEl.setAttribute("aria-label", t("settings.theme.groupAria"));

    for (const theme of THEME_CATALOG) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = theme.id === normalized;
      const localizedLabel = getThemeLabel(theme.id);
      btn.className = isSelected ? "theme-swatch-card is-active" : "theme-swatch-card";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(isSelected));
      btn.setAttribute("tabindex", isSelected ? "0" : "-1");
      btn.setAttribute("data-theme-id", theme.id);
      btn.setAttribute("aria-label", localizedLabel);
      btn.title = localizedLabel;

      const dotsWrap = document.createElement("span");
      dotsWrap.className = "theme-swatch-dots";
      dotsWrap.setAttribute("aria-hidden", "true");
      for (const color of theme.swatches || []) {
        const dot = document.createElement("span");
        dot.className = "theme-swatch-dot";
        dot.style.setProperty("--swatch-color", color);
        dotsWrap.appendChild(dot);
      }

      const nameEl = document.createElement("span");
      nameEl.className = "theme-swatch-name";
      nameEl.textContent = theme.shortLabel || theme.label;

      const badgeEl = document.createElement("span");
      badgeEl.className = "theme-swatch-group";
      badgeEl.textContent = theme.isLight ? t("settings.theme.light") : t("settings.theme.dark");

      btn.appendChild(dotsWrap);
      btn.appendChild(nameEl);
      btn.appendChild(badgeEl);
      btn.addEventListener("click", () => applySelectedTheme(theme.id), listenOpts);
      themeGridEl.appendChild(btn);
    }
  }

  function open() {
    if (!dialog) return;
    if (!dialog.open) {
      dialog.showModal();
    }
    syncControlsWithState();
    refreshStorageInfo();
    void refreshWasmCacheStatus();
    refreshAppVersionInfo();
    syncPwaUpdateControls();
    if (shortcutsFilter) shortcutsFilter.value = "";
    renderShortcutsList("");
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
    setVaultStatus("", "neutral");
    keyboardRouter.pushModal({
      id: "settings-dialog",
      blockGlobalShortcuts: true,
      onEscape: () => close()
    });
  }

  function resetSessionUiState() {
    stopQuotaCountdownTimer();
    abortAllVerifications();
    exitSimulationMode(false);
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
  }

  function close() {
    resetSessionUiState();
    keyboardRouter.popModal("settings-dialog");
    if (dialog?.open) {
      dialog.close();
    }
  }

  function refreshTokensMeter() {
    const pctEl = document.getElementById("models-tokens-pct");
    const fillEl = document.getElementById("models-meter-fill");
    const detailEl = document.getElementById("models-tokens-detail");
    const remainingEl = document.getElementById("models-tokens-remaining");
    const trackEl = dialog?.querySelector(".models-meter-track");

    let contextChars = 0;
    try {
      const snapshot = getContextSnapshot ? getContextSnapshot() : null;
      if (snapshot?.activeFile?.content) {
        contextChars += snapshot.activeFile.content.length;
      }
      if (snapshot?.otherOpenFiles) {
        for (const f of snapshot.otherOpenFiles) {
          contextChars += (f.content || "").length;
        }
      }
    } catch (_) {}

    const rawEstimated = estimateTokens(contextChars);
    const usedTokens = Number.isFinite(rawEstimated) && rawEstimated >= 0 ? Math.floor(rawEstimated) : 0;
    const isSimulated = Boolean(simulationPreset);
    const nowMs = getQuotaNowMs();
    const activeProviderId = getSavedProviderId();
    let effectiveProviderId = activeProviderId;
    let activeKey = getApiKey(activeProviderId);

    const allProviders = Object.keys(AI_PROVIDERS);
    const connectedProviders = allProviders.filter((pid) => Boolean(getApiKey(pid)?.trim()));

    if (!activeKey && connectedProviders.length > 0) {
      effectiveProviderId = connectedProviders[0];
      activeKey = getApiKey(effectiveProviderId);
    }

    const hasKey = Boolean(activeKey && activeKey.trim());
    const activeModelId = getSavedModel(effectiveProviderId);
    const provider = AI_PROVIDERS[effectiveProviderId] || AI_PROVIDERS.gemini;
    const maxModelTokens = getModelContextWindow(effectiveProviderId, activeModelId);

    const uiLocale = getLanguage();
    if (isSimulated) {
      const remainingTokens = Math.max(0, maxModelTokens - usedTokens);
      const availablePct = maxModelTokens > 0
        ? Math.max(0, Math.min(100, Math.round((remainingTokens / maxModelTokens) * 100)))
        : 100;
      if (pctEl) {
        pctEl.textContent = t("settings.models.simPct");
        pctEl.className = "models-tokens-badge badge-sim";
      }
      if (fillEl) {
        fillEl.style.setProperty("--progress-val", String(availablePct));
        fillEl.dataset.state = availablePct > 40 ? "good" : availablePct > 15 ? "warning" : "low";
      }
      if (trackEl) {
        trackEl.setAttribute("aria-valuenow", String(availablePct));
      }
      if (detailEl) {
        detailEl.textContent = t("settings.models.simDetail", { used: usedTokens.toLocaleString(uiLocale) });
      }
      if (remainingEl) {
        remainingEl.textContent = t("settings.models.simRemaining");
      }
    } else if (!hasKey) {
      if (pctEl) {
        pctEl.textContent = t("settings.models.noKeyBadge");
        pctEl.className = "models-tokens-badge badge-neutral";
      }
      if (fillEl) {
        fillEl.style.setProperty("--progress-val", "0");
        fillEl.dataset.state = "inactive";
      }
      if (trackEl) {
        trackEl.setAttribute("aria-valuenow", "0");
      }
      if (detailEl) {
        detailEl.textContent = t("settings.models.noKeyDetail", { used: usedTokens.toLocaleString(uiLocale) });
      }
      if (remainingEl) {
        remainingEl.textContent = t("settings.models.noKeyRemaining");
      }
    } else {
      const activeQuota = getProviderQuotaStatus(effectiveProviderId, nowMs);
      const remainingTokens = Math.max(0, maxModelTokens - usedTokens);
      const availablePct = maxModelTokens > 0
        ? Math.max(0, Math.min(100, Math.round((remainingTokens / maxModelTokens) * 100)))
        : 100;

      if (pctEl) {
        if (activeQuota?.state === "limited") {
          pctEl.textContent = t("settings.models.limitedBadge", { provider: provider.name.split(" ")[0] });
          pctEl.className = "models-tokens-badge badge-limited";
        } else {
          pctEl.textContent = t("settings.models.connectedBadge", {
            connected: connectedProviders.length,
            total: allProviders.length,
            provider: provider.name.split(" ")[0]
          });
          pctEl.className = "models-tokens-badge";
        }
      }
      if (fillEl) {
        fillEl.style.setProperty("--progress-val", String(availablePct));
        fillEl.dataset.state = activeQuota?.state === "limited"
          ? "low"
          : availablePct > 40
            ? "good"
            : availablePct > 15
              ? "warning"
              : "low";
      }
      if (trackEl) {
        trackEl.setAttribute("aria-valuenow", String(availablePct));
      }
      if (detailEl) {
        detailEl.textContent = t("settings.models.contextDetail", {
          used: usedTokens.toLocaleString(uiLocale),
          max: maxModelTokens.toLocaleString(uiLocale)
        });
      }
      if (remainingEl) {
        remainingEl.textContent = t("settings.models.contextRemaining", {
          remaining: remainingTokens.toLocaleString(uiLocale),
          provider: provider.name.split(" ")[0]
        });
      }
    }

    syncSimulationBarUi();
    renderActiveModelsList(usedTokens);
  }

  function formatQuotaSummary(quota, localUsage = null, isSimulated = false, nowMs = Date.now()) {
    if (!quota) {
      return { state: "ready", main: t("settings.models.quotaReady"), reset: "", pct: 100, showBar: false };
    }
    const safePct = Number.isFinite(quota.availablePct)
      ? Math.max(0, Math.min(100, Math.round(quota.availablePct)))
      : 100;
    const dynamicResetFallback =
      quota.scheduledResetLabel ||
      (localUsage?.periodResetAt && localUsage.periodResetAt > nowMs
        ? formatQuotaResetLabel(localUsage.periodResetAt, nowMs)
        : quota.resetKind === "rolling24h"
          ? t("settings.models.quotaRolling24h")
          : quota.resetCadence);

    if (quota.state === "limited") {
      return {
        state: "limited",
        main: t("settings.models.quotaLimited"),
        reset: quota.resetLabel || dynamicResetFallback,
        pct: 0,
        showBar: true
      };
    }
    if (quota.state === "warning" || quota.state === "active") {
      const uiLocale = getLanguage();
      const parts = [];
      if (Number.isFinite(quota.limitRequests) && Number.isFinite(quota.remainingRequests)) {
        parts.push(`${quota.remainingRequests.toLocaleString(uiLocale)} / ${quota.limitRequests.toLocaleString(uiLocale)} req`);
      }
      if (Number.isFinite(quota.limitTokens) && Number.isFinite(quota.remainingTokens)) {
        parts.push(`${quota.remainingTokens.toLocaleString(uiLocale)} / ${quota.limitTokens.toLocaleString(uiLocale)} tok/min`);
      }
      const prefix = quota.state === "warning"
        ? t("settings.models.quotaWarning", { pct: safePct })
        : t("settings.models.quotaActive", { pct: safePct });
      const detail = parts.length > 0 ? `${prefix}: ${parts.join(" · ")}` : prefix;
      return {
        state: quota.state,
        main: detail,
        reset: quota.resetLabel || dynamicResetFallback,
        pct: safePct,
        showBar: true
      };
    }
    if (quota.state === "reset") {
      return {
        state: "reset",
        main: t("settings.models.quotaReset"),
        reset: isSimulated ? quota.resetCadence : dynamicResetFallback,
        pct: 100,
        showBar: true
      };
    }
    const orUsage = quota.openRouterUsage;
    if (orUsage && (Number.isFinite(orUsage.limitRemaining) || Number.isFinite(orUsage.usageDaily))) {
      const parts = [];
      if (Number.isFinite(orUsage.limitRemaining)) parts.push(t("settings.models.quotaBalance", { amount: formatUsdAmount(orUsage.limitRemaining) }));
      if (Number.isFinite(orUsage.usageDaily)) parts.push(t("settings.models.quotaUsedToday", { amount: formatUsdAmount(orUsage.usageDaily) }));
      return {
        state: "active",
        main: t("settings.models.quotaOpenRouter", { parts: parts.join(" · ") }),
        reset: isSimulated
          ? orUsage.limitReset
            ? t("settings.models.quotaResetLabel", { label: orUsage.limitReset })
            : quota.resetCadence
          : quota.scheduledResetLabel || (orUsage.limitReset ? t("settings.models.quotaResetLabel", { label: orUsage.limitReset }) : quota.resetCadence),
        pct: safePct,
        showBar: false
      };
    }
    if (isSimulated) {
      return {
        state: "ready",
        main: t("settings.models.quotaAvailableNoLimit"),
        reset: quota.resetCadence,
        pct: 100,
        showBar: false
      };
    }
    const readyLabels = {
      gemini: t("settings.models.quotaReadyGemini"),
      groq: t("settings.models.quotaReadyGroq"),
      openrouter: t("settings.models.quotaReadyOpenRouter"),
      mistral: t("settings.models.quotaReadyMistral")
    };
    return {
      state: "ready",
      main: readyLabels[quota.providerId] || t("settings.models.quotaAvailableNoLimit"),
      reset: dynamicResetFallback,
      pct: 100,
      showBar: false
    };
  }

  function renderActiveModelsList(usedTokens = 0) {
    if (!modelsListEl) return;
    const safeUsedTokens = Number.isFinite(usedTokens) && usedTokens >= 0 ? Math.floor(usedTokens) : 0;
    const isSimulated = Boolean(simulationPreset);
    const nowMs = getQuotaNowMs();
    const activeProviderId = getSavedProviderId();
    const providers = Object.values(AI_PROVIDERS || {});
    let hasActiveCountdown = false;
    lastRenderedQuotaStates.clear();
    lastRenderedUsageRequests.clear();

    modelsListEl.innerHTML = providers
      .map((p) => {
        const key = getApiKey(p.id);
        const hasKey = Boolean(key && key.trim());
        const showConnectedLook = hasKey || isSimulated;
        const isCurrentActive = p.id === activeProviderId;
        const savedModel = getSavedModel(p.id) || p.models?.[0]?.id || t("common.default");
        const maxTokens = getModelContextWindow(p.id, savedModel);
        const verifyInfo = !isSimulated ? verifyFeedbackByProvider.get(p.id) || null : null;
        const keyFailedVerify = Boolean(
          verifyInfo && (verifyInfo.status === "invalid" || verifyInfo.status === "locked")
        );
        const quota = !keyFailedVerify ? getEffectiveQuotaStatus(p.id, hasKey, nowMs) : null;
        const localUsage = !keyFailedVerify && hasKey && !isSimulated ? getProviderLocalUsage(p.id, nowMs) : null;
        const quotaInfo = quota ? formatQuotaSummary(quota, localUsage, isSimulated, nowMs) : null;

        const unconfiguredSchedule =
          !keyFailedVerify && !hasKey && !isSimulated ? getNextOfficialQuotaResetAt(p.id, nowMs) : null;
        const effectiveResetAt =
          quota?.resetAt ||
          (!keyFailedVerify && hasKey && !isSimulated
            ? quota?.scheduledResetAt || (localUsage?.periodResetAt > nowMs ? localUsage.periodResetAt : null)
            : unconfiguredSchedule?.resetAt > nowMs
              ? unconfiguredSchedule.resetAt
              : null);

        if (effectiveResetAt && effectiveResetAt > nowMs) {
          hasActiveCountdown = true;
        }
        lastRenderedQuotaStates.set(p.id, quota ? quota.state : "unconfigured");
        lastRenderedUsageRequests.set(p.id, localUsage ? localUsage.requests : 0);

        const uiLocale = getLanguage();
        const contextLineText = showConnectedLook
          ? t("settings.models.providerContextOpen", { used: safeUsedTokens.toLocaleString(uiLocale), max: maxTokens.toLocaleString(uiLocale) })
          : t("settings.models.providerContextCap", { max: maxTokens.toLocaleString(uiLocale) });

        let quotaHtml = "";
        if (!keyFailedVerify) {
          if (showConnectedLook && quotaInfo) {
            const barHtml = quotaInfo.showBar
              ? `
            <div class="models-quota-bar" role="progressbar" aria-label="${escapeHtml(t("settings.models.quotaBarAria", { name: p.name }))}" aria-valuenow="${quotaInfo.pct}" aria-valuemin="0" aria-valuemax="100">
              <div class="models-quota-bar-fill" style="--quota-val: ${quotaInfo.pct};" data-quota-state="${escapeHtml(quotaInfo.state)}"></div>
            </div>`
              : "";
            const safeConsoleUrl =
              typeof p.consoleUrl === "string" && p.consoleUrl.startsWith("https://")
                ? p.consoleUrl
                : "";
            const consoleLinkHtml = safeConsoleUrl
              ? `<a class="models-quota-console-link" href="${escapeHtml(safeConsoleUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t("settings.models.consoleLink", { label: p.consoleLabel || p.name }))}</a>`
              : "";
            const usageHtml =
              localUsage || consoleLinkHtml
                ? `
            <div class="models-quota-usage"${localUsage ? ` data-local-usage-el="${escapeHtml(p.id)}"` : ""}>
              ${localUsage ? `<span>${escapeHtml(t("settings.models.localUsage", { period: localUsage.periodLabel, requests: localUsage.requests.toLocaleString(uiLocale), unit: localUsage.requests === 1 ? t("settings.models.reqSingular") : t("settings.models.reqPlural"), tokens: localUsage.tokens.toLocaleString(uiLocale) }))}</span>` : ""}
              ${consoleLinkHtml}
            </div>`
                : "";
            quotaHtml = `
          <div class="models-provider-quota" data-quota-state="${escapeHtml(quotaInfo.state)}" data-quota-provider="${escapeHtml(p.id)}">
            <div class="models-quota-row">
              <span class="models-quota-main">${escapeHtml(quotaInfo.main)}</span>
              ${quotaInfo.reset ? `<span class="models-quota-reset" data-quota-reset-el="${escapeHtml(p.id)}">${escapeHtml(quotaInfo.reset)}</span>` : ""}
            </div>
            ${usageHtml}
            ${barHtml}
          </div>`;
          } else {
            const cadence = p.resetCadence || p.freeQuota || "";
            const unconfiguredResetLabel = unconfiguredSchedule?.resetAt
              ? formatQuotaResetLabel(unconfiguredSchedule.resetAt, nowMs)
              : unconfiguredSchedule?.resetKind === "rolling24h"
                ? t("settings.models.rolling24hCalc")
                : "";
            quotaHtml = `
          <div class="models-provider-quota" data-quota-state="unconfigured" data-quota-provider="${escapeHtml(p.id)}">
            <div class="models-quota-row">
              <span class="models-quota-main">${escapeHtml(t("settings.models.noKeyCadence", { cadence }))}</span>
              ${unconfiguredResetLabel ? `<span class="models-quota-reset" data-quota-reset-el="${escapeHtml(p.id)}">${escapeHtml(unconfiguredResetLabel)}</span>` : ""}
            </div>
          </div>`;
          }
        }

        const verifyHtml = hasKey && verifyInfo
          ? `
          <div class="models-verify-feedback ${verifyInfo.status === "valid" ? "is-valid" : verifyInfo.status === "invalid" || verifyInfo.status === "locked" ? "is-invalid" : ""}" role="status">
            ${escapeHtml(verifyInfo.message)}
          </div>`
          : "";

        const statusBadgeClass = isSimulated
          ? "badge-sim"
          : hasKey
            ? "badge-connected"
            : "badge-disconnected";
        const statusBadgeLabel = isSimulated
          ? t("settings.models.badgeSimulated")
          : hasKey
            ? t("settings.models.badgeConnected")
            : t("settings.models.badgeDisconnected");
        const isCheckingThis = verifyInfo?.status === "checking";

        const providerTitleKey = `settings.models.provider.${p.id}`;
        const translatedProviderName = t(providerTitleKey);
        const providerDisplayName = translatedProviderName !== providerTitleKey ? translatedProviderName : p.name;

        return `
        <div class="models-provider-item ${isCurrentActive ? "is-active-provider" : ""}" role="listitem">
          <div class="models-provider-top">
            <div class="models-provider-header">
              <span class="models-provider-name">${escapeHtml(providerDisplayName)}</span>
              ${isCurrentActive ? `<span class="models-active-pill">${escapeHtml(t("settings.models.inUsePill"))}</span>` : ""}
              <span class="models-status-badge ${statusBadgeClass}">
                ${escapeHtml(statusBadgeLabel)}
              </span>
            </div>
            <div class="models-provider-actions">
              ${
                hasKey && !isSimulated
                  ? `<button type="button" class="btn btn-ghost btn-sm btn-provider-verify" data-verify-provider="${escapeHtml(p.id)}" ${isCheckingThis ? "disabled" : ""} title="${escapeHtml(t("settings.models.verify.title"))}">${escapeHtml(isCheckingThis ? t("settings.models.verifying") : t("settings.models.verify"))}</button>`
                  : ""
              }
              <button
                type="button"
                class="btn ${isCurrentActive ? "btn-secondary" : "btn-ghost"} btn-sm btn-provider-action"
                data-provider-id="${escapeHtml(p.id)}"
                title="${escapeHtml(hasKey ? (isCurrentActive ? t("settings.models.activeTitle") : t("settings.models.useTitle")) : t("settings.models.configureTitle"))}"
              >
                ${escapeHtml(hasKey ? (isCurrentActive ? t("settings.models.activeBtn") : t("settings.models.useBtn")) : t("settings.models.configureBtn"))}
              </button>
            </div>
          </div>

          <div class="models-provider-meta">
            <span class="models-provider-model code-font">${escapeHtml(savedModel)}</span>
            <span class="models-provider-hint">${escapeHtml(p.freeQuota || p.helpText || "")}</span>
          </div>

          ${quotaHtml}
          ${verifyHtml}

          <div class="models-provider-context-line code-font">${escapeHtml(contextLineText)}</div>
        </div>
      `;
      })
      .join("");

    modelsRenderController?.abort();
    modelsRenderController = typeof AbortController === "function" ? new AbortController() : null;
    const renderOpts = modelsRenderController ? { signal: modelsRenderController.signal } : undefined;

    const verifyButtons = modelsListEl.querySelectorAll(".btn-provider-verify");
    if (verifyButtons && verifyButtons.length > 0) {
      verifyButtons.forEach((btn) => {
        btn.addEventListener("click", async () => {
          const pid = btn.dataset?.verifyProvider || btn.getAttribute?.("data-verify-provider");
          if (!pid || simulationPreset) return;
          const key = getApiKey(pid);
          if (!key) return;
          verifyControllers.get(pid)?.abort?.();
          const ctrl = typeof AbortController === "function" ? new AbortController() : null;
          verifyControllers.set(pid, ctrl);
          verifyFeedbackByProvider.set(pid, {
            status: "checking",
            message: t("settings.models.verifyingMsg")
          });
          refreshTokensMeter();
          try {
            const res = await validateApiKey(pid, key, ctrl?.signal, { forceRevalidate: true });
            if (verifyControllers.get(pid) !== ctrl) return;
            verifyFeedbackByProvider.set(pid, {
              status: res.status,
              message: res.message
            });
            if (res.status === "valid" && AI_PROVIDERS[pid]?.supportsLiveModels) {
              try {
                await fetchLiveFreeModels(pid, key, ctrl?.signal, { trackAuthFailure: false });
              } catch {
                // Sincronización de modelos best-effort
              }
            }
          } catch (err) {
            if (verifyControllers.get(pid) !== ctrl) return;
            verifyFeedbackByProvider.set(pid, {
              status: "unknown",
              message: formatSafeErrorMessage(err, [key], t("settings.models.verifyError"))
            });
          } finally {
            if (verifyControllers.get(pid) === ctrl) {
              verifyControllers.delete(pid);
              refreshTokensMeter();
            }
          }
        }, renderOpts);
      });
    }

    const buttons = modelsListEl.querySelectorAll(".btn-provider-action");
    if (buttons && buttons.length > 0) {
      buttons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const pid = btn.dataset?.providerId || btn.getAttribute?.("data-provider-id");
          if (pid) {
            close();
            onSelectProvider?.(pid);
          }
        }, renderOpts);
      });
    } else {
      for (const p of providers) {
        const btn = document.createElement("button");
        btn.setAttribute("data-provider-id", p.id);
        btn.addEventListener("click", () => {
          close();
          onSelectProvider?.(p.id);
        }, renderOpts);
        modelsListEl.appendChild(btn);
      }
    }

    syncQuotaCountdownTimer(hasActiveCountdown);
  }

  function syncControlsWithState() {
    if (selectLanguage) {
      selectLanguage.value = getLanguage();
    }
    const savedTheme = normalizeThemeId(readStoredValue(THEME_STORAGE_KEY, "default") || "default");
    if (selectTheme) {
      selectTheme.value = savedTheme;
    }
    if (themeGridEl) {
      if ((themeGridEl.children?.length || 0) === 0) {
        renderThemeSwatchGrid(savedTheme);
      } else {
        syncThemeSwatchSelection(savedTheme);
      }
    }

    if (chkWordWrap && editor) {
      chkWordWrap.checked = Boolean(editor.isWordWrapEnabled?.());
    }

    if (chkMinimap && editor) {
      chkMinimap.checked = Boolean(editor.isMinimapVisible?.());
    }

    if (chkHardwareKeyboard && editor) {
      chkHardwareKeyboard.checked = editor.isHardwareKeyboardMode ? Boolean(editor.isHardwareKeyboardMode()) : true;
    }

    if (selectKeyStorage) {
      selectKeyStorage.value = getKeyStorageMode();
    }

    if (selectAutosave) {
      selectAutosave.value = readStoredValue(AUTOSAVE_STORAGE_KEY, "240") || "240";
    }

    if (chkStrictOfflinePreview) {
      chkStrictOfflinePreview.checked = getStrictOfflinePreviewMode();
    }

    if (aiTempInput) {
      const tempVal = typeof getAiTemperature === "function" ? getAiTemperature() : 0.25;
      aiTempInput.value = String(tempVal);
      if (aiTempValueEl) {
        aiTempValueEl.textContent = Number(tempVal).toFixed(2);
      }
    }

    if (aiContextBudgetSelect) {
      const budgetVal = typeof getAiContextBudget === "function" ? getAiContextBudget() : 16000;
      aiContextBudgetSelect.value = String(budgetVal);
    }

    refreshTokensMeter();
  }

  function ensureAppVersionBadgeEl() {
    if (typeof document === "undefined") return null;
    let badge = document.getElementById("pwa-app-version");
    if (badge) return badge;
    const pwaBlock =
      pwaUpdateStatusEl?.parentElement ||
      btnPwaCheckUpdate?.closest?.(".setting-info-block") ||
      btnPwaCheckUpdate?.parentElement?.parentElement ||
      document.getElementById("settings-panel-storage");
    if (!pwaBlock) return null;
    badge = document.createElement("p");
    badge.id = "pwa-app-version";
    badge.className = "setting-info-desc code-font pwa-version-badge";
    badge.setAttribute("data-app-version", APP_VERSION);
    badge.textContent = `Studio IDE v${APP_VERSION}`;
    if (
      pwaUpdateStatusEl &&
      pwaUpdateStatusEl.parentElement === pwaBlock &&
      typeof pwaBlock.insertBefore === "function"
    ) {
      pwaBlock.insertBefore(badge, pwaUpdateStatusEl);
    } else {
      pwaBlock.appendChild(badge);
    }
    return badge;
  }

  async function refreshAppVersionInfo() {
    const badge = ensureAppVersionBadgeEl();
    if (!badge) return null;
    const info = await resolveInstalledAppVersionInfo();
    badge.textContent = info.label;
    badge.setAttribute("data-app-version", info.version);
    if (info.swCacheVersion) {
      badge.setAttribute("data-sw-cache", info.swCacheVersion);
    } else {
      badge.removeAttribute?.("data-sw-cache");
    }
    return info;
  }

  async function refreshStorageInfo() {
    if (!quotaTextEl) return;
    try {
      const [estimate, persistStatus] = await Promise.all([
        getStorageQuotaEstimate(),
        getPersistentStorageStatus()
      ]);
      const quota = estimate?.quotaBytes ?? estimate?.quota ?? 0;
      const usage = estimate?.usageBytes ?? estimate?.usage ?? 0;
      const persistSuffix = persistStatus?.persisted
        ? t("settings.storage.persistedSuffix")
        : "";
      if (estimate && quota > 0) {
        quotaTextEl.textContent = t("settings.storage.usage", {
          used: formatStorageBytes(usage),
          quota: formatStorageBytes(quota),
          suffix: persistSuffix
        });
      } else {
        quotaTextEl.textContent = persistStatus?.persisted
          ? t("settings.storage.persistedActive")
          : t("settings.storage.active");
      }
    } catch (_) {
      quotaTextEl.textContent = t("settings.storage.fallback");
    }
  }

  function renderShortcutsList(query = "") {
    if (!shortcutsListEl) return;
    const clean = String(query || "").trim().toLowerCase();

    const categoryKeys = {
      "Navegación": "settings.shortcuts.cat.navigation",
      "Búsqueda": "settings.shortcuts.cat.search",
      "Archivo": "settings.shortcuts.cat.file",
      "Editor": "settings.shortcuts.cat.editor",
      "Paneles": "settings.shortcuts.cat.panels",
      "General": "settings.shortcuts.cat.general"
    };
    const descKeys = {
      "Cmd/Ctrl + P": "settings.shortcuts.desc.quickOpen",
      "Cmd/Ctrl + K": "settings.shortcuts.desc.commandPalette",
      "Cmd/Ctrl + Shift + F": "settings.shortcuts.desc.globalSearch",
      "Cmd/Ctrl + S": "settings.shortcuts.desc.save",
      "Cmd/Ctrl + \\": "settings.shortcuts.desc.split",
      "Shift + Alt + F": "settings.shortcuts.desc.format",
      "Cmd/Ctrl + W / Alt + W": "settings.shortcuts.desc.closeTab",
      "Cmd/Ctrl + Alt + Z": "settings.shortcuts.desc.zen",
      "Cmd/Ctrl + B": "settings.shortcuts.desc.explorer",
      "Cmd/Ctrl + J": "settings.shortcuts.desc.assistant",
      "Cmd/Ctrl + `": "settings.shortcuts.desc.console",
      "Cmd/Ctrl + ,": "settings.shortcuts.desc.settings",
      "Escape": "settings.shortcuts.desc.escape",
      "Enter": "settings.shortcuts.desc.enter"
    };

    const localized = KEYBOARD_SHORTCUTS.map((item) => ({
      combo: item.combo,
      category: categoryKeys[item.category] ? t(categoryKeys[item.category]) : item.category,
      desc: descKeys[item.combo] ? t(descKeys[item.combo]) : item.desc
    }));

    const filtered = localized.filter(
      (s) => s.combo.toLowerCase().includes(clean) || s.desc.toLowerCase().includes(clean) || s.category.toLowerCase().includes(clean)
    );

    if (filtered.length === 0) {
      shortcutsListEl.innerHTML = `<div class="settings-empty-note">${escapeHtml(t("settings.shortcuts.empty"))}</div>`;
      return;
    }

    shortcutsListEl.innerHTML = filtered
      .map(
        (item) => `
        <div class="settings-shortcut-row">
          <div class="settings-shortcut-info">
            <span class="settings-shortcut-category">${escapeHtml(item.category)}</span>
            <span class="settings-shortcut-desc">${escapeHtml(item.desc)}</span>
          </div>
          <kbd class="settings-shortcut-kbd">${escapeHtml(item.combo)}</kbd>
        </div>
      `
      )
      .join("");
  }

  const activateTab = (targetBtn, { moveFocus = false } = {}) => {
    const targetTab = targetBtn?.dataset?.tab;
    if (!targetTab) return;
    tabButtons.forEach((b) => {
      const active = b === targetBtn;
      b.classList?.toggle("is-active", active);
      b.setAttribute?.("aria-selected", String(active));
      b.setAttribute?.("tabindex", active ? "0" : "-1");
    });
    tabPanels?.forEach((panel) => {
      panel.hidden = panel.dataset?.tab !== targetTab;
    });
    if (targetTab === "models") {
      refreshTokensMeter();
    } else {
      stopQuotaCountdownTimer();
    }
    if (moveFocus && typeof targetBtn.focus === "function") {
      targetBtn.focus();
    }
  };

  // Switch tabs + roving tabindex / Arrow navigation (WAI-ARIA Tabs)
  tabButtons?.forEach((btn, idx) => {
    const isInitiallyActive =
      btn.classList?.contains?.("is-active") || btn.getAttribute?.("aria-selected") === "true";
    btn.setAttribute?.("tabindex", isInitiallyActive ? "0" : "-1");
    btn.addEventListener("click", () => activateTab(btn), listenOpts);
    btn.addEventListener("keydown", (event) => {
      const list = Array.from(tabButtons);
      if (!list.length) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") {
        nextIdx = (idx + 1) % list.length;
      } else if (event.key === "ArrowLeft") {
        nextIdx = (idx - 1 + list.length) % list.length;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = list.length - 1;
      } else {
        return;
      }
      event.preventDefault();
      activateTab(list[nextIdx], { moveFocus: true });
    }, listenOpts);
  });

  // Control Events
  openBtn?.addEventListener("click", () => open(), listenOpts);
  closeBtn?.addEventListener("click", () => close(), listenOpts);

  dialog?.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  }, listenOpts);

  dialog?.addEventListener("close", () => {
    if (dialog.open) return;
    resetSessionUiState();
    keyboardRouter.popModal("settings-dialog");
  }, listenOpts);

  simToggleBtn?.addEventListener("click", () => {
    if (simulationPreset) {
      exitSimulationMode(true);
    } else {
      activateSimulationPreset("mixed");
    }
  }, listenOpts);

  document?.addEventListener?.("visibilitychange", () => {
    if (document.hidden) {
      stopQuotaCountdownTimer();
      if (vaultPassphraseInput) {
        vaultPassphraseInput.value = "";
      }
    } else if (isModelsTabVisible()) {
      refreshTokensMeter();
    }
  }, listenOpts);

  window?.addEventListener?.("pagehide", () => {
    stopQuotaCountdownTimer();
    abortAllVerifications();
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
  }, listenOpts);

  function sendServiceWorkerMessage(payload, timeoutMs = 4000) {
    return new Promise((resolve) => {
      const controllerWorker =
        typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : null;
      if (!controllerWorker || typeof controllerWorker.postMessage !== "function" || typeof MessageChannel !== "function") {
        resolve(null);
        return;
      }
      let settled = false;
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          channel.port1.close();
        } catch (_) {}
        resolve(null);
      }, timeoutMs);
      if (typeof timer?.unref === "function") timer.unref();
      channel.port1.onmessage = (evt) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          channel.port1.close();
        } catch (_) {}
        resolve(evt?.data || null);
      };
      try {
        controllerWorker.postMessage(payload, [channel.port2]);
      } catch (_) {
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  async function refreshWasmCacheStatus() {
    if (!wasmCacheStatusEl) return;
    const stats = await sendServiceWorkerMessage({ type: "GET_WASM_CACHE_STATS" });
    if (!stats || !stats.ok) {
      wasmCacheStatusEl.textContent = t("settings.wasm.cacheUnavailable");
      if (btnClearWasmCache) btnClearWasmCache.disabled = true;
      return;
    }
    const entries = Math.max(0, Number(stats.entries) || 0);
    const totalBytes = Math.max(0, Number(stats.totalBytes) || 0);
    if (entries === 0) {
      wasmCacheStatusEl.textContent = t("settings.wasm.cacheEmpty");
      if (btnClearWasmCache) btnClearWasmCache.disabled = true;
    } else {
      wasmCacheStatusEl.textContent = t("settings.wasm.cacheStats", {
        size: formatStorageBytes(totalBytes),
        entries
      });
      if (btnClearWasmCache) btnClearWasmCache.disabled = false;
    }
  }

  btnClearWasmCache?.addEventListener("click", async () => {
    if (btnClearWasmCache) btnClearWasmCache.disabled = true;
    const res = await sendServiceWorkerMessage({ type: "CLEAR_WASM_CACHE" });
    if (res?.ok) {
      if (wasmCacheStatusEl) {
        wasmCacheStatusEl.textContent = t("settings.wasm.cleared");
      }
      if (btnClearWasmCache) btnClearWasmCache.disabled = true;
    } else {
      if (wasmCacheStatusEl) {
        wasmCacheStatusEl.textContent = t("settings.wasm.clearError");
      }
      if (btnClearWasmCache) btnClearWasmCache.disabled = false;
    }
  }, listenOpts);

  aiTempInput?.addEventListener("input", () => {
    const raw = Number(aiTempInput.value);
    if (Number.isFinite(raw)) {
      if (aiTempValueEl) aiTempValueEl.textContent = raw.toFixed(2);
      setAiTemperature?.(raw);
    }
  }, listenOpts);

  aiTempInput?.addEventListener("change", () => {
    const raw = Number(aiTempInput.value);
    if (Number.isFinite(raw)) {
      if (aiTempValueEl) aiTempValueEl.textContent = raw.toFixed(2);
      setAiTemperature?.(raw);
    }
  }, listenOpts);

  aiContextBudgetSelect?.addEventListener("change", () => {
    const raw = Number(aiContextBudgetSelect.value);
    if (Number.isFinite(raw) && raw > 0) {
      setAiContextBudget?.(raw);
    }
  }, listenOpts);

  themeGridEl?.addEventListener("keydown", (event) => {
    const key = event?.key;
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
    const cards = Array.from(themeGridEl.querySelectorAll?.(".theme-swatch-card") || []);
    if (cards.length === 0) return;
    const currentIdx = Math.max(0, cards.indexOf(event.target?.closest?.(".theme-swatch-card")));
    let nextIdx = currentIdx;
    if (key === "ArrowRight" || key === "ArrowDown") {
      nextIdx = (currentIdx + 1) % cards.length;
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      nextIdx = (currentIdx - 1 + cards.length) % cards.length;
    } else if (key === "Home") {
      nextIdx = 0;
    } else if (key === "End") {
      nextIdx = cards.length - 1;
    }
    event.preventDefault();
    const nextCard = cards[nextIdx];
    const nextThemeId = nextCard?.dataset?.themeId || nextCard?.getAttribute?.("data-theme-id");
    if (nextThemeId) {
      applySelectedTheme(nextThemeId);
      nextCard.focus?.();
    }
  }, listenOpts);

  selectLanguage?.addEventListener("change", (e) => {
    const chosen = (e?.target ? e.target.value : selectLanguage?.value) || "es";
    void setLanguageAsync(chosen, { persist: true, apply: true });
  }, listenOpts);

  window?.addEventListener?.("studio:language-change", () => {
    if (selectLanguage) {
      selectLanguage.value = getLanguage();
    }
    if (themeGridEl) {
      renderThemeSwatchGrid(normalizeThemeId(readStoredValue(THEME_STORAGE_KEY, "default") || "default"));
    }
    renderShortcutsList(shortcutsFilter?.value || "");
    refreshTokensMeter();
    refreshStorageInfo();
    void refreshWasmCacheStatus();
    refreshAppVersionInfo();
    syncPwaUpdateControls();
  }, listenOpts);

  selectTheme?.addEventListener("change", (e) => {
    const chosen = (e?.target ? e.target.value : selectTheme?.value) || "default";
    applySelectedTheme(chosen);
  }, listenOpts);

  window?.addEventListener?.("studio-theme-changed", (e) => {
    const nextId = normalizeThemeId(e?.detail?.id || document.documentElement?.dataset?.theme || "default");
    if (selectTheme) selectTheme.value = nextId;
    syncThemeSwatchSelection(nextId);
  }, listenOpts);

  chkWordWrap?.addEventListener("change", () => {
    if (editor) {
      const enabled = editor.toggleWordWrap();
      chkWordWrap.checked = enabled;
      if (typeof onWordWrapChange === "function") {
        onWordWrapChange(enabled);
      } else {
        const btnWrap = document.getElementById("btn-editor-wrap");
        if (btnWrap) {
          const val = String(enabled);
          btnWrap.setAttribute("aria-checked", val);
          if (btnWrap.getAttribute?.("role") !== "menuitemcheckbox") {
            btnWrap.setAttribute("aria-pressed", val);
          } else {
            btnWrap.removeAttribute?.("aria-pressed");
          }
        }
      }
    }
  }, listenOpts);

  chkMinimap?.addEventListener("change", () => {
    if (editor) {
      const enabled = editor.toggleMinimap();
      chkMinimap.checked = enabled;
      if (typeof onMinimapChange === "function") {
        onMinimapChange(enabled);
      } else {
        const btnMinimap = document.getElementById("btn-editor-minimap");
        if (btnMinimap) {
          const val = String(enabled);
          btnMinimap.setAttribute("aria-checked", val);
          if (btnMinimap.getAttribute?.("role") !== "menuitemcheckbox") {
            btnMinimap.setAttribute("aria-pressed", val);
          } else {
            btnMinimap.removeAttribute?.("aria-pressed");
          }
        }
      }
    }
  }, listenOpts);

  chkHardwareKeyboard?.addEventListener("change", () => {
    if (editor && typeof editor.setHardwareKeyboardMode === "function") {
      const enabled = editor.setHardwareKeyboardMode(Boolean(chkHardwareKeyboard.checked));
      chkHardwareKeyboard.checked = enabled;
      onHardwareKeyboardChange?.(enabled);
    }
  }, listenOpts);

  function showKeyStorageNotice(mode) {
    if (!selectKeyStorage?.parentElement || typeof document === "undefined") return;
    let notice = document.getElementById("setting-key-storage-notice");
    if (!notice) {
      notice = document.createElement("p");
      notice.id = "setting-key-storage-notice";
      notice.className = "settings-hint-text";
      notice.setAttribute("role", "status");
      selectKeyStorage.parentElement.appendChild(notice);
    }
    notice.textContent =
      mode === "session"
        ? t("settings.keyStorage.noticeSession")
        : t("settings.keyStorage.noticeLocal");
  }

  selectKeyStorage?.addEventListener("change", async (e) => {
    const mode = e.target.value;
    if (mode === "session" || mode === "local") {
      await setKeyStorageMode(mode);
      await syncCredentialsBackup();
      broadcastWorkspaceChange({ type: "KEY_STORAGE_MODE_CHANGED", mode });
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent(CREDENTIALS_UPDATED_EVENT));
      }
      showKeyStorageNotice(mode);
      onKeyStorageModeChange?.(mode);
    }
  }, listenOpts);

  selectAutosave?.addEventListener("change", (e) => {
    const val = (e?.target ? e.target.value : selectAutosave?.value) || "240";
    saveStoredValue(AUTOSAVE_STORAGE_KEY, val);
  }, listenOpts);

  chkStrictOfflinePreview?.addEventListener("change", () => {
    const strictOffline = setStrictOfflinePreviewMode(Boolean(chkStrictOfflinePreview.checked));
    chkStrictOfflinePreview.checked = strictOffline;
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("studio:preview-settings-changed", { detail: { strictOffline } }));
    }
  }, listenOpts);

  function syncPwaUpdateControls({ forceMessage = false } = {}) {
    const pending = hasPendingPwaUpdate();
    if (btnPwaApplyUpdate) {
      btnPwaApplyUpdate.hidden = !pending;
      if (!pending) {
        btnPwaApplyUpdate.disabled = false;
      }
    }
    if (pending && pwaUpdateStatusEl && (forceMessage || pwaUpdateStatusEl.hidden)) {
      pwaUpdateStatusEl.hidden = false;
      pwaUpdateStatusEl.className = "gh-status-msg is-ok";
      pwaUpdateStatusEl.textContent = t("settings.pwa.ready");
    }
  }

  const unsubscribePwaUpdate = onPwaUpdateAvailable(() => {
    syncPwaUpdateControls({ forceMessage: true });
    refreshAppVersionInfo();
  });

  btnPwaApplyUpdate?.addEventListener("click", () => {
    btnPwaApplyUpdate.disabled = true;
    if (pwaUpdateStatusEl) {
      pwaUpdateStatusEl.hidden = false;
      pwaUpdateStatusEl.className = "gh-status-msg is-ok";
      pwaUpdateStatusEl.textContent = t("settings.pwa.applying");
    }
    const applied = applyPendingPwaUpdate();
    if (!applied) {
      reloadPwaApp();
    }
  }, listenOpts);

  btnPwaCheckUpdate?.addEventListener("click", async () => {
    btnPwaCheckUpdate.disabled = true;
    if (pwaUpdateStatusEl) {
      pwaUpdateStatusEl.hidden = false;
      pwaUpdateStatusEl.className = "gh-status-msg";
      pwaUpdateStatusEl.textContent = t("settings.pwa.checking");
    }
    try {
      const res = await checkForPwaUpdate();
      if (pwaUpdateStatusEl) {
        pwaUpdateStatusEl.hidden = false;
        pwaUpdateStatusEl.textContent = res.message;
        pwaUpdateStatusEl.className =
          res.status === "update-available" || res.status === "up-to-date"
            ? "gh-status-msg is-ok"
            : "gh-status-msg";
      }
      syncPwaUpdateControls();
      refreshAppVersionInfo();
    } finally {
      btnPwaCheckUpdate.disabled = false;
    }
  }, listenOpts);

  btnPwaReloadApp?.addEventListener("click", () => {
    reloadPwaApp();
  }, listenOpts);

  function setVaultStatus(message, type = "neutral") {
    if (!vaultStatusEl) return;
    vaultStatusEl.hidden = !message;
    vaultStatusEl.textContent = message || "";
    vaultStatusEl.className =
      type === "error"
        ? "gh-status-msg is-error"
        : type === "ok"
          ? "gh-status-msg is-ok"
          : "gh-status-msg";
  }

  function triggerVaultDownload(encryptedJson) {
    const blob = new Blob([encryptedJson], { type: "application/json" });
    downloadBlob(blob, "studio-ide-claves.vault.json");
  }

  async function readSelectedFileText(file) {
    if (typeof file?.size === "number" && file.size > MAX_VAULT_FILE_BYTES) {
      throw new Error(t("settings.vault.tooLarge"));
    }
    if (file && typeof file.text === "function") {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(t("settings.vault.readError")));
      reader.readAsText(file);
    });
  }

  btnExportVault?.addEventListener("click", async () => {
    if (!hasStoredCredentials()) {
      setVaultStatus(t("settings.vault.noCredentials"), "error");
      return;
    }
    const passphrase = vaultPassphraseInput?.value || "";
    if (btnExportVault) btnExportVault.disabled = true;
    setVaultStatus(t("settings.vault.encrypting"), "neutral");
    try {
      const bundleJson = exportKeysBundle();
      const encryptedJson = await encryptKeysPayload(bundleJson, passphrase);
      triggerVaultDownload(encryptedJson);
      if (vaultPassphraseInput) vaultPassphraseInput.value = "";
      setVaultStatus(t("settings.vault.exported"), "ok");
    } catch (err) {
      setVaultStatus(formatSafeErrorMessage(err, [passphrase], t("settings.vault.exportError")), "error");
    } finally {
      if (btnExportVault) btnExportVault.disabled = false;
    }
  }, listenOpts);

  const VAULT_LOCKOUT_SCOPE = "vault";

  async function importVaultText(rawText, passphrase) {
    if (typeof rawText === "string" && rawText.length > MAX_VAULT_FILE_BYTES) {
      throw new Error(t("settings.vault.tooLarge"));
    }
    assertNotLockedOut(VAULT_LOCKOUT_SCOPE);

    const { payloadJson, legacyNoAad } = await withAuthLockoutGuard(VAULT_LOCKOUT_SCOPE, async () => {
      if (isEncryptedKeyVault(rawText)) {
        try {
          const res = await decryptKeysPayload(rawText, passphrase, { withMetadata: true });
          const plain = typeof res === "string" ? res : res.plainJson;
          const legacy = Boolean(typeof res === "object" && res?.legacyNoAad);
          recordAuthSuccess(VAULT_LOCKOUT_SCOPE);
          return { payloadJson: plain, legacyNoAad: legacy };
        } catch (err) {
          const failure = recordAuthFailure(VAULT_LOCKOUT_SCOPE);
          if (failure.locked) {
            throw new AuthLockoutError(VAULT_LOCKOUT_SCOPE, failure.remainingMs, failure.failedAttempts);
          }
          throw err;
        }
      }
      throw new Error(t("settings.vault.onlyVault"));
    });
    const count = importKeysBundle(payloadJson);
    syncCredentialsBackup();
    refreshTokensMeter();
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent(CREDENTIALS_UPDATED_EVENT));
    }
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
    const legacyWarn = legacyNoAad
      ? t("settings.vault.legacyWarn")
      : "";
    setVaultStatus(
      count > 0
        ? t("settings.vault.restored", { count, warn: legacyWarn })
        : t("settings.vault.restoredEmpty", { warn: legacyWarn }),
      count > 0 ? "ok" : "neutral"
    );
  }

  btnImportVault?.addEventListener("click", () => {
    try {
      assertNotLockedOut(VAULT_LOCKOUT_SCOPE);
    } catch (lockErr) {
      setVaultStatus(formatSafeErrorMessage(lockErr, [], t("settings.vault.lockoutError")), "error");
      return;
    }
    const passphrase = vaultPassphraseInput?.value || "";
    if (!passphrase || passphrase.length < LEGACY_MIN_PASSPHRASE_LENGTH) {
      setVaultStatus(
        t("settings.vault.passphraseMin", { legacy: LEGACY_MIN_PASSPHRASE_LENGTH, modern: MIN_PASSPHRASE_LENGTH }),
        "error"
      );
      vaultPassphraseInput?.focus();
      return;
    }
    if (vaultFileInput) {
      vaultFileInput.value = "";
      vaultFileInput.click();
    }
  }, listenOpts);

  vaultFileInput?.addEventListener("change", async () => {
    const file = vaultFileInput.files?.[0];
    if (!file) return;
    const passphrase = vaultPassphraseInput?.value || "";
    if (btnImportVault) btnImportVault.disabled = true;
    setVaultStatus(t("settings.vault.decrypting"), "neutral");
    try {
      const rawText = await readSelectedFileText(file);
      await importVaultText(rawText, passphrase);
    } catch (err) {
      setVaultStatus(formatSafeErrorMessage(err, [passphrase], t("settings.vault.importError")), "error");
    } finally {
      vaultFileInput.value = "";
      if (btnImportVault) btnImportVault.disabled = false;
    }
  }, listenOpts);

  shortcutsFilter?.addEventListener("input", (e) => {
    renderShortcutsList((e?.target ? e.target.value : shortcutsFilter?.value) || "");
  }, listenOpts);

  window?.addEventListener?.("studio-quota-updated", () => {
    if (dialog?.open && !simulationPreset) {
      refreshTokensMeter();
    }
  }, listenOpts);

  window?.addEventListener?.(CREDENTIALS_UPDATED_EVENT, () => {
    verifyFeedbackByProvider.clear();
    exitSimulationMode(false);
    if (dialog?.open) {
      refreshTokensMeter();
    }
  }, listenOpts);

  if (themeGridEl) {
    renderThemeSwatchGrid(normalizeThemeId(readStoredValue(THEME_STORAGE_KEY, "default") || "default"));
  }

  refreshAppVersionInfo();

  return {
    open,
    close,
    syncControls: syncControlsWithState,
    refreshAppVersionInfo,
    destroy() {
      unsubscribePwaUpdate();
      resetSessionUiState();
      verifyFeedbackByProvider.clear();
      lastRenderedQuotaStates.clear();
      lastRenderedUsageRequests.clear();
      keyboardRouter.popModal("settings-dialog");
      modelsRenderController?.abort();
      controller?.abort();
    }
  };
}
