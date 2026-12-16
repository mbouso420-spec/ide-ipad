import { THEME_STORAGE_KEY, applyTheme, normalizeThemeId } from "../ui/themeManager.js";

export { THEME_STORAGE_KEY };

const SW_UPDATE_THROTTLE_MS = 60_000;
let activeShowUpdateBanner = null;
let activeApplyUpdate = null;
let activeSwRegistration = null;
let activeWaitingWorkerRef = null;
let activeSwListenersController = null;
let activeControllerChangeBinding = null;
let activeVisibilityChangeBinding = null;
const updateAvailableListeners = new Set();

function notifyUpdateAvailableListeners() {
  for (const listener of Array.from(updateAvailableListeners)) {
    try {
      listener();
    } catch {
      // No interrumpir otros suscriptores si uno falla
    }
  }
}

/**
 * Suscribe un callback a la disponibilidad de una nueva versión PWA en espera.
 * @param {() => void} listener
 * @returns {() => void} Función para cancelar la suscripción.
 */
export function onPwaUpdateAvailable(listener) {
  if (typeof listener !== "function") return () => {};
  updateAvailableListeners.add(listener);
  return () => {
    updateAvailableListeners.delete(listener);
  };
}

/**
 * Indica si existe un Service Worker en espera listo para activarse.
 * @returns {boolean}
 */
export function hasPendingPwaUpdate() {
  return Boolean(activeSwRegistration?.waiting || activeWaitingWorkerRef);
}

/**
 * Solicita al Service Worker en espera que tome el control (SKIP_WAITING) para recargar la app.
 * @returns {boolean}
 */
