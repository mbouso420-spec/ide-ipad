import { AI_PROVIDERS, getApiKey, getKeyStorageMode, notifyCredentialsUpdated } from "../ai/providers.js";
import { isValidBase64String, sanitizeRemoteRepoPath } from "../storage/db/dbCore.js";
import { createAbortError, toFriendlyNetworkError } from "../net/networkErrors.js";
import {
  AuthLockoutError,
  CONTROL_CHARS_RE,
  GITHUB_TOKEN_STORAGE_KEY,
  assertNotLockedOut,
  checkAuthLockout,
  CredentialFormatError,
  formatRemainingCooldown,
  isTokenRejectedInSession,
  markTokenRejectedInSession,
  recordAuthFailure,
  recordAuthSuccess,
  redactSensitiveTokens,
  sanitizeErrorCause,
  validateCredentialFormat,
  withAuthLockoutGuard
} from "../security/credentialGuard.js";
import { isBinaryFile, isImageFile, MAX_GITHUB_IMAGE_BYTES, MAX_IMPORT_FILE_BYTES } from "../storage/fileImport.js";
import { base64ToBytes, hasNullBytes, slugifyName, utf8ToBase64 } from "../utils/encoding.js";

const GH_TOKEN_KEY = GITHUB_TOKEN_STORAGE_KEY;
const GH_SCOPE = "github";
const GH_REPOS_CACHE_KEY = "ide.github.reposCache";
const GH_USER_CACHE_KEY = "ide.github.userLogin";

const MAX_TEXT_FILE_BYTES = 350000;
const GITHUB_REQUEST_TIMEOUT_MS = 25000;
const GIST_PRETTY_JSON_THRESHOLD_CHARS = 512 * 1024;
const MAX_GIST_PAYLOAD_BYTES = 9 * 1024 * 1024;
const MAX_GIST_RAW_BYTES = 10 * 1024 * 1024;
const MAX_GIST_RESTORE_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_GIST_RESTORE_ENTRIES = 2000;
const VALID_REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const RESERVED_GIST_FILENAMES = new Set(["__proto__", "constructor", "prototype", "studio_project.json"]);

const SECRET_SCAN_RULES = [
  {
    kind: "Token de GitHub",
    re: /(?:^|[^A-Za-z0-9_])(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})(?![A-Za-z0-9_])/g,
    stripPrefixRe: /^(?:github_pat_|gh[pousr]_)/i
  },
  {
    kind: "API Key de Google/Gemini",
    re: /(?:^|[^A-Za-z0-9_])(AIza[0-9A-Za-z_-]{30,})(?![A-Za-z0-9_-])/g,
    stripPrefixRe: /^AIza/
  },
  {
    kind: "API Key de Groq",
    re: /(?:^|[^A-Za-z0-9_])(gsk_[A-Za-z0-9]{20,})(?![A-Za-z0-9_])/g,
    stripPrefixRe: /^gsk_/
  },
  {
    kind: "API Key de OpenRouter",
    re: /(?:^|[^A-Za-z0-9_])(sk-or-v1-[A-Za-z0-9]{20,})(?![A-Za-z0-9_-])/g,
    stripPrefixRe: /^sk-or-v1-/
  },
  {
    kind: "API Key de IA (OpenAI/Anthropic)",
    re: /(?:^|[^A-Za-z0-9_])(sk-proj-[A-Za-z0-9_-]{20,}|sk-ant-api[0-9]{2}-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])/g,
    stripPrefixRe: /^(?:sk-proj-|sk-ant-api[0-9]{2}-)/
  },
  {
    kind: "Clave de acceso AWS",
    re: /(?:^|[^A-Za-z0-9_])((?:AKIA|ASIA)[0-9A-Z]{16})(?![A-Za-z0-9])/g,
    stripPrefixRe: /^(?:AKIA|ASIA)/
  },
  {
    kind: "Clave privada de Stripe",
    re: /(?:^|[^A-Za-z0-9_])((?:sk_live_|rk_live_)[A-Za-z0-9]{16,})(?![A-Za-z0-9_])/g,
    stripPrefixRe: /^(?:sk_live_|rk_live_)/
  },
  {
    kind: "Token de Slack",
    re: /(?:^|[^A-Za-z0-9_])(xox[baprs]-[0-9A-Za-z-]{16,})(?![A-Za-z0-9_-])/g,
    stripPrefixRe: /^xox[baprs]-/
  },
  {
    kind: "Clave privada PEM",
    re: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----)/g,
    skipEntropy: true
  }
];

/**
 * Error lanzado por la guarda pre-push cuando se detectan posibles API keys, tokens o claves privadas
 * en los archivos que están por subirse a GitHub o Gists.
 */
export class SecretLeakError extends Error {
  /**
   * @param {Array<{ path: string, kind: string, line: number }>} findings
   */
  constructor(findings) {
    const preview = findings
      .slice(0, 3)
      .map((f) => `${f.path}:${f.line} (${f.kind})`)
      .join(", ");
    const extra = findings.length > 3 ? ` y ${findings.length - 3} hallazgo(s) más` : "";
    super(
      `Subida bloqueada por seguridad: se detectaron posibles credenciales en ${preview}${extra}. Eliminá las claves o movelas a variables de entorno antes de subir.`
    );
    this.name = "SecretLeakError";
    this.code = "ERR_SECRET_DETECTED";
    this.findings = findings;
  }
}

function collectKnownSessionSecrets(extraSecrets = []) {
  const secrets = new Set();
  for (const s of extraSecrets) {
    const clean = typeof s === "string" ? s.trim() : "";
    if (clean.length >= 12) secrets.add(clean);
  }
  try {
    for (const providerId of Object.keys(AI_PROVIDERS || {})) {
      const key = String(getApiKey(providerId) || "").trim();
      if (key.length >= 12) secrets.add(key);
    }
  } catch {
    // Entorno sin almacenamiento de claves IA
  }
  return Array.from(secrets);
}

/**
 * Escanea archivos de texto salientes buscando API keys, tokens de GitHub, claves privadas PEM
 * o credenciales activas de la sesión para prevenir fugas accidentales al hacer push o respaldar.
 * Nunca incluye el valor del secreto en los hallazgos devueltos.
 *
 * @param {Array<{ path?: string, content?: string, status?: string, deleted?: boolean, isBinary?: boolean, isFolder?: boolean }>} entries
 * @param {{ knownSecrets?: Array<string> }} [options]
 * @returns {Array<{ path: string, kind: string, line: number }>}
 */
export function scanEntriesForSecrets(entries = [], { knownSecrets = [] } = {}) {
  const findings = [];
  const activeSecrets = collectKnownSessionSecrets(knownSecrets);
  const MAX_FINDINGS = 20;

  for (const entry of entries || []) {
    if (findings.length >= MAX_FINDINGS) break;
    if (!entry || entry.isFolder || entry.isBinary || entry.deleted || entry.status === "deleted") {
      continue;
    }
    const text = typeof entry.content === "string" ? entry.content : "";
    if (!text) continue;
    const filePath = String(entry.path || "(archivo)");
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length && findings.length < MAX_FINDINGS; i += 1) {
      const lineText = lines[i];
      if (!lineText) continue;

      let matchedActive = false;
      for (const secret of activeSecrets) {
        if (lineText.includes(secret)) {
          findings.push({ path: filePath, kind: "Credencial activa de la sesión", line: i + 1 });
          matchedActive = true;
          break;
        }
      }
      if (matchedActive) continue;

      for (const rule of SECRET_SCAN_RULES) {
        rule.re.lastIndex = 0;
        let match;
        while ((match = rule.re.exec(lineText)) !== null) {
          const matchedToken = match[1] || "";
          if (!rule.skipEntropy) {
            const payload = rule.stripPrefixRe ? matchedToken.replace(rule.stripPrefixRe, "") : matchedToken;
            if (new Set(payload).size < 6) {
              continue;
            }
          }
          findings.push({ path: filePath, kind: rule.kind, line: i + 1 });
          break;
        }
        if (findings.length >= MAX_FINDINGS) break;
      }
    }
  }

  return findings;
}

