import es from "./locales/es.js";

export const LANGUAGE_STORAGE_KEY = "ide.ui.language";
export const DEFAULT_LANGUAGE = "es";

export const SUPPORTED_LOCALES = Object.freeze([
  Object.freeze({ code: "es", label: "Español", nativeName: "Español" }),
  Object.freeze({ code: "en", label: "English", nativeName: "English" }),
  Object.freeze({ code: "pt", label: "Português", nativeName: "Português" }),
  Object.freeze({ code: "fr", label: "Français", nativeName: "Français" }),
  Object.freeze({ code: "de", label: "Deutsch", nativeName: "Deutsch" }),
  Object.freeze({ code: "it", label: "Italiano", nativeName: "Italiano" })
]);

export const SUPPORTED_LANGUAGE_CODES = Object.freeze(SUPPORTED_LOCALES.map((loc) => loc.code));

const LOCALE_SET = new Set(SUPPORTED_LANGUAGE_CODES);

const LOCALE_LOADERS = Object.freeze({
  en: () => import("./locales/en.js"),
  pt: () => import("./locales/pt.js"),
  fr: () => import("./locales/fr.js"),
  de: () => import("./locales/de.js"),
  it: () => import("./locales/it.js")
});

const LOCALES = {
  es
};

const inFlightLocaleLoads = new Map();

function dispatchLanguageChange(lang) {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    window.dispatchEvent(new CustomEvent("studio:language-change", { detail: { lang } }));
  }
}

/**
 * Indica si el diccionario de un idioma ya está cargado en memoria.
 * @param {string} lang
 * @returns {boolean}
 */
export function isLocaleLoaded(lang) {
  const normalized = normalizeLanguage(lang);
  return Boolean(normalized && Object.prototype.hasOwnProperty.call(LOCALES, normalized));
}

/**
 * Registra un diccionario ya cargado en memoria (útil para SSR/tests/caché externa).
 * @param {string} lang
 * @param {Record<string, string>} dict
 * @returns {boolean}
 */
export function registerLocale(lang, dict) {
  const normalized = normalizeLanguage(lang);
  if (!normalized || !dict || typeof dict !== "object") return false;
  LOCALES[normalized] = dict;
  return true;
}

/**
 * Carga bajo demanda (dynamic `import()`) el diccionario de un idioma no base.
 * Deduplica cargas concurrentes y cae de forma segura a `es` ante fallos offline.
 * @param {string} lang
 * @returns {Promise<Record<string, string>>}
 */
export async function loadLocale(lang) {
  const normalized = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  if (Object.prototype.hasOwnProperty.call(LOCALES, normalized)) {
    return LOCALES[normalized];
  }
  const loader = LOCALE_LOADERS[normalized];
  if (!loader) {
    return LOCALES[DEFAULT_LANGUAGE];
  }
  if (inFlightLocaleLoads.has(normalized)) {
    return inFlightLocaleLoads.get(normalized);
  }
  const promise = loader()
    .then((mod) => {
      const dict = mod?.default && typeof mod.default === "object" ? mod.default : null;
      if (dict) {
        LOCALES[normalized] = dict;
        return dict;
      }
      return LOCALES[DEFAULT_LANGUAGE];
    })
    .catch(() => LOCALES[DEFAULT_LANGUAGE])
    .finally(() => {
      inFlightLocaleLoads.delete(normalized);
    });
  inFlightLocaleLoads.set(normalized, promise);
  return promise;
}

function getStorageSafe() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readSavedLanguage() {
  const storage = getStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LANGUAGE_STORAGE_KEY);
    return typeof raw === "string" ? raw : null;
  } catch {
    return null;
  }
}

