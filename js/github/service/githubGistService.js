import { isValidBase64String, sanitizeRemoteRepoPath } from "../../storage/db/dbCore.js";
import { toFriendlyNetworkError } from "../../net/networkErrors.js";
import { MAX_IMPORT_FILE_BYTES } from "../../storage/fileImport.js";
import {
  assertNoSecretLeaks,
  createGithubClient,
  createRequestTimeoutSignal,
  isGithubRateLimitMessage,
  parseGithubRetryAfterSeconds
} from "./githubSecurityAndAuth.js";

const GIST_PRETTY_JSON_THRESHOLD_CHARS = 512 * 1024;
const MAX_GIST_PAYLOAD_BYTES = 9 * 1024 * 1024;
const MAX_GIST_RAW_BYTES = 10 * 1024 * 1024;
const MAX_GIST_RESTORE_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_GIST_RESTORE_ENTRIES = 2000;
const RESERVED_GIST_FILENAMES = new Set(["__proto__", "constructor", "prototype", "studio_project.json"]);
const VALID_GIST_ID_RE = /^[a-zA-Z0-9_-]{5,64}$/;
const TRUSTED_GIST_RAW_URL_RE = /^https:\/\/(gist\.githubusercontent\.com|api\.github\.com)\//i;

/**
 * Guarda o actualiza una copia de respaldo completa de un proyecto local en un Gist privado de GitHub.
 * @param {string} token
 * @param {{ projectName: string, entries: Array<any>, existingGistId?: string|null }} options
 */
export async function saveProjectToGist(
  token,
  { projectName, entries, existingGistId = null, allowSecrets = false }
) {
  if (!token) throw new Error("Conectá tu token de GitHub para respaldar en Gists.");
  const activeEntries = (entries || []).filter((e) => !e.isFolder && !e.deleted);
  if (!allowSecrets) {
    assertNoSecretLeaks(activeEntries, [token]);
  }
  const client = await createGithubClient(token);
  const cleanName = String(projectName || "proyecto").trim();

  const manifest = {
    schema: "studio_ide_gist_backup_v1",
    projectName: cleanName,
    backedUpAt: Date.now(),
    entries: activeEntries
      .map((e) => ({
        path: e.path,
        content: typeof e.content === "string" ? e.content : "",
        isBinary: Boolean(e.isBinary),
        base64: e.base64 || null,
        mode: e.mode || null
      }))
  };

  let manifestJson = JSON.stringify(manifest, null, 2);
  if (manifestJson.length > GIST_PRETTY_JSON_THRESHOLD_CHARS) {
    manifestJson = JSON.stringify(manifest);
  }

  const filesPayload = Object.create(null);
  filesPayload["studio_project.json"] = {
    content: manifestJson
  };

  // Agregar hasta 10 archivos de texto principales con nombres planos para previsualización en gist.github.com.
  manifest.entries
    .filter((entry) => !entry.isBinary)
    .slice(0, 10)
    .forEach((entry) => {
      const flatName = String(entry.path || "").replace(/[/\\:]/g, "__");
      if (flatName && !RESERVED_GIST_FILENAMES.has(flatName) && !Object.prototype.hasOwnProperty.call(filesPayload, flatName)) {
        filesPayload[flatName] = { content: entry.content || "// vacío" };
      }
    });

  const description = `[Studio IDE Backup] ${cleanName}`;
  const encoder = new TextEncoder();
  let serializedSize = encoder.encode(description).byteLength + 256;
  for (const [k, v] of Object.entries(filesPayload)) {
    serializedSize += encoder.encode(k).byteLength + encoder.encode(String(v?.content || "")).byteLength + 32;
  }
  if (serializedSize > MAX_GIST_PAYLOAD_BYTES) {
    throw new Error("El respaldo supera el límite máximo permitido (9 MB) para subir a GitHub Gist.");
  }

  const formatGistResult = (res) => ({
    id: res.id,
    url: res.html_url || `https://gist.github.com/${res.id}`,
    updatedAt: res.updated_at || new Date().toISOString()
  });

  if (existingGistId) {
    const patchFiles = Object.assign(Object.create(null), filesPayload);
    try {
      const existingGist = await client.request("GET /gists/{gist_id}", {
        gist_id: existingGistId
      });
      for (const oldName of Object.keys(existingGist?.files || {})) {
        if (
          oldName &&
          !RESERVED_GIST_FILENAMES.has(oldName) &&
          !Object.prototype.hasOwnProperty.call(patchFiles, oldName)
        ) {
          patchFiles[oldName] = null;
        }
      }
    } catch {
      // Si el Gist no pudo pre-leerse (404 o entorno mock solo-PATCH), continuar directamente con PATCH
    }
    try {
      const res = await client.request("PATCH /gists/{gist_id}", {
        gist_id: existingGistId,
        description,
        files: patchFiles
      });
      return formatGistResult(res);
    } catch (err) {
      if (err?.status !== 404) {
        throw err;
      }
      // Si el Gist previo fue borrado en GitHub, se crea uno nuevo abajo
    }
  }

  const res = await client.request("POST /gists", {
    description,
    public: false,
    files: filesPayload
  });

  return formatGistResult(res);
}

