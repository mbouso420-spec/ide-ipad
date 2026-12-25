import { AI_PROVIDERS, getApiKey, getKeyStorageMode, notifyCredentialsUpdated } from "../../ai/providers.js";
import { toFriendlyNetworkError } from "../../net/networkErrors.js";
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
} from "../../security/credentialGuard.js";

const GH_TOKEN_KEY = GITHUB_TOKEN_STORAGE_KEY;
const GH_SCOPE = "github";
const GH_REPOS_CACHE_KEY = "ide.github.reposCache";
const GH_USER_CACHE_KEY = "ide.github.userLogin";

const GITHUB_REQUEST_TIMEOUT_MS = 25000;
const VALID_REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const GIST_PERMISSION_DENIED_DETAIL =
  "Resource not accessible by personal access token: Tu token de GitHub no tiene permiso para Gists. Activá 'Account permissions -> Gists (Read and write)' en GitHub o usá un Token Classic con la casilla 'gist'.";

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

export function assertNoSecretLeaks(entries, knownSecrets = []) {
  const findings = scanEntriesForSecrets(entries, { knownSecrets });
  if (findings.length > 0) {
    throw new SecretLeakError(findings);
  }
}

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

export function isValidGithubRefParam(ref) {
  if (typeof ref !== "string") return false;
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (CONTROL_CHARS_RE.test(trimmed) || /[\s?\\~^:*[\]]/.test(trimmed) || trimmed.includes("..")) {
    return false;
  }
  const segments = trimmed.split("/");
  return !segments.some((seg) => !seg || seg === "." || seg === "..");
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

export function createRequestTimeoutSignal(externalSignal = null, timeoutMs = GITHUB_REQUEST_TIMEOUT_MS) {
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

export function parseGithubRetryAfterSeconds(headers) {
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

export function isRemoteRepoEmpty(err, { allowNotFound = false } = {}) {
  const status = Number(err?.status) || 0;
  const msg = String(err?.message || "").toLowerCase();
  if (status === 409) return true;
  if (status === 404 && msg.includes("empty")) return true;
  if (allowNotFound && status === 404) return true;
  return false;
}

export function isGithubRateLimitMessage(lowerMsg) {
  return (
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("secondary rate") ||
    lowerMsg.includes("abuse detection") ||
    lowerMsg.includes("too many requests")
  );
}

function isGithubSsoMessage(lowerMsg) {
  return Boolean(lowerMsg && (lowerMsg.includes("organization sso") || lowerMsg.includes("saml")));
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
    lowerMsg.includes("requires authentication")
  );
}

/**
 * Extrae metadatos no sensibles de permisos y vencimiento desde las cabeceras HTTP de GitHub.
 * @param {Headers | Record<string, string> | null | undefined} headers
 */
export function parseGithubTokenMetadata(headers) {
  const getHeader = (name) => {
    if (!headers) return "";
    if (typeof headers.get === "function") return String(headers.get(name) || "").trim();
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === target) return String(v || "").trim();
    }
    return "";
  };

  const hasScopesHeader =
    typeof headers?.has === "function"
      ? headers.has("x-oauth-scopes")
      : Boolean(getHeader("x-oauth-scopes"));
  const rawScopes = getHeader("x-oauth-scopes");
  const scopes = hasScopesHeader
    ? rawScopes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  const isFineGrained = scopes === null;

  const rawExp = getHeader("github-authentication-token-expiration");
  let expiresAt = null;
  let expiresInDays = null;
  if (rawExp) {
    const expMs = Date.parse(rawExp.replace(" UTC", "Z"));
    if (Number.isFinite(expMs)) {
      expiresAt = new Date(expMs).toISOString();
      expiresInDays = Math.ceil((expMs - Date.now()) / 86_400_000);
    }
  }

  const warnings = [];
  if (expiresInDays !== null) {
    if (expiresInDays <= 0) {
      warnings.push("Tu token de GitHub vence hoy o ya venció.");
    } else if (expiresInDays <= 7) {
      warnings.push(`Tu token de GitHub vence en ${expiresInDays} día(s).`);
    }
  }
  const missingRepoScope =
    Array.isArray(scopes) && !scopes.includes("repo") && !scopes.includes("public_repo");
  if (missingRepoScope) {
    warnings.push("El token clásico no incluye el permiso 'repo' (necesario para leer/subir cambios).");
  }

  return {
    scopes,
    isFineGrained,
    expiresAt,
    expiresInDays,
    missingRepoScope,
    isExpiringSoon: expiresInDays !== null && expiresInDays <= 7,
    warnings
  };
}