function assertNoSecretLeaks(entries, knownSecrets = []) {
  const findings = scanEntriesForSecrets(entries, { knownSecrets });
  if (findings.length > 0) {
    throw new SecretLeakError(findings);
  }
}
const GIST_PERMISSION_DENIED_DETAIL =
  "Resource not accessible by personal access token: Tu token de GitHub no tiene permiso para Gists. Activá 'Account permissions -> Gists (Read and write)' en GitHub o usá un Token Classic con la casilla 'gist'.";

/**
 * Valida estrictamente un segmento de propietario o repositorio en GitHub (sin traversal ni separadores).
 * @param {string} segment
 * @returns {boolean}
 */
export function isValidGithubRepoSegment(segment) {
  return (
    typeof segment === "string" &&
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    VALID_REPO_SEGMENT_RE.test(segment)
  );
}

/**
 * Analiza `"owner/repo"` exigiendo exactamente dos segmentos válidos de GitHub.
 * @param {string} fullName
 * @returns {{ owner: string, repo: string } | null}
 */
export function parseRepoFullName(fullName) {
  const parts = String(fullName || "").trim().split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    return null;
  }
  return { owner, repo };
}

function validateGithubRouteParam(key, rawValue) {
  const rawStr = String(rawValue ?? "");
  if (CONTROL_CHARS_RE.test(rawStr)) {
    throw new Error(`Parámetro de ruta GitHub inválido (${key}).`);
  }
  const val = key === "branch" || key === "ref" ? rawStr.trim() : rawStr;
  const allowHash = key === "path" || key === "branch" || key === "ref";
  if (!val || (allowHash ? /[?\\]/.test(val) : /[?#\\]/.test(val))) {
    throw new Error(`Parámetro de ruta GitHub inválido (${key}).`);
  }
  if (key === "owner" || key === "repo") {
    if (!isValidGithubRepoSegment(val)) {
      throw new Error(`Identificador GitHub inválido para "${key}".`);
    }
    return val;
  }
  if (key === "branch" || key === "ref" || key === "path") {
    const segments = val.split("/");
    if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
      throw new Error(`Segmento relativo o vacío no permitido en "${key}".`);
    }
    return segments.map(encodeURIComponent).join("/");
  }
  if (val.includes("/") || val === "." || val === "..") {
    throw new Error(`Parámetro GitHub inválido para "${key}".`);
  }
  return encodeURIComponent(val);
}

function createRequestTimeoutSignal(externalSignal = null, timeoutMs = GITHUB_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timerId = setTimeout(() => {
    if (!controller.signal.aborted) {
      const timeoutErr = new Error("Tiempo de espera agotado al conectar con GitHub.");
      timeoutErr.name = "TimeoutError";
      controller.abort(timeoutErr);
    }
  }, timeoutMs);
  if (typeof timerId?.unref === "function") {
    timerId.unref();
  }

  let onExternalAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      onExternalAbort = () => {
        if (!controller.signal.aborted) {
          controller.abort(externalSignal.reason);
        }
      };
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    dispose() {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener("abort", onExternalAbort);
        onExternalAbort = null;
      }
    }
  };
}

function parseGithubRetryAfterSeconds(headers) {
  if (!headers || typeof headers.get !== "function") return 0;
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const num = Number(retryAfter);
    if (Number.isFinite(num) && num > 0) return Math.ceil(num);
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      const delta = Math.ceil((parsedDate - Date.now()) / 1000);
      if (delta > 0) return delta;
    }
  }
  const remaining = headers.get("x-ratelimit-remaining");
  const reset = headers.get("x-ratelimit-reset");
  if (remaining === "0" && reset) {
    const resetEpoch = Number(reset);
    if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
      const delta = Math.ceil(resetEpoch - Date.now() / 1000);
      if (delta > 0) return delta;
    }
  }
  return 0;
}

function isRemoteRepoEmpty(err, { allowNotFound = false } = {}) {
  const status = Number(err?.status) || 0;
  const msg = String(err?.message || "").toLowerCase();
  if (status === 409) return true;
  if (status === 404 && msg.includes("empty")) return true;
  if (allowNotFound && status === 404) return true;
  return false;
}