/**
 * Extrae y valida un ID de Gist de GitHub desde un ID directo o una URL de gist.github.com.
 * Acepta formatos como:
 * - "a1b2c3d4e5f6"
 * - "https://gist.github.com/usuario/a1b2c3d4e5f6"
 * - "https://gist.github.com/a1b2c3d4e5f6#file-main-c"
 * - "gist.github.com/usuario/a1b2c3d4e5f6/revisions"
 * @param {string} rawInput
 * @returns {string}
 */
export function parseGistIdInput(rawInput) {
  const text = String(rawInput || "").trim();
  if (!text || text.length > 500) return "";
  if (VALID_GIST_ID_RE.test(text)) {
    return text;
  }
  const normalizedUrl = /^https?:\/\//i.test(text)
    ? text
    : /^gist\.github\.com\//i.test(text)
      ? `https://${text}`
      : "";
  if (!normalizedUrl) return "";
  try {
    const parsed = new URL(normalizedUrl);
    if (parsed.hostname.toLowerCase() !== "gist.github.com") return "";
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return "";
    // Formatos soportados: /<id>, /<user>/<id>, /<user>/<id>/raw, /<user>/<id>/revisions, /<user>/<id>/<sha>
    const candidate = segments.length === 1 ? segments[0] : segments[1];
    return VALID_GIST_ID_RE.test(candidate) ? candidate : "";
  } catch {
    return "";
  }
}

export function resolveGistIdInput(rawInput, { allowShortId = false } = {}) {
  const raw = String(rawInput || "").trim();
  const parsed = parseGistIdInput(raw);
  if (parsed) return parsed;
  if (allowShortId && /^[a-zA-Z0-9_-]{1,64}$/.test(raw)) {
    return raw;
  }
  return "";
}

/**
 * Obtiene la lista de Gists del usuario en GitHub.
 * Por defecto filtra solo los respaldos de Studio IDE (`includeAll: false`);
 * con `includeAll: true` devuelve todos los Gists ordenados poniendo primero los de Studio IDE.
 * @param {string} token
 * @param {{ signal?: AbortSignal | null, includeAll?: boolean }} [options]
 */
export async function fetchUserGistBackups(token, { signal = null, includeAll = false } = {}) {
  if (!token) return [];
  const client = await createGithubClient(token);
  const list = await client.request("GET /gists", { per_page: 50, signal });
  if (!Array.isArray(list)) return [];

  const mapped = [];
  for (const g of list) {
    if (!g || !g.id) continue;
    const desc = String(g.description || "");
    const filesObj = g.files && typeof g.files === "object" ? g.files : {};
    const fileNames = Object.keys(filesObj);
    const isStudioBackup = desc.startsWith("[Studio IDE Backup]") || Boolean(filesObj["studio_project.json"]);
    if (!includeAll && !isStudioBackup) continue;

    const rawName = desc.replace(/^\[Studio IDE Backup\]\s*/i, "").trim();
    const firstVisibleFile = fileNames.find((fn) => fn !== "studio_project.json") || fileNames[0] || "";
    const name = rawName || firstVisibleFile || String(g.id).slice(0, 8);
    const visibleFileCount = isStudioBackup
      ? Math.max(0, fileNames.filter((fn) => fn !== "studio_project.json").length)
      : fileNames.length;

    mapped.push({
      id: g.id,
      name,
      description: g.description,
      updatedAt: g.updated_at,
      url: g.html_url,
      isStudioBackup,
      isPublic: Boolean(g.public),
      fileCount: visibleFileCount
    });
  }

  if (includeAll) {
    mapped.sort((a, b) => Number(b.isStudioBackup) - Number(a.isStudioBackup));
  }
  return mapped;
}