export function applyPendingPwaUpdate() {
  if (typeof activeApplyUpdate === "function") {
    return activeApplyUpdate();
  }
  const waiting = activeSwRegistration?.waiting || activeWaitingWorkerRef;
  if (!waiting || typeof waiting.postMessage !== "function") {
    return false;
  }
  try {
    waiting.postMessage({ type: "SKIP_WAITING" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Emite el evento de guardado previo y recarga la aplicación (útil en modo PWA de pantalla de inicio en iPad).
 */
export function reloadPwaApp() {
  if (typeof window === "undefined") return;
  try {
    if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent("studio-pwa-before-reload"));
    }
  } catch {
    // Continuar con la recarga aunque falle algún listener
  }
  window.location?.reload?.();
}

/**
 * Busca manualmente actualizaciones del Service Worker PWA y muestra el banner si hay una nueva versión.
 * @returns {Promise<{ status: "update-available" | "downloading" | "up-to-date" | "unsupported", message: string }>}
 */
export async function checkForPwaUpdate() {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !navigator.serviceWorker
  ) {
    return { status: "unsupported", message: "Las actualizaciones automáticas solo funcionan en HTTPS." };
  }
  try {
    const swContainer = navigator.serviceWorker;
    const reg =
      activeSwRegistration ||
      (typeof swContainer.getRegistration === "function" ? await swContainer.getRegistration() : null);
    if (!reg) {
      return { status: "unsupported", message: "No hay Service Worker activo en esta sesión." };
    }
    if (reg.waiting) {
      activeWaitingWorkerRef = reg.waiting;
      activeShowUpdateBanner?.(reg.waiting);
      return {
        status: "update-available",
        message: "Nueva versión lista: tocá «Aplicar actualización ahora» o «Actualizar» en el aviso inferior."
      };
    }
    if (typeof reg.update === "function") {
      await reg.update();
    }
    if (reg.waiting) {
      activeWaitingWorkerRef = reg.waiting;
      activeShowUpdateBanner?.(reg.waiting);
      return {
        status: "update-available",
        message: "Nueva versión lista: tocá «Aplicar actualización ahora» o «Actualizar» en el aviso inferior."
      };
    }
    if (reg.installing) {
      return { status: "downloading", message: "Descargando nueva versión… aparecerá el aviso en unos segundos." };
    }
    return { status: "up-to-date", message: "Ya estás usando la última versión disponible." };
  } catch {
    return { status: "unsupported", message: "No se pudo comprobar actualizaciones (revisá tu conexión)." };
  }
}

/**
 * Aplica el tema visual guardado al cargar la aplicación y sincroniza el selector de ajustes.
 *
 * @param {{
 *   selectThemeEl?: HTMLSelectElement | null,
 *   readStoredValue: (key: string, fallback: string) => string
 * }} config
 */
export function initSavedTheme({ selectThemeEl, readStoredValue }) {
  const savedTheme = normalizeThemeId(readStoredValue?.(THEME_STORAGE_KEY, "default"));
  applyTheme(savedTheme, { persist: false, broadcast: false });
  if (selectThemeEl) {
    selectThemeEl.value = savedTheme;
  }
}

/**
 * Restaura credenciales (claves IA y token GitHub) desde IndexedDB si Safari/iPadOS vació localStorage,
 * o limpia/sincroniza el respaldo según el modo de almacenamiento vigente.
 */
export async function restoreCredentialsFromBackup({
  getKeyStorageMode,
  hasStoredCredentials,
  readCredentialsBackup,
  importKeysBundle,
  saveCredentialsBackup,
  getSyncCredentialsBackupPayload
}) {
  try {
    if (getKeyStorageMode() === "session") {
      void saveCredentialsBackup("");
    } else if (!hasStoredCredentials()) {
      const backupJson = await readCredentialsBackup();
      if (backupJson) {
        importKeysBundle(backupJson);
      }
    } else {
      void saveCredentialsBackup(getSyncCredentialsBackupPayload());
    }
  } catch {
    // Continuar con el arranque normal si falla la lectura de respaldo
  }
}

/**
 * Evita que botones de la barra de herramientas roben el foco al editor en toques/clics.
 *
 * @param {Array<HTMLElement | null | undefined>} buttons
 * @param {AddEventListenerOptions | undefined} listenOpts
 */
export function preventFocusSteal(buttons, listenOpts) {
  for (const btn of buttons) {
    btn?.addEventListener(
      "pointerdown",
      (event) => {
        event.preventDefault();
      },
      listenOpts
    );
  }
}

/**
 * Registra el Service Worker PWA en producción (o lo desregistra en localhost sin opt-in)
 * y muestra un banner no intrusivo para aplicar actualizaciones en un toque.
 */
export function registerPwaServiceWorker() {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator) ||
    !navigator.serviceWorker
  ) {
    return;
  }

  const isLocalDev =
    window.location?.hostname === "localhost" || window.location?.hostname === "127.0.0.1";
  const allowLocalSw =
    window.__STUDIO_ENABLE_SW__ === true ||
    new URLSearchParams(window.location?.search || "").get("sw") === "1";

  if (isLocalDev && !allowLocalSw) {
    navigator.serviceWorker
      .getRegistrations?.()
      .then((regs) => {
        for (const reg of regs) {
          reg.unregister().catch(() => {});
        }
      })
      .catch(() => {});
    if ("caches" in window) {
      caches
        .keys()
        .then((keys) => {
          for (const k of keys) {
            if (k.startsWith("studio-ide-shell-")) {
              caches.delete(k).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }
    return;
  }

  if (window.location?.protocol === "https:" || (isLocalDev && allowLocalSw)) {
    const startRegistration = () => {
      activeSwRegistration = null;
      activeWaitingWorkerRef = null;
      activeApplyUpdate = null;
      if (activeSwListenersController) {
        try { activeSwListenersController.abort(); } catch {}
        activeSwListenersController = null;
      }
      if (activeControllerChangeBinding) {
        try {
          activeControllerChangeBinding.target?.removeEventListener?.(
            "controllerchange",
            activeControllerChangeBinding.handler
          );
        } catch {}
        activeControllerChangeBinding = null;
      }
      if (activeVisibilityChangeBinding) {
        try {
          activeVisibilityChangeBinding.target?.removeEventListener?.(
            "visibilitychange",
            activeVisibilityChangeBinding.handler
          );
        } catch {}
        activeVisibilityChangeBinding = null;
      }
      activeSwListenersController = typeof AbortController === "function" ? new AbortController() : null;
      const swListenOpts = activeSwListenersController ? { signal: activeSwListenersController.signal } : undefined;
      const swContainer = navigator.serviceWorker;
      if (!swContainer || typeof swContainer.register !== "function") return;

      const hadController = Boolean(swContainer.controller);
      let swReloading = false;
      let updateRequested = false;
      let activeWaitingWorker = null;
      let activeUpdateBtn = null;

      const triggerWaitingActivation = () => {
        const target = activeWaitingWorker || activeSwRegistration?.waiting || activeWaitingWorkerRef;
        if (!target || updateRequested) return false;
        updateRequested = true;
        if (activeUpdateBtn) {
          activeUpdateBtn.disabled = true;
        }
        try {
          target.postMessage?.({ type: "SKIP_WAITING" });
          return true;
        } catch {
          // Revertir bloqueo si postMessage falla para permitir reintento
          updateRequested = false;
          if (activeUpdateBtn) {
            activeUpdateBtn.disabled = false;
          }
          return false;
        }
      };
      activeApplyUpdate = triggerWaitingActivation;

      const showUpdateBanner = (waitingWorker) => {
        if (!waitingWorker) return null;
        activeWaitingWorker = waitingWorker;
        activeWaitingWorkerRef = waitingWorker;
        notifyUpdateAvailableListeners();

        if (
          typeof document === "undefined" ||
          !document.body ||
          typeof document.createElement !== "function" ||
          typeof document.body.appendChild !== "function"
        ) {
          return null;
        }

        const existing =
          typeof document.getElementById === "function"
            ? document.getElementById("pwa-update-banner")
            : null;
        if (existing) {
          existing.hidden = false;
          return existing;
        }

        const banner = document.createElement("div");
        banner.id = "pwa-update-banner";
        banner.className = "pwa-update-banner";
        banner.setAttribute?.("role", "status");
        banner.setAttribute?.("aria-live", "polite");

        const messageEl = document.createElement("span");
        messageEl.className = "pwa-update-banner-text";
        messageEl.textContent = "Nueva versión disponible";

        const updateBtn = document.createElement("button");
        updateBtn.type = "button";
        updateBtn.className = "pwa-update-banner-btn";
        updateBtn.setAttribute?.("data-action", "update");
        updateBtn.textContent = "Actualizar";
        updateBtn.disabled = updateRequested;
        updateBtn.addEventListener?.("click", () => {
          triggerWaitingActivation();
        });
        activeUpdateBtn = updateBtn;

        const dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "pwa-update-banner-dismiss";
        dismissBtn.setAttribute?.("data-action", "dismiss");
        dismissBtn.setAttribute?.("aria-label", "Descartar aviso de actualización");
        dismissBtn.textContent = "×";
        dismissBtn.addEventListener?.("click", () => {
          banner.hidden = true;
          if (typeof banner.remove === "function") {
            banner.remove();
          }
        });

        banner.appendChild(messageEl);
        banner.appendChild(updateBtn);
        banner.appendChild(dismissBtn);
        document.body.appendChild(banner);
        return banner;
      };
      activeShowUpdateBanner = showUpdateBanner;

      if (typeof swContainer.addEventListener === "function") {
        const onControllerChange = () => {
          if ((!hadController && !updateRequested) || swReloading) return;
          swReloading = true;
          reloadPwaApp();
        };
        swContainer.addEventListener("controllerchange", onControllerChange, swListenOpts);
        activeControllerChangeBinding = { target: swContainer, handler: onControllerChange };
      }

      swContainer
        .register("./sw.js")
        .then((reg) => {
          if (!reg) return;
          activeSwRegistration = reg;
          if (reg.waiting) {
            showUpdateBanner(reg.waiting);
          }
          if (typeof reg.addEventListener === "function") {
            reg.addEventListener("updatefound", () => {
              const installing = reg.installing;
              if (!installing || typeof installing.addEventListener !== "function") return;
              installing.addEventListener("statechange", () => {
                if (installing.state === "installed" && swContainer.controller) {
                  showUpdateBanner(reg.waiting || installing);
                }
              });
            });
          }

          let lastUpdateCheckAt = Date.now();
          if (typeof reg.update === "function") {
            reg.update().catch(() => {});
          }
          if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            const onVisibilityChange = () => {
              if (document.hidden) return;
              const now = Date.now();
              if (now - lastUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
              lastUpdateCheckAt = now;
              if (typeof reg.update === "function") {
                reg.update().catch(() => {});
              }
            };
            document.addEventListener("visibilitychange", onVisibilityChange, swListenOpts);
            activeVisibilityChangeBinding = { target: document, handler: onVisibilityChange };
          }
        })
        .catch(() => {
          // Silencioso en entornos sin soporte de SW
        });
    };

    if (typeof document === "undefined" || document.readyState === "complete") {
      startRegistration();
    } else if (typeof window.addEventListener === "function") {
      window.addEventListener("load", startRegistration, { once: true });
    }
  }
}