function readGithubStorageKey(key) {
  try {
    if (getKeyStorageMode() === "session") {
      return window.sessionStorage.getItem(key) || "";
    }
    return window.sessionStorage.getItem(key) || window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

export function getGithubToken() {
  return readGithubStorageKey(GH_TOKEN_KEY);
}

export function saveGithubToken(token) {
  const raw = String(token || "");
  if (CONTROL_CHARS_RE.test(raw) || /[^\x00-\xff]/.test(raw)) {
    return;
  }
  const trimmed = raw.trim();
  try {
    window.localStorage.removeItem(GH_TOKEN_KEY);
    window.sessionStorage.removeItem(GH_TOKEN_KEY);
    if (!trimmed) {
      window.localStorage.removeItem(GH_REPOS_CACHE_KEY);
      window.sessionStorage.removeItem(GH_REPOS_CACHE_KEY);
      window.localStorage.removeItem(GH_USER_CACHE_KEY);
      window.sessionStorage.removeItem(GH_USER_CACHE_KEY);
      notifyCredentialsUpdated();
      return;
    }
    const store = getKeyStorageMode() === "session" ? window.sessionStorage : window.localStorage;
    store.setItem(GH_TOKEN_KEY, trimmed);
    notifyCredentialsUpdated();
  } catch {
    // Entorno restringido
  }
}

export function clearGithubToken() {
  saveGithubToken("");
}

export function getCachedGithubUserLogin() {
  return readGithubStorageKey(GH_USER_CACHE_KEY);
}

function saveCachedGithubUserLogin(login) {
  const clean = String(login || "").trim();
  try {
    window.localStorage.removeItem(GH_USER_CACHE_KEY);
    window.sessionStorage.removeItem(GH_USER_CACHE_KEY);
    if (!clean) return;
    const store = getKeyStorageMode() === "session" ? window.sessionStorage : window.localStorage;
    store.setItem(GH_USER_CACHE_KEY, clean);
  } catch {
    // Ignorar cuota de almacenamiento
  }
}

export function getCachedUserRepositories() {
  try {
    const raw = readGithubStorageKey(GH_REPOS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedUserRepositories(repos) {
  try {
    const slim = repos.map((r) => ({
      full_name: r.full_name,
      default_branch: r.default_branch || "main",
      private: Boolean(r.private)
    }));
    const store = getKeyStorageMode() === "session" ? window.sessionStorage : window.localStorage;
    store.setItem(GH_REPOS_CACHE_KEY, JSON.stringify(slim));
  } catch {
    // Ignorar cuota de almacenamiento
  }
}

function assertTokenNotRejectedInSession(cleanToken) {
  if (isTokenRejectedInSession(GH_SCOPE, cleanToken)) {
    const rejectedErr = new Error(
      "GitHub rechazó este token previamente en esta sesión. Ingresá un nuevo Personal Access Token."
    );
    rejectedErr.status = 401;
    rejectedErr.rejectedInSession = true;
    throw rejectedErr;
  }
}

/**
 * Crea un cliente REST nativo sobre fetch para GitHub REST API v3 (sin dependencias externas ni CDN).
 * @param {string} token
 */
async function createGithubClient(token, { requireToken = true } = {}) {
  const isAnonymousPublic = !requireToken && (token === "" || token === undefined || token === null);
  let cleanToken = "";

  if (!isAnonymousPublic) {
    // 1. Verificar bloqueo progresivo por fuerza bruta antes de instanciar cliente o abrir red
    assertNotLockedOut(GH_SCOPE);

    // 2. Validación de formato pre-vuelo (descarta entradas vacías, cortas, prefijos inválidos o caracteres de control)
    const fmt = validateCredentialFormat("github", token);
    if (!fmt.valid) {
      throw new CredentialFormatError(fmt.reason, fmt.code);
    }
    cleanToken = fmt.clean;

    // 3. Bloqueo de sesión por huella ya rechazada previamente con 401
    assertTokenNotRejectedInSession(cleanToken);
  }

  const raw = createRawGithubClient(cleanToken);
  return {
    async request(route, params = {}) {
      const executeReq = async () => {
        if (cleanToken) {
          assertNotLockedOut(GH_SCOPE);
          assertTokenNotRejectedInSession(cleanToken);
        }

        try {
          const data = await raw.request(route, params);
          if (cleanToken) {
            recordAuthSuccess(GH_SCOPE, cleanToken);
          }
          return data;
        } catch (error) {
          const status = Number(error?.status) || 0;
          const rawMsg = String(error?.message || "");
          const lowerMsg = rawMsg.toLowerCase();

          if (status === 401 && cleanToken) {
            markTokenRejectedInSession(GH_SCOPE, cleanToken);
            const failure = recordAuthFailure(GH_SCOPE);
            const lockSuffix = failure.locked
              ? ` Bloqueo temporal activado (${formatRemainingCooldown(failure.remainingMs)}) tras múltiples intentos fallidos.`
              : "";
            const authError = new Error(
              `GitHub rechazó el token (inválido, vencido o revocado). Conectá uno nuevo desde el botón Repositorio.${lockSuffix}`
            );
            authError.status = 401;
            authError.credentialRejected = true;
            authError.lockout = failure.locked ? failure : null;
            authError.cause = sanitizeErrorCause(error, [cleanToken]);
            throw authError;
          }

          if (status === 403 && cleanToken && isGithubCredentialRejection403(lowerMsg)) {
            markTokenRejectedInSession(GH_SCOPE, cleanToken);
            const failure = recordAuthFailure(GH_SCOPE);
            if (failure.locked) {
              throw new AuthLockoutError(GH_SCOPE, failure.remainingMs, failure.failedAttempts);
            }
            const scrubbed = sanitizeErrorCause(error, [cleanToken]);
            const safeMsg =
              scrubbed instanceof Error && scrubbed.message
                ? scrubbed.message
                : redactSensitiveTokens(rawMsg || "GitHub rechazó la credencial.", [cleanToken]);
            const rejectedErr = new Error(safeMsg);
            rejectedErr.status = 403;
            rejectedErr.credentialRejected = true;
            rejectedErr.cause = scrubbed;
            throw rejectedErr;
          }

          if (
            status === 403 &&
            route.includes("/gists") &&
            rawMsg.includes("Resource not accessible by personal access token")
          ) {
            const gistErr = new Error(`GitHub API: ${GIST_PERMISSION_DENIED_DETAIL}`);
            gistErr.status = 403;
            gistErr.cause = sanitizeErrorCause(error, [cleanToken]);
            throw gistErr;
          }

          const friendly = toFriendlyNetworkError(error, "GitHub", [cleanToken]);
          if (friendly !== error && friendly instanceof Error) {
            if (friendly.message) {
              friendly.message = redactSensitiveTokens(friendly.message, [cleanToken]);
            }
            throw friendly;
          }
          const scrubbedErr = sanitizeErrorCause(error, [cleanToken]);
          if (scrubbedErr instanceof Error) {
            throw scrubbedErr;
          }
          throw new Error(redactSensitiveTokens(rawMsg || "Error al comunicarse con GitHub.", [cleanToken]));
        }
      };

      if (cleanToken) {
        return withAuthLockoutGuard(GH_SCOPE, executeReq, { token: cleanToken, signal: params?.signal || null });
      }
      return executeReq();
    }
  };
}

function isGithubRateLimitMessage(lowerMsg) {
  return (
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("secondary rate") ||
    lowerMsg.includes("abuse detection") ||
    lowerMsg.includes("too many requests")
  );
}

function isGithubCredentialRejection403(lowerMsg) {
  if (!lowerMsg || isGithubRateLimitMessage(lowerMsg)) return false;
  if (
    lowerMsg.includes("resource not accessible") ||
    lowerMsg.includes("protected branch") ||
    lowerMsg.includes("branch protection") ||
    lowerMsg.includes("repository rule") ||
    lowerMsg.includes("scope") ||
    lowerMsg.includes("permission") ||
    lowerMsg.includes("permiso") ||
    lowerMsg.includes("no tiene permiso")
  ) {
    return false;
  }
  return (
    lowerMsg.includes("bad credentials") ||
    lowerMsg.includes("invalid credentials") ||
    lowerMsg.includes("token expired") ||
    lowerMsg.includes("expired token") ||
    lowerMsg.includes("token revoked") ||
    lowerMsg.includes("revoked") ||
    lowerMsg.includes("requires authentication") ||
    lowerMsg.includes("organization sso") ||
    lowerMsg.includes("saml")
  );
}

function createRawGithubClient(token) {
  return {
    async request(route, params = {}) {
      const [method, rawPath] = route.split(" ");
      let path = rawPath;
      const bodyPayload = { ...params };
      const externalSignal = bodyPayload.signal || null;
      delete bodyPayload.signal;

      path = path.replace(/\{([^}]+)\}/g, (_, key) => {
        const val = bodyPayload[key];
        delete bodyPayload[key];
        return validateGithubRouteParam(key, val);
      });

      let url = `https://api.github.com${path}`;
      const headers = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28"
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const init = { method, headers };
      if (method === "GET") {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(bodyPayload)) {
          if (v !== undefined && v !== null) {
            qs.set(k, String(v));
          }
        }
        const queryStr = qs.toString();
        if (queryStr) {
          url += `?${queryStr}`;
        }
      } else {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(bodyPayload);
      }

      const timeout = createRequestTimeoutSignal(externalSignal);
      init.signal = timeout.signal;
      try {
        const res = await fetch(url, init);
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            if (errJson?.message) detail = errJson.message;
          } catch {
            // Ignorar
          }
          if (detail.includes("Resource not accessible by personal access token") && rawPath.startsWith("/gists")) {
            detail = GIST_PERMISSION_DENIED_DETAIL;
          }
          const retryAfterSeconds =
            res.status === 403 || res.status === 429 ? parseGithubRetryAfterSeconds(res.headers) : 0;
          const retrySuffix =
            retryAfterSeconds > 0 && !/reintent/i.test(detail)
              ? ` (Reintentá en ~${retryAfterSeconds}s)`
              : "";
          const safeDetail = redactSensitiveTokens(`${detail}${retrySuffix}`, [token]);
          const err = new Error(`GitHub API: ${safeDetail}`);
          err.status = res.status;
          if (retryAfterSeconds > 0) {
            err.retryAfterSeconds = retryAfterSeconds;
          }
          throw err;
        }
        if (res.status === 204 || res.status === 205) {
          return null;
        }
        try {
          return await res.json();
        } catch {
          const parseErr = new Error(`GitHub devolvió una respuesta inválida (no JSON, HTTP ${res.status}).`);
          parseErr.status = res.status;
          throw parseErr;
        }
      } finally {
        timeout.dispose();
      }
    }
  };
}

/**
 * Comprueba un token con GET /user (GitHub responde 401 "Bad credentials" si es inválido, vencido o revocado).
 * Aplica bloqueo progresivo ante fuerza bruta, validación de formato pre-vuelo y rechazo por huella en sesión.
 * @returns {Promise<{ status: "valid", login: string } | { status: "invalid" | "offline" | "unknown" | "locked", message: string, remainingMs?: number }>}
 */
export async function verifyGithubToken(token) {
  const lockState = checkAuthLockout(GH_SCOPE);
  if (lockState.locked) {
    return {
      status: "locked",
      remainingMs: lockState.remainingMs,
      message: new AuthLockoutError(GH_SCOPE, lockState.remainingMs, lockState.failedAttempts).message
    };
  }

  const fmt = validateCredentialFormat("github", token);
  if (!fmt.valid) {
    return { status: "invalid", formatInvalid: true, message: fmt.reason };
  }

  if (isTokenRejectedInSession(GH_SCOPE, fmt.clean)) {
    return {
      status: "invalid",
      rejectedInSession: true,
      message: "Este token ya fue rechazado por GitHub en esta sesión. Ingresá un nuevo Personal Access Token."
    };
  }

  try {
    const user = await fetchGithubUser(fmt.clean);
    return { status: "valid", login: String(user?.login || "") };
  } catch (error) {
    if (error instanceof AuthLockoutError || error?.code === "ERR_AUTH_LOCKOUT") {
      return {
        status: "locked",
        remainingMs: error.remainingMs || 0,
        message: error.message
      };
    }
    if (error?.isNetworkFailure) {
      return { status: "offline", message: "Sin conexión: no se pudo verificar el token con GitHub." };
    }
    if (error?.status === 401 || error?.credentialRejected) {
      const postFailureLock = checkAuthLockout(GH_SCOPE);
      if (postFailureLock.locked) {
        return {
          status: "locked",
          remainingMs: postFailureLock.remainingMs,
          message: `Token inválido o vencido. Bloqueo temporal activado (${formatRemainingCooldown(postFailureLock.remainingMs)}) tras múltiples intentos fallidos.`
        };
      }
      return {
        status: "invalid",
        message: "Token inválido o vencido. Revisá que lo hayas copiado completo o generá uno nuevo en GitHub."
      };
    }
    const safeMsg = redactSensitiveTokens(
      error instanceof Error ? error.message : "error desconocido",
      [fmt.clean]
    );
    return {
      status: "unknown",
      message: `No se pudo verificar el token ahora (${safeMsg}).`
    };
  }
}

export async function fetchGithubUser(token) {
  const client = await createGithubClient(token);
  const user = await client.request("GET /user");
  if (user?.login) {
    saveCachedGithubUserLogin(user.login);
  }
  return user;
}

export async function fetchUserRepositories(token) {
  const client = await createGithubClient(token);
  const allRepos = [];
  const perPage = 100;
  for (let page = 1; page <= 3; page += 1) {
    const batch = await client.request("GET /user/repos", {
      sort: "updated",
      per_page: perPage,
      page,
      affiliation: "owner,collaborator,organization_member"
    });
    if (!Array.isArray(batch) || batch.length === 0) {
      break;
    }
    allRepos.push(...batch);
    if (batch.length < perPage) {
      break;
    }
  }
  if (allRepos.length > 0) {
    saveCachedUserRepositories(allRepos);
  }
  return allRepos;
}

export async function fetchRepositoryBranches(token, owner, repo) {
  return fetchRepoBranches(token, owner, repo);
}

/**
 * Obtiene la lista de ramas de un repositorio de GitHub (GET /repos/{owner}/{repo}/branches).
 * Admite tanto llamada posicional (token, owner, repo) como objeto { token, owner, repo }.
 */
export async function fetchRepoBranches(paramsOrToken, maybeOwner, maybeRepo) {
  let token, owner, repo;
  if (paramsOrToken && typeof paramsOrToken === "object") {
    token = paramsOrToken.token;
    owner = paramsOrToken.owner;
    repo = paramsOrToken.repo;
  } else {
    token = paramsOrToken;
    owner = maybeOwner;
    repo = maybeRepo;
  }
  const client = await createGithubClient(token, { requireToken: false });
  return client.request("GET /repos/{owner}/{repo}/branches", {
    owner,
    repo,
    per_page: 100
  });
}

/**
 * Crea una nueva rama en GitHub a partir de un commit SHA de origen (POST /repos/{owner}/{repo}/git/refs).
 * @param {{ token: string, owner: string, repo: string, branchName: string, fromSha: string }} params
 * @returns {Promise<{ ref: string, commitSha: string }>}
 */
export async function createRepoBranch({ token, owner, repo, branchName, fromSha }) {
  const cleanBranch = String(branchName || "").replace(/^refs\/heads\//, "").trim();
  if (!cleanBranch) {
    throw new Error("El nombre de la rama no puede estar vacío.");
  }
  if (
    !isValidGithubRefParam(cleanBranch) ||
    cleanBranch.includes("#") ||
    cleanBranch.startsWith("-") ||
    cleanBranch.endsWith(".") ||
    cleanBranch.endsWith(".lock") ||
    cleanBranch.includes("@{")
  ) {
    throw new Error("El nombre de la rama contiene caracteres inválidos.");
  }
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Falta especificar un propietario o repositorio de GitHub válido.");
  }
  if (!isValidGithubRefParam(fromSha) || String(fromSha).includes("/")) {
    throw new Error("El repositorio remoto aún no tiene un commit base válido para crear una rama.");
  }
  const client = await createGithubClient(token);
  const res = await client.request("POST /repos/{owner}/{repo}/git/refs", {
    owner,
    repo,
    ref: `refs/heads/${cleanBranch}`,
    sha: fromSha
  });
  return {
    name: cleanBranch,
    ref: res?.ref || `refs/heads/${cleanBranch}`,
    commitSha: res?.object?.sha || fromSha
  };
}

function emptyRepoIndex(branch) {
  return { commitSha: null, isEmptyRepo: true, branch, entries: [] };
}

function isIgnoredRemoteRepoPath(safePath) {
  return safePath.startsWith("node_modules/") || safePath.startsWith(".git/");
}

function getMaxRemoteFileBytes(safePath) {
  if (isImageFile(safePath)) return MAX_GITHUB_IMAGE_BYTES;
  return isBinaryFile(safePath) ? MAX_IMPORT_FILE_BYTES : MAX_TEXT_FILE_BYTES;
}

/**
 * Obtiene únicamente el índice liviano de carpetas y archivos del repositorio (sin descargar contenidos),
 * permitiendo mostrar cualquier repositorio en el Explorador en ~250ms bajo demanda.
 */
export async function fetchRepoTreeIndex({ token, owner, repo, branch }) {
  const client = await createGithubClient(token, { requireToken: false });

  let branchInfo = null;
  try {
    branchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
      owner,
      repo,
      branch
    });
  } catch (err) {
    if (isRemoteRepoEmpty(err, { allowNotFound: true })) {
      // Verificar si el repositorio existe pero aún no tiene commits (vacío)
      const repoInfo = await client.request("GET /repos/{owner}/{repo}", { owner, repo });
      if (!repoInfo) {
        throw err;
      }
      const defaultBranch = repoInfo.default_branch || branch || "main";
      if (isRemoteRepoEmpty(err)) {
        return emptyRepoIndex(defaultBranch);
      }

      // Ante 404 en /branches/{branch}, validar que realmente sea un repo vacío y no una rama inexistente.
      let repoHasCommits = typeof repoInfo.size === "number" && repoInfo.size > 0;
      if (!repoHasCommits && branch && defaultBranch && branch !== defaultBranch) {
        try {
          const defBranchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
            owner,
            repo,
            branch: defaultBranch
          });
          if (defBranchInfo?.commit?.sha) {
            repoHasCommits = true;
          }
        } catch (defErr) {
          if (isRemoteRepoEmpty(defErr)) {
            return emptyRepoIndex(defaultBranch);
          }
          if (defErr?.status && defErr.status !== 404) {
            throw defErr;
          }
        }
      }

      if (!repoHasCommits) {
        try {
          const branchList = await client.request("GET /repos/{owner}/{repo}/branches", {
            owner,
            repo,
            per_page: 1
          });
          if (Array.isArray(branchList)) {
            if (branchList.length > 0) {
              repoHasCommits = true;
            } else {
              return emptyRepoIndex(defaultBranch);
            }
          }
        } catch (listErr) {
          if (isRemoteRepoEmpty(listErr)) {
            return emptyRepoIndex(defaultBranch);
          }
          if (listErr?.status && listErr.status !== 404) {
            throw listErr;
          }
        }
      }

      if (!repoHasCommits && repoInfo.size === 0 && (!branch || branch === defaultBranch)) {
        return emptyRepoIndex(defaultBranch);
      }
      throw err;
    }
    throw err;
  }

  const commitSha = branchInfo?.commit?.sha;
  const treeSha = branchInfo?.commit?.commit?.tree?.sha || commitSha;
  if (!commitSha || !treeSha) {
    return emptyRepoIndex(branch);
  }

  let treeData;
  try {
    treeData = await client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
      owner,
      repo,
      tree_sha: treeSha,
      recursive: "1"
    });
  } catch (err) {
    if (isRemoteRepoEmpty(err)) {
      return emptyRepoIndex(branch);
    }
    throw err;
  }

  const rawTree = Array.isArray(treeData?.tree) ? treeData.tree : [];
  const entries = rawTree
    .map((node) => ({ node, safePath: sanitizeRemoteRepoPath(node?.path) }))
    .filter(({ node, safePath }) => {
      if (node.type !== "blob" || !safePath || !node.sha) return false;
      // Los enlaces simbólicos (120000) no son archivos de texto editables: editarlos los convertiría en archivos comunes.
      if (node.mode === "120000") return false;
      if (isIgnoredRemoteRepoPath(safePath)) return false;
      if (typeof node.size === "number" && node.size > getMaxRemoteFileBytes(safePath)) return false;
      return true;
    })
    .map(({ node, safePath }) => ({
      path: safePath,
      blobSha: node.sha,
      size: node.size || 0,
      mode: node.mode === "100755" ? "100755" : "100644",
      isBinary: isBinaryFile(safePath)
    }));

  const isTruncated = Boolean(treeData?.truncated);

  return {
    commitSha,
    isEmptyRepo: false,
    isTruncated,
    branch,
    entries
  };
}

