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