function writeSavedLanguage(lang) {
  const storage = getStorageSafe();
  if (!storage) return false;
  try {
    storage.setItem(LANGUAGE_STORAGE_KEY, lang);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normaliza un código de idioma (ej. "en-US", "pt_BR", "ES") a uno soportado o null.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeLanguage(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!cleaned) return null;
  if (LOCALE_SET.has(cleaned)) return cleaned;
  const prefix = cleaned.split("-")[0];
  return LOCALE_SET.has(prefix) ? prefix : null;
}

/**
 * Detecta el idioma inicial:
 * 1) valor guardado en localStorage (`ide.ui.language`)
 * 2) prefijo de `navigator.language` si está soportado
 * 3) respaldo `"es"`
 * @returns {string}
 */
export function detectInitialLanguage() {
  const saved = normalizeLanguage(readSavedLanguage());
  if (saved) return saved;

  if (typeof navigator !== "undefined") {
    const candidate =
      (typeof navigator.language === "string" && navigator.language) ||
      (Array.isArray(navigator.languages) && navigator.languages.find((item) => typeof item === "string")) ||
      "";
    const fromNav = normalizeLanguage(candidate);
    if (fromNav) return fromNav;
  }

  return DEFAULT_LANGUAGE;
}

let activeLanguage = detectInitialLanguage();
let languageChangeSeq = 0;

/**
 * Devuelve el código de idioma activo.
 * @returns {string}
 */
export function getLanguage() {
  return activeLanguage;
}

/**
 * Resuelve una clave de traducción en el idioma activo con respaldo a español (`es`).
 * Interpola `{param}` de forma segura sin ejecutar HTML.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function t(key, params = {}) {
  if (typeof key !== "string" || !key) return "";
  const activeDict = LOCALES[activeLanguage] || LOCALES[DEFAULT_LANGUAGE];
  const fallbackDict = LOCALES[DEFAULT_LANGUAGE] || {};
  const template =
    (activeDict && Object.prototype.hasOwnProperty.call(activeDict, key) && typeof activeDict[key] === "string"
      ? activeDict[key]
      : null) ??
    (Object.prototype.hasOwnProperty.call(fallbackDict, key) && typeof fallbackDict[key] === "string"
      ? fallbackDict[key]
      : null) ??
    key;

  if (!params || typeof params !== "object") {
    return template;
  }

  return template.replace(/\{([a-zA-Z0-9_.-]+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(params, token) && params[token] !== undefined && params[token] !== null) {
      return String(params[token]);
    }
    return match;
  });
}

function applyAttributesToElement(el) {
  if (!el || typeof el.getAttribute !== "function") return;
  const textKey = el.getAttribute("data-i18n");
  if (textKey) {
    el.textContent = t(textKey);
  }
  const placeholderKey = el.getAttribute("data-i18n-placeholder");
  if (placeholderKey && typeof el.setAttribute === "function") {
    el.setAttribute("placeholder", t(placeholderKey));
  }
  const titleKey = el.getAttribute("data-i18n-title");
  if (titleKey && typeof el.setAttribute === "function") {
    el.setAttribute("title", t(titleKey));
  }
  const ariaLabelKey = el.getAttribute("data-i18n-aria-label");
  if (ariaLabelKey && typeof el.setAttribute === "function") {
    el.setAttribute("aria-label", t(ariaLabelKey));
  }
}

/**
 * Aplica traducciones sobre un árbol DOM buscando `data-i18n`, `data-i18n-placeholder`,
 * `data-i18n-title` y `data-i18n-aria-label`.
 * @param {ParentNode | Element | null | undefined} [root]
 */
export function applyTranslations(root = typeof document !== "undefined" ? document : null) {
  if (!root) return;
  if (typeof root.getAttribute === "function") {
    applyAttributesToElement(root);
  }
  if (typeof root.querySelectorAll !== "function") return;
  const selector = "[data-i18n], [data-i18n-placeholder], [data-i18n-title], [data-i18n-aria-label]";
  const nodes = root.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i += 1) {
    applyAttributesToElement(nodes[i]);
  }
}

/**
 * Cambia el idioma activo de la interfaz, opcionalmente persistiéndolo en localStorage
 * y re-aplicando todas las traducciones visibles. Si el diccionario aún no está en memoria,
 * inicia la carga diferida y vuelve a aplicar al resolverse. Dispara `studio:language-change` en `window`.
 * @param {string} lang
 * @param {{ persist?: boolean, apply?: boolean }} [options]
 * @returns {string}
 */
export function setLanguage(lang, { persist = true, apply = true } = {}) {
  const normalized = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const seq = ++languageChangeSeq;
  activeLanguage = normalized;

  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = normalized;
  }

  if (persist) {
    writeSavedLanguage(normalized);
  }

  if (apply && typeof document !== "undefined") {
    applyTranslations(document);
  }

  dispatchLanguageChange(normalized);

  if (!isLocaleLoaded(normalized)) {
    void loadLocale(normalized).then((dict) => {
      if (seq !== languageChangeSeq || activeLanguage !== normalized || (dict === LOCALES[DEFAULT_LANGUAGE] && normalized !== DEFAULT_LANGUAGE)) {
        return;
      }
      if (apply && typeof document !== "undefined") {
        applyTranslations(document);
      }
      dispatchLanguageChange(normalized);
    });
  }

  return normalized;
}

/**
 * Variante asíncrona de `setLanguage` que espera la carga diferida del diccionario antes de aplicar traducciones.
 * @param {string} lang
 * @param {{ persist?: boolean, apply?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function setLanguageAsync(lang, { persist = true, apply = true } = {}) {
  const normalized = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  const seq = ++languageChangeSeq;
  await loadLocale(normalized);
  if (seq !== languageChangeSeq) {
    return activeLanguage;
  }
  activeLanguage = normalized;

  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = normalized;
  }

  if (persist) {
    writeSavedLanguage(normalized);
  }

  if (apply && typeof document !== "undefined") {
    applyTranslations(document);
  }

  dispatchLanguageChange(normalized);
  return normalized;
}

/**
 * Inicializa i18n sincronizando `<html lang>` y aplicando las traducciones iniciales en el DOM.
 * Si el idioma detectado no es el base (`es`), dispara su carga diferida sin bloquear el arranque.
 * @returns {string}
 */
export function initI18n() {
  const detected = detectInitialLanguage();
  const seq = ++languageChangeSeq;
  activeLanguage = detected;
  if (typeof document !== "undefined") {
    if (document.documentElement) {
      document.documentElement.lang = activeLanguage;
    }
    applyTranslations(document);
  }
  if (!isLocaleLoaded(detected)) {
    void loadLocale(detected).then((dict) => {
      if (seq !== languageChangeSeq || activeLanguage !== detected || (dict === LOCALES[DEFAULT_LANGUAGE] && detected !== DEFAULT_LANGUAGE)) {
        return;
      }
      if (typeof document !== "undefined") {
        applyTranslations(document);
      }
      dispatchLanguageChange(detected);
    });
  }
  return activeLanguage;
}

export { LOCALES };
