import {
  readStoredValue as defaultReadStoredValue,
  saveStoredValue as defaultSaveStoredValue,
  removeStoredValue as defaultRemoveStoredValue
} from "../utils/storage.js";
import { broadcastWorkspaceChange as defaultBroadcastWorkspaceChange } from "../storage/workspaceDb.js";
import { t } from "../i18n/i18n.js";

export const THEME_STORAGE_KEY = "studio_theme";

export const THEME_CATALOG = Object.freeze(
  [
    {
      id: "default",
      label: "Studio Dark (Cobalto Neutro)",
      shortLabel: "Studio Dark",
      group: "dark",
      isLight: false,
      metaThemeColor: "#10131a",
      swatches: ["oklch(16.5% 0.012 255)", "oklch(15% 0.011 255)", "oklch(50% 0.135 252)", "oklch(94.5% 0.007 255)"]
    },
    {
      id: "dracula",
      label: "Dracula (Púrpura y Rosa)",
      shortLabel: "Dracula",
      group: "dark",
      isLight: false,
      metaThemeColor: "#181524",
      swatches: ["oklch(18.5% 0.022 285)", "oklch(16.5% 0.02 285)", "oklch(70% 0.17 325)", "oklch(95% 0.01 285)"]
    },
    {
      id: "nord",
      label: "Nord (Polar Ártico)",
      shortLabel: "Nord",
      group: "dark",
      isLight: false,
      metaThemeColor: "#19202b",
      swatches: ["oklch(21% 0.02 245)", "oklch(19% 0.018 245)", "oklch(72% 0.11 220)", "oklch(94% 0.01 245)"]
    },
    {
      id: "monokai",
      label: "Monokai (Cálido Clásico)",
      shortLabel: "Monokai",
      group: "dark",
      isLight: false,
      metaThemeColor: "#1c1a16",
      swatches: ["oklch(20% 0.008 60)", "oklch(18% 0.006 60)", "oklch(80% 0.16 95)", "oklch(95% 0.008 80)"]
    },
    {
      id: "tokyo-night",
      label: "Tokyo Night (Índigo Neón)",
      shortLabel: "Tokyo Night",
      group: "dark",
      isLight: false,
      metaThemeColor: "#121524",
      swatches: ["oklch(17.5% 0.024 268)", "oklch(15.5% 0.022 268)", "oklch(68% 0.16 258)", "oklch(93% 0.018 265)"]
    },
    {
      id: "catppuccin-mocha",
      label: "Catppuccin Mocha (Lavanda Suave)",
      shortLabel: "Catppuccin",
      group: "dark",
      isLight: false,
      metaThemeColor: "#181524",
      swatches: ["oklch(19.5% 0.022 280)", "oklch(17.5% 0.02 280)", "oklch(75% 0.15 305)", "oklch(93% 0.018 275)"]
    },
    {
      id: "gruvbox-dark",
      label: "Gruvbox Dark (Ámbar Retro)",
      shortLabel: "Gruvbox",
      group: "dark",
      isLight: false,
      metaThemeColor: "#1d1a15",
      swatches: ["oklch(20% 0.012 70)", "oklch(18% 0.01 70)", "oklch(78% 0.15 76)", "oklch(92% 0.022 88)"]
    },
    {
      id: "oled-midnight",
      label: "OLED Negro Puro (Ahorro Batería iPad)",
      shortLabel: "OLED Puro",
      group: "dark",
      isLight: false,
      metaThemeColor: "#000000",
      swatches: ["oklch(8% 0.004 250)", "oklch(0% 0 0)", "oklch(76% 0.14 185)", "oklch(96% 0.005 250)"]
    },
    {
      id: "studio-light",
      label: "Studio Light (Claro Minimalista iPadOS)",
      shortLabel: "Studio Light",
      group: "light",
      isLight: true,
      metaThemeColor: "#f2f4f8",
      swatches: ["oklch(96.5% 0.004 255)", "oklch(99% 0.002 255)", "oklch(46% 0.16 255)", "oklch(20% 0.015 255)"]
    },
    {
      id: "solarized-light",
      label: "Solarized Light (Papel Cálido)",
      shortLabel: "Solarized Light",
      group: "light",
      isLight: true,
      metaThemeColor: "#f5eedc",
      swatches: ["oklch(94.5% 0.022 92)", "oklch(96.5% 0.02 92)", "oklch(45% 0.14 235)", "oklch(25% 0.025 220)"]
    }
  ].map((entry) => Object.freeze({ ...entry, swatches: Object.freeze([...entry.swatches]) }))
);

const THEME_BY_ID = new Map(THEME_CATALOG.map((entry) => [entry.id, entry]));

export const VALID_THEME_IDS = new Set(THEME_CATALOG.map((entry) => entry.id));

let lastDarkThemeId = "default";
let lastLightThemeId = "studio-light";

/**
 * Normaliza un identificador de tema visual al catálogo soportado ("default" como respaldo).
 *
 * @param {unknown} id
 * @returns {string}
 */
