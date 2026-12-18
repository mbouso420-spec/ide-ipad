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
