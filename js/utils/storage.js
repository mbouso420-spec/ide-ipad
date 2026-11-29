/**
 * Helpers tolerantes a errores para leer y persistir preferencias simples en localStorage.
 */

function getLocalStorageSafe() {
  try {
    if (typeof window !== "undefined") {
      return window.localStorage || null;
    }
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (_) {
    return null;
  }
}

/**
 * Detecta si un error de almacenamiento corresponde a cuota excedida (localStorage o IndexedDB).
 * @param {unknown} err
 * @returns {boolean}
 */
export function isQuotaExceededError(err) {
  if (!err) return false;
  const e = /** @type {any} */ (err);
  if (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (e.code === 22 || e.code === 1014) return true;
  return /quota|storage\s*full|insufficient\s*space/i.test(String(e.message || ""));
}

/**
 * Lee una preferencia booleana ("true" / "false") desde localStorage.
 * @param {string} key
 * @param {boolean} defaultValue
 * @returns {boolean}
 */
export function readStoredBool(key, defaultValue) {
  const storage = getLocalStorageSafe();
  if (!storage) return defaultValue;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return defaultValue;
    return raw === "true";
  } catch (_) {
    return defaultValue;
  }
}

/**
 * Lee un string crudo desde localStorage, devolviendo `fallback` si no existe o falla.
 * @param {string} key
 * @param {string|null} [fallback=null]
 * @returns {string|null}
 */
export function readStoredValue(key, fallback = null) {
  const storage = getLocalStorageSafe();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(key);
    return raw === null ? fallback : raw;
  } catch (_) {
    return fallback;
  }
}

/**
 * Guarda un valor serializado como string en localStorage sin propagar excepciones de cuota.
 * @param {string} key
 * @param {*} value
 * @returns {boolean}
 */
export function saveStoredValue(key, value) {
  const storage = getLocalStorageSafe();
  if (!storage) return false;
  try {
    storage.setItem(key, String(value));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Elimina una clave de localStorage de forma segura.
 * @param {string} key
 * @returns {boolean}
 */
export function removeStoredValue(key) {
  const storage = getLocalStorageSafe();
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch (_) {
    return false;
  }
}