export function normalizeThemeId(id) {
  if (typeof id !== "string") return "default";
  const clean = id.trim();
  return VALID_THEME_IDS.has(clean) ? clean : "default";
}

/**
 * Devuelve los metadatos del catálogo para un identificador de tema.
 *
 * @param {unknown} id
 * @returns {(typeof THEME_CATALOG)[number]}
 */
export function getThemeMeta(id) {
  return THEME_BY_ID.get(normalizeThemeId(id)) || THEME_CATALOG[0];
}

/**
 * Devuelve la etiqueta traducida de un tema visual según el idioma activo.
 * @param {unknown} id
 * @returns {string}
 */
export function getThemeLabel(id) {
  const meta = getThemeMeta(id);
  const key = `settings.theme.label.${meta.id}`;
  const translated = t(key);
  return translated !== key ? translated : meta.label;
}

/**
 * Lee y normaliza el tema guardado en almacenamiento local.
 *
 * @param {(key: string, fallback: string) => string | null} [readStoredValueFn]
 * @param {string} [storageKey]
 * @returns {string}
 */
export function getSavedTheme(readStoredValueFn = defaultReadStoredValue, storageKey = THEME_STORAGE_KEY) {
  const raw = typeof readStoredValueFn === "function" ? readStoredValueFn(storageKey, "default") : "default";
  return normalizeThemeId(raw);
}

/**
 * Aplica un tema visual de forma centralizada: DOM (`data-theme`), `<meta name="theme-color">`,
 * persistencia opcional, BroadcastChannel multi-pestaña, evento `studio-theme-changed` y callback.
 *
 * @param {string} id
 * @param {{
 *   persist?: boolean,
 *   broadcast?: boolean,
 *   storageKey?: string,
 *   saveStoredValue?: (key: string, value: string) => unknown,
 *   removeStoredValue?: (key: string) => unknown,
 *   broadcastWorkspaceChange?: (message: Record<string, unknown>) => unknown,
 *   onThemeChange?: (themeId: string, meta: (typeof THEME_CATALOG)[number]) => void
 * }} [options]
 * @returns {(typeof THEME_CATALOG)[number]}
 */
export function applyTheme(
  id,
  {
    persist = true,
    broadcast = false,
    storageKey = THEME_STORAGE_KEY,
    saveStoredValue = defaultSaveStoredValue,
    removeStoredValue = defaultRemoveStoredValue,
    broadcastWorkspaceChange = defaultBroadcastWorkspaceChange,
    onThemeChange
  } = {}
) {
  const meta = getThemeMeta(id);

  if (!meta.isLight) {
    lastDarkThemeId = meta.id;
  }

  if (typeof document !== "undefined") {
    const rootEl = document.documentElement;
    if (rootEl?.dataset) {
      if (meta.id === "default") {
        delete rootEl.dataset.theme;
      } else {
        rootEl.dataset.theme = meta.id;
      }
    }
    if (typeof document.querySelector === "function") {
      const metaThemeEl = document.querySelector('meta[name="theme-color"]');
      if (metaThemeEl && typeof metaThemeEl.setAttribute === "function") {
        metaThemeEl.setAttribute("content", meta.metaThemeColor);
      }
    }
  }

  if (persist) {
    if (meta.id === "default") {
      removeStoredValue?.(storageKey);
    } else {
      saveStoredValue?.(storageKey, meta.id);
    }
  }

  if (broadcast) {
    try {
      broadcastWorkspaceChange?.({ type: "THEME_CHANGED", theme: meta.id });
    } catch {
      // Continuar si BroadcastChannel no está disponible
    }
  }

  if (
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function" &&
    typeof CustomEvent === "function"
  ) {
    window.dispatchEvent(new CustomEvent("studio-theme-changed", { detail: meta }));
  }

  onThemeChange?.(meta.id, meta);
  return meta;
}

/**
 * Alterna rápidamente entre el tema claro activo (`studio-light` por defecto) y el último tema oscuro (`default` como respaldo).
 *
 * @param {Parameters<typeof applyTheme>[1] & { readStoredValue?: (key: string, fallback: string) => string | null }} [opts]
 * @returns {(typeof THEME_CATALOG)[number]}
 */
export function toggleLightDarkTheme(opts = {}) {
  const domTheme =
    typeof document !== "undefined" && document.documentElement?.dataset?.theme
      ? document.documentElement.dataset.theme
      : null;
  const activeId = domTheme ? normalizeThemeId(domTheme) : getSavedTheme(opts.readStoredValue, opts.storageKey);
  const currentMeta = getThemeMeta(activeId);

  if (currentMeta.isLight) {
    lastLightThemeId = currentMeta.id;
    return applyTheme(lastDarkThemeId || "default", opts);
  }
  lastDarkThemeId = currentMeta.id;
  return applyTheme(lastLightThemeId || "studio-light", opts);
}