export function resolveOptionalRawToken(token) {
  if (typeof token !== "string") return "";
  // Conservar caracteres de control (ej. trailing \r\n) para que validateCredentialFormat los rechace con ERR_CONTROL_CHARS
  if (token.length > 0 && !CONTROL_CHARS_RE.test(token) && !token.trim()) {
    return "";
  }
  return token;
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

export function saveCachedUserRepositories(repos) {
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

function createRawGithubClient(token) {
  return {
    async request(route, params = {}) {
      const [method, rawPath] = route.split(" ");
      let path = rawPath;
      const bodyPayload = { ...params };
      const externalSignal = bodyPayload.signal || null;
      const onResponseHeaders = typeof bodyPayload.onResponseHeaders === "function" ? bodyPayload.onResponseHeaders : null;
      delete bodyPayload.signal;
      delete bodyPayload.onResponseHeaders;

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
        if (onResponseHeaders && res?.headers) {
          try {
            onResponseHeaders(res.headers);
          } catch {
            // No bloquear la respuesta por inspección de cabeceras
          }
        }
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
 * Crea un cliente REST nativo sobre fetch para GitHub REST API v3 (sin dependencias externas ni CDN).
 * @param {string} token
 */
export async function createGithubClient(token, { requireToken = true } = {}) {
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

          // Un 403 por SSO/SAML de una organización NO invalida el token ni debe sumar al lockout global.
          if (status === 403 && cleanToken && isGithubSsoMessage(lowerMsg)) {
            const scrubbed = sanitizeErrorCause(error, [cleanToken]);
            const safeMsg =
              scrubbed instanceof Error && scrubbed.message
                ? scrubbed.message
                : redactSensitiveTokens(rawMsg || "La organización requiere autorización SSO/SAML.", [cleanToken]);
            const ssoErr = new Error(safeMsg);
            ssoErr.status = 403;
            ssoErr.isSsoRequired = true;
            ssoErr.credentialRejected = false;
            ssoErr.cause = scrubbed;
            throw ssoErr;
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

export async function fetchGithubUser(token, options = null) {
  const client = await createGithubClient(token);
  const reqParams = typeof options?.onResponseHeaders === "function"
    ? { onResponseHeaders: options.onResponseHeaders }
    : {};
  const user = await client.request("GET /user", reqParams);
  if (user?.login) {
    saveCachedGithubUserLogin(user.login);
  }
  return user;
}

/**
 * Comprueba un token con GET /user (GitHub responde 401 "Bad credentials" si es inválido, vencido o revocado).
 * Aplica bloqueo progresivo ante fuerza bruta, validación de formato pre-vuelo y rechazo por huella en sesión.
 * Inspecciona X-OAuth-Scopes y github-authentication-token-expiration para advertir permisos faltantes o vencimiento.
 * @returns {Promise<{ status: "valid", login: string, tokenMeta?: ReturnType<typeof parseGithubTokenMetadata> } | { status: "invalid" | "offline" | "unknown" | "locked", message: string, remainingMs?: number }>}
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
    let tokenMeta = null;
    const user = await fetchGithubUser(fmt.clean, {
      onResponseHeaders(headers) {
        tokenMeta = parseGithubTokenMetadata(headers);
      }
    });
    const result = { status: "valid", login: String(user?.login || "") };
    if (tokenMeta) {
      result.tokenMeta = tokenMeta;
    }
    return result;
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