async function readResponseTextWithByteLimit(rawRes, maxBytes, limitErrorMsg) {
  if (rawRes.body && typeof rawRes.body.getReader === "function") {
    const reader = rawRes.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let totalBytes = 0;
    const parts = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(limitErrorMsg);
          }
          parts.push(decoder.decode(value, { stream: true }));
        }
      }
      parts.push(decoder.decode());
      return parts.join("");
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignorar si ya fue liberado
      }
    }
  }
  const text = await rawRes.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error(limitErrorMsg);
  }
  return text;
}

async function fetchTrustedGistRawText(rawUrl, errorLabel = "el contenido del Gist") {
  const safeUrl = String(rawUrl || "");
  if (!TRUSTED_GIST_RAW_URL_RE.test(safeUrl)) {
    throw new Error(`El archivo truncado del Gist tiene una URL de descarga no confiable (${errorLabel}).`);
  }
  const timeout = createRequestTimeoutSignal();
  try {
    let rawRes;
    try {
      rawRes = await fetch(safeUrl, { signal: timeout.signal, credentials: "omit" });
    } catch (netErr) {
      throw toFriendlyNetworkError(netErr, "GitHub");
    }
    if (!rawRes.ok) {
      throw new Error(`No se pudo descargar ${errorLabel} completo del Gist (HTTP ${rawRes.status}).`);
    }
    if (rawRes.url && !TRUSTED_GIST_RAW_URL_RE.test(String(rawRes.url))) {
      throw new Error(`Redirección inesperada al descargar ${errorLabel}.`);
    }
    const limitMsg = "El archivo del Gist supera el límite máximo permitido (10 MB).";
    const rawLen = Number(rawRes.headers?.get?.("content-length") || 0);
    if (rawLen > MAX_GIST_RAW_BYTES) {
      throw new Error(limitMsg);
    }
    return await readResponseTextWithByteLimit(rawRes, MAX_GIST_RAW_BYTES, limitMsg);
  } finally {
    timeout.dispose();
  }
}

function decodeFallbackGistFilename(filename) {
  const raw = String(filename || "");
  if (!raw.includes("__")) return raw;
  // Preservar nombres tipo dunder en raíz (p. ej. __init__.py, __main__.py, __init.py)
  if (/^__[A-Za-z0-9._-]+$/.test(raw) && !raw.slice(2).replace(/__(?=\.[^./]+$|$)/, "").includes("__")) {
    return raw;
  }
  // Convertir secuencias "____" (carpeta + archivo dunder como src____init__.py) en "src/__init__.py"
  let decoded = raw.replace(/([^_])____([A-Za-z0-9])/g, "$1/__$2");
  // Convertir separadores de carpeta "__" únicamente cuando no cierran un dunder antes de la extensión (p. ej. __init__.py)
  decoded = decoded.replace(/([^_/])__(?![.]|$)/g, "$1/");
  return decoded;
}

/**
 * Descarga y extrae los archivos de un Gist de GitHub (respaldo de Studio IDE o Gist manual).
 * Acepta tanto un ID de Gist como una URL de `gist.github.com`.
 * Si no hay token, intenta abrirlo como Gist público.
 * @param {string} token
 * @param {string} gistIdOrUrl
 */
