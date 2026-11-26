import { keyboardRouter } from "./keyboardRouter.js";
import { getStorageQuotaEstimate, formatStorageBytes } from "../storage/storageQuota.js";
import { broadcastWorkspaceChange } from "../storage/workspaceDb.js";
import { escapeHtml, downloadBlob } from "../utils/dom.js";
import { readStoredValue, saveStoredValue, removeStoredValue } from "../utils/storage.js";
import { estimateTokens } from "../ai/markdownRenderer.js";
import {
  LEGACY_MIN_PASSPHRASE_LENGTH,
  MIN_PASSPHRASE_LENGTH,
  encryptKeysPayload,
  decryptKeysPayload,
  isEncryptedKeyVault
} from "../security/keyVaultCrypto.js";
import {
  AuthLockoutError,
  assertNotLockedOut,
  formatSafeErrorMessage,
  recordAuthFailure,
  recordAuthSuccess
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
  getModelContextWindow,
  getProviderQuotaStatus,
  validateApiKey,
  fetchLiveFreeModels
} from "../ai/providers.js";

const THEME_STORAGE_KEY = "studio_theme";
const MAX_VAULT_FILE_BYTES = 1024 * 1024;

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
  let verifyController = null;
  const verifyFeedbackByProvider = new Map();
  const dialog = document.getElementById("settings-dialog");
  const openBtn = document.getElementById("btn-open-settings");
  const closeBtn = document.getElementById("btn-close-settings");

  const selectTheme = document.getElementById("select-theme");
  const chkWordWrap = document.getElementById("setting-word-wrap");
  const chkMinimap = document.getElementById("setting-minimap");
  const chkHardwareKeyboard = document.getElementById("setting-hardware-keyboard");
  const selectKeyStorage = document.getElementById("setting-key-storage");
  const selectAutosave = document.getElementById("setting-autosave-delay");
  const modelsListEl = document.getElementById("settings-active-models-list");
  const quotaTextEl = document.getElementById("setting-quota-text");
  const vaultPassphraseInput = document.getElementById("vault-passphrase-input");
  const btnExportVault = document.getElementById("btn-export-keys-encrypted");
  const btnImportVault = document.getElementById("btn-import-keys-encrypted");
  const vaultFileInput = document.getElementById("vault-import-file");
  const vaultStatusEl = document.getElementById("vault-transfer-status");
  const shortcutsFilter = document.getElementById("setting-shortcuts-filter");
  const shortcutsListEl = document.getElementById("setting-shortcuts-list");

  const tabButtons = dialog?.querySelectorAll(".settings-tab-btn");
  const tabPanels = dialog?.querySelectorAll(".settings-tab-panel");

  function open() {
    if (!dialog) return;
    syncControlsWithState();
    refreshStorageInfo();
    if (shortcutsFilter) shortcutsFilter.value = "";
    renderShortcutsList("");
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
    setVaultStatus("", "neutral");
    if (!dialog.open) {
      dialog.showModal();
    }
    keyboardRouter.pushModal({
      id: "settings-dialog",
      blockGlobalShortcuts: true,
      onEscape: () => close()
    });
  }

  function close() {
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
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

    const usedTokens = estimateTokens(contextChars);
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

    if (!hasKey) {
      if (pctEl) {
        pctEl.textContent = "Sin API key configurada";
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
        detailEl.textContent = `~${usedTokens.toLocaleString()} tokens en contexto actual (esperando API key)`;
      }
      if (remainingEl) {
        remainingEl.textContent = "Elegí y configurá una API key de algún proveedor para activar el Asistente";
      }
    } else {
      const remainingTokens = Math.max(0, maxModelTokens - usedTokens);
      const availablePct = maxModelTokens > 0
        ? Math.max(0, Math.min(100, Math.round((remainingTokens / maxModelTokens) * 100)))
        : 100;

      if (pctEl) {
        pctEl.textContent = `${availablePct}% disponible (${connectedProviders.length}/${allProviders.length} conectados · ${provider.name.split(" ")[0]})`;
        pctEl.className = "models-tokens-badge";
      }
      if (fillEl) {
        fillEl.style.setProperty("--progress-val", String(availablePct));
        fillEl.dataset.state = availablePct > 40 ? "good" : availablePct > 15 ? "warning" : "low";
      }
      if (trackEl) {
        trackEl.setAttribute("aria-valuenow", String(availablePct));
      }
      if (detailEl) {
        detailEl.textContent = `~${usedTokens.toLocaleString()} / ${maxModelTokens.toLocaleString()} tokens en uso`;
      }
      if (remainingEl) {
        remainingEl.textContent = `${remainingTokens.toLocaleString()} tokens libres en ${provider.name.split(" ")[0]}`;
      }
    }

    renderActiveModelsList(usedTokens);
  }

  function formatQuotaSummary(quota) {
    if (!quota) {
      return { state: "ready", main: "Cuota lista", reset: "" };
    }
    if (quota.state === "limited") {
      return {
        state: "limited",
        main: "Límite temporal alcanzado (0% disponible)",
        reset: quota.resetLabel || quota.resetCadence
      };
    }
    if (quota.state === "active") {
      const parts = [];
      if (quota.limitRequests != null && quota.remainingRequests != null) {
        parts.push(`${quota.remainingRequests.toLocaleString()} / ${quota.limitRequests.toLocaleString()} req`);
      }
      if (quota.limitTokens != null && quota.remainingTokens != null) {
        parts.push(`${quota.remainingTokens.toLocaleString()} / ${quota.limitTokens.toLocaleString()} tok/min`);
      }
      const detail = parts.length > 0 ? `Cuota API en vivo: ${parts.join(" · ")}` : `Cuota API activa (${quota.availablePct}% libre)`;
      return {
        state: "active",
        main: detail,
        reset: quota.resetLabel || quota.resetCadence
      };
    }
    if (quota.state === "reset") {
      return {
        state: "reset",
        main: "Cuota restablecida · 100% disponible",
        reset: quota.resetCadence
      };
    }
    const orUsage = quota.openRouterUsage;
    if (orUsage && (orUsage.limitRemaining != null || orUsage.usageDaily != null)) {
      const parts = [];
      if (orUsage.limitRemaining != null) parts.push(`Saldo: $${orUsage.limitRemaining}`);
      if (orUsage.usageDaily != null) parts.push(`Uso hoy: $${orUsage.usageDaily}`);
      return {
        state: "active",
        main: `Cuota OpenRouter: ${parts.join(" · ")}`,
        reset: orUsage.limitReset ? `Restablecimiento: ${orUsage.limitReset}` : quota.resetCadence
      };
    }
    return {
      state: "ready",
      main: "Cuota API disponible (sin límite activo)",
      reset: quota.resetCadence
    };
  }

  function renderActiveModelsList(usedTokens = 0) {
    if (!modelsListEl) return;
    const activeProviderId = getSavedProviderId();
    const providers = Object.values(AI_PROVIDERS || {});

    modelsListEl.innerHTML = providers
      .map((p) => {
        const key = getApiKey(p.id);
        const hasKey = Boolean(key && key.trim());
        const isCurrentActive = p.id === activeProviderId;
        const savedModel = getSavedModel(p.id) || p.models?.[0]?.id || "Predeterminado";
        const maxTokens = getModelContextWindow(p.id, savedModel);
        const quota = hasKey ? getProviderQuotaStatus(p.id) : null;
        const quotaInfo = hasKey ? formatQuotaSummary(quota) : null;
        const verifyInfo = verifyFeedbackByProvider.get(p.id) || null;

        let progressPct = 0;
        let meterState = "inactive";
        let detailText = "";
        let remainingText = "";

        if (hasKey) {
          const remaining = Math.max(0, maxTokens - usedTokens);
          progressPct = maxTokens > 0
            ? Math.max(0, Math.min(100, Math.round((remaining / maxTokens) * 100)))
            : 100;
          meterState = progressPct > 40 ? "good" : progressPct > 15 ? "warning" : "low";
          detailText = `Contexto abierto: ~${usedTokens.toLocaleString()} / ${maxTokens.toLocaleString()} tokens (${progressPct}% libre)`;
          remainingText = `${remaining.toLocaleString()} tokens libres`;
        } else {
          progressPct = 0;
          meterState = "inactive";
          detailText = `Capacidad de contexto: ${maxTokens.toLocaleString()} tokens`;
          remainingText = "Sin API key";
        }

        const quotaHtml = hasKey && quotaInfo
          ? `
          <div class="models-provider-quota" data-quota-state="${escapeHtml(quotaInfo.state)}">
            <span class="models-quota-main">${escapeHtml(quotaInfo.main)}</span>
            ${quotaInfo.reset ? `<span class="models-quota-reset">${escapeHtml(quotaInfo.reset)}</span>` : ""}
          </div>`
          : "";

        const verifyHtml = hasKey && verifyInfo
          ? `
          <div class="models-verify-feedback ${verifyInfo.status === "valid" ? "is-valid" : verifyInfo.status === "invalid" || verifyInfo.status === "locked" ? "is-invalid" : ""}" role="status">
            ${escapeHtml(verifyInfo.message)}
          </div>`
          : "";

        return `
        <div class="models-provider-item ${isCurrentActive ? "is-active-provider" : ""}" role="listitem">
          <div class="models-provider-top">
            <div class="models-provider-header">
              <span class="models-provider-name">${escapeHtml(p.name)}</span>
              ${isCurrentActive ? '<span class="models-active-pill">En uso en chat</span>' : ""}
              <span class="models-status-badge ${hasKey ? "badge-connected" : "badge-disconnected"}">
                ${hasKey ? "Conectado" : "Sin API key"}
              </span>
            </div>
            <div class="models-provider-actions">
              ${
                hasKey
                  ? `<button type="button" class="btn btn-ghost btn-sm btn-provider-verify" data-verify-provider="${escapeHtml(p.id)}" title="Comprobar validez de la API key y actualizar estado de cuota">${verifyInfo?.status === "checking" ? "Verificando…" : "Verificar"}</button>`
                  : ""
              }
              <button
                type="button"
                class="btn ${isCurrentActive ? "btn-secondary" : "btn-ghost"} btn-sm btn-provider-action"
                data-provider-id="${escapeHtml(p.id)}"
                title="${hasKey ? (isCurrentActive ? "Proveedor actualmente seleccionado en el chat" : "Activar este proveedor en el chat") : "Configurar API key"}"
              >
                ${hasKey ? (isCurrentActive ? "Activo ✓" : "Usar en chat") : "Configurar"}
              </button>
            </div>
          </div>

          <div class="models-provider-meta">
            <span class="models-provider-model code-font">${escapeHtml(savedModel)}</span>
            <span class="models-provider-hint">${escapeHtml(p.freeQuota || p.helpText || "")}</span>
          </div>

          ${quotaHtml}
          ${verifyHtml}

          <div class="models-provider-meter">
            <span class="models-context-caption">Ventana de contexto del modelo (archivos abiertos en el editor)</span>
            <div class="models-meter-track" role="progressbar" aria-label="Contexto disponible en ${escapeHtml(p.name)}" aria-valuenow="${progressPct}" aria-valuemin="0" aria-valuemax="100">
              <div class="models-meter-fill" style="--progress-val: ${progressPct};" data-state="${meterState}"></div>
            </div>
            <div class="models-provider-meter-legend">
              <span class="code-font">${detailText}</span>
              <span class="code-font">${remainingText}</span>
            </div>
          </div>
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
          if (!pid) return;
          const key = getApiKey(pid);
          if (!key) return;
          verifyController?.abort();
          const ctrl = typeof AbortController === "function" ? new AbortController() : null;
          verifyController = ctrl;
          verifyFeedbackByProvider.set(pid, {
            status: "checking",
            message: "Verificando clave y estado de cuota en vivo…"
          });
          refreshTokensMeter();
          try {
            const res = await validateApiKey(pid, key, ctrl?.signal, { forceRevalidate: true });
            if (verifyController !== ctrl) return;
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
            if (verifyController !== ctrl) return;
            verifyFeedbackByProvider.set(pid, {
              status: "unknown",
              message: formatSafeErrorMessage(err, [key], "No se pudo verificar la clave en este momento.")
            });
          } finally {
            if (verifyController === ctrl) {
              verifyController = null;
            }
            refreshTokensMeter();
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
  }

  function syncControlsWithState() {
    if (selectTheme) {
      selectTheme.value = readStoredValue(THEME_STORAGE_KEY, "default") || "default";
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
      selectAutosave.value = readStoredValue("studio_autosave_delay", "240") || "240";
    }

    refreshTokensMeter();
  }

  async function refreshStorageInfo() {
    if (!quotaTextEl) return;
    try {
      const estimate = await getStorageQuotaEstimate();
      const quota = estimate?.quotaBytes ?? estimate?.quota ?? 0;
      const usage = estimate?.usageBytes ?? estimate?.usage ?? 0;
      if (estimate && quota > 0) {
        quotaTextEl.textContent = `${formatStorageBytes(usage)} usados de ${formatStorageBytes(quota)} disponibles`;
      } else {
        quotaTextEl.textContent = "Almacenamiento persistente activo en IndexedDB";
      }
    } catch (_) {
      quotaTextEl.textContent = "IndexedDB activo";
    }
  }

  function renderShortcutsList(query = "") {
    if (!shortcutsListEl) return;
    const clean = String(query || "").trim().toLowerCase();

    const filtered = KEYBOARD_SHORTCUTS.filter(
      (s) => s.combo.toLowerCase().includes(clean) || s.desc.toLowerCase().includes(clean) || s.category.toLowerCase().includes(clean)
    );

    if (filtered.length === 0) {
      shortcutsListEl.innerHTML = '<div class="settings-empty-note">No se encontraron atajos de teclado coincidentes.</div>';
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
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
    keyboardRouter.popModal("settings-dialog");
  }, listenOpts);

  document?.addEventListener?.("visibilitychange", () => {
    if (document.hidden && vaultPassphraseInput) {
      vaultPassphraseInput.value = "";
    }
  }, listenOpts);

  window?.addEventListener?.("pagehide", () => {
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
  }, listenOpts);

  selectTheme?.addEventListener("change", (e) => {
    const chosen = (e?.target ? e.target.value : selectTheme?.value) || "default";
    if (chosen === "default") {
      delete document.documentElement.dataset.theme;
      removeStoredValue(THEME_STORAGE_KEY);
    } else {
      document.documentElement.dataset.theme = chosen;
      saveStoredValue(THEME_STORAGE_KEY, chosen);
    }
    onThemeChange?.(chosen);
  }, listenOpts);

  chkWordWrap?.addEventListener("change", () => {
    if (editor) {
      const enabled = editor.toggleWordWrap();
      chkWordWrap.checked = enabled;
      if (typeof onWordWrapChange === "function") {
        onWordWrapChange(enabled);
      } else {
        const btnWrap = document.getElementById("btn-editor-wrap");
        if (btnWrap) btnWrap.setAttribute("aria-pressed", String(enabled));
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
        if (btnMinimap) btnMinimap.setAttribute("aria-pressed", String(enabled));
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
        ? "Modo solo sesión activo: se limpió el respaldo persistente y las pestañas abiertas se sincronizaron."
        : "Modo almacenamiento local activo: credenciales sincronizadas localmente entre pestañas (usá Exportar bóveda AES-GCM para respaldo cifrado).";
  }

  selectKeyStorage?.addEventListener("change", (e) => {
    const mode = e.target.value;
    if (mode === "session" || mode === "local") {
      setKeyStorageMode(mode);
      syncCredentialsBackup();
      broadcastWorkspaceChange({ type: "KEY_STORAGE_MODE_CHANGED", mode });
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent("studio-credentials-updated"));
      }
      showKeyStorageNotice(mode);
      onKeyStorageModeChange?.(mode);
    }
  }, listenOpts);

  selectAutosave?.addEventListener("change", (e) => {
    const val = (e?.target ? e.target.value : selectAutosave?.value) || "240";
    saveStoredValue("studio_autosave_delay", val);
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
      throw new Error("El archivo de bóveda supera el límite seguro de 1 MB.");
    }
    if (file && typeof file.text === "function") {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("No se pudo leer el archivo seleccionado."));
      reader.readAsText(file);
    });
  }

  btnExportVault?.addEventListener("click", async () => {
    if (!hasStoredCredentials()) {
      setVaultStatus("No hay API keys ni token de GitHub guardados para exportar.", "error");
      return;
    }
    const passphrase = vaultPassphraseInput?.value || "";
    if (btnExportVault) btnExportVault.disabled = true;
    setVaultStatus("Cifrando credenciales con AES-GCM 256…", "neutral");
    try {
      const bundleJson = exportKeysBundle();
      const encryptedJson = await encryptKeysPayload(bundleJson, passphrase);
      triggerVaultDownload(encryptedJson);
      if (vaultPassphraseInput) vaultPassphraseInput.value = "";
      setVaultStatus("Bóveda cifrada descargada correctamente (studio-ide-claves.vault.json).", "ok");
    } catch (err) {
      setVaultStatus(formatSafeErrorMessage(err, [passphrase], "No se pudo cifrar la bóveda."), "error");
    } finally {
      if (btnExportVault) btnExportVault.disabled = false;
    }
  }, listenOpts);

  const VAULT_LOCKOUT_SCOPE = "vault";

  async function importVaultText(rawText, passphrase) {
    if (typeof rawText === "string" && rawText.length > MAX_VAULT_FILE_BYTES) {
      throw new Error("El archivo de bóveda supera el límite seguro de 1 MB.");
    }
    assertNotLockedOut(VAULT_LOCKOUT_SCOPE);

    let payloadJson = rawText;
    let legacyNoAad = false;
    if (isEncryptedKeyVault(rawText)) {
      try {
        const res = await decryptKeysPayload(rawText, passphrase, { withMetadata: true });
        payloadJson = typeof res === "string" ? res : res.plainJson;
        legacyNoAad = Boolean(typeof res === "object" && res?.legacyNoAad);
        recordAuthSuccess(VAULT_LOCKOUT_SCOPE);
      } catch (err) {
        const failure = recordAuthFailure(VAULT_LOCKOUT_SCOPE);
        if (failure.locked) {
          throw new AuthLockoutError(VAULT_LOCKOUT_SCOPE, failure.remainingMs, failure.failedAttempts);
        }
        throw err;
      }
    } else {
      throw new Error("Solo se admite importar archivos cifrados de bóveda Studio IDE (.vault.json).");
    }
    const count = importKeysBundle(payloadJson);
    syncCredentialsBackup();
    refreshTokensMeter();
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("studio-credentials-updated"));
    }
    if (vaultPassphraseInput) vaultPassphraseInput.value = "";
    const legacyWarn = legacyNoAad
      ? " Advertencia: bóveda legado sin AAD; re-exportala con una contraseña nueva para reforzarla."
      : "";
    setVaultStatus(
      count > 0
        ? `Se restauraron ${count} credencial(es) desde la bóveda cifrada.${legacyWarn}`
        : `Bóveda descifrada sin credenciales activas.${legacyWarn}`,
      count > 0 ? "ok" : "neutral"
    );
  }

  btnImportVault?.addEventListener("click", () => {
    try {
      assertNotLockedOut(VAULT_LOCKOUT_SCOPE);
    } catch (lockErr) {
      setVaultStatus(formatSafeErrorMessage(lockErr, [], "Demasiados intentos fallidos."), "error");
      return;
    }
    const passphrase = vaultPassphraseInput?.value || "";
    if (!passphrase || passphrase.length < LEGACY_MIN_PASSPHRASE_LENGTH) {
      setVaultStatus(
        `Ingresá la contraseña maestra (mínimo ${LEGACY_MIN_PASSPHRASE_LENGTH} caracteres para bóvedas legado o ${MIN_PASSPHRASE_LENGTH} para nuevas) antes de elegir el archivo cifrado.`,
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
    setVaultStatus("Descifrando bóveda de credenciales…", "neutral");
    try {
      const rawText = await readSelectedFileText(file);
      await importVaultText(rawText, passphrase);
    } catch (err) {
      setVaultStatus(formatSafeErrorMessage(err, [passphrase], "No se pudo importar la bóveda."), "error");
    } finally {
      vaultFileInput.value = "";
      if (btnImportVault) btnImportVault.disabled = false;
    }
  }, listenOpts);

  shortcutsFilter?.addEventListener("input", (e) => {
    renderShortcutsList((e?.target ? e.target.value : shortcutsFilter?.value) || "");
  }, listenOpts);

  window?.addEventListener?.("studio-quota-updated", () => {
    if (dialog?.open) {
      refreshTokensMeter();
    }
  }, listenOpts);

  window?.addEventListener?.("studio-credentials-updated", () => {
    verifyFeedbackByProvider.clear();
    if (dialog?.open) {
      refreshTokensMeter();
    }
  }, listenOpts);

  return {
    open,
    close,
    syncControls: syncControlsWithState,
    destroy() {
      if (vaultPassphraseInput) vaultPassphraseInput.value = "";
      verifyController?.abort();
      verifyController = null;
      verifyFeedbackByProvider.clear();
      modelsRenderController?.abort();
      controller?.abort();
    }
  };
}
