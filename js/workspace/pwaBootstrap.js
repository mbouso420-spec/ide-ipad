import { THEME_STORAGE_KEY, applyTheme, normalizeThemeId } from "../ui/themeManager.js";

export { THEME_STORAGE_KEY };

const SW_UPDATE_THROTTLE_MS = 60_000;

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
 * Registra el Service Worker PWA en producción (o lo desregistra en localhost sin opt-in).
 */
export function registerPwaServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  const isLocalDev =
    window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  const allowLocalSw =
    window.__STUDIO_ENABLE_SW__ === true ||
    new URLSearchParams(window.location.search).get("sw") === "1";

  if (isLocalDev && !allowLocalSw) {
    navigator.serviceWorker
      .getRegistrations()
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

  if (window.location.protocol === "https:" || (isLocalDev && allowLocalSw)) {
    const startRegistration = () => {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let swReloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!hadController || swReloading) return;
        swReloading = true;
        window.location.reload();
      });
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          let lastUpdateCheckAt = Date.now();
          reg.update().catch(() => {});
          if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            document.addEventListener("visibilitychange", () => {
              if (document.hidden) return;
              const now = Date.now();
              if (now - lastUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
              lastUpdateCheckAt = now;
              reg.update().catch(() => {});
            });
          }
        })
        .catch(() => {
          // Silencioso en entornos sin soporte de SW
        });
    };
    if (document.readyState === "complete") {
      startRegistration();
    } else {
      window.addEventListener("load", startRegistration, { once: true });
    }
  }
}
