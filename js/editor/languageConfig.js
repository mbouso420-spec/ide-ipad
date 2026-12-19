/**
 * Configuración pura de lenguajes del editor sin dependencias del DOM.
 * Permite compartir reglas entre el editor y el formateador sin acoplar módulos.
 */

const FOUR_SPACE_LANGUAGES = new Set([
  "python",
  "cpp",
  "c",
  "sql",
  "rust",
  "go",
  "java",
  "csharp"
]);

const LANGUAGE_ALIASES = {
  javascript: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  typescript: "ts",
  py: "python",
  "c++": "cpp",
  cxx: "cpp",
  cc: "cpp",
  h: "c",
  hpp: "cpp",
  "c#": "csharp",
  cs: "csharp",
  rs: "rust",
  golang: "go",
  md: "markdown",
  htm: "html",
  scss: "css",
  sqlite: "sql",
  txt: "text"
};

/**
 * Normaliza identificadores y alias frecuentes de lenguaje (`javascript`, `py`, `c++`, `cs`, etc.)
 * a las claves canónicas usadas por el editor y el formateador.
 * @param {string} lang
 * @returns {string}
 */
export function normalizeLanguageId(lang) {
  const key = String(lang || "").trim().toLowerCase();
  return LANGUAGE_ALIASES[key] || key || "text";
}

/**
 * Devuelve la cantidad de espacios de indentación inteligente según el lenguaje:
 * 4 espacios para Python, C, C++, SQL, Rust, Go, Java y C#; 2 espacios para HTML, CSS, JS, TS y otros.
 * @param {string} lang
 * @returns {number}
 */
export function getIndentSize(lang) {
  return FOUR_SPACE_LANGUAGES.has(normalizeLanguageId(lang)) ? 4 : 2;
}

/**
 * Etiquetas HTML vacías (void elements) compartidas entre el formateador y el linter en vivo.
 */
export const HTML_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr"
]);

/**
 * Palabras clave JS/TS que pueden preceder inmediatamente a un literal `/regex/`.
 */
export const JS_REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "await",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "new",
  "yield",
  "else",
  "do",
  "of",
  "default"
]);

/**
 * Normaliza una ruta de proyecto/asset con barras `/` sin barra inicial ni duplicadas.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeSlashPath(rawPath) {
  return String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
}

/**
 * Extrae la extensión normalizada en minúsculas sin punto (ignorando query/hash).
 * @param {string} filePath
 * @returns {string}
 */