export async function fetchGistBackupContent(token, gistIdOrUrl) {
  const gistId = resolveGistIdInput(gistIdOrUrl, { allowShortId: true });
  if (!gistId) {
    throw new Error("Ingresá un ID o una URL válida de Gist (ej: https://gist.github.com/usuario/id).");
  }

  let gist;
  if (token) {
    const client = await createGithubClient(token);
    gist = await client.request("GET /gists/{gist_id}", { gist_id: gistId });
  } else {
    const timeout = createRequestTimeoutSignal();
    try {
      let res;
      try {
        res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28"
          },
          signal: timeout.signal,
          credentials: "omit"
        });
      } catch (netErr) {
        throw toFriendlyNetworkError(netErr, "GitHub");
      }
      if (!res.ok) {
        const retryAfterSeconds =
          res.status === 403 || res.status === 429 ? parseGithubRetryAfterSeconds(res.headers) : 0;
        let detail = "";
        if (typeof res.json === "function") {
          try {
            const errJson = await res.json();
            if (errJson?.message) detail = String(errJson.message);
          } catch {
            // Ignorar cuerpo no JSON
          }
        }
        const isRateLimit =
          res.status === 429 ||
          (res.status === 403 && (retryAfterSeconds > 0 || isGithubRateLimitMessage(detail.toLowerCase())));
        if (isRateLimit) {
          const suffix = retryAfterSeconds > 0 ? ` Reintentá en ~${retryAfterSeconds}s` : "";
          const rlErr = new Error(
            `GitHub alcanzó el límite de consultas sin token.${suffix} o conectá tu token arriba.`
          );
          rlErr.status = res.status;
          if (retryAfterSeconds > 0) rlErr.retryAfterSeconds = retryAfterSeconds;
          throw rlErr;
        }
        if (res.status === 404 || res.status === 401 || res.status === 403) {
          const notFoundErr = new Error(
            "No se encontró ese Gist público. Si es un Gist privado, conectá tu token de GitHub arriba."
          );
          notFoundErr.status = res.status;
          throw notFoundErr;
        }
        const httpErr = new Error(`No se pudo descargar el Gist desde GitHub (HTTP ${res.status}).`);
        httpErr.status = res.status;
        throw httpErr;
      }
      try {
        gist = await res.json();
      } catch {
        const parseErr = new Error("GitHub devolvió una respuesta inválida al consultar el Gist.");
        parseErr.status = res.status;
        throw parseErr;
      }
    } finally {
      timeout.dispose();
    }
  }
  const manifestFile = gist.files && gist.files["studio_project.json"];

  if (manifestFile) {
    let manifestRawContent = manifestFile.content || "";
    if (manifestFile.truncated || !manifestRawContent) {
      manifestRawContent = await fetchTrustedGistRawText(manifestFile.raw_url, "el manifiesto");
    }

    let parsed;
    try {
      parsed = JSON.parse(manifestRawContent);
    } catch {
      throw new Error("El archivo studio_project.json del Gist está dañado o incompleto.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("El manifiesto studio_project.json del Gist tiene un formato inválido.");
    }

    const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
    if (rawEntries.length > MAX_GIST_RESTORE_ENTRIES) {
      throw new Error(`El manifiesto del Gist excede el límite máximo permitido (${MAX_GIST_RESTORE_ENTRIES} archivos).`);
    }

    const maxGistBase64Chars = Math.ceil((MAX_IMPORT_FILE_BYTES * 4) / 3) + 4;
    const sanitizedEntries = rawEntries
      .map((e) => {
        if (!e || typeof e.path !== "string") return null;
        const safePath = sanitizeRemoteRepoPath(e.path);
        if (!safePath) return null;
        const isBinary = Boolean(e.isBinary);
        let safeBase64 = null;
        if (isBinary && typeof e.base64 === "string") {
          const compact = e.base64.replace(/\s+/g, "");
          if (compact.length > 0 && compact.length <= maxGistBase64Chars && isValidBase64String(compact)) {
            safeBase64 = compact;
          }
        }
        const safeMode = e.mode === "100755" ? "100755" : e.mode === "100644" ? "100644" : null;
        return {
          path: safePath,
          isFolder: false,
          isBinary,
          content: !isBinary && typeof e.content === "string" ? e.content : "",
          base64: safeBase64,
          mode: safeMode
        };
      })
      .filter(Boolean);
    return {
      projectName:
        typeof parsed.projectName === "string" && parsed.projectName.trim()
          ? parsed.projectName.trim()
          : (gist.description || "proyecto-restaurado"),
      entries: sanitizedEntries
    };
  }

  const gistFilePairs = Object.entries(gist.files || {});
  if (gistFilePairs.length > MAX_GIST_RESTORE_ENTRIES) {
    throw new Error(`El Gist excede el límite máximo permitido (${MAX_GIST_RESTORE_ENTRIES} archivos).`);
  }

  const entries = [];
  const encoder = new TextEncoder();
  let totalRestoredBytes = 0;
  for (const [filename, fileObj] of gistFilePairs) {
    if (filename === "studio_project.json") continue;
    const safePath = sanitizeRemoteRepoPath(decodeFallbackGistFilename(filename));
    if (!safePath) continue;
    let fileContent = typeof fileObj?.content === "string" ? fileObj.content : "";
    if (fileObj?.truncated) {
      fileContent = await fetchTrustedGistRawText(fileObj?.raw_url, safePath);
    }
    totalRestoredBytes += encoder.encode(fileContent).byteLength;
    if (totalRestoredBytes > MAX_GIST_RESTORE_TOTAL_BYTES) {
      throw new Error("El contenido total del Gist supera el límite máximo permitido (20 MB).");
    }
    entries.push({
      path: safePath,
      content: fileContent,
      isFolder: false
    });
  }

  const cleanDesc = String(gist.description || "").replace(/^\[Studio IDE Backup\]\s*/i, "").trim();
  const fallbackName = entries[0]?.path
    ? `gist-${entries[0].path.split("/").pop().replace(/\.[^.]+$/, "")}`
    : "proyecto-restaurado";

  return {
    projectName: cleanDesc || fallbackName,
    entries
  };
}