/**
 * Descarga el contenido de un único archivo puntual desde GitHub bajo demanda (~120ms).
 * Devuelve string UTF-8 para archivos de texto, o `{ isBinary: true, base64, content: "" }` para binarios.
 */
export async function fetchSingleRepoBlob({ token, owner, repo, blobSha, path = "", isBinary = false }) {
  const client = await createGithubClient(token, { requireToken: false });
  const blob = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
    owner,
    repo,
    file_sha: blobSha
  });
  const parsed = parseGithubBlobPayload(blob, { path, isBinary });
  if (parsed.isBinary) {
    return {
      isBinary: true,
      base64: parsed.base64,
      content: ""
    };
  }
  return parsed.content;
}

function isFatalBatchBlobError(err) {
  if (!err) return false;
  return Boolean(
    err.name === "AbortError" ||
      err instanceof AuthLockoutError ||
      err.code === "ERR_AUTH_LOCKOUT" ||
      err.status === 401 ||
      err.credentialRejected
  );
}

function isRetryableBatchBlobError(err) {
  if (!err || isFatalBatchBlobError(err)) return false;
  if (err.status === 400 || err.status === 404 || err.status === 422) return false;
  if (err.isNetworkFailure || err.name === "TimeoutError") return true;
  if (err.status === 408 || err.status === 429 || (err.status >= 500 && err.status < 600)) return true;
  if (err.retryAfterSeconds > 0) return true;
  const lower = String(err.message || "").toLowerCase();
  return err.status === 403 && isGithubRateLimitMessage(lower);
}

