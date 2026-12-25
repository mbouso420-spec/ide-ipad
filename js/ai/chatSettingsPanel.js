/**
 * Submódulo del panel de configuración de proveedores, modelos y credenciales del Asistente IA.
 * Cachea en memoria el estado de presencia de claves para evitar lecturas síncronas de storage por tecla
 * y redirige la exportación de claves hacia la Bóveda Cifrada AES-GCM de Configuración.
 */

import { icon } from "../ui/icons.js";
import { t } from "../i18n/i18n.js";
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
  isCustomModel,
  saveApiKey,
  saveModel,
  saveProviderId,
  setKeyStorageMode,
  syncCredentialsBackup,
  validateApiKey
} from "./providers.js";
import {
  CONTROL_CHARS_RE,
  checkAuthLockout,
  computeTokenFingerprint,
  formatRemainingCooldown,
  formatSafeErrorMessage,
  maskCredentialPreview,
  redactSensitiveTokens,
  validateCredentialFormat
} from "../security/credentialGuard.js";
import { broadcastWorkspaceChange } from "../storage/workspaceDb.js";

const NON_LATIN1_RE = /[^\x00-\xff]/;
const NON_ASCII_PRINTABLE_RE = /[^\x20-\x7e]/;

export function inspectInvalidApiKeyChars(rawVal) {
  if (typeof rawVal !== "string" || rawVal.length === 0) {
    return "";
  }
  if (CONTROL_CHARS_RE.test(rawVal)) {
    return "La clave pegada contiene caracteres de control o saltos de línea y no se guardó. Copiala nuevamente sin formato.";
  }
  if (NON_LATIN1_RE.test(rawVal)) {
    return "La clave pegada contiene caracteres Unicode no válidos (fuera de Latin-1/ASCII) y no se guardó. Revisá que no haya símbolos ocultos al copiar.";
  }
  const trimmed = rawVal.trim();
  if (!trimmed) {
    return "La clave pegada solo contiene espacios y no se guardó.";
  }
  if (/\s/.test(trimmed)) {
    return "La clave pegada contiene espacios internos y no se guardó. Pegala en una sola línea sin espacios.";
  }
  if (NON_ASCII_PRINTABLE_RE.test(trimmed)) {
    return "La clave pegada contiene caracteres fuera de ASCII imprimible y no se guardó. Revisá que la copia sea válida.";
  }
  return "";
}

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
  const exportKeysBtn = document.getElementById("ai-export-keys-btn");
  const importKeysBtn = document.getElementById("ai-import-keys-btn");
  const importKeysSlot = document.getElementById("ai-import-keys-slot");

  let activeProviderId = getSavedProviderId();
  let activeModelId = getSavedModel(activeProviderId);
  let settingsOpen = false;
  let keyVisible = false;
  let deferredKeyValidation = false;
  let isSavingApiKeyInput = false;

  const keyChecks = new Map();
  const keyPresenceCache = new Map();
  let keyCheckTimer = 0;
  let keyCheckController = null;
  let liveModelsController = null;

  function setKeyPresence(providerId, key) {
    const present = Boolean(key && key.trim());
    keyPresenceCache.set(providerId, present);
    return present;
  }

  function getCurrentKeyCheck(providerId, key) {
    const check = keyChecks.get(providerId);
    const keyFp = key ? computeTokenFingerprint(`ai:${providerId}`, key) : "";
    return check && check.fingerprint === keyFp ? check : null;
  }

  function clearKeyCheckTimer() {
    if (keyCheckTimer) {
      window.clearTimeout(keyCheckTimer);
      keyCheckTimer = 0;
    }
  }

  function abortKeyCheck() {
    keyCheckController?.abort();
    keyCheckController = null;
  }

  function abortLiveModels() {
    liveModelsController?.abort();
    liveModelsController = null;
  }

  function refreshKeyPresenceCache(targetProviderId = null) {
    if (targetProviderId) {
      return setKeyPresence(targetProviderId, getApiKey(targetProviderId));
    }
    for (const id of Object.keys(AI_PROVIDERS)) {
      setKeyPresence(id, getApiKey(id));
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

  function setProviderHelpFeedback(message, isError = false) {
    if (providerHelpEl) {
      providerHelpEl.textContent = message;
      providerHelpEl.classList?.toggle("is-error", Boolean(isError));
      providerHelpEl.setAttribute?.("role", isError ? "alert" : "status");
    }
    if (apiKeyInput) {
      if (isError) {
        apiKeyInput.setAttribute?.("aria-invalid", "true");
      } else {
        apiKeyInput.removeAttribute?.("aria-invalid");
      }
    }
  }

  function syncApiKeyMaskPlaceholder(providerId) {
    keyVisible = false;
    syncKeyVisibilityButton(false);
    if (!apiKeyInput) return;
    const provider = AI_PROVIDERS[providerId] ?? AI_PROVIDERS.gemini;
    const savedKey = getApiKey(provider.id);
    setKeyPresence(provider.id, savedKey);
    apiKeyInput.value = "";
    apiKeyInput.type = "password";
    apiKeyInput.removeAttribute?.("aria-invalid");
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
    setKeyPresence(provider.id, key);
    const lock = checkAuthLockout(`ai:${provider.id}`);

    if (currentModelLabel) {
      const displayName = PROVIDER_SHORT_NAMES[provider.id] || provider.name;
      currentModelLabel.textContent = `${displayName}: ${activeModelId}`;
    }

    if (keyStatusBtn) {
      const current = getCurrentKeyCheck(provider.id, key);
      let label = t("assistant.keyStatus.missing");
      let state = "missing";
      if (lock.locked) {
        label = t("assistant.keyStatus.locked", { time: formatRemainingCooldown(lock.remainingMs) });
        state = "invalid";
      } else if (key) {
        if (current?.status === "checking") {
          label = t("assistant.keyStatus.checking");
          state = "checking";
        } else if (current?.status === "valid") {
          label = t("assistant.keyStatus.valid");
          state = "valid";
        } else if (current?.status === "invalid") {
          label = t("assistant.keyStatus.invalid");
          state = "invalid";
        } else {
          label = t("assistant.keyStatus.unverified");
          state = "unverified";
        }
      }
      keyStatusBtn.classList.toggle("has-key", state === "valid");
      keyStatusBtn.classList.toggle("is-invalid", state === "invalid");
      keyStatusBtn.classList.toggle("is-unverified", state === "unverified" || state === "checking");
      keyStatusBtn.dataset.keyState = state;
      keyStatusBtn.title = redactSensitiveTokens(current?.message || t("assistant.keyStatus.openTitle"), [key]);
      keyStatusBtn.innerHTML = `${icon("key")}<span>${label}</span>`;
    }
  }

  const handleLanguageChange = () => {
    updateModelStrip();
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", handleLanguageChange);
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
      const current = getCurrentKeyCheck(provider.id, savedKey);
      if (current && (current.status === "invalid" || current.status === "locked") && current.message) {
        setProviderHelpFeedback(redactSensitiveTokens(current.message, [savedKey]), true);
      } else {
        setProviderHelpFeedback(provider.helpText, false);
      }
    }

    syncStorageModeButtons();
    updateModelStrip();
  }

  function applyLiveModelsForProvider(providerId, liveModels) {
    if (activeProviderId !== providerId || !Array.isArray(liveModels) || liveModels.length === 0) {
      return;
    }
    const stillValid = liveModels.some((m) => m.id === activeModelId);
    const preserveCustom = isCustomModel(providerId, activeModelId);
    if (!stillValid && !preserveCustom) {
      activeModelId = liveModels[0].id;
      saveModel(providerId, activeModelId, { custom: false });
    }
    syncSettingsForm();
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
    abortLiveModels();
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    liveModelsController = ctrl;
    try {
      const liveModels = await fetchLiveFreeModels(providerId, key, ctrl?.signal);
      if (isDestroyed()) return;
      applyLiveModelsForProvider(providerId, liveModels);
    } catch {
      // Silencioso en segundo plano
    } finally {
      if (liveModelsController === ctrl) {
        liveModelsController = null;
      }
    }
  }

  function scheduleKeyValidation(providerId, delayMs, announce) {
    clearKeyCheckTimer();
    abortKeyCheck();
    if (isDestroyed()) return;

    const lockState = checkAuthLockout(`ai:${providerId}`);
    const key = getApiKey(providerId);
    setKeyPresence(providerId, key);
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
        setProviderHelpFeedback(fmt.reason, true);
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
    setKeyPresence(activeProviderId, apiKey);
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
    abortLiveModels();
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
    saveModel(activeProviderId, activeModelId, { custom: false });
    updateModelStrip();
    onSettingsChanged?.();
  }, listenOpts);

  customModelInput?.addEventListener("input", () => {
    const val = customModelInput.value.trim();
    if (val) {
      activeModelId = val;
      saveModel(activeProviderId, activeModelId, { custom: true });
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

  apiKeyInput?.addEventListener("paste", (event) => {
    const pasted = event?.clipboardData?.getData?.("text");
    if (typeof pasted !== "string" || pasted.length === 0) {
      return;
    }
    const charError = inspectInvalidApiKeyChars(pasted);
    if (charError) {
      event.preventDefault?.();
      clearKeyCheckTimer();
      setProviderHelpFeedback(charError, true);
    }
  }, listenOpts);

  apiKeyInput?.addEventListener("input", () => {
    const rawVal = apiKeyInput.value;
    if (rawVal.length === 0) {
      apiKeyInput.removeAttribute?.("aria-invalid");
      return;
    }
    const charError = inspectInvalidApiKeyChars(rawVal);
    if (charError) {
      clearKeyCheckTimer();
      setProviderHelpFeedback(charError, true);
      return;
    }
    const trimmed = rawVal.trim();
    isSavingApiKeyInput = true;
    try {
      saveApiKey(activeProviderId, rawVal);
    } finally {
      isSavingApiKeyInput = false;
    }
    const persistedKey = getApiKey(activeProviderId);
    if (persistedKey !== trimmed) {
      clearKeyCheckTimer();
      setProviderHelpFeedback(
        "No se pudo guardar la clave pegada porque contiene caracteres inválidos o el almacenamiento no está disponible.",
        true
      );
      return;
    }
    apiKeyInput.removeAttribute?.("aria-invalid");
    providerHelpEl?.classList?.remove("is-error");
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

  toggleKeyVisBtn?.addEventListener("blur", (event) => {
    if (event?.relatedTarget === apiKeyInput) {
      return;
    }
    keyVisible = false;
    if (apiKeyInput) {
      apiKeyInput.type = "password";
    }
    syncKeyVisibilityButton(false);
    if (getApiKey(activeProviderId)) {
      syncApiKeyMaskPlaceholder(activeProviderId);
    }
  }, listenOpts);

  clearKeyBtn?.addEventListener("click", () => {
    clearApiKey(activeProviderId);
    refreshKeyPresenceCache(activeProviderId);
    syncCredentialsBackup();
    syncApiKeyMaskPlaceholder(activeProviderId);
    const provider = AI_PROVIDERS[activeProviderId] ?? AI_PROVIDERS.gemini;
    setProviderHelpFeedback(provider.helpText, false);
    scheduleKeyValidation(activeProviderId, 0, false);
    onSettingsChanged?.();
  }, listenOpts);

  async function switchKeyStorageMode(mode) {
    await setKeyStorageMode(mode);
    refreshKeyPresenceCache();
    syncStorageModeButtons();
    await syncCredentialsBackup();
    broadcastWorkspaceChange({ type: "KEY_STORAGE_MODE_CHANGED", mode });
    onSettingsChanged?.();
  }

  modeLocalBtn?.addEventListener("click", () => switchKeyStorageMode("local"), listenOpts);
  modeSessionBtn?.addEventListener("click", () => switchKeyStorageMode("session"), listenOpts);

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
      if (targetKey && targetProviderId !== "openrouter") {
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
      applyLiveModelsForProvider(syncedProviderId, liveModels);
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
        clearKeyCheckTimer();
        abortKeyCheck();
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
      clearKeyCheckTimer();
    },
    onPageHide() {
      syncApiKeyMaskPlaceholder(activeProviderId);
      clearImportKeysSlot();
      clearKeyCheckTimer();
      abortKeyCheck();
      abortLiveModels();
    },
    onCredentialsUpdated() {
      keyChecks.clear();
      refreshKeyPresenceCache();
      if (isSavingApiKeyInput) {
        updateModelStrip();
        return;
      }
      syncSettingsForm();
      if (isPanelVisible()) {
        scheduleKeyValidation(activeProviderId, 0, false);
      } else {
        deferredKeyValidation = true;
      }
    },
    destroy() {
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("studio:language-change", handleLanguageChange);
      }
      clearKeyCheckTimer();
      abortKeyCheck();
      abortLiveModels();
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