export function getPathExtension(filePath) {
  const clean = normalizeSlashPath(filePath).split(/[?#]/)[0].toLowerCase();
  const dot = clean.lastIndexOf(".");
  const slash = clean.lastIndexOf("/");
  if (dot <= slash || dot === clean.length - 1) return "";
  return clean.slice(dot + 1);
}

/**
 * Convierte un índice de carácter 0-based en posición `{ line, column }` 1-based.
 * @param {string} text
 * @param {number} index
 * @returns {{ line: number, column: number }}
 */
export function indexToLineCol(text, index) {
  const src = String(text ?? "");
  const safeIdx = Math.max(0, Math.min(src.length, Number(index) || 0));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < safeIdx; i += 1) {
    if (src.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  return { line, column: safeIdx - lastNl };
}

/**
 * Metadatos visuales de badges de color con paridad uniforme para todos los lenguajes soportados.
 * Módulo puro sin dependencias DOM.
 */
export const LANGUAGE_VISUAL_META = Object.freeze({
  c: Object.freeze({ id: "c", label: "C", shortBadge: "C", cssClass: "lang-badge-c" }),
  cpp: Object.freeze({ id: "cpp", label: "C++", shortBadge: "C++", cssClass: "lang-badge-cpp" }),
  rust: Object.freeze({ id: "rust", label: "Rust", shortBadge: "RS", cssClass: "lang-badge-rust" }),
  go: Object.freeze({ id: "go", label: "Go", shortBadge: "GO", cssClass: "lang-badge-go" }),
  java: Object.freeze({ id: "java", label: "Java", shortBadge: "JAVA", cssClass: "lang-badge-java" }),
  csharp: Object.freeze({ id: "csharp", label: "C#", shortBadge: "C#", cssClass: "lang-badge-csharp" }),
  ts: Object.freeze({ id: "ts", label: "TypeScript", shortBadge: "TS", cssClass: "lang-badge-ts" }),
  tsx: Object.freeze({ id: "tsx", label: "TSX", shortBadge: "TSX", cssClass: "lang-badge-tsx" }),
  js: Object.freeze({ id: "js", label: "JavaScript", shortBadge: "JS", cssClass: "lang-badge-js" }),
  jsx: Object.freeze({ id: "jsx", label: "JSX", shortBadge: "JSX", cssClass: "lang-badge-jsx" }),
  html: Object.freeze({ id: "html", label: "HTML", shortBadge: "HTML", cssClass: "lang-badge-html" }),
  css: Object.freeze({ id: "css", label: "CSS", shortBadge: "CSS", cssClass: "lang-badge-css" }),
  python: Object.freeze({ id: "python", label: "Python", shortBadge: "PY", cssClass: "lang-badge-python" }),
  sql: Object.freeze({ id: "sql", label: "SQL", shortBadge: "SQL", cssClass: "lang-badge-sql" }),
  markdown: Object.freeze({ id: "markdown", label: "Markdown", shortBadge: "MD", cssClass: "lang-badge-markdown" }),
  json: Object.freeze({ id: "json", label: "JSON", shortBadge: "JSON", cssClass: "lang-badge-json" }),
  image: Object.freeze({ id: "image", label: "Imagen", shortBadge: "IMG", cssClass: "lang-badge-image" }),
  text: Object.freeze({ id: "text", label: "Texto", shortBadge: "TXT", cssClass: "lang-badge-text" })
});

const VISUAL_KEY_ALIASES = Object.freeze({
  javascript: "js",
  mjs: "js",
  cjs: "js",
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  py: "python",
  pyw: "python",
  "c++": "cpp",
  cxx: "cpp",
  cc: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  h: "c",
  "c#": "csharp",
  cs: "csharp",
  rs: "rust",
  golang: "go",
  md: "markdown",
  htm: "html",
  scss: "css",
  sass: "css",
  less: "css",
  sqlite: "sql",
  jsonc: "json",
  txt: "text",
  img: "image",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  ico: "image",
  bmp: "image",
  svg: "image"
});

/**
 * Devuelve los metadatos visuales `{ id, label, shortBadge, cssClass }` para una ruta de archivo
 * o identificador/alias de lenguaje. Siempre devuelve una entrada válida (fallback `text`).
 * @param {string} filePathOrLang
 * @returns {{ id: string, label: string, shortBadge: string, cssClass: string }}
 */
export function getLanguageVisualMeta(filePathOrLang) {
  if (typeof filePathOrLang !== "string") {
    return LANGUAGE_VISUAL_META.text;
  }
  const raw = filePathOrLang.trim().toLowerCase();
  if (!raw) {
    return LANGUAGE_VISUAL_META.text;
  }

  // Coincidencia directa por ID de lenguaje o alias sin separadores de ruta ni extensión
  if (!raw.includes("/") && !raw.includes("\\") && !raw.includes(".")) {
    if (Object.hasOwn(LANGUAGE_VISUAL_META, raw)) {
      return LANGUAGE_VISUAL_META[raw];
    }
    const directAlias = Object.hasOwn(VISUAL_KEY_ALIASES, raw) ? VISUAL_KEY_ALIASES[raw] : null;
    if (directAlias && Object.hasOwn(LANGUAGE_VISUAL_META, directAlias)) {
      return LANGUAGE_VISUAL_META[directAlias];
    }
  }

  // Resolución por extensión de ruta de archivo
  const ext = getPathExtension(raw);
  if (ext) {
    if (Object.hasOwn(LANGUAGE_VISUAL_META, ext)) {
      return LANGUAGE_VISUAL_META[ext];
    }
    const extAlias = Object.hasOwn(VISUAL_KEY_ALIASES, ext) ? VISUAL_KEY_ALIASES[ext] : null;
    if (extAlias && Object.hasOwn(LANGUAGE_VISUAL_META, extAlias)) {
      return LANGUAGE_VISUAL_META[extAlias];
    }
  }

  return LANGUAGE_VISUAL_META.text;
}

/**
 * Iconos vectoriales reconocibles a todo color (inline SVG, 100% offline y seguros ante CSP)
 * para los 14+ lenguajes soportados, archivos de imagen y texto plano.
 * Se mantienen como cadenas constantes indexadas por ID canónico para evitar cualquier riesgo XSS.
 */
const LANGUAGE_ICON_SVGS = Object.freeze({
  c: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><polygon points="12,1.8 21,7 21,17 12,22.2 3,17 3,7" fill="#5C8DBC"/><polygon points="12,1.8 21,7 12,12 3,7" fill="#77A7D4" opacity="0.35"/><path d="M15.8 9.2a4.6 4.6 0 1 0 0 5.6l-1.9-1.5a2.3 2.3 0 1 1 0-2.6z" fill="#FFFFFF"/></svg>`,
  cpp: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><polygon points="12,1.8 21,7 21,17 12,22.2 3,17 3,7" fill="#00599C"/><polygon points="12,12 21,7 21,17" fill="#004482"/><path d="M12.7 9.4a4.2 4.2 0 1 0 0 5.2l-1.7-1.4a2 2 0 1 1 0-2.4z" fill="#FFFFFF"/><path d="M14.3 11.4h1v-1h1v1h1v1h-1v1h-1v-1h-1zm3.4 0h.9v-1h.9v1h.9v1h-.9v1h-.9v-1h-.9z" fill="#FFFFFF"/></svg>`,
  rust: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="#CE422B"/><circle cx="12" cy="12" r="6.8" fill="none" stroke="#FFFFFF" stroke-width="1.2" stroke-dasharray="2.4 1.8"/><text x="12" y="15.8" text-anchor="middle" fill="#FFFFFF" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10.5" font-weight="800">R</text></svg>`,
  go: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="1.5" y="5" width="21" height="14" rx="4.5" fill="#00ADD8"/><text x="12" y="15.4" text-anchor="middle" fill="#FFFFFF" font-family="ui-sans-serif, system-ui, sans-serif" font-size="9.5" font-weight="800" letter-spacing="-0.4">GO</text></svg>`,
  java: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9.5 3.5c1.2 1.2-1.2 2.4 0 3.8M13.5 3c1.2 1.2-1.2 2.4 0 4" fill="none" stroke="#EA580C" stroke-width="1.6" stroke-linecap="round"/><path d="M5.5 10h10.2v5a4.8 4.8 0 0 1-4.8 4.8h-.6A4.8 4.8 0 0 1 5.5 15z" fill="#3B82F6"/><path d="M15.7 11.2h1.6a2.3 2.3 0 0 1 0 4.6h-1.6" fill="none" stroke="#3B82F6" stroke-width="1.8" stroke-linecap="round"/><path d="M4.5 21h12.5" stroke="#EA580C" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  csharp: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><polygon points="12,1.8 21,7 21,17 12,22.2 3,17 3,7" fill="#68217A"/><polygon points="12,12 21,7 21,17" fill="#9B4F96" opacity="0.55"/><path d="M12.6 9.4a4.2 4.2 0 1 0 0 5.2l-1.7-1.4a2 2 0 1 1 0-2.4z" fill="#FFFFFF"/><path d="M14.5 9.8h1l-.5 4.6h-1zm2.2 0h1l-.5 4.6h-1zm-2.8 1.2h4.2v.9h-4.2zm-.2 1.9h4.2v.9h-4.2z" fill="#FFFFFF"/></svg>`,
  ts: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="3.5" fill="#3178C6"/><text x="19.3" y="18.2" text-anchor="end" fill="#FFFFFF" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10.8" font-weight="800" letter-spacing="-0.6">TS</text></svg>`,
  tsx: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="2.2" fill="#3178C6"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#3178C6" stroke-width="1.6"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#3178C6" stroke-width="1.6" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#60A5FA" stroke-width="1.6" transform="rotate(120 12 12)"/></svg>`,
  js: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="3.5" fill="#F7DF1E"/><text x="19.3" y="18.4" text-anchor="end" fill="#1A1A1A" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11" font-weight="900" letter-spacing="-0.7">JS</text></svg>`,
  jsx: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="2.2" fill="#00D8FF"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#00D8FF" stroke-width="1.6"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#00D8FF" stroke-width="1.6" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" fill="none" stroke="#61DAFB" stroke-width="1.6" transform="rotate(120 12 12)"/></svg>`,
  html: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3.5 2.5h17l-1.6 16.5L12 21.5 5.1 19z" fill="#E34F26"/><path d="M12 4.2v15.4l5.4-1.7 1.2-13.7z" fill="#EF652A"/><path d="M6.9 6.6h10.2l-.3 2.7H9.6l.2 2.4h6.7l-.6 5.6-3.9 1.2-3.9-1.2-.3-2.9h2.5l.2 1.3 1.5.5 1.5-.5.2-1.8H7.5z" fill="#FFFFFF"/></svg>`,
  css: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3.5 2.5h17l-1.6 16.5L12 21.5 5.1 19z" fill="#1572B6"/><path d="M12 4.2v15.4l5.4-1.7 1.2-13.7z" fill="#33A9DC"/><text x="12" y="16.2" text-anchor="middle" fill="#FFFFFF" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12.5" font-weight="900">3</text></svg>`,
  python: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M11.9 2.5c-4.4 0-4.1 1.9-4.1 1.9v2h4.2v.6H6.1S3.3 6.7 3.3 11.1c0 4.4 2.5 4.2 2.5 4.2h1.5v-2.1s-.1-2.5 2.4-2.5h4.2s2.3 0 2.3-2.2V4.7S16.5 2.5 11.9 2.5z" fill="#3776AB"/><circle cx="9.6" cy="4.8" r="0.85" fill="#FFFFFF"/><path d="M12.1 21.5c4.4 0 4.1-1.9 4.1-1.9v-2h-4.2V17h5.9s2.8.3 2.8-4.1c0-4.4-2.5-4.2-2.5-4.2h-1.5v2.1s.1 2.5-2.4 2.5h-4.2s-2.3 0-2.3 2.2v3.8s-.3 2.2 4.3 2.2z" fill="#FFD43B"/><circle cx="14.4" cy="19.2" r="0.85" fill="#1F2937"/></svg>`,
  sql: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><ellipse cx="12" cy="6" rx="7.5" ry="3.2" fill="#2DD4BF"/><path d="M4.5 6v12c0 1.8 3.4 3.2 7.5 3.2s7.5-1.4 7.5-3.2V6c0 1.8-3.4 3.2-7.5 3.2S4.5 7.8 4.5 6z" fill="#0D9488"/><path d="M4.5 12c0 1.8 3.4 3.2 7.5 3.2s7.5-1.4 7.5-3.2" fill="none" stroke="#99F6E4" stroke-width="1.4"/></svg>`,
  markdown: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="2" y="4.5" width="20" height="15" rx="3" fill="#475569"/><path d="M5.5 15.5v-7h1.9l2 2.9 2-2.9h1.9v7h-1.9v-4l-2 2.8-2-2.8v4zm11.2-7v4.2l1.6-1.6 1.2 1.2-3.7 3.7-3.7-3.7 1.2-1.2 1.6 1.6V8.5z" fill="#FFFFFF"/></svg>`,
  json: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M8.8 4.2c-2.2 0-3.1 1.1-3.1 3.1v2.2c0 1.2-.6 1.9-1.8 2.1v.8c1.2.2 1.8.9 1.8 2.1v2.2c0 2 .9 3.1 3.1 3.1h.7v-1.9h-.4c-1 0-1.4-.5-1.4-1.6v-2c0-1.3-.5-2.1-1.5-2.4 1-.3 1.5-1.1 1.5-2.4v-2c0-1.1.4-1.6 1.4-1.6h.4V4.2zm6.4 0h-.7v1.9h.4c1 0 1.4.5 1.4 1.6v2c0 1.3.5 2.1 1.5 2.4-1 .3-1.5 1.1-1.5 2.4v2c0 1.1-.4 1.6-1.4 1.6h-.4v1.9h.7c2.2 0 3.1-1.1 3.1-3.1v-2.2c0-1.2.6-1.9 1.8-2.1v-.8c-1.2-.2-1.8-.9-1.8-2.1V7.3c0-2-.9-3.1-3.1-3.1z" fill="#F59E0B"/></svg>`,
  image: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="2.5" y="3.5" width="19" height="17" rx="3" fill="#0F766E"/><circle cx="8.2" cy="8.8" r="2" fill="#FDE047"/><path d="M3.5 18.2l5.2-5.4 3.4 3.4 3.2-3.8 5.2 5.8z" fill="#34D399"/></svg>`,
  text: `<svg class="lang-icon-svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 2.8h8.2L19 7.6v13.6H6z" fill="#64748B"/><path d="M14.2 2.8v4.8H19" fill="#94A3B8"/><path d="M8.5 11.5h7M8.5 14.5h7M8.5 17.5h4.5" stroke="#F1F5F9" stroke-width="1.4" stroke-linecap="round"/></svg>`
});

/**
 * Devuelve el SVG vectorial a todo color del lenguaje correspondiente a una ruta o ID.
 * Seguro para `innerHTML` porque solo devuelve literales constantes internos de `LANGUAGE_ICON_SVGS`.
 * @param {string} filePathOrLang
 * @returns {string}
 */
export function getLanguageIconSvg(filePathOrLang) {
  const vis = getLanguageVisualMeta(filePathOrLang);
  return Object.hasOwn(LANGUAGE_ICON_SVGS, vis.id)
    ? LANGUAGE_ICON_SVGS[vis.id]
    : LANGUAGE_ICON_SVGS.text;
}