/**
 * Descarga en lote una lista de archivos pendientes para dejar el repositorio disponible sin internet.
 */
export async function downloadBatchBlobs({
  token,
  owner,
  repo,
  items,
  onProgress,
  signal = null,
  throwOnFailure = false,
  retryDelayMs = null
}) {
  const client = await createGithubClient(token, { requireToken: false });
  const results = [];
  let completed = 0;
  const total = items.length;
  onProgress?.(0, total);

  const waitRetry = (ms) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError("Descarga cancelada."));
        return;
      }
      let onAbort = null;
      const timer = setTimeout(() => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
        resolve();
      }, ms);
      if (typeof timer?.unref === "function") timer.unref();
      if (signal) {
        onAbort = () => {
          clearTimeout(timer);
          reject(createAbortError("Descarga cancelada."));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });

  const CONCURRENCY = 6;
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    if (signal?.aborted) {
      throw createAbortError("Descarga cancelada.");
    }
    const batch = items.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(
      batch.map(async (item) => {
        let lastErr = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (signal?.aborted) {
            throw createAbortError("Descarga cancelada.");
          }
          try {
            const blob = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
              owner,
              repo,
              file_sha: item.blobSha,
              signal
            });
            const parsed = parseGithubBlobPayload(blob, { path: item.path, isBinary: item.isBinary });
            completed += 1;
            onProgress?.(completed, total);
            return {
              path: item.path,
              blobSha: item.blobSha,
              mode: item.mode || null,
              isBinary: parsed.isBinary,
              base64: parsed.base64,
              content: parsed.content
            };
          } catch (err) {
            lastErr = err;
            if (attempt < 2 && isRetryableBatchBlobError(err) && !signal?.aborted) {
              // No martillar la API si GitHub exige esperar más de 5 segundos (Retry-After alto)
              if (Number(err.retryAfterSeconds) > 5 && typeof retryDelayMs !== "number") {
                throw err;
              }
              const defaultDelay = attempt === 0 ? 250 : 600;
              const waitMs =
                typeof retryDelayMs === "number"
                  ? retryDelayMs
                  : err.retryAfterSeconds > 0
                    ? Math.min(Number(err.retryAfterSeconds) * 1000, 5000)
                    : defaultDelay;
              if (waitMs > 0) {
                await waitRetry(waitMs);
              }
              continue;
            }
            throw err;
          }
        }
        throw lastErr;
      })
    );
    let fatalError = null;
    for (const outcome of settled) {
      if (outcome.status === "fulfilled" && outcome.value) {
        results.push(outcome.value);
      } else if (outcome.status === "rejected") {
        completed += 1;
        onProgress?.(completed, total);
        if (!fatalError && (throwOnFailure || isFatalBatchBlobError(outcome.reason))) {
          fatalError = outcome.reason;
        }
      }
    }
    if (fatalError) {
      throw fatalError;
    }
  }
  return results;
}

/**
 * Descarga completa de un repositorio y rama hacia memoria para hidratar IndexedDB (modo offline completo).
 */
export async function downloadRepoFiles({ token, owner, repo, branch, onProgress, signal = null }) {
  const index = await fetchRepoTreeIndex({ token, owner, repo, branch });
  if (index.isEmptyRepo || index.entries.length === 0) {
    onProgress?.(0, 0);
    return {
      commitSha: index.commitSha,
      branch: index.branch || branch,
      isTruncated: Boolean(index.isTruncated),
      files: []
    };
  }

  const files = await downloadBatchBlobs({
    token,
    owner,
    repo,
    items: index.entries,
    onProgress,
    signal,
    throwOnFailure: true
  });

  return {
    commitSha: index.commitSha,
    branch: index.branch || branch,
    isTruncated: Boolean(index.isTruncated),
    files
  };
}

/**
 * Error lanzado cuando la rama remota avanzó desde la última descarga/sincronización local.
 */
