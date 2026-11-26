/**
 * Submódulo del panel de configuración de proveedores, modelos y credenciales del Asistente IA.
 * Cachea en memoria el estado de presencia de claves para evitar lecturas síncronas de storage por tecla
 * y redirige la exportación de claves hacia la Bóveda Cifrada AES-GCM de Configuración.
 */

import { icon } from "../ui/icons.js";
import {
  AI_PROVIDERS,
  PROVIDER_SHORT_NAMES,
  clearApiKey,
  fetchLiveFreeModels,
  getApiKey,
  getKeyStorageMode,
  getProviderModels,
  getSavedModel,
  getSavedProviderId,
  importKeysBundle,
  isAbortError,
  saveApiKey,
  saveModel,
  saveProviderId,
  setKeyStorageMode,
  syncCredentialsBackup,
  validateApiKey
} from "./providers.js";
import {
  checkAuthLockout,
  computeTokenFingerprint,
  formatRemainingCooldown,
  formatSafeErrorMessage,
  maskCredentialPreview,
  redactSensitiveTokens,
  validateCredentialFormat
} from "../security/credentialGuard.js";
import { broadcastWorkspaceChange } from "../storage/workspaceDb.js";

export function createChatSettingsPanel({
  onKeysImported,
  onOpenKeyVault,
  onAppendErrorBanner,
  onSettingsChanged,
  isDestroyed,
  isPanelVisible,
  listenOpts
}) {
  const settingsBtn = document.getElementById("btn-ai-settings");
  const settingsDrawer = document.getElementById("chat-settings-drawer");
  const currentModelLabel = document.getElementById("chat-current-model-label");
  const keyStatusBtn = document.getElementById("chat-key-status-btn");

  const providerSelect = document.getElementById("ai-provider-select");
  const modelSelect = document.getElementById("ai-model-select");
  const customModelInput = document.getElementById("ai-custom-model-input");
  const fetchModelsBtn = document.getElementById("ai-fetch-models-btn");
  const apiKeyInput = document.getElementById("ai-api-key-input");
  const toggleKeyVisBtn = document.getElementById("ai-toggle-key-vis");
  const clearKeyBtn = document.getElementById("ai-clear-key-btn");
  const providerHelpEl = document.getElementById("ai-provider-help");
  const modeLocalBtn = document.getElementById("ai-mode-local");
  const modeSessionBtn = document.getElementById("ai-mode-session");
  const exportKeysBtn =
    document.getElementById("ai-export-keys-btn") || document.getElementById("btn-copy-keys-pack");
  const importKeysBtn = document.getElementById("ai-import-keys-btn");
  const importKeysSlot = document.getElementById("ai-import-keys-slot");

  let activeProviderId = getSavedProviderId();
  let activeModelId = getSavedModel(activeProviderId);
  let settingsOpen = false;
  let keyVisible = false;
  let deferredKeyValidation = false;

  const keyChecks = new Map();
  const keyPresenceCache = new Map();
  let keyCheckTimer = 0;
  let keyCheckController = null;
  let liveModelsController = null;

  function refreshKeyPresenceCache(targetProviderId = null) {
    if (targetProviderId) {
      const k = getApiKey(targetProviderId);
      keyPresenceCache.set(targetProviderId, Boolean(k && k.trim()));
      return keyPresenceCache.get(targetProviderId);
    }
    for (const id of Object.keys(AI_PROVIDERS)) {
      const k = getApiKey(id);
      keyPresenceCache.set(id, Boolean(k && k.trim()));
    }
    return Boolean(keyPresenceCache.get(activeProviderId));
  }

  function hasActiveApiKey() {
    if (!keyPresenceCache.has(activeProviderId)) {
      return refreshKeyPresenceCache(activeProviderId);
    }
    return Boolean(keyPresenceCache.get(activeProviderId));
  }

  function clearImportKeysSlot() {
    if (!importKeysSlot) return;
    importKeysSlot.querySelectorAll?.("input")?.forEach((inp) => {
      inp.value = "";
    });
    importKeysSlot.hidden = true;
    importKeysSlot.innerHTML = "";
  }

  function syncKeyVisibilityButton(visible) {
    if (!toggleKeyVisBtn) return;
    toggleKeyVisBtn.innerHTML = icon(visible ? "eyeOff" : "eye");
    toggleKeyVisBtn.setAttribute("aria-pressed", String(Boolean(visible)));
    toggleKeyVisBtn.setAttribute("aria-label", visible ? "Ocultar clave" : "Mostrar clave");
  }

  function syncApiKeyMaskPlaceholder(providerId) {
    keyVisible = false;
    syncKeyVisibilityButton(false);
    if (!apiKeyInput) return;
    const provider = AI_PROVIDERS[providerId] ?? AI_PROVIDERS.gemini;
    const savedKey = getApiKey(provider.id);
    keyPresenceCache.set(provider.id, Boolean(savedKey && savedKey.trim()));
    apiKeyInput.value = "";
    apiKeyInput.type = "password";
    apiKeyInput.placeholder = savedKey
      ? `Guardada (${maskCredentialPreview(savedKey)}) — pegá otra para cambiar`
      : provider.keyPlaceholder;
  }

  function populateProviderOptions() {
    if (!providerSelect) return;
    providerSelect.innerHTML = "";
    for (const provider of Object.values(AI_PROVIDERS)) {
      const opt = document.createElement("option");
      opt.value = provider.id;
      opt.textContent = provider.name;
      providerSelect.appendChild(opt);
    }
    providerSelect.value = activeProviderId;
  }

  function syncStorageModeButtons() {
    const mode = getKeyStorageMode();
    modeLocalBtn?.setAttribute("aria-pressed", String(mode === "local"));
    modeSessionBtn?.setAttribute("aria-pressed", String(mode === "session"));
  }

  function updateModelStrip() {
    const provider = AI_PROVIDERS[activeProviderId] ?? AI_PROVIDERS.gemini;
    const key = getApiKey(provider.id);
    keyPresenceCache.set(provider.id, Boolean(key && key.trim()));
    const lock = checkAuthLockout(`ai:${provider.id}`);

    if (currentModelLabel) {
      const displayName = PROVIDER_SHORT_NAMES[provider.id] || provider.name;
      currentModelLabel.textContent = `${displayName}: ${activeModelId}`;
    }

    if (keyStatusBtn) {
      const check = keyChecks.get(provider.id);
      const keyFp = key ? computeTokenFingerprint(`ai:${provider.id}`, key) : "";
      const current = check && check.fingerprint === keyFp ? check : null;
      let label = "Falta clave";
      let state = "missing";
      if (lock.locked) {
        label = `Bloqueada (${formatRemainingCooldown(lock.remainingMs)})`;
        state = "invalid";
      } else if (key) {
        if (!current) {
          label = "Clave sin verificar";
          state = "unverified";
        } else if (current.status === "checking") {
          label = "Verificando…";
          state = "checking";
        } else if (current.status === "valid") {
          label = "Clave válida";
          state = "valid";
        } else if (current.status === "invalid") {
          label = "Clave inválida";
          state = "invalid";
        } else {
          label = "Clave sin verificar";
          state = "unverified";
        }
      }
      keyStatusBtn.classList.toggle("has-key", state === "valid");
      keyStatusBtn.classList.toggle("is-invalid", state === "invalid");
      keyStatusBtn.classList.toggle("is-unverified", state === "unverified" || state === "checking");
      keyStatusBtn.dataset.keyState = state;
      keyStatusBtn.title = redactSensitiveTokens(current?.message || "Abrir configuración de API Key", [key]);
      keyStatusBtn.innerHTML = `${icon("key")}<span>${label}</span>`;
    }
  }

  function syncSettingsForm() {
    const provider = AI_PROVIDERS[activeProviderId] ?? AI_PROVIDERS.gemini;

    if (providerSelect) {
      providerSelect.value = provider.id;
    }

    if (modelSelect) {
      modelSelect.innerHTML = "";
      const models = getProviderModels(provider.id);
      for (const m of models) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.label;
        modelSelect.appendChild(opt);
      }
      const existsInPreset = models.some((m) => m.id === activeModelId);
      if (!existsInPreset && activeModelId) {
        const customOpt = document.createElement("option");
        customOpt.value = activeModelId;
        customOpt.textContent = `${activeModelId} (Personalizado)`;
        modelSelect.appendChild(customOpt);
      }
      modelSelect.value = activeModelId;
    }

    if (customModelInput) {
      customModelInput.value = activeModelId;
    }

    if (fetchModelsBtn) {
      fetchModelsBtn.hidden = !provider.supportsLiveModels;
    }

    if (apiKeyInput) {
      syncApiKeyMaskPlaceholder(provider.id);
    }

    if (providerHelpEl) {
      const savedKey = getApiKey(provider.id);
      const savedFp = savedKey ? computeTokenFingerprint(`ai:${provider.id}`, savedKey) : "";
      const check = keyChecks.get(provider.id);
      const current = check && check.fingerprint === savedFp ? check : null;
      if (current && (current.status === "invalid" || current.status === "locked") && current.message) {
        providerHelpEl.textContent = redactSensitiveTokens(current.message, [savedKey]);
      } else {
        providerHelpEl.textContent = provider.helpText;
      }
    }

    syncStorageModeButtons();
    updateModelStrip();
  }

  async function syncLiveModelsSilently(providerId) {
    if (isDestroyed()) return;
    const provider = AI_PROVIDERS[providerId];
    if (!provider || !provider.supportsLiveModels) {
      return;
    }
    const key = getApiKey(providerId);
    if (!key && providerId !== "openrouter") {
      return;
    }
    liveModelsController?.abort();
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    liveModelsController = ctrl;
    try {
      const liveModels = await fetchLiveFreeModels(providerId, key, ctrl?.signal);
      if (isDestroyed()) return;
      if (liveModels.length > 0 && activeProviderId === providerId) {
        const stillValid = liveModels.some((m) => m.id === activeModelId);
        if (!stillValid) {
          activeModelId = liveModels[0].id;
          saveModel(providerId, activeModelId);
        }
        syncSettingsForm();
      }
    } catch {
      // Silencioso en segundo plano
    } finally {
      if (liveModelsController === ctrl) {
        liveModelsController = null;
      }
    }
  }

  function scheduleKeyValidation(providerId, delayMs, announce) {
    window.clearTimeout(keyCheckTimer);
    keyCheckTimer = 0;
    keyCheckController?.abort();
    keyCheckController = null;
    if (isDestroyed()) return;

    const lockState = checkAuthLockout(`ai:${providerId}`);
    const key = getApiKey(providerId);
    keyPresenceCache.set(providerId, Boolean(key && key.trim()));
    const keyFp = key ? computeTokenFingerprint(`ai:${providerId}`, key) : "";
    if (lockState.locked) {
      keyChecks.set(providerId, {
        fingerprint: keyFp,
        status: "locked",
        message: `Bloqueo temporal activo (${formatRemainingCooldown(lockState.remainingMs)}) por intentos fallidos.`
      });
      updateModelStrip();
      return;
    }

    if (!key) {
      keyChecks.delete(providerId);
      updateModelStrip();
      if (providerId === "openrouter" && isPanelVisible()) {
        void syncLiveModelsSilently(providerId);
      }
      return;
    }

    const fmt = validateCredentialFormat(providerId, key);
    if (!fmt.valid) {
      keyChecks.set(providerId, { fingerprint: keyFp, status: "invalid", message: fmt.reason });
      updateModelStrip();
      if (providerId === activeProviderId && providerHelpEl && announce) {
        providerHelpEl.textContent = fmt.reason;
      }
      return;
    }

    const previous = keyChecks.get(providerId);
    if (!announce && previous && previous.fingerprint === keyFp && previous.status !== "checking") {
      updateModelStrip();
      return;
    }

    keyChecks.set(providerId, { fingerprint: keyFp, status: "checking", message: "" });
    updateModelStrip();

    keyCheckTimer = window.setTimeout(async () => {
      keyCheckTimer = 0;
      if (isDestroyed()) return;
      const controller = new AbortController();
      keyCheckController = controller;
      let result;
      try {
        result = await validateApiKey(providerId, key, controller.signal);
      } catch {
        return;
      }
      if (keyCheckController === controller) {
        keyCheckController = null;
      }
      if (isDestroyed() || getApiKey(providerId) !== key) {
        return;
      }
      keyChecks.set(providerId, { fingerprint: keyFp, ...result });
      updateModelStrip();
      if (result.status === "valid") {
        if (providerId === activeProviderId && document.activeElement !== apiKeyInput) {
          syncApiKeyMaskPlaceholder(providerId);
        }
        void syncLiveModelsSilently(providerId);
      }
      if (providerId === activeProviderId && providerHelpEl && (announce || result.status !== "valid")) {
        providerHelpEl.textContent = redactSensitiveTokens(result.message, [key]);
      }
    }, delayMs);
  }

  function toggleSettings(forceState) {
    settingsOpen = typeof forceState === "boolean" ? forceState : !settingsOpen;
    if (settingsDrawer) {
      settingsDrawer.hidden = !settingsOpen;
    }
    if (settingsBtn) {
      settingsBtn.setAttribute("aria-expanded", String(settingsOpen));
    }
    if (settingsOpen) {
      syncSettingsForm();
    } else {
      syncApiKeyMaskPlaceholder(activeProviderId);
      clearImportKeysSlot();
    }
  }

  function preflightAuthCheck() {
    const lockState = checkAuthLockout(`ai:${activeProviderId}`);
    if (lockState.locked) {
      onAppendErrorBanner?.(
        `Bloqueo temporal activo para ${AI_PROVIDERS[activeProviderId].name} por múltiples intentos fallidos. Esperá ${formatRemainingCooldown(lockState.remainingMs)}.`
      );
      return null;
    }

    const apiKey = getApiKey(activeProviderId);
    keyPresenceCache.set(activeProviderId, Boolean(apiKey && apiKey.trim()));
    if (!apiKey) {
      toggleSettings(true);
      apiKeyInput?.focus();
      onAppendErrorBanner?.(
        `Falta la API Key gratuita para ${AI_PROVIDERS[activeProviderId].name}. Pegala arriba (queda guardada en este navegador).`
      );
      return null;
    }

    const fmt = validateCredentialFormat(activeProviderId, apiKey);
    if (!fmt.valid) {
      toggleSettings(true);
      apiKeyInput?.focus();
      onAppendErrorBanner?.(fmt.reason);
      return null;
    }

    return apiKey;
  }

  settingsBtn?.addEventListener("click", () => toggleSettings(), listenOpts);
  keyStatusBtn?.addEventListener("click", () => toggleSettings(), listenOpts);

  providerSelect?.addEventListener("change", () => {
    liveModelsController?.abort();
    liveModelsController = null;
    activeProviderId = providerSelect.value;
    saveProviderId(activeProviderId);
    activeModelId = getSavedModel(activeProviderId);
    refreshKeyPresenceCache(activeProviderId);
    syncSettingsForm();
    scheduleKeyValidation(activeProviderId, 0, false);
    onSettingsChanged?.();
  }, listenOpts);

  modelSelect?.addEventListener("change", () => {
    activeModelId = modelSelect.value;
    if (customModelInput) {
      customModelInput.value = activeModelId;
    }
    saveModel(activeProviderId, activeModelId);
    updateModelStrip();
    onSettingsChanged?.();
  }, listenOpts);

  customModelInput?.addEventListener("input", () => {
    const val = customModelInput.value.trim();
    if (val) {
      activeModelId = val;
      saveModel(activeProviderId, activeModelId);
      if (modelSelect) {
        const hasOpt = Array.from(modelSelect.options || []).some((o) => o.value === val);
        if (!hasOpt) {
          const customOpt = document.createElement("option");
          customOpt.value = val;
          customOpt.textContent = `${val} (Personalizado)`;
          modelSelect.appendChild(customOpt);
        }
        modelSelect.value = val;
      }
      updateModelStrip();
      onSettingsChanged?.();
    }
  }, listenOpts);

  apiKeyInput?.addEventListener("input", () => {
    const rawVal = apiKeyInput.value;
    if (!rawVal.trim()) {
      return;
    }
    saveApiKey(activeProviderId, rawVal);
    refreshKeyPresenceCache(activeProviderId);
    syncCredentialsBackup();
    scheduleKeyValidation(activeProviderId, 700, true);
    onSettingsChanged?.();
  }, listenOpts);

  apiKeyInput?.addEventListener("blur", (event) => {
    if (event?.relatedTarget === toggleKeyVisBtn) {
      return;
    }
    keyVisible = false;
    apiKeyInput.type = "password";
    syncKeyVisibilityButton(false);
    if (getApiKey(activeProviderId)) {
      syncApiKeyMaskPlaceholder(activeProviderId);
    }
  }, listenOpts);

  toggleKeyVisBtn?.addEventListener("pointerdown", (event) => {
    event.preventDefault();
  }, listenOpts);

  toggleKeyVisBtn?.addEventListener("click", () => {
    keyVisible = !keyVisible;
    if (apiKeyInput) {
      apiKeyInput.type = keyVisible ? "text" : "password";
    }
    syncKeyVisibilityButton(keyVisible);
  }, listenOpts);

  clearKeyBtn?.addEventListener("click", () => {
    clearApiKey(activeProviderId);
    refreshKeyPresenceCache(activeProviderId);
    syncCredentialsBackup();
    syncApiKeyMaskPlaceholder(activeProviderId);
    scheduleKeyValidation(activeProviderId, 0, false);
    onSettingsChanged?.();
  }, listenOpts);

  modeLocalBtn?.addEventListener("click", () => {
    setKeyStorageMode("local");
    refreshKeyPresenceCache();
    syncStorageModeButtons();
    syncCredentialsBackup();
    broadcastWorkspaceChange({ type: "KEY_STORAGE_MODE_CHANGED", mode: "local" });
    onSettingsChanged?.();
  }, listenOpts);

  modeSessionBtn?.addEventListener("click", () => {
    setKeyStorageMode("session");
    refreshKeyPresenceCache();
    syncStorageModeButtons();
    syncCredentialsBackup();
    broadcastWorkspaceChange({ type: "KEY_STORAGE_MODE_CHANGED", mode: "session" });
    onSettingsChanged?.();
  }, listenOpts);

  // Seguridad: no copiar API keys ni PAT en texto plano al portapapeles; abrir la Bóveda Cifrada AES-GCM.
  exportKeysBtn?.addEventListener("click", () => {
    clearImportKeysSlot();
    if (typeof onOpenKeyVault === "function") {
      onOpenKeyVault();
      if (providerHelpEl) {
        providerHelpEl.textContent =
          "Abrimos la Bóveda Cifrada (AES-GCM 256) en Configuración → Almacenamiento para exportar tus claves sin exponerlas en texto plano.";
      }
    } else if (providerHelpEl) {
      providerHelpEl.textContent =
        "Para transferir tus claves de forma segura, abrí Configuración → Almacenamiento → Bóveda cifrada (AES-GCM 256).";
    }
  }, listenOpts);

  importKeysBtn?.addEventListener("click", () => {
    if (!importKeysSlot) return;
    if (!importKeysSlot.hidden) {
      clearImportKeysSlot();
      return;
    }
    importKeysSlot.hidden = false;
    importKeysSlot.innerHTML = "";

    const form = document.createElement("form");
    form.className = "inline-edit-form";

    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    input.setAttribute("autocorrect", "off");
    input.setAttribute("autocapitalize", "off");
    input.spellcheck = false;
    input.className = "inline-edit-input";
    input.placeholder = '{"gemini":"AIza…","groq":"gsk_…"}';
    input.setAttribute("aria-label", "Pegar paquete de claves exportado");

    const okBtn = document.createElement("button");
    okBtn.type = "submit";
    okBtn.className = "tree-icon-btn";
    okBtn.setAttribute("aria-label", "Importar claves");
    okBtn.innerHTML = icon("check");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "tree-icon-btn";
    closeBtn.setAttribute("aria-label", "Cancelar");
    closeBtn.innerHTML = icon("x");

    const close = () => {
      input.value = "";
      clearImportKeysSlot();
    };

    closeBtn.addEventListener("click", close);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      try {
        const rejected = [];
        const count = importKeysBundle(input.value.trim(), { rejected });
        refreshKeyPresenceCache();
        syncCredentialsBackup();
        close();
        syncSettingsForm();
        scheduleKeyValidation(activeProviderId, 0, true);
        onKeysImported?.();
        onSettingsChanged?.();
        if (providerHelpEl) {
          if (count > 0 && rejected.length > 0) {
            const skippedNames = rejected.map((r) => r.provider).join(", ");
            providerHelpEl.textContent = `Se importaron ${count} clave(s) válidas. Se omitieron por formato inválido: ${skippedNames}.`;
          } else if (count === 0 && rejected.length > 0) {
            const skippedNames = rejected.map((r) => r.provider).join(", ");
            providerHelpEl.textContent = `Ninguna clave importada: formato inválido en ${skippedNames}.`;
          } else {
            providerHelpEl.textContent = `Se importaron ${count} clave(s) en este dispositivo.`;
          }
        }
      } catch {
        if (providerHelpEl) {
          providerHelpEl.textContent = "El texto pegado no corresponde a un pack válido.";
        }
      }
    });

    form.append(input, okBtn, closeBtn);
    importKeysSlot.appendChild(form);
    input.focus();
  }, listenOpts);

  fetchModelsBtn?.addEventListener("click", async () => {
    const provider = AI_PROVIDERS[activeProviderId];
    if (!provider) return;
    const targetProviderId = provider.id;
    const targetKey = getApiKey(targetProviderId);

    fetchModelsBtn.disabled = true;
    liveModelsController?.abort();
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    liveModelsController = ctrl;
    try {
      const liveModels = await fetchLiveFreeModels(targetProviderId, targetKey, ctrl?.signal, {
        forceRevalidate: true
      });
      if (isDestroyed() || activeProviderId !== targetProviderId) return;
      if (targetKey) {
        keyChecks.set(targetProviderId, {
          fingerprint: computeTokenFingerprint(`ai:${targetProviderId}`, targetKey),
          status: "valid",
          message: `Clave de ${PROVIDER_SHORT_NAMES[targetProviderId] || provider.name} verificada.`
        });
      }
      if (liveModels.length > 0) {
        activeModelId = liveModels[0].id;
        saveModel(targetProviderId, activeModelId);
        syncSettingsForm();
        onSettingsChanged?.();
        if (providerHelpEl) {
          providerHelpEl.textContent = `Lista actualizada (${liveModels.length} modelos gratuitos disponibles).`;
        }
      } else {
        updateModelStrip();
      }
    } catch (error) {
      if (!isDestroyed() && !isAbortError(error) && providerHelpEl && activeProviderId === targetProviderId) {
        providerHelpEl.textContent = formatSafeErrorMessage(error, [targetKey], "Error al actualizar modelos.");
      }
    } finally {
      if (liveModelsController === ctrl) {
        liveModelsController = null;
      }
      fetchModelsBtn.disabled = false;
    }
  }, listenOpts);

  // Inicialización del formulario y caché de presencia de claves
  refreshKeyPresenceCache();
  populateProviderOptions();
  syncSettingsForm();
  if (isPanelVisible()) {
    scheduleKeyValidation(activeProviderId, 0, false);
  } else {
    deferredKeyValidation = true;
  }

  return {
    getActiveProviderId: () => activeProviderId,
    getActiveModelId: () => activeModelId,
    hasActiveApiKey,
    refreshKeyPresenceCache,
    syncSettingsForm,
    updateModelStrip,
    toggleSettings,
    scheduleKeyValidation,
    preflightAuthCheck,
    handleLiveModelsSynced(syncedProviderId, liveModels) {
      if (activeProviderId === syncedProviderId && Array.isArray(liveModels) && liveModels.length > 0) {
        const stillValid = liveModels.some((m) => m.id === activeModelId);
        if (!stillValid) {
          activeModelId = liveModels[0].id;
          saveModel(syncedProviderId, activeModelId);
        }
        syncSettingsForm();
      }
    },
    handleFallbackNotice(streamProviderId, safeNotice) {
      if (providerHelpEl && activeProviderId === streamProviderId) {
        providerHelpEl.textContent = safeNotice;
      }
    },
    recordStreamAuthError(streamProviderId, apiKey, message, visible) {
      const lockNow = checkAuthLockout(`ai:${streamProviderId}`);
      keyChecks.set(streamProviderId, {
        fingerprint: computeTokenFingerprint(`ai:${streamProviderId}`, apiKey),
        status: lockNow.locked ? "locked" : "invalid",
        message
      });
      if (visible) {
        updateModelStrip();
      }
    },
    switchProvider(providerId) {
      if (AI_PROVIDERS[providerId]) {
        activeProviderId = providerId;
        saveProviderId(activeProviderId);
        activeModelId = getSavedModel(activeProviderId);
        refreshKeyPresenceCache(activeProviderId);
        if (providerSelect) providerSelect.value = activeProviderId;
        syncSettingsForm();
        toggleSettings(true);
        if (!getApiKey(activeProviderId) && apiKeyInput) {
          apiKeyInput.focus();
        }
        onSettingsChanged?.();
      }
    },
    onPanelVisibilityChange(visible) {
      if (!visible) {
        syncApiKeyMaskPlaceholder(activeProviderId);
        clearImportKeysSlot();
        window.clearTimeout(keyCheckTimer);
        keyCheckTimer = 0;
        keyCheckController?.abort();
        keyCheckController = null;
        return;
      }
      refreshKeyPresenceCache();
      updateModelStrip();
      if (deferredKeyValidation) {
        deferredKeyValidation = false;
        scheduleKeyValidation(activeProviderId, 0, false);
      }
    },
    onDocumentHidden() {
      syncApiKeyMaskPlaceholder(activeProviderId);
      clearImportKeysSlot();
      window.clearTimeout(keyCheckTimer);
      keyCheckTimer = 0;
    },
    onPageHide() {
      syncApiKeyMaskPlaceholder(activeProviderId);
      clearImportKeysSlot();
      window.clearTimeout(keyCheckTimer);
      keyCheckTimer = 0;
      keyCheckController?.abort();
      keyCheckController = null;
      liveModelsController?.abort();
      liveModelsController = null;
    },
    onCredentialsUpdated() {
      keyChecks.clear();
      refreshKeyPresenceCache();
      syncSettingsForm();
      if (isPanelVisible()) {
        scheduleKeyValidation(activeProviderId, 0, false);
      } else {
        deferredKeyValidation = true;
      }
    },
    destroy() {
      if (keyCheckTimer) {
        window.clearTimeout(keyCheckTimer);
        keyCheckTimer = 0;
      }
      keyCheckController?.abort();
      keyCheckController = null;
      liveModelsController?.abort();
      liveModelsController = null;
      keyChecks.clear();
      keyPresenceCache.clear();
      if (apiKeyInput) {
        apiKeyInput.value = "";
        apiKeyInput.type = "password";
      }
      clearImportKeysSlot();
    }
  };
}