export class RemoteAheadError extends Error {
  constructor(remoteSha, expectedSha) {
    super("El repositorio en GitHub tiene commits nuevos que todavía no descargaste.");
    this.name = "RemoteAheadError";
    this.remoteSha = remoteSha;
    this.expectedSha = expectedSha;
  }
}

/**
 * Obtiene el commit SHA HEAD actual de una rama remota de GitHub.
 * @param {{ token?: string, owner: string, repo: string, branch: string }} params
 * @returns {Promise<string | null>}
 */
export async function fetchBranchHeadSha({ token = "", owner, repo, branch }) {
  const client = await createGithubClient(token, { requireToken: false });
  const branchInfo = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
    owner,
    repo,
    branch
  });
  return branchInfo?.commit?.sha || null;
}

/**
 * Lista los archivos que cambiaron en GitHub entre dos commits (compare API).
 * Filtra symlinks (120000), rutas reservadas y archivos que exceden el límite de tamaño
 * de forma consistente con `fetchRepoTreeIndex`.
 * @returns {Promise<Array<{ path: string, status: string, blobSha: string | null }>>}
 */
export async function compareRemoteCommits({ token, owner, repo, base, head }) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  const cleanBase = typeof base === "string" ? base.trim() : "";
  const cleanHead = typeof head === "string" ? head.trim() : "";
  if (
    !isValidGithubRefParam(cleanBase) ||
    !isValidGithubRefParam(cleanHead) ||
    cleanBase.includes("/") ||
    cleanHead.includes("/")
  ) {
    throw new Error("Referencias base o head de comparación de GitHub inválidas.");
  }
  const client = await createGithubClient(token);
  const data = await client.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
    owner,
    repo,
    basehead: `${cleanBase}...${cleanHead}`
  });
  const files = Array.isArray(data?.files) ? data.files : [];
  const result = files
    .map((f) => {
      if (f?.mode === "120000") return null;
      const safePath = sanitizeRemoteRepoPath(f?.filename);
      if (!safePath || isIgnoredRemoteRepoPath(safePath)) return null;
      if (f?.status !== "removed" && typeof f?.size === "number" && f.size > getMaxRemoteFileBytes(safePath)) {
        return null;
      }
      const safePrevRaw = f?.previous_filename ? sanitizeRemoteRepoPath(f.previous_filename) || null : null;
      const safePrev = safePrevRaw && !isIgnoredRemoteRepoPath(safePrevRaw) ? safePrevRaw : null;
      return {
        path: safePath,
        previousPath: safePrev,
        status: f.status,
        blobSha: f.status === "removed" ? null : f.sha || null
      };
    })
    .filter(Boolean);
  Object.defineProperty(result, "compareMeta", {
    value: {
      status: typeof data?.status === "string" ? data.status : null,
      truncated: files.length >= 300
    },
    enumerable: false
  });
  return result;
}

/**
 * Crea un único Commit + Push atómico en GitHub (soporta incluso repositorios recién creados sin commits previos).
 * Si se indica expectedBaseSha y la rama remota avanzó, lanza RemoteAheadError salvo que force sea true.
 */
export async function pushAtomicCommit({
  token,
  owner,
  repo,
  branch,
  message,
  changes,
  expectedBaseSha = null,
  force = false,
  allowSecrets = false
}) {
  if (!changes.length) {
    throw new Error("No hay archivos modificados para enviar en el commit.");
  }
  if (!allowSecrets) {
    assertNoSecretLeaks(changes, [token]);
  }

  const client = await createGithubClient(token);
  const cleanMsg = message.trim() || "Actualización desde Studio IDE";

  let latestCommitSha = null;
  let baseTreeSha = null;
  let remainingChanges = [...changes];
  let initializedFilePath = null;
  let initializedCommitSha = null;

  try {
    const branchData = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
      owner,
      repo,
      branch
    });
    latestCommitSha = branchData?.commit?.sha || null;
    baseTreeSha = branchData?.commit?.commit?.tree?.sha || null;
  } catch (err) {
    if (isRemoteRepoEmpty(err, { allowNotFound: true })) {
      if (expectedBaseSha && !force) {
        throw new Error(
          `La rama ${branch} ya no existe en GitHub o fue reiniciada. Tocá Actualizar remoto antes de subir.`
        );
      }
      // Repositorio vacío: inicializar rama con el primer archivo nuevo vía Contents API
      const firstAddedIdx = remainingChanges.findIndex((c) => c.status !== "deleted");
      if (firstAddedIdx === -1) {
        throw new Error("El repositorio remoto está vacío; creá al menos un archivo para inicializarlo.");
      }
      const firstFile = remainingChanges[firstAddedIdx];
      const isBin = firstFile.isBinary || firstFile.encoding === "base64" || Boolean(firstFile.base64);
      if (firstFile.isBinary && firstFile.base64 == null) {
        throw new Error(`No se puede subir el archivo binario "${firstFile.path}" porque su contenido Base64 no está cargado.`);
      }
      const contentPayload = isBin
        ? (firstFile.base64 ?? firstFile.content)
        : utf8ToBase64(firstFile.content);
      const initRes = await client.request("PUT /repos/{owner}/{repo}/contents/{path}", {
        owner,
        repo,
        path: firstFile.path,
        message: cleanMsg,
        content: contentPayload,
        branch
      });
      latestCommitSha = initRes?.commit?.sha || null;
      baseTreeSha = initRes?.commit?.tree?.sha || null;
      initializedFilePath = firstFile.path;
      initializedCommitSha = latestCommitSha;
      remainingChanges.splice(firstAddedIdx, 1);

      if (remainingChanges.length === 0 && latestCommitSha) {
        return { commitSha: latestCommitSha, previousRemoteSha: null };
      }

      if (!latestCommitSha || !baseTreeSha) {
        const branchDataAfter = await client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
          owner,
          repo,
          branch
        });
        latestCommitSha = branchDataAfter?.commit?.sha || latestCommitSha;
        baseTreeSha = branchDataAfter?.commit?.commit?.tree?.sha || null;
        if (latestCommitSha) {
          initializedCommitSha = latestCommitSha;
        }
      }
      if (remainingChanges.length === 0 && latestCommitSha) {
        return { commitSha: latestCommitSha, previousRemoteSha: null };
      }
    } else {
      throw err;
    }
  }

  if (!latestCommitSha || !baseTreeSha) {
    throw new Error("No se pudo leer el último commit de la rama remota.");
  }

  if (!force && expectedBaseSha && latestCommitSha !== expectedBaseSha) {
    throw new RemoteAheadError(latestCommitSha, expectedBaseSha);
  }

  const BLOB_UPLOAD_CONCURRENCY = 4;
  const treeItems = new Array(remainingChanges.length);
  let nextIdx = 0;
  const uploadPoolAbort = new AbortController();

  try {
    async function uploadWorker() {
      while (nextIdx < remainingChanges.length && !uploadPoolAbort.signal.aborted) {
        const idx = nextIdx++;
        const change = remainingChanges[idx];
        if (change.status === "deleted") {
          treeItems[idx] = {
            path: change.path,
            mode: "100644",
            type: "blob",
            sha: null
          };
          continue;
        }
        const mode = change.mode === "100755" ? "100755" : "100644";
        if (change.isBinary || change.encoding === "base64" || (change.base64 && typeof change.base64 === "string")) {
          if (change.isBinary && change.base64 == null) {
            const missingB64Err = new Error(
              `No se puede subir el archivo binario "${change.path}" porque su contenido Base64 no está cargado.`
            );
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(missingB64Err);
            }
            throw missingB64Err;
          }
          const b64 = change.base64 != null
            ? change.base64
            : (typeof change.content === "string" ? change.content : "");
          let blobSha;
          try {
            blobSha = await createGitBlob({
              token,
              owner,
              repo,
              content: b64,
              encoding: "base64",
              signal: uploadPoolAbort.signal,
              client
            });
          } catch (uploadErr) {
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(uploadErr);
            }
            throw uploadErr;
          }
          if (typeof blobSha !== "string" || !blobSha.trim()) {
            const invalidShaErr = new Error(`GitHub no devolvió un SHA de blob válido para "${change.path}".`);
            if (!uploadPoolAbort.signal.aborted) {
              uploadPoolAbort.abort(invalidShaErr);
            }
            throw invalidShaErr;
          }
          treeItems[idx] = {
            path: change.path,
            mode,
            type: "blob",
            sha: blobSha
          };
        } else {
          treeItems[idx] = {
            path: change.path,
            // Conserva el bit de ejecución (100755) de scripts existentes; el resto se publica como archivo normal.
            mode,
            type: "blob",
            content: typeof change.content === "string" ? change.content : ""
          };
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(BLOB_UPLOAD_CONCURRENCY, remainingChanges.length) }, () => uploadWorker())
    );

    const createdTree = await client.request("POST /repos/{owner}/{repo}/git/trees", {
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems
    });
    if (!createdTree?.sha) {
      throw new Error("GitHub no devolvió un SHA de árbol válido al crear el commit.");
    }

    const createdCommit = await client.request("POST /repos/{owner}/{repo}/git/commits", {
      owner,
      repo,
      message: cleanMsg,
      tree: createdTree.sha,
      parents: [latestCommitSha]
    });
    if (!createdCommit?.sha) {
      throw new Error("GitHub no devolvió un SHA de commit válido.");
    }

    try {
      await client.request("PATCH /repos/{owner}/{repo}/git/refs/{ref}", {
        owner,
        repo,
        ref: `heads/${branch}`,
        sha: createdCommit.sha
      });
    } catch (patchErr) {
      const patchStatus = Number(patchErr?.status) || 0;
      const patchMsg = String(patchErr?.message || "").toLowerCase();
      if (patchStatus === 422 && (patchMsg.includes("fast forward") || patchMsg.includes("fast-forward"))) {
        throw new RemoteAheadError(latestCommitSha, expectedBaseSha || latestCommitSha);
      }
      throw patchErr;
    }

    return {
      commitSha: createdCommit.sha,
      previousRemoteSha: latestCommitSha
    };
  } catch (phase2Err) {
    // Si falló la fase 2 después de inicializar un repo vacío en fase 1, propagar qué archivo ya se publicó
    // para evitar reintentar el push completo sobre un estado divergente.
    if (initializedCommitSha && initializedFilePath && phase2Err && typeof phase2Err === "object") {
      phase2Err.partialCommitSha = initializedCommitSha;
      phase2Err.initializedFilePath = initializedFilePath;
      const baseMsg = phase2Err.message || "Error al completar el commit atómico.";
      phase2Err.message = `El repositorio se inicializó con "${initializedFilePath}" (${initializedCommitSha.slice(0, 7)}), pero falló el resto de archivos: ${baseMsg}`;
    }
    throw phase2Err;
  }
}

function parseGithubBlobPayload(blob, { path = "", isBinary = false } = {}) {
  if (!blob || typeof blob !== "object" || (blob.content === undefined && blob.encoding === undefined)) {
    throw new Error("GitHub devolvió un blob inválido o vacío sin contenido ni codificación.");
  }
  const markedBinary = Boolean(isBinary) || (Boolean(path) && isBinaryFile(path));

  if (blob?.encoding !== "base64") {
    if (typeof blob.content !== "string") {
      throw new Error("GitHub devolvió un blob de texto sin campo content válido.");
    }
    const raw = blob.content;
    if (markedBinary) {
      return {
        isBinary: true,
        base64: utf8ToBase64(raw),
        content: ""
      };
    }
    return {
      isBinary: false,
      base64: null,
      content: raw
    };
  }

  const cleanBase64 = String(blob.content || "").replace(/\s+/g, "");
  if (markedBinary) {
    if (cleanBase64 && !isValidBase64String(cleanBase64)) {
      throw new Error("La cadena Base64 está corrupta o tiene un formato inválido.");
    }
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }
  // Modo estricto: propaga error explícito ante Base64 corrupto en lugar de degradar a "".
  const bytes = base64ToBytes(cleanBase64, { strict: true });
  if (hasNullBytes(bytes)) {
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return {
      isBinary: false,
      base64: null,
      content: text
    };
  } catch {
    return {
      isBinary: true,
      base64: cleanBase64,
      content: ""
    };
  }
}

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

const VALID_GIST_ID_RE = /^[a-zA-Z0-9_-]{5,64}$/;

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

const TRUSTED_GIST_RAW_URL_RE = /^https:\/\/(gist\.githubusercontent\.com|api\.github\.com)\//i;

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

/**
 * Publica un proyecto local como un repositorio privado o público nuevo en GitHub.
 * @param {string} token
 * @param {{ repoName: string, isPrivate?: boolean, entries?: Array<any> }} options
 */
export async function publishProjectAsNewRepository(
  token,
  { repoName, isPrivate = true, entries = [], allowSecrets = false }
) {
  if (!token) throw new Error("Conectá tu token de GitHub.");
  const fileEntries = entries.filter((e) => !e.isFolder && !e.deleted && e.path);
  if (!allowSecrets && fileEntries.length > 0) {
    assertNoSecretLeaks(fileEntries, [token]);
  }
  const client = await createGithubClient(token);
  const cleanName = slugifyName(repoName, { allowDots: true, collapse: false, fallback: "" });
  if (!cleanName || !isValidGithubRepoSegment(cleanName)) throw new Error("Nombre de repositorio inválido.");

  const createdRepo = await client.request("POST /user/repos", {
    name: cleanName,
    description: "Proyecto creado y sincronizado desde Studio IDE para iPad",
    private: Boolean(isPrivate),
    auto_init: false
  });

  const owner = createdRepo.owner?.login;
  const repo = createdRepo.name;
  const branch = createdRepo.default_branch || "main";

  let commitSha = null;
  if (fileEntries.length > 0) {
    try {
      const pushRes = await pushAtomicCommit({
        token,
        owner,
        repo,
        branch,
        message: "Initial commit from Studio IDE",
        allowSecrets,
        changes: fileEntries.map((f) => ({
          path: f.path,
          content: typeof f.content === "string" ? f.content : "",
          isBinary: Boolean(f.isBinary),
          base64: f.base64 || null,
          mode: f.mode || null,
          status: "added"
        }))
      });
      commitSha = pushRes?.commitSha || null;
    } catch (pushErr) {
      if (pushErr && typeof pushErr === "object") {
        pushErr.createdRepo = {
          owner,
          repo,
          branch,
          fullName: createdRepo.full_name,
          url: createdRepo.html_url
        };
      }
      throw pushErr;
    }
  }

  return {
    owner,
    repo,
    branch,
    commitSha,
    fullName: createdRepo.full_name,
    url: createdRepo.html_url
  };
}

/**
 * Crea un blob Git en el repositorio remoto usando GitHub REST API.
 * @param {{ token: string, owner: string, repo: string, content: string, encoding?: "utf-8" | "base64", signal?: AbortSignal | null, client?: { request: Function } | null }} options
 */
export async function createGitBlob({ token, owner, repo, content, encoding = "utf-8", signal = null, client = null }) {
  const ghClient = client || (await createGithubClient(token));
  const payload = {
    owner,
    repo,
    content,
    encoding
  };
  if (signal) {
    payload.signal = signal;
  }
  const res = await ghClient.request("POST /repos/{owner}/{repo}/git/blobs", payload);
  return res?.sha || res?.data?.sha || "";
}

const VALID_COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const MAX_COMMIT_DETAIL_FILES = 100;

function clampCommitsPerPage(perPage) {
  if (perPage === undefined || perPage === null || perPage === "") return 15;
  const num = Number(perPage);
  if (!Number.isFinite(num)) return 15;
  return Math.max(1, Math.min(50, Math.trunc(num)));
}

export function toSafeGithubHtmlUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed) || !trimmed.startsWith("https://github.com/")) {
    return "";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.username || parsed.password) {
      return "";
    }
    return trimmed;
  } catch {
    return "";
  }
}

function toNonNegativeInt(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.trunc(num)) : fallback;
}

function mapGithubCommitSummary(rawCommit, fallbackSha = "") {
  const sha =
    typeof rawCommit?.sha === "string" && rawCommit.sha.trim()
      ? rawCommit.sha.trim()
      : fallbackSha;
  const fullMessage = typeof rawCommit?.commit?.message === "string" ? rawCommit.commit.message : "";
  const message = fullMessage.split(/\r?\n/)[0].trim();
  const author = String(
    rawCommit?.commit?.author?.name ||
      rawCommit?.author?.login ||
      rawCommit?.commit?.committer?.name ||
      ""
  ).trim();
  const date =
    typeof rawCommit?.commit?.author?.date === "string"
      ? rawCommit.commit.author.date
      : typeof rawCommit?.commit?.committer?.date === "string"
        ? rawCommit.commit.committer.date
        : "";
  const htmlUrl = toSafeGithubHtmlUrl(rawCommit?.html_url);
  return {
    sha,
    shortSha: sha.slice(0, 7),
    message,
    fullMessage,
    author,
    date,
    htmlUrl
  };
}

function resolveOptionalRawToken(token) {
  if (typeof token !== "string") return "";
  // Conservar caracteres de control (ej. trailing \r\n) para que validateCredentialFormat los rechace con ERR_CONTROL_CHARS
  if (token.length > 0 && !CONTROL_CHARS_RE.test(token) && !token.trim()) {
    return "";
  }
  return token;
}

/**
 * Obtiene los commits recientes de un repositorio de GitHub (GET /repos/{owner}/{repo}/commits).
 * @param {{ token?: string, owner: string, repo: string, branch?: string, perPage?: number, signal?: AbortSignal | null }} options
 */
export async function fetchRepoCommits({ token = "", owner, repo, branch = "", perPage = 15, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  const safePerPage = clampCommitsPerPage(perPage);
  const effectiveToken = resolveOptionalRawToken(token);
  const cleanBranch = typeof branch === "string" ? branch.trim() : "";

  const client = await createGithubClient(effectiveToken, { requireToken: false });
  const params = {
    owner,
    repo,
    per_page: safePerPage
  };
  if (cleanBranch) {
    params.sha = cleanBranch;
  }
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/commits", params);
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .filter((item) => item && typeof item === "object")
    .map((item) => mapGithubCommitSummary(item));
}

/**
 * Obtiene el detalle de un commit específico de GitHub (GET /repos/{owner}/{repo}/commits/{sha}).
 * @param {{ token?: string, owner: string, repo: string, sha: string, signal?: AbortSignal | null }} options
 */
export async function fetchCommitDetail({ token = "", owner, repo, sha, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }
  if (typeof sha !== "string" || !VALID_COMMIT_SHA_RE.test(sha)) {
    throw new Error("SHA de commit de GitHub inválido.");
  }

  const effectiveToken = resolveOptionalRawToken(token);
  const client = await createGithubClient(effectiveToken, { requireToken: false });
  const params = { owner, repo, sha };
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/commits/{sha}", params);
  const summary = mapGithubCommitSummary(data, sha);
  const rawStats = data?.stats && typeof data.stats === "object" ? data.stats : {};
  const additions = toNonNegativeInt(rawStats.additions);
  const deletions = toNonNegativeInt(rawStats.deletions);
  const total = toNonNegativeInt(rawStats.total, additions + deletions);

  const rawFiles = Array.isArray(data?.files) ? data.files.slice(0, MAX_COMMIT_DETAIL_FILES) : [];
  const files = rawFiles
    .filter((file) => file && typeof file === "object")
    .map((file) => ({
      filename: typeof file.filename === "string" ? file.filename : "",
      status: typeof file.status === "string" ? file.status : "modified",
      additions: toNonNegativeInt(file.additions),
      deletions: toNonNegativeInt(file.deletions)
    }));

  return {
    ...summary,
    stats: { additions, deletions, total },
    files
  };
}

function isValidGithubRefParam(ref) {
  if (typeof ref !== "string") return false;
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (CONTROL_CHARS_RE.test(trimmed) || /[\s?\\~^:*[\]]/.test(trimmed) || trimmed.includes("..")) {
    return false;
  }
  const segments = trimmed.split("/");
  return !segments.some((seg) => !seg || seg === "." || seg === "..");
}

/**
 * Descarga el contenido de un archivo de GitHub en un commit o referencia específica
 * (`GET /repos/{owner}/{repo}/contents/{path}?ref={ref}`), con respaldo a la Blob API para archivos >1 MB.
 *
 * @param {{ token?: string, owner: string, repo: string, path: string, ref: string, signal?: AbortSignal | null }} options
 * @returns {Promise<{ path: string, ref: string, sha: string, size: number, isBinary: boolean, content: string, base64: string | null }>}
 */
export async function fetchFileContentAtRef({ token = "", owner, repo, path, ref, signal = null } = {}) {
  if (!isValidGithubRepoSegment(owner) || !isValidGithubRepoSegment(repo)) {
    throw new Error("Identificador de propietario o repositorio de GitHub inválido.");
  }

  const rawPath = typeof path === "string" ? path.trim() : "";
  if (
    !rawPath ||
    CONTROL_CHARS_RE.test(rawPath) ||
    /[?\\]/.test(rawPath) ||
    rawPath.split("/").some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new Error("Ruta de archivo de GitHub inválida.");
  }
  const safePath = sanitizeRemoteRepoPath(rawPath);
  if (!safePath) {
    throw new Error("Ruta de archivo de GitHub inválida.");
  }

  if (!isValidGithubRefParam(ref)) {
    throw new Error("Referencia o SHA de GitHub inválido.");
  }
  const cleanRef = ref.trim();

  const effectiveToken = resolveOptionalRawToken(token);
  const client = await createGithubClient(effectiveToken, { requireToken: false });

  const params = {
    owner,
    repo,
    path: safePath,
    ref: cleanRef
  };
  if (signal) {
    params.signal = signal;
  }

  const data = await client.request("GET /repos/{owner}/{repo}/contents/{path}", params);
  if (!data || Array.isArray(data) || (data.type && data.type !== "file")) {
    throw new Error("La ruta indicada no corresponde a un archivo en ese commit.");
  }

  const fileSize = typeof data.size === "number" ? data.size : 0;
  if (fileSize > getMaxRemoteFileBytes(safePath)) {
    throw new Error("El archivo supera el límite máximo permitido para abrir en el editor.");
  }

  let payload = data;
  const needsBlobFallback =
    (!data.content || data.encoding === "none") &&
    typeof data.sha === "string" &&
    VALID_COMMIT_SHA_RE.test(data.sha) &&
    (typeof data.size !== "number" || data.size > 0);

  if (needsBlobFallback) {
    const blobParams = {
      owner,
      repo,
      file_sha: data.sha
    };
    if (signal) {
      blobParams.signal = signal;
    }
    payload = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", blobParams);
  }

  const parsed = parseGithubBlobPayload(payload, {
    path: safePath,
    isBinary: isBinaryFile(safePath)
  });

  return {
    path: safePath,
    ref: cleanRef,
    sha: typeof data.sha === "string" ? data.sha : "",
    size: fileSize,
    isBinary: Boolean(parsed.isBinary),
    content: parsed.isBinary ? "" : parsed.content,
    base64: parsed.isBinary ? parsed.base64 || "" : null
  };
}
