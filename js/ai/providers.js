import { createAbortError, isAbortError, toFriendlyNetworkError } from "../net/networkErrors.js";
import {
  AuthLockoutError,
  CONTROL_CHARS_RE,
  CREDENTIALS_UPDATED_EVENT,
  GITHUB_TOKEN_STORAGE_KEY,
  assertNotLockedOut,
  checkAuthLockout,
  clearRejectedTokenInSession,
  computeTokenFingerprint,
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
import { saveCredentialsBackup } from "../storage/workspaceDb.js";

export { isAbortError };

function aiScope(providerId) {
  return `ai:${providerId || "unknown"}`;
}

function getTimerApi() {
  return typeof window !== "undefined" ? window : globalThis;
}

function dispatchStudioWindowEvent(type, detail = undefined) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    const evt =
      typeof CustomEvent === "function"
        ? detail === undefined
          ? new CustomEvent(type)
          : new CustomEvent(type, { detail })
        : detail === undefined
          ? { type }
          : { type, detail };
    window.dispatchEvent(evt);
  } catch {
    // Entorno sin soporte completo de eventos DOM
  }
}

const STORAGE_MODE_KEY = "ide.ai.storageMode";
const ACTIVE_PROVIDER_KEY = "ide.ai.provider";
const CUSTOM_MODEL_PREFIX = "ide.ai.model.";
const KEY_PREFIX = "ide.ai.key.";
const RATE_LIMIT_PREFIX = "ide.ai.rateLimit.";
const LOCAL_USAGE_PREFIX = "ide.ai.localUsage.";
const GH_TOKEN_STORAGE_KEY = GITHUB_TOKEN_STORAGE_KEY;
const GH_REPOS_CACHE_KEY = "ide.github.reposCache";
const GH_USER_CACHE_KEY = "ide.github.userLogin";

const liveSyncedByProvider = new Map();
const liveModelsByProvider = new Map();

const NON_BYTE_STRING_RE = /[^\x00-\xff]/;
const MAX_KEY_BUNDLE_JSON_BYTES = 1024 * 1024;
const MAX_SSE_BUFFER_CHARS = 2 * 1024 * 1024;

function getStorageArea(kind) {
  if (typeof window !== "undefined") {
    try {
      if (window[kind]) return window[kind];
    } catch {
      return null;
    }
  }
  try {
    return kind === "sessionStorage"
      ? typeof sessionStorage !== "undefined"
        ? sessionStorage
        : null
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  } catch {
    return null;
  }
}

export function getProviderModels(providerId) {
  return liveModelsByProvider.get(providerId) || AI_PROVIDERS[providerId]?.models || [];
}

export const PROVIDER_SHORT_NAMES = {
  gemini: "Google Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  mistral: "Mistral"
};

function providerLabel(providerId) {
  return PROVIDER_SHORT_NAMES[providerId] || "el proveedor de IA";
}

/**
 * Catálogo depurado con los 4 proveedores 100% GRATUITOS (sin tarjeta) y con soporte CORS directo en navegador
 * que siguen activos a fines de 2026:
 * - Google Gemini (Gratis): familia 3.x Flash / Flash-Lite + Gemma.
 * - Groq (Gratis): incluye los modelos oficiales abiertos de OpenAI (GPT-OSS 120B y 20B), Llama 4, Qwen 3 y Kimi.
 * - OpenRouter (Gratis): router inteligente openrouter/free + todos los modelos :free vigentes del día.
 * - Mistral / Codestral (Gratis): plan Experiment gratuito con Codestral y Devstral para código.
 *
 * Nota: GitHub Models (models.github.ai) fue dado de baja definitivamente por GitHub el 30 de julio de 2026,
 * por lo que se retiró de la lista de IA (tu token de GitHub sigue funcionando en el botón Repositorio para clonar y hacer commits).
 */
export const AI_PROVIDERS = {
  gemini: {
    id: "gemini",
    name: "Google Gemini (Gratis)",
    protocol: "gemini",
    supportsLiveModels: true,
    keyPlaceholder: "AIzaSy…",
    helpText: "Sincroniza automáticamente los modelos Flash gratuitos activos en tu cuenta y reintenta si hay alta demanda.",
    contextWindow: 1000000,
    freeQuota: "Cuota gratuita por proyecto (Google AI Studio)",
    resetCadence: "Límite por minuto (RPM/TPM) cada 60 s · cuota diaria (RPD) a medianoche PT",
    consoleUrl: "https://aistudio.google.com/usage",
    consoleLabel: "Google AI Studio",
    models: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Recomendado, cuota gratuita)", contextWindow: 1000000 },
      { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite (Rápido, cuota amplia)", contextWindow: 1000000 },
      { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview (Última generación)", contextWindow: 1000000 },
      { id: "gemma-3-27b-it", label: "Gemma 3 27B IT (Abierto, cuota gratuita)", contextWindow: 128000 }
    ]
  },
  groq: {
    id: "groq",
    name: "Groq (GPT-OSS, Llama 3.3 y Qwen 3.8)",
    protocol: "openai",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "gsk_…",
    helpText: "100% gratis sin tarjeta en console.groq.com/keys. Incluye GPT-OSS 120B, Llama 3.3 70B y Qwen 3.8.",
    contextWindow: 128000,
    freeQuota: "30 req/min · Modelos abiertos de producción ultrarrápidos",
    resetCadence: "Tokens/min (TPM) cada 60 s · cuota diaria (RPD/TPD) cada 24 h (en vivo)",
    consoleUrl: "https://console.groq.com/settings/limits",
    consoleLabel: "Consola Groq",
    models: [
      { id: "openai/gpt-oss-120b", label: "OpenAI GPT-OSS 120B (Gratis y ultrarrápido)", contextWindow: 128000 },
      { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile (Potente y gratuito)", contextWindow: 128000 },
      { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Código y razonamiento)", contextWindow: 128000 },
      { id: "openai/gpt-oss-20b", label: "OpenAI GPT-OSS 20B (Instantáneo, cuota amplia)", contextWindow: 128000 },
      { id: "llama-3.1-8b-instant", label: "Llama 3.1 8B Instant (Ultrarrápido)", contextWindow: 128000 }
    ]
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter (Modelos :free Gratis)",
    protocol: "openai",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "sk-or-v1-…",
    helpText: "Gratis sin tarjeta en openrouter.ai/keys. El modo Auto-Router elige siempre un modelo :free activo.",
    contextWindow: 16000,
    freeQuota: "20 req/min · Modelos :free rotativos sin tarjeta",
    resetCadence: "20 req/min · cuota diaria de modelos :free a las 00:00 UTC",
    consoleUrl: "https://openrouter.ai/settings/keys",
    consoleLabel: "Panel OpenRouter",
    models: [
      { id: "openrouter/free", label: "Auto-Router Gratis (Elige un modelo :free activo)", contextWindow: 16000 },
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "NVIDIA Nemotron 3 Ultra (:free)", contextWindow: 32000 },
      { id: "baidu/ernie-5.5-flash-preview:free", label: "Baidu ERNIE 5.5 Flash Preview (:free, código)", contextWindow: 32000 },
      { id: "google/gemma-4-31b-it:free", label: "Google Gemma 4 31B (:free)", contextWindow: 16000 },
      { id: "cohere/north-mini-code:free", label: "Cohere North Mini Code (:free)", contextWindow: 16000 }
    ]
  },
  mistral: {
    id: "mistral",
    name: "Mistral / Codestral (Plan Gratis)",
    protocol: "openai",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "Clave de console.mistral.ai…",
    helpText: "Gratis activando el plan Experiment (sin tarjeta) en console.mistral.ai.",
    contextWindow: 32000,
    freeQuota: "1 req/seg · Plan Experiment gratis",
    resetCadence: "1 req/seg · cuota mensual del plan Experiment",
    consoleUrl: "https://console.mistral.ai/usage",
    consoleLabel: "Consola Mistral",
    models: [
      { id: "codestral-latest", label: "Codestral (Especialista en código)", contextWindow: 32000 },
      { id: "devstral-small-latest", label: "Devstral Small (Agente de programación)", contextWindow: 32000 },
      { id: "mistral-small-latest", label: "Mistral Small 4 (Rápido, razonamiento y código)", contextWindow: 32000 }
    ]
  }
};

/**
 * Devuelve la capacidad máxima de tokens de contexto del modelo activo o del proveedor.
 * @param {string} providerId
 * @param {string} [modelId]
 * @returns {number}
 */
export function getModelContextWindow(providerId, modelId) {
  const provider = Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null;
  if (!provider) return 16000;
  if (modelId) {
    const models = getProviderModels(providerId);
    const found = models.find((m) => m.id === modelId);
    const preset = provider.models?.find((m) => m.id === modelId);
    const ctxWin = found?.contextWindow || preset?.contextWindow;
    if (ctxWin) return ctxWin;
  }
  return provider.contextWindow || 16000;
}

function isFreeActiveGoogleModelId(id) {
  const lower = String(id || "").toLowerCase();
  if (!lower.startsWith("gemini-") && !lower.startsWith("gemma-")) {
    return false;
  }
  const retiredOrPaidOrSpecial = [
    "1.0",
    "1.5",
    "2.0",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "argon",
    "carbon",
    "-pro",
    "ultra",
    "tts",
    "audio",
    "transcribe",
    "-live",
    "image",
    "imagen",
    "veo",
    "embedding",
    "aqa",
    "robotics",
    "computer-use",
    "thinking-exp"
  ];
  for (const token of retiredOrPaidOrSpecial) {
    if (lower.includes(token)) {
      return false;
    }
  }
  return lower.includes("flash") || lower.startsWith("gemma-");
}

function isActiveGroqChatModelId(id) {
  const lower = String(id || "").toLowerCase();
  const excluded = [
    "whisper",
    "tts",
    "orpheus",
    "guard",
    "safeguard",
    "embedding"
  ];
  return !excluded.some((token) => lower.includes(token));
}

export function getKeyStorageMode() {
  try {
    const local = getStorageArea("localStorage");
    const mode = local?.getItem(STORAGE_MODE_KEY);
    return mode === "session" ? "session" : "local";
  } catch {
    return "session";
  }
}

export function setKeyStorageMode(nextMode) {
  const normalizedMode = nextMode === "session" ? "session" : "local";
  try {
    const local = getStorageArea("localStorage");
    const session = getStorageArea("sessionStorage");
    local?.setItem(STORAGE_MODE_KEY, normalizedMode);
    const toSession = normalizedMode === "session";
    const toStore = toSession ? session : local;
    const fromStore = toSession ? local : session;

    const credentialKeys = [
      ...Object.keys(AI_PROVIDERS).map((id) => `${KEY_PREFIX}${id}`),
      ...Object.keys(AI_PROVIDERS).map((id) => `${RATE_LIMIT_PREFIX}${id}`),
      ...Object.keys(AI_PROVIDERS).map((id) => `${LOCAL_USAGE_PREFIX}${id}`),
      GH_TOKEN_STORAGE_KEY,
      GH_REPOS_CACHE_KEY,
      GH_USER_CACHE_KEY
    ];
    for (const k of credentialKeys) {
      const val = fromStore?.getItem(k);
      if (val) {
        toStore?.setItem(k, val);
      }
      fromStore?.removeItem(k);
      if (toSession) {
        local?.removeItem(k);
      }
    }
    let purgePromise = Promise.resolve();
    if (toSession) {
      liveSyncedByProvider.clear();
      purgePromise = Promise.resolve(saveCredentialsBackup("")).catch(() => {});
    }
    notifyCredentialsUpdated();
    return purgePromise;
  } catch {
    // Entorno restringido
    return Promise.resolve();
  }
}

function getGithubPatFromActiveMode() {
  const mode = getKeyStorageMode();
  if (mode === "session") {
    return getStorageArea("sessionStorage")?.getItem(GH_TOKEN_STORAGE_KEY) || "";
  }
  return (
    getStorageArea("localStorage")?.getItem(GH_TOKEN_STORAGE_KEY) ||
    getStorageArea("sessionStorage")?.getItem(GH_TOKEN_STORAGE_KEY) ||
    ""
  );
}

export function getApiKey(providerId) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) {
    return "";
  }
  const k = `${KEY_PREFIX}${providerId}`;
  try {
    if (getKeyStorageMode() === "session") {
      return getStorageArea("sessionStorage")?.getItem(k) || "";
    }
    return getStorageArea("sessionStorage")?.getItem(k) || getStorageArea("localStorage")?.getItem(k) || "";
  } catch {
    return "";
  }
}

export function notifyCredentialsUpdated() {
  dispatchStudioWindowEvent(CREDENTIALS_UPDATED_EVENT);
}

export function saveApiKey(providerId, apiKey) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) {
    return;
  }
  const k = `${KEY_PREFIX}${providerId}`;
  const raw = String(apiKey || "");
  if (CONTROL_CHARS_RE.test(raw) || NON_BYTE_STRING_RE.test(raw)) {
    return;
  }
  const trimmed = raw.trim();
  liveSyncedByProvider.delete(providerId);
  writeRawQuotaRecord(providerId, null);
  writeRawLocalUsageRecord(providerId, null);
  if (providerId !== "openrouter") {
    liveModelsByProvider.delete(providerId);
  }
  try {
    const local = getStorageArea("localStorage");
    const session = getStorageArea("sessionStorage");
    local?.removeItem(k);
    session?.removeItem(k);
    if (trimmed) {
      const target = getKeyStorageMode() === "session" ? session : local;
      target?.setItem(k, trimmed);
    }
    notifyQuotaUpdated(providerId);
    notifyCredentialsUpdated();
  } catch {
    // Entorno restringido
  }
}

export function clearApiKey(providerId) {
  saveApiKey(providerId, "");
}

export function exportKeysBundle() {
  const bundle = {};
  for (const id of Object.keys(AI_PROVIDERS)) {
    const val = getApiKey(id);
    if (val) {
      bundle[id] = val;
    }
  }
  try {
    const ghToken = getGithubPatFromActiveMode();
    if (ghToken) {
      bundle.githubPat = ghToken;
    }
    const currentProvider = getSavedProviderId();
    if (currentProvider) {
      bundle.activeProvider = currentProvider;
    }
  } catch {
    // Ignorar
  }
  return JSON.stringify(bundle);
}

export function getSyncCredentialsBackupPayload() {
  return getKeyStorageMode() === "session" || !hasStoredCredentials()
    ? ""
    : exportKeysBundle();
}

/**
 * Sincroniza de forma segura el respaldo persistente de credenciales en IndexedDB
 * (o lo borra si el modo activo es "session" o no quedan credenciales).
 */
export function syncCredentialsBackup() {
  try {
    return Promise.resolve(saveCredentialsBackup(getSyncCredentialsBackupPayload())).catch(() => {});
  } catch {
    // Entorno restringido o sin soporte de IndexedDB
    return Promise.resolve();
  }
}

function isValidImportedSecretString(raw) {
  if (typeof raw !== "string" || CONTROL_CHARS_RE.test(raw) || NON_BYTE_STRING_RE.test(raw)) {
    return false;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 512 && !/\s/.test(trimmed);
}

export function importKeysBundle(rawJson, options = null) {
  if (typeof rawJson !== "string" || rawJson.length > MAX_KEY_BUNDLE_JSON_BYTES) {
    throw new Error("Formato de claves inválido.");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Formato de claves inválido.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Formato de claves inválido.");
  }
  if (Array.isArray(parsed)) {
    return 0;
  }

  const recordRejected = (provider, reason, code = "ERR_INVALID_FORMAT") => {
    const entry = { provider, reason, code };
    if (Array.isArray(options?.rejected)) {
      options.rejected.push(entry);
    }
    if (typeof options?.onRejected === "function") {
      options.onRejected(entry);
    }
  };

  let count = 0;
  for (const id of Object.keys(AI_PROVIDERS)) {
    if (!Object.hasOwn(parsed, id)) continue;
    const rawVal = parsed[id];
    if (typeof rawVal !== "string" || !rawVal.trim()) continue;
    if (!isValidImportedSecretString(rawVal)) {
      recordRejected(id, "La credencial contiene caracteres de control, espacios o excede la longitud permitida.");
      continue;
    }
    const fmt = validateCredentialFormat(id, rawVal);
    if (!fmt.valid) {
      recordRejected(id, fmt.reason || "Formato de API Key inválido.", fmt.code || "ERR_INVALID_FORMAT");
      continue;
    }
    saveApiKey(id, fmt.clean || rawVal.trim());
    count += 1;
  }

  const ghVal =
    (Object.hasOwn(parsed, "githubPat") && parsed.githubPat) ||
    (Object.hasOwn(parsed, "github") && parsed.github) ||
    (Object.hasOwn(parsed, "ghToken") && parsed.ghToken) ||
    (Object.hasOwn(parsed, "token") && parsed.token) ||
    null;
  if (typeof ghVal === "string" && ghVal.trim()) {
    if (!isValidImportedSecretString(ghVal)) {
      recordRejected("github", "El token de GitHub contiene caracteres de control, espacios o excede la longitud permitida.");
    } else {
      const fmt = validateCredentialFormat("github", ghVal);
      if (!fmt.valid) {
        recordRejected("github", fmt.reason || "Formato de token de GitHub inválido.", fmt.code || "ERR_INVALID_FORMAT");
      } else {
        try {
          const cleanPat = fmt.clean || ghVal.trim();
          const local = getStorageArea("localStorage");
          const session = getStorageArea("sessionStorage");
          local?.removeItem(GH_TOKEN_STORAGE_KEY);
          session?.removeItem(GH_TOKEN_STORAGE_KEY);
          local?.removeItem(GH_REPOS_CACHE_KEY);
          session?.removeItem(GH_REPOS_CACHE_KEY);
          local?.removeItem(GH_USER_CACHE_KEY);
          session?.removeItem(GH_USER_CACHE_KEY);
          const target = getKeyStorageMode() === "session" ? session : local;
          target?.setItem(GH_TOKEN_STORAGE_KEY, cleanPat);
          count += 1;
        } catch {
          // Ignorar
        }
      }
    }
  }
  if (typeof parsed.activeProvider === "string" && Object.hasOwn(AI_PROVIDERS, parsed.activeProvider)) {
    saveProviderId(parsed.activeProvider);
  }
  if (count > 0) {
    notifyCredentialsUpdated();
  }
  return count;
}

export function hasStoredCredentials() {
  try {
    for (const id of Object.keys(AI_PROVIDERS)) {
      if (getApiKey(id)) return true;
    }
    const ghToken = getGithubPatFromActiveMode();
    return Boolean(ghToken && ghToken.trim());
  } catch {
    return false;
  }
}

export function getSavedProviderId() {
  try {
    const local = getStorageArea("localStorage");
    const saved = local?.getItem(ACTIVE_PROVIDER_KEY);
    if (saved && Object.hasOwn(AI_PROVIDERS, saved)) {
      return saved;
    }
    if (saved) {
      local?.setItem(ACTIVE_PROVIDER_KEY, "gemini");
    }
    return "gemini";
  } catch {
    return "gemini";
  }
}

export function saveProviderId(providerId) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) return;
  try {
    getStorageArea("localStorage")?.setItem(ACTIVE_PROVIDER_KEY, providerId);
  } catch {
    // Ignorar
  }
}

export function getSavedModel(providerId) {
  const provider = Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : AI_PROVIDERS.gemini;
  const fallbackModel = getProviderModels(provider.id)[0]?.id || provider.models[0].id;
  try {
    const local = getStorageArea("localStorage");
    const saved = local?.getItem(`${CUSTOM_MODEL_PREFIX}${provider.id}`);
    if (saved) {
      if (provider.id === "gemini" && !isFreeActiveGoogleModelId(saved)) {
        local?.setItem(`${CUSTOM_MODEL_PREFIX}${provider.id}`, fallbackModel);
        return fallbackModel;
      }
      if (provider.id === "groq" && !isActiveGroqChatModelId(saved)) {
        local?.setItem(`${CUSTOM_MODEL_PREFIX}${provider.id}`, fallbackModel);
        return fallbackModel;
      }
      return saved;
    }
    return fallbackModel;
  } catch {
    return fallbackModel;
  }
}

export function saveModel(providerId, modelId) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) return;
  try {
    getStorageArea("localStorage")?.setItem(`${CUSTOM_MODEL_PREFIX}${providerId}`, String(modelId || "").trim());
  } catch {
    // Ignorar
  }
}

const MAX_TRACKED_RESET_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const QUOTA_RESET_NOTICE_TTL_MS = 5 * 60 * 1000;
const QUOTA_WARNING_THRESHOLD_PCT = 20;
const MAX_RATE_LIMIT_HEADER_LEN = 128;
const MAX_QUOTA_COUNT = 1_000_000_000_000;
const MAX_OPENROUTER_USD = 1_000_000;
const MAX_OPENROUTER_RESET_LEN = 64;
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function getUtcDayKey(nowMs) {
  try {
    return new Date(nowMs).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function getQuotaStorageArea() {
  return getStorageArea(getKeyStorageMode() === "session" ? "sessionStorage" : "localStorage");
}

function notifyQuotaUpdated(providerId) {
  dispatchStudioWindowEvent("studio-quota-updated", { providerId });
}

/**
 * Parsea encabezados de tiempo de restablecimiento de cuota (`x-ratelimit-reset-*` estilo Groq/OpenAI
 * como "14h23m12s", "2m59.56s", "7.66s", "500ms", "250µs", segundos numéricos `retry-after`, o fecha HTTP/ISO)
 * devolviendo milisegundos restantes (> 0) o 0 si no es válido.
 * @param {string | number | null | undefined} rawValue
 * @param {number} [nowMs=Date.now()]
 * @returns {number}
 */
export function parseRateLimitResetDurationMs(rawValue, nowMs = Date.now()) {
  if (rawValue == null) return 0;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const raw = String(rawValue).trim();
  if (!raw || raw.length > MAX_RATE_LIMIT_HEADER_LEN) return 0;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    // Epoch en segundos (Unix timestamp futuro > 1e9) vs duración en segundos
    if (num > 1_000_000_000) {
      const targetMs = num > 1_000_000_000_000 ? num : num * 1000;
      const diff = targetMs - safeNow;
      return diff > 0 ? Math.min(Math.round(diff), MAX_TRACKED_RESET_WINDOW_MS) : 0;
    }
    return Math.min(Math.round(num * 1000), MAX_TRACKED_RESET_WINDOW_MS);
  }

  let totalMs = 0;
  let matchedDuration = false;
  const tokenRe = /(\d+(?:\.\d+)?)(ms|us|µs|μs|ns|d|h|m|s)/gi;
  let m;
  let consumed = "";
  while ((m = tokenRe.exec(raw)) !== null) {
    matchedDuration = true;
    consumed += m[0];
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val) || val < 0) continue;
    if (unit === "ns") totalMs += val / 1_000_000;
    else if (unit === "us" || unit === "µs" || unit === "μs") totalMs += val / 1000;
    else if (unit === "ms") totalMs += val;
    else if (unit === "s") totalMs += val * 1000;
    else if (unit === "m") totalMs += val * 60_000;
    else if (unit === "h") totalMs += val * 3_600_000;
    else if (unit === "d") totalMs += val * 86_400_000;
  }
  if (matchedDuration && consumed.length === raw.replace(/\s+/g, "").length) {
    return totalMs > 0 ? Math.min(Math.max(1, Math.round(totalMs)), MAX_TRACKED_RESET_WINDOW_MS) : 0;
  }

  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - safeNow;
    return diff > 0 ? Math.min(Math.round(diff), MAX_TRACKED_RESET_WINDOW_MS) : 0;
  }
  return 0;
}

function readHeaderSafe(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

function parseNonNegInt(val) {
  if (val == null || typeof val === "object" || String(val).trim() === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 && n <= MAX_QUOTA_COUNT ? Math.floor(n) : null;
}

function isPlainRecordObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeStoredCount(val) {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > MAX_QUOTA_COUNT) {
    return null;
  }
  return Math.floor(val);
}

function sanitizeStoredTimestamp(val, maxTs) {
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  const floored = Math.floor(val);
  const clamped = Math.min(floored, maxTs);
  return Number.isFinite(clamped) && clamped > 0 ? clamped : null;
}

function sanitizeStoredUsd(val) {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > MAX_OPENROUTER_USD) {
    return null;
  }
  return val;
}

function sanitizeQuotaRecord(raw, nowMs = Date.now()) {
  if (!isPlainRecordObject(raw)) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const maxResetTs = safeNow + MAX_TRACKED_RESET_WINDOW_MS;
  const maxNoticeTs = safeNow + QUOTA_RESET_NOTICE_TTL_MS;
  const maxPastTs = safeNow + 60_000;

  const clean = {};
  let hasAny = false;

  const assignCount = (key) => {
    if (!Object.hasOwn(raw, key)) return;
    const v = sanitizeStoredCount(raw[key]);
    if (v !== null) {
      clean[key] = v;
      hasAny = true;
    }
  };

  const assignTs = (key, maxTs) => {
    if (!Object.hasOwn(raw, key)) return;
    const v = sanitizeStoredTimestamp(raw[key], maxTs);
    if (v !== null) {
      clean[key] = v;
      hasAny = true;
    }
  };

  assignCount("limitRequests");
  assignCount("remainingRequests");
  assignCount("limitTokens");
  assignCount("remainingTokens");

  assignTs("retryAfterAt", maxResetTs);
  assignTs("resetTokensAt", maxResetTs);
  assignTs("resetRequestsAt", maxResetTs);
  assignTs("lastResetAt", maxPastTs);
  assignTs("lastResetNoticeUntil", maxNoticeTs);
  assignTs("updatedAt", maxPastTs);

  if (Object.hasOwn(raw, "openRouterUsage") && isPlainRecordObject(raw.openRouterUsage)) {
    const src = raw.openRouterUsage;
    const limit = Object.hasOwn(src, "limit") ? sanitizeStoredUsd(src.limit) : null;
    const limitRemaining = Object.hasOwn(src, "limitRemaining") ? sanitizeStoredUsd(src.limitRemaining) : null;
    const usageDaily = Object.hasOwn(src, "usageDaily") ? sanitizeStoredUsd(src.usageDaily) : null;
    const limitReset =
      Object.hasOwn(src, "limitReset") && typeof src.limitReset === "string"
        ? src.limitReset.trim().slice(0, MAX_OPENROUTER_RESET_LEN) || null
        : null;
    const usageDayUtc =
      Object.hasOwn(src, "usageDayUtc") && typeof src.usageDayUtc === "string" && UTC_DAY_RE.test(src.usageDayUtc)
        ? src.usageDayUtc
        : null;
    if (limit !== null || limitRemaining !== null || usageDaily !== null) {
      clean.openRouterUsage = { limit, limitRemaining, usageDaily, limitReset, usageDayUtc };
      hasAny = true;
    }
  }

  return hasAny ? clean : null;
}

function readProviderScopedRecord(prefix, providerId, sanitizer, nowMs = Date.now()) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) return null;
  try {
    const raw = getQuotaStorageArea()?.getItem(`${prefix}${providerId}`);
    if (!raw) return null;
    return sanitizer(JSON.parse(raw), nowMs);
  } catch {
    return null;
  }
}

function writeProviderScopedRecord(prefix, providerId, record) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) return;
  const key = `${prefix}${providerId}`;
  try {
    const local = getStorageArea("localStorage");
    const session = getStorageArea("sessionStorage");
    if (!record) {
      local?.removeItem(key);
      session?.removeItem(key);
      return;
    }
    const target = getQuotaStorageArea();
    if (!target) return;
    target.setItem(key, JSON.stringify(record));
    if (getKeyStorageMode() === "session") {
      local?.removeItem(key);
    }
  } catch {
    // Entorno restringido
  }
}

function readRawQuotaRecord(providerId, nowMs = Date.now()) {
  return readProviderScopedRecord(RATE_LIMIT_PREFIX, providerId, sanitizeQuotaRecord, nowMs);
}

function writeRawQuotaRecord(providerId, record) {
  writeProviderScopedRecord(RATE_LIMIT_PREFIX, providerId, record);
}

function extractRetryDelayMsFromError(extraOptions, nowMs) {
  if (!extraOptions || typeof extraOptions !== "object") return 0;
  const body = extraOptions.errorBody;
  if (body && typeof body === "object") {
    const details = body?.error?.details;
    if (Array.isArray(details)) {
      for (const item of details) {
        if (item && typeof item === "object" && item.retryDelay != null) {
          const ms = parseRateLimitResetDurationMs(item.retryDelay, nowMs);
          if (ms > 0) return ms;
        }
      }
    }
    const metaReset =
      body?.error?.metadata?.headers?.["X-RateLimit-Reset"] ??
      body?.error?.metadata?.headers?.["x-ratelimit-reset"];
    if (metaReset != null) {
      const ms = parseRateLimitResetDurationMs(metaReset, nowMs);
      if (ms > 0) return ms;
    }
  }
  const msg = String(extraOptions.errorMessage || body?.error?.message || body?.message || "");
  if (msg) {
    const match = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?)/i);
    if (match) {
      const unitRaw = match[2].toLowerCase();
      const unit = unitRaw.startsWith("ms") || unitRaw.startsWith("milli")
        ? "ms"
        : unitRaw.startsWith("h")
          ? "h"
          : unitRaw.startsWith("m")
            ? "m"
            : "s";
      const ms = parseRateLimitResetDurationMs(`${match[1]}${unit}`, nowMs);
      if (ms > 0) return ms;
    }
  }
  return 0;
}

/**
 * Registra cabeceras reales de rate-limit (`x-ratelimit-*`, `retry-after`), variantes de Mistral,
 * `retryDelay` en JSON de Gemini o datos de OpenRouter `/key` para mostrar consumo real
 * y fecha exacta de restablecimiento automático en Configuración → Modelos.
 */
export function recordProviderRateLimitFromResponse(
  providerId,
  res,
  openRouterKeyData = null,
  nowMs = Date.now(),
  extraOptions = null
) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId) || !res) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();

  const headers = res.headers;
  const limitReq =
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-requests")) ??
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-req-minute"));
  const remReq =
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-requests")) ??
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-req-minute"));
  const resetReqMs = parseRateLimitResetDurationMs(
    readHeaderSafe(headers, "x-ratelimit-reset-requests") ??
      readHeaderSafe(headers, "x-ratelimit-reset-req-minute") ??
      readHeaderSafe(headers, "x-ratelimit-reset"),
    safeNow
  );

  const stdLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens"));
  const stdRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens"));
  const minLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens-minute"));
  const minRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens-minute"));
  const monLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens-month"));
  const monRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens-month"));

  let limitTok = stdLimitTok;
  let remTok = stdRemTok;
  let usedMonthlyTok = false;
  if (limitTok === null && remTok === null) {
    if (monLimitTok !== null && monRemTok === 0) {
      limitTok = monLimitTok;
      remTok = monRemTok;
      usedMonthlyTok = true;
    } else if (minLimitTok !== null || minRemTok !== null) {
      limitTok = minLimitTok;
      remTok = minRemTok;
    } else if (monLimitTok !== null || monRemTok !== null) {
      limitTok = monLimitTok;
      remTok = monRemTok;
      usedMonthlyTok = true;
    }
  }

  const resetTokMs = parseRateLimitResetDurationMs(
    readHeaderSafe(headers, "x-ratelimit-reset-tokens") ??
      (usedMonthlyTok
        ? readHeaderSafe(headers, "x-ratelimit-reset-tokens-month") ??
          readHeaderSafe(headers, "x-ratelimit-reset-tokens-minute")
        : readHeaderSafe(headers, "x-ratelimit-reset-tokens-minute") ??
          readHeaderSafe(headers, "x-ratelimit-reset-tokens-month")),
    safeNow
  );

  const retryAfterHeaderMs = parseRateLimitResetDurationMs(readHeaderSafe(headers, "retry-after"), safeNow);
  const retryDelayBodyMs = res.status === 429 ? extractRetryDelayMsFromError(extraOptions, safeNow) : 0;
  const retryAfterMs = retryAfterHeaderMs || retryDelayBodyMs;

  const orData =
    openRouterKeyData?.data && isPlainRecordObject(openRouterKeyData.data) ? openRouterKeyData.data : null;
  const orLimit = orData ? sanitizeStoredUsd(orData.limit) : null;
  const orRemaining = orData ? sanitizeStoredUsd(orData.limit_remaining) : null;
  const orDaily = orData ? sanitizeStoredUsd(orData.usage_daily) : null;
  const hasOrUsage = orLimit !== null || orRemaining !== null || orDaily !== null;

  const hasRateHeaders =
    limitReq !== null ||
    remReq !== null ||
    resetReqMs > 0 ||
    limitTok !== null ||
    remTok !== null ||
    resetTokMs > 0 ||
    retryAfterMs > 0 ||
    res.status === 429;

  const prev = readRawQuotaRecord(providerId, safeNow);

  if (!hasRateHeaders && !hasOrUsage) {
    // Una respuesta exitosa (p. ej. fallback a otro modelo o verificación OK) limpia cualquier bloqueo 429 previo
    if (res.ok && prev && (prev.retryAfterAt || prev.lastResetNoticeUntil)) {
      const cleaned = { ...prev, updatedAt: safeNow };
      delete cleaned.retryAfterAt;
      delete cleaned.lastResetNoticeUntil;
      delete cleaned.lastResetAt;
      const stillHasData = Boolean(
        cleaned.resetTokensAt ||
          cleaned.resetRequestsAt ||
          cleaned.remainingTokens != null ||
          cleaned.remainingRequests != null ||
          cleaned.openRouterUsage
      );
      writeRawQuotaRecord(providerId, stillHasData ? cleaned : null);
      notifyQuotaUpdated(providerId);
      return stillHasData ? cleaned : null;
    }
    return null;
  }

  const next = { ...(prev || {}), updatedAt: safeNow };
  delete next.lastResetNoticeUntil;
  delete next.lastResetAt;

  if (limitReq !== null) next.limitRequests = limitReq;
  if (remReq !== null) next.remainingRequests = remReq;
  if (resetReqMs > 0) {
    next.resetRequestsAt = safeNow + resetReqMs;
  } else if (remReq !== null && limitReq !== null && remReq < limitReq && !(next.resetRequestsAt > safeNow)) {
    // Ventana por defecto si el proveedor no incluyó cabecera de reset
    const isMistralMinute = readHeaderSafe(headers, "x-ratelimit-limit-req-minute") != null;
    next.resetRequestsAt = safeNow + (isMistralMinute ? 60_000 : 24 * 3_600_000);
  }

  if (limitTok !== null) next.limitTokens = limitTok;
  if (remTok !== null) next.remainingTokens = remTok;
  if (resetTokMs > 0) {
    next.resetTokensAt = safeNow + resetTokMs;
  } else if (remTok !== null && limitTok !== null && remTok < limitTok && !(next.resetTokensAt > safeNow)) {
    next.resetTokensAt = safeNow + (usedMonthlyTok ? 24 * 3_600_000 : 60_000);
  }

  if (res.status === 429) {
    const fallbackMs = retryAfterMs || resetTokMs || resetReqMs || 60_000;
    next.retryAfterAt = safeNow + fallbackMs;
  } else if (retryAfterMs > 0) {
    next.retryAfterAt = safeNow + retryAfterMs;
  } else if (res.ok && next.retryAfterAt) {
    delete next.retryAfterAt;
  }

  if (hasOrUsage) {
    next.openRouterUsage = {
      limit: orLimit,
      limitRemaining: orRemaining,
      usageDaily: orDaily,
      limitReset:
        typeof orData.limit_reset === "string"
          ? orData.limit_reset.trim().slice(0, MAX_OPENROUTER_RESET_LEN) || null
          : null,
      usageDayUtc: getUtcDayKey(safeNow)
    };
  }

  writeRawQuotaRecord(providerId, next);
  notifyQuotaUpdated(providerId);
  return next;
}

const PACIFIC_TIMEZONE = "America/Los_Angeles";
const ROLLING_24H_MS = 24 * 3_600_000;

function extractZonedParts(epochMs, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour || 0;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute || 0,
    second: map.second || 0
  };
}

function getNextMidnightInTimeZone(nowMs, timeZone) {
  try {
    const cur = extractZonedParts(nowMs, timeZone);
    if (!Number.isFinite(cur.year) || !Number.isFinite(cur.month) || !Number.isFinite(cur.day)) {
      throw new Error("invalid zoned parts");
    }
    const periodKey = `${String(cur.year).padStart(4, "0")}-${String(cur.month).padStart(2, "0")}-${String(cur.day).padStart(2, "0")}`;
    const tomorrowUtc = new Date(Date.UTC(cur.year, cur.month - 1, cur.day + 1, 0, 0, 0));
    const ty = tomorrowUtc.getUTCFullYear();
    const tm = tomorrowUtc.getUTCMonth() + 1;
    const td = tomorrowUtc.getUTCDate();
    const targetWallMs = Date.UTC(ty, tm - 1, td, 0, 0, 0);

    let guess = Date.UTC(ty, tm - 1, td, 8, 0, 0);
    for (let i = 0; i < 3; i += 1) {
      const gp = extractZonedParts(guess, timeZone);
      const guessWallMs = Date.UTC(gp.year, gp.month - 1, gp.day, gp.hour, gp.minute, gp.second);
      const diff = targetWallMs - guessWallMs;
      if (diff === 0) break;
      guess += diff;
    }
    return { resetAt: guess, periodKey };
  } catch {
    // Respaldo estándar UTC-8 si Intl no soporta la zona horaria IANA
    const shifted = new Date(nowMs - 8 * 3_600_000);
    const y = shifted.getUTCFullYear();
    const m = shifted.getUTCMonth() + 1;
    const d = shifted.getUTCDate();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const resetAt = Date.UTC(y, m - 1, d + 1, 8, 0, 0);
    return { resetAt, periodKey };
  }
}

/**
 * Calcula el próximo horario oficial de restablecimiento (en epoch UTC absoluto) para cada proveedor.
 * Al formatearlo luego con `Date` sin zona horaria fija, se adapta automáticamente a la ubicación/zona del dispositivo.
 * @param {string} providerId
 * @param {number} [nowMs=Date.now()]
 */
export function getNextOfficialQuotaResetAt(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const d = new Date(safeNow);

  if (providerId === "gemini") {
    const { resetAt, periodKey } = getNextMidnightInTimeZone(safeNow, PACIFIC_TIMEZONE);
    return { resetAt, periodKey, periodLabel: "hoy", resetKind: "daily" };
  }
  if (providerId === "openrouter") {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return {
      resetAt: Date.UTC(y, m, day + 1, 0, 0, 0),
      periodKey,
      periodLabel: "hoy",
      resetKind: "daily"
    };
  }
  if (providerId === "mistral") {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`;
    return {
      resetAt: Date.UTC(y, m + 1, 1, 0, 0, 0),
      periodKey,
      periodLabel: "este mes",
      resetKind: "monthly"
    };
  }
  if (providerId === "groq") {
    return {
      resetAt: null,
      periodKey: "",
      periodLabel: "últimas 24 h",
      resetKind: "rolling24h"
    };
  }
  return { resetAt: null, periodKey: "", periodLabel: "hoy", resetKind: "none" };
}

function sanitizeLocalUsageRecord(raw, nowMs = Date.now()) {
  if (!isPlainRecordObject(raw)) return null;
  const maxTs = (Number.isFinite(nowMs) ? nowMs : Date.now()) + MAX_TRACKED_RESET_WINDOW_MS;
  const requests = Object.hasOwn(raw, "requests") ? sanitizeStoredCount(raw.requests) : null;
  const tokens = Object.hasOwn(raw, "tokens") ? sanitizeStoredCount(raw.tokens) : null;
  const periodResetAt = Object.hasOwn(raw, "periodResetAt") ? sanitizeStoredTimestamp(raw.periodResetAt, maxTs) : null;
  const updatedAt = Object.hasOwn(raw, "updatedAt") ? sanitizeStoredTimestamp(raw.updatedAt, maxTs) : null;
  const periodKey =
    Object.hasOwn(raw, "periodKey") && typeof raw.periodKey === "string"
      ? raw.periodKey.trim().slice(0, 32)
      : "";
  if (requests === null && tokens === null) return null;
  return {
    requests: requests ?? 0,
    tokens: tokens ?? 0,
    periodKey,
    periodResetAt,
    updatedAt: updatedAt ?? 0
  };
}

function readRawLocalUsageRecord(providerId, nowMs = Date.now()) {
  return readProviderScopedRecord(LOCAL_USAGE_PREFIX, providerId, sanitizeLocalUsageRecord, nowMs);
}

function writeRawLocalUsageRecord(providerId, record) {
  writeProviderScopedRecord(LOCAL_USAGE_PREFIX, providerId, record);
}

/**
 * Registra el consumo real en este dispositivo (consultas y tokens) y lo reinicia automáticamente
 * cuando cambia el período oficial del proveedor.
 */
export function recordProviderLocalUsage(
  providerId,
  { promptTokens = 0, completionTokens = 0, totalTokens = 0, estimatedChars = 0 } = {},
  nowMs = Date.now()
) {
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);

  const safeTotal = parseNonNegInt(totalTokens) || 0;
  const safePrompt = parseNonNegInt(promptTokens) || 0;
  const safeComp = parseNonNegInt(completionTokens) || 0;
  const safeChars = parseNonNegInt(estimatedChars) || 0;
  const addedTokens =
    safeTotal > 0
      ? safeTotal
      : safePrompt + safeComp > 0
        ? safePrompt + safeComp
        : safeChars > 0
          ? Math.max(1, Math.ceil(safeChars / 4))
          : 0;

  const prev = readRawLocalUsageRecord(providerId, safeNow);
  const expired =
    !prev ||
    (prev.periodResetAt && prev.periodResetAt <= safeNow) ||
    (schedule.periodKey && prev.periodKey && prev.periodKey !== schedule.periodKey);

  const nextResetAt =
    schedule.resetAt ||
    (!expired && prev?.periodResetAt && prev.periodResetAt > safeNow
      ? prev.periodResetAt
      : safeNow + ROLLING_24H_MS);

  const next = {
    requests: Math.min(MAX_QUOTA_COUNT, (expired ? 0 : prev.requests) + 1),
    tokens: Math.min(MAX_QUOTA_COUNT, (expired ? 0 : prev.tokens) + addedTokens),
    periodKey: schedule.periodKey || "",
    periodResetAt: nextResetAt,
    updatedAt: safeNow
  };

  writeRawLocalUsageRecord(providerId, next);
  notifyQuotaUpdated(providerId);
  return {
    ...next,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind
  };
}

/**
 * Devuelve el consumo acumulado en este dispositivo para el período vigente del proveedor,
 * limpiándolo automáticamente si ya se cumplió el horario de reinicio.
 */
export function getProviderLocalUsage(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);
  const emptyUsage = (periodKey, periodResetAt) => ({
    requests: 0,
    tokens: 0,
    periodKey,
    periodResetAt,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind,
    updatedAt: 0
  });
  if (!Object.hasOwn(AI_PROVIDERS, providerId)) {
    return emptyUsage("", null);
  }
  const prev = readRawLocalUsageRecord(providerId, safeNow);
  const expired =
    prev &&
    ((prev.periodResetAt && prev.periodResetAt <= safeNow) ||
      (schedule.periodKey && prev.periodKey && prev.periodKey !== schedule.periodKey));
  if (expired) {
    writeRawLocalUsageRecord(providerId, null);
  }
  if (!prev || expired) {
    return emptyUsage(schedule.periodKey, schedule.resetAt);
  }
  return {
    requests: prev.requests,
    tokens: prev.tokens,
    periodKey: prev.periodKey || schedule.periodKey,
    periodResetAt: prev.periodResetAt || schedule.resetAt,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind,
    updatedAt: prev.updatedAt || 0
  };
}

/**
 * Formatea una marca temporal de restablecimiento de cuota en texto legible en español
 * usando dinámicamente la zona horaria local del dispositivo (sin zona horaria fija).
 * @param {number} resetAt
 * @param {number} [nowMs=Date.now()]
 * @returns {string}
 */
export function formatQuotaResetLabel(resetAt, nowMs = Date.now()) {
  if (!Number.isFinite(resetAt) || resetAt <= 0 || !Number.isFinite(nowMs)) return "";
  const remainingMs = resetAt - nowMs;
  if (remainingMs <= 0) {
    return "Cuota restablecida";
  }

  const totalSec = Math.ceil(remainingMs / 1000);
  if (totalSec < 60) {
    return `Se restablece en ${totalSec} s`;
  }

  const totalMins = Math.ceil(totalSec / 60);
  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  let countdown;
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    countdown = remHours > 0 ? `${days} d ${remHours} h` : `${days} d`;
  } else if (totalHours > 0) {
    countdown = mins > 0 ? `${totalHours} h ${mins} min` : `${totalHours} h`;
  } else {
    countdown = `${mins} min`;
  }

  try {
    const nowDate = new Date(nowMs);
    const resetDate = new Date(resetAt);
    if (Number.isNaN(nowDate.getTime()) || Number.isNaN(resetDate.getTime())) {
      return `Se restablece en ${countdown}`;
    }
    const timeStr = resetDate.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", hour12: false });
    const sameDay =
      nowDate.getFullYear() === resetDate.getFullYear() &&
      nowDate.getMonth() === resetDate.getMonth() &&
      nowDate.getDate() === resetDate.getDate();
    if (sameDay) {
      return `Se restablece hoy a las ${timeStr} (en ${countdown})`;
    }
    const tomorrow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
    const isTomorrow =
      tomorrow.getFullYear() === resetDate.getFullYear() &&
      tomorrow.getMonth() === resetDate.getMonth() &&
      tomorrow.getDate() === resetDate.getDate();
    if (isTomorrow) {
      return `Se restablece mañana a las ${timeStr} (en ${countdown})`;
    }
    const dateStr = resetDate.toLocaleDateString("es", { day: "2-digit", month: "2-digit" });
    return `Se restablece el ${dateStr} a las ${timeStr} (en ${countdown})`;
  } catch {
    return `Se restablece en ${countdown}`;
  }
}

function evaluateQuotaRecordInternal(providerId, rawRecord, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const provider = Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null;
  const resetCadence = provider?.resetCadence || provider?.freeQuota || "";
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);
  const scheduledResetAt = schedule.resetAt;
  const scheduledResetLabel = scheduledResetAt ? formatQuotaResetLabel(scheduledResetAt, safeNow) : "";
  const rec = sanitizeQuotaRecord(rawRecord, safeNow);

  if (!rec) {
    return {
      mutated: Boolean(rawRecord != null),
      nextRecord: null,
      status: {
        providerId,
        state: "ready",
        availablePct: 100,
        remainingRequests: null,
        limitRequests: null,
        resetRequestsAt: null,
        remainingTokens: null,
        limitTokens: null,
        resetTokensAt: null,
        retryAfterAt: null,
        resetAt: null,
        remainingMs: 0,
        resetLabel: "",
        resetCadence,
        scheduledResetAt,
        scheduledResetLabel,
        resetKind: schedule.resetKind,
        periodLabel: schedule.periodLabel,
        openRouterUsage: null,
        updatedAt: 0,
        lastResetAt: null
      }
    };
  }

  let mutated = false;
  let expiredAt = null;
  const clean = { ...rec };

  if (clean.retryAfterAt && clean.retryAfterAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.retryAfterAt);
    delete clean.retryAfterAt;
    mutated = true;
  }
  if (clean.resetTokensAt && clean.resetTokensAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.resetTokensAt);
    delete clean.resetTokensAt;
    delete clean.remainingTokens;
    delete clean.limitTokens;
    mutated = true;
  }
  if (clean.resetRequestsAt && clean.resetRequestsAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.resetRequestsAt);
    delete clean.resetRequestsAt;
    delete clean.remainingRequests;
    delete clean.limitRequests;
    mutated = true;
  }
  const currentUtcDay = getUtcDayKey(safeNow);
  if (
    clean.openRouterUsage?.usageDayUtc &&
    currentUtcDay &&
    clean.openRouterUsage.usageDayUtc !== currentUtcDay
  ) {
    expiredAt = Math.max(expiredAt || 0, safeNow);
    delete clean.openRouterUsage;
    mutated = true;
  }

  const hasActiveWindow = Boolean(
    clean.retryAfterAt ||
      clean.resetTokensAt ||
      clean.resetRequestsAt ||
      clean.remainingTokens != null ||
      clean.remainingRequests != null
  );

  if (!hasActiveWindow) {
    if (expiredAt) {
      clean.lastResetAt = expiredAt;
      clean.lastResetNoticeUntil = safeNow + QUOTA_RESET_NOTICE_TTL_MS;
      mutated = true;
    } else if (clean.lastResetNoticeUntil && clean.lastResetNoticeUntil <= safeNow) {
      delete clean.lastResetNoticeUntil;
      delete clean.lastResetAt;
      mutated = true;
    }

    const showResetNotice = Boolean(
      expiredAt || (clean.lastResetNoticeUntil && clean.lastResetNoticeUntil > safeNow)
    );
    const keepRecord = showResetNotice || Boolean(clean.openRouterUsage);
    const effectiveLastResetAt = showResetNotice ? expiredAt || clean.lastResetAt || safeNow : null;

    return {
      mutated,
      nextRecord: keepRecord ? clean : null,
      status: {
        providerId,
        state: showResetNotice ? "reset" : "ready",
        availablePct: 100,
        remainingRequests: null,
        limitRequests: null,
        resetRequestsAt: null,
        remainingTokens: null,
        limitTokens: null,
        resetTokensAt: null,
        retryAfterAt: null,
        resetAt: null,
        remainingMs: 0,
        resetLabel: showResetNotice ? "Cuota restablecida" : "",
        resetCadence,
        scheduledResetAt,
        scheduledResetLabel,
        resetKind: schedule.resetKind,
        periodLabel: schedule.periodLabel,
        openRouterUsage: clean.openRouterUsage || null,
        updatedAt: clean.updatedAt || 0,
        lastResetAt: effectiveLastResetAt
      }
    };
  }

  const isLimited = Boolean(
    (clean.retryAfterAt && clean.retryAfterAt > safeNow) ||
      (clean.limitTokens > 0 && clean.remainingTokens === 0) ||
      (clean.limitRequests > 0 && clean.remainingRequests === 0)
  );

  // Elegir el próximo reset relevante (si está limitado, el que bloquea; si no, el más cercano activo)
  let governingResetAt = null;
  if (clean.retryAfterAt && clean.retryAfterAt > safeNow) {
    governingResetAt = clean.retryAfterAt;
  } else if (clean.limitTokens > 0 && clean.remainingTokens === 0 && clean.resetTokensAt > safeNow) {
    governingResetAt = clean.resetTokensAt;
  } else if (clean.limitRequests > 0 && clean.remainingRequests === 0 && clean.resetRequestsAt > safeNow) {
    governingResetAt = clean.resetRequestsAt;
  } else {
    const candidates = [clean.resetTokensAt, clean.resetRequestsAt].filter(
      (ts) => Number.isFinite(ts) && ts > safeNow
    );
    if (candidates.length > 0) {
      governingResetAt = Math.min(...candidates);
    }
  }

  const pctCandidates = [];
  if (clean.limitTokens > 0 && clean.remainingTokens != null) {
    const pct = Math.max(0, Math.min(100, Math.round((clean.remainingTokens / clean.limitTokens) * 100)));
    pctCandidates.push(pct === 0 && clean.remainingTokens > 0 ? 1 : pct);
  }
  if (clean.limitRequests > 0 && clean.remainingRequests != null) {
    const pct = Math.max(0, Math.min(100, Math.round((clean.remainingRequests / clean.limitRequests) * 100)));
    pctCandidates.push(pct === 0 && clean.remainingRequests > 0 ? 1 : pct);
  }
  const availablePct = isLimited ? 0 : pctCandidates.length > 0 ? Math.min(...pctCandidates) : 100;
  const remainingMs = governingResetAt ? Math.max(0, governingResetAt - safeNow) : 0;
  const state = isLimited
    ? "limited"
    : availablePct <= QUOTA_WARNING_THRESHOLD_PCT && availablePct > 0
      ? "warning"
      : "active";

  return {
    mutated,
    nextRecord: clean,
    status: {
      providerId,
      state,
      availablePct,
      remainingRequests: clean.remainingRequests ?? null,
      limitRequests: clean.limitRequests ?? null,
      resetRequestsAt: clean.resetRequestsAt ?? null,
      remainingTokens: clean.remainingTokens ?? null,
      limitTokens: clean.limitTokens ?? null,
      resetTokensAt: clean.resetTokensAt ?? null,
      retryAfterAt: clean.retryAfterAt ?? null,
      resetAt: governingResetAt,
      remainingMs,
      resetLabel: governingResetAt ? formatQuotaResetLabel(governingResetAt, safeNow) : "",
      resetCadence,
      scheduledResetAt,
      scheduledResetLabel,
      resetKind: schedule.resetKind,
      periodLabel: schedule.periodLabel,
      openRouterUsage: clean.openRouterUsage || null,
      updatedAt: clean.updatedAt || 0,
      lastResetAt: expiredAt
    }
  };
}

/**
 * Evalúa de forma pura (sin efectos secundarios en storage) un registro de cuota para un proveedor.
 * Compartido entre registros reales persistidos y el Modo Simulación visual de Configuración → Modelos.
 * @param {string} providerId
 * @param {Record<string, unknown> | null | undefined} rawRecord
 * @param {number} [nowMs=Date.now()]
 */
export function evaluateQuotaRecord(providerId, rawRecord, nowMs = Date.now()) {
  return evaluateQuotaRecordInternal(providerId, rawRecord, nowMs).status;
}

/**
 * Devuelve el estado vigente de cuota de API de un proveedor, expirando y restableciendo
 * automáticamente cualquier ventana cuyo horario de reset ya pasó (`nowMs >= resetAt`).
 * @param {string} providerId
 * @param {number} [nowMs=Date.now()]
 */
export function getProviderQuotaStatus(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const rec = readRawQuotaRecord(providerId, safeNow);
  const { status, nextRecord, mutated } = evaluateQuotaRecordInternal(providerId, rec, safeNow);
  if (mutated && Object.hasOwn(AI_PROVIDERS, providerId)) {
    writeRawQuotaRecord(providerId, nextRecord);
  }
  return status;
}

function classifyGeminiHttpError(status, detail = "") {
  const mentionsApiKey = /api key|api_key|apikey/i.test(detail);
  const isNonKey403 =
    status === 403 &&
    /location|country|region|billing|tier|quota|disabled|not been used/i.test(detail) &&
    !mentionsApiKey;
  const isKeyRejected =
    status === 401 ||
    (status === 403 && !isNonKey403) ||
    (status === 400 && mentionsApiKey);
  return { isNonKey403, isKeyRejected };
}

/**
 * Consulta en vivo los modelos gratuitos vigentes directamente desde el servidor del proveedor.
 */
const KEY_CHECK_ENDPOINTS = {
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", header: "x-goog-api-key" },
  groq: { url: "https://api.groq.com/openai/v1/models", header: "bearer" },
  mistral: { url: "https://api.mistral.ai/v1/models", header: "bearer" },
  // La lista de modelos de OpenRouter es pública: /key es la consulta que sí exige una clave válida.
  openrouter: { url: "https://openrouter.ai/api/v1/key", header: "bearer" }
};

/**
 * Comprueba una API Key con UNA consulta liviana al proveedor oficial (no consume cuota de generación).
 * Respuestas verificadas contra las APIs reales: Gemini responde 400 "API key not valid";
 * Groq, Mistral y OpenRouter responden 401 ante una clave inválida.
 * @returns {Promise<{ status: "valid" | "invalid" | "offline" | "unknown" | "locked", message: string }>}
 */
export async function validateApiKey(providerId, apiKey, signal, { forceRevalidate = false } = {}) {
  const scope = aiScope(providerId);
  const check = Object.hasOwn(KEY_CHECK_ENDPOINTS, providerId) ? KEY_CHECK_ENDPOINTS[providerId] : null;
  const label = providerLabel(providerId);

  const lockState = checkAuthLockout(scope);
  if (lockState.locked) {
    return {
      status: "locked",
      remainingMs: lockState.remainingMs,
      message: new AuthLockoutError(scope, lockState.remainingMs, lockState.failedAttempts).message
    };
  }

  const fmt = validateCredentialFormat(providerId, apiKey);
  if (!fmt.valid) {
    return { status: "invalid", formatInvalid: true, message: fmt.reason };
  }
  const cleanKey = fmt.clean;

  if (forceRevalidate) {
    clearRejectedTokenInSession(scope, cleanKey);
  }

  if (isTokenRejectedInSession(scope, cleanKey)) {
    return {
      status: "invalid",
      rejectedInSession: true,
      message: `Esta clave de ${label} ya fue rechazada en esta sesión. Probá con otra clave o tocá "Verificar" para reintentar.`
    };
  }

  if (!check) {
    return { status: "unknown", message: `No hay verificación disponible para ${label}.` };
  }

  try {
    return await withAuthLockoutGuard(
      scope,
      async () => {
        if (isTokenRejectedInSession(scope, cleanKey)) {
          return {
            status: "invalid",
            rejectedInSession: true,
            message: `Esta clave de ${label} ya fue rechazada en esta sesión. Probá con otra clave o tocá "Verificar" para reintentar.`
          };
        }

        const headers =
          check.header === "bearer" ? { Authorization: `Bearer ${cleanKey}` } : { [check.header]: cleanKey };

        const connect = createFetchConnectSignal(signal, 20000);
        try {
          let res;
          try {
            res = await fetch(check.url, { headers, signal: connect.signal });
          } catch (error) {
            if (signal?.aborted || (isAbortError(error) && !connect.signal.aborted)) {
              throw error;
            }
            const friendly = toFriendlyNetworkError(error, label, [cleanKey]);
            if (
              friendly?.isNetworkFailure ||
              error?.name === "TimeoutError" ||
              connect.signal.reason?.name === "TimeoutError"
            ) {
              return { status: "offline", message: `Sin conexión: no se pudo verificar la clave de ${label}.` };
            }
            return { status: "unknown", message: `No se pudo verificar la clave de ${label} ahora.` };
          }

          if (res.ok || res.status === 429) {
            // 429 = la clave fue reconocida pero llegó al límite momentáneo de consultas.
            let openRouterKeyData = null;
            if (res.ok && providerId === "openrouter") {
              try {
                openRouterKeyData = await res.json();
              } catch {
                // Cuerpo no JSON
              }
            } else {
              res.body?.cancel?.().catch(() => {});
            }
            recordProviderRateLimitFromResponse(providerId, res, openRouterKeyData);
            recordAuthSuccess(scope, cleanKey);
            const quotaNow = getProviderQuotaStatus(providerId);
            const suffix = res.status === 429 && quotaNow.resetLabel ? ` (${quotaNow.resetLabel})` : "";
            return {
              status: "valid",
              rateLimited: res.status === 429,
              quota: quotaNow,
              message: `Clave de ${label} verificada.${suffix}`
            };
          }

          let detail = "";
          try {
            const data = await res.json();
            detail = String(data?.error?.message || data?.detail || data?.message || "");
          } catch (err) {
            if (isAbortError(err) || signal?.aborted) {
              throw err;
            }
            // Sin cuerpo JSON
          }

          const geminiClassification = providerId === "gemini" ? classifyGeminiHttpError(res.status, detail) : null;
          const isNonKey403 = Boolean(geminiClassification?.isNonKey403);
          const safeDetail = detail
            ? redactSensitiveTokens(detail.replace(/\s+/g, " ").trim(), [cleanKey]).slice(0, 160)
            : "";
          const detailPart = safeDetail ? ` Motivo del servidor: ${safeDetail}` : "";

          if (isNonKey403) {
            return {
              status: "unknown",
              serverDetail: safeDetail,
              httpStatus: res.status,
              nonKeyForbidden: true,
              message: `${label} respondió 403 sin rechazar tu API key.${detailPart}`
            };
          }

          const keyRejected = geminiClassification
            ? geminiClassification.isKeyRejected
            : res.status === 401 ||
              res.status === 403 ||
              (res.status === 400 && /api key|api_key|apikey/i.test(detail));
          if (keyRejected) {
            markTokenRejectedInSession(scope, cleanKey);
            const failure = recordAuthFailure(scope);
            if (failure.locked) {
              return {
                status: "locked",
                remainingMs: failure.remainingMs,
                message: `${label} rechazó la clave. Bloqueo temporal activado (${formatRemainingCooldown(failure.remainingMs)}) tras múltiples intentos fallidos.${detailPart}`
              };
            }
            return {
              status: "invalid",
              serverDetail: safeDetail,
              httpStatus: res.status,
              message: `${label} rechazó la clave.${detailPart} Revisá que esté activa en tu consola o generá una nueva.`
            };
          }
          return { status: "unknown", message: `No se pudo verificar la clave de ${label} (respuesta ${res.status}).` };
        } finally {
          connect.cleanup();
        }
      },
      { token: cleanKey, signal }
    );
  } catch (err) {
    if (err instanceof AuthLockoutError || err?.code === "ERR_AUTH_LOCKOUT") {
      return {
        status: "locked",
        remainingMs: err.remainingMs || 0,
        message: err.message
      };
    }
    throw err;
  }
}

function sanitizePropagatedError(error, providerId, apiKey = "") {
  if (
    isAbortError(error) ||
    error instanceof AuthLockoutError ||
    error instanceof CredentialFormatError
  ) {
    return error;
  }
  const secrets = apiKey ? [apiKey] : [];
  const friendly = toFriendlyNetworkError(error, providerLabel(providerId), secrets);
  if (friendly instanceof Error) {
    const scrubbed = sanitizeErrorCause(friendly, secrets);
    if (scrubbed instanceof Error) {
      if (friendly.nonKeyForbidden !== undefined) scrubbed.nonKeyForbidden = friendly.nonKeyForbidden;
      if (friendly.rejectedInSession !== undefined) scrubbed.rejectedInSession = friendly.rejectedInSession;
      if (friendly.quotaExhausted !== undefined) scrubbed.quotaExhausted = friendly.quotaExhausted;
      return scrubbed;
    }
    return new Error(redactSensitiveTokens(friendly.message || "Error al conectar con el proveedor de IA.", secrets));
  }
  return new Error(redactSensitiveTokens(String(error || "Error al conectar con el proveedor de IA."), secrets));
}

export async function fetchLiveFreeModels(providerId, apiKey, signal, options = {}) {
  const scope = aiScope(providerId);
  const trackAuthFailure = options?.trackAuthFailure !== false;
  const run = async () => {
    try {
      return await fetchLiveFreeModelsRaw(providerId, apiKey, signal, options);
    } catch (error) {
      if (signal?.aborted && !error?.httpStatus) {
        throw isAbortError(error) ? error : createAbortError();
      }
      throw sanitizePropagatedError(error, providerId, apiKey);
    }
  };
  if (providerId !== "openrouter" && trackAuthFailure) {
    return withAuthLockoutGuard(scope, run, { token: typeof apiKey === "string" ? apiKey : "", signal });
  }
  return run();
}

async function fetchModelsJson(url, fetchInit, signal, onNotOk) {
  const connect = createFetchConnectSignal(signal, 20000);
  try {
    const res = await fetch(url, { ...fetchInit, signal: connect.signal });
    if (!res.ok) {
      await onNotOk(res);
      res.body?.cancel?.().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    if (!signal?.aborted && connect.signal.reason?.name === "TimeoutError") {
      throw connect.signal.reason;
    }
    throw err;
  } finally {
    connect.cleanup();
  }
}

async function fetchLiveFreeModelsRaw(
  providerId,
  apiKey,
  signal,
  { trackAuthFailure = true, forceRevalidate = false } = {}
) {
  const scope = aiScope(providerId);
  if (providerId !== "openrouter") {
    assertNotLockedOut(scope);
    const fmt = validateCredentialFormat(providerId, apiKey);
    if (!fmt.valid) {
      throw new CredentialFormatError(fmt.reason, fmt.code);
    }
    if (forceRevalidate) {
      clearRejectedTokenInSession(scope, fmt.clean);
    }
    if (isTokenRejectedInSession(scope, fmt.clean)) {
      const err = new Error(`Esta clave de ${providerLabel(providerId)} ya fue rechazada en esta sesión.`);
      err.httpStatus = 401;
      throw err;
    }
    apiKey = fmt.clean;
  }

  if (providerId === "gemini") {
    // La clave viaja en cabecera (no en la URL) para que no quede en historiales, logs ni cachés intermedias.
    const url = "https://generativelanguage.googleapis.com/v1beta/models";
    const data = await fetchModelsJson(
      url,
      { headers: { "x-goog-api-key": apiKey } },
      signal,
      async (res) => {
        if (res.status === 429) {
          recordProviderRateLimitFromResponse("gemini", res);
        }
        let detail = "";
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          try {
            const errBody = await res.json();
            detail = String(errBody?.error?.message || errBody?.message || "");
          } catch {
            // Sin JSON de error
          }
        } else {
          res.body?.cancel?.().catch(() => {});
        }
        const { isNonKey403, isKeyRejected } = classifyGeminiHttpError(res.status, detail);
        if (trackAuthFailure && isKeyRejected) {
          markTokenRejectedInSession(scope, apiKey);
          recordAuthFailure(scope);
        }
        const safeDetail = detail
          ? redactSensitiveTokens(detail.replace(/\s+/g, " ").trim(), [apiKey]).slice(0, 160)
          : "";
        const err = new Error(
          safeDetail ? `Error al consultar Gemini (${res.status}): ${safeDetail}` : `Error al consultar Gemini (${res.status}).`
        );
        err.httpStatus = res.status;
        if (isNonKey403) err.nonKeyForbidden = true;
        throw err;
      }
    );
    recordAuthSuccess(scope);
    const list = Array.isArray(data.models) ? data.models : [];
    const filtered = list
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => {
        const id = String(m.name || "").replace(/^models\//, "");
        return {
          id,
          label: m.displayName ? `${m.displayName} (${id})` : id
        };
      })
      .filter((m) => isFreeActiveGoogleModelId(m.id));

    filtered.sort((a, b) => scoreGoogleModel(a.id) - scoreGoogleModel(b.id));

    liveSyncedByProvider.set("gemini", computeTokenFingerprint(scope, apiKey));
    if (filtered.length > 0) {
      liveModelsByProvider.set("gemini", filtered);
    }
    return filtered;
  }

  if (providerId === "groq") {
    const data = await fetchModelsJson(
      "https://api.groq.com/openai/v1/models",
      { headers: { Authorization: `Bearer ${apiKey}` } },
      signal,
      async (res) => {
        if (res.status === 429) {
          recordProviderRateLimitFromResponse("groq", res);
        }
        res.body?.cancel?.().catch(() => {});
        if (trackAuthFailure && (res.status === 401 || res.status === 403)) {
          markTokenRejectedInSession(scope, apiKey);
          recordAuthFailure(scope);
        }
        const err = new Error(`Error al consultar Groq (${res.status}).`);
        err.httpStatus = res.status;
        throw err;
      }
    );
    recordAuthSuccess(scope);
    const list = Array.isArray(data.data) ? data.data : [];
    const filtered = list
      .filter((m) => m?.active !== false && isActiveGroqChatModelId(m.id))
      .map((m) => ({
        id: m.id,
        label: formatGroqLabel(m.id)
      }));

    filtered.sort((a, b) => scoreGroqModel(a.id) - scoreGroqModel(b.id));

    liveSyncedByProvider.set("groq", computeTokenFingerprint(scope, apiKey));
    if (filtered.length > 0) {
      liveModelsByProvider.set("groq", filtered);
    }
    return filtered;
  }

  if (providerId === "openrouter") {
    const data = await fetchModelsJson(
      "https://openrouter.ai/api/v1/models",
      {},
      signal,
      async (res) => {
        if (res.status === 429) {
          recordProviderRateLimitFromResponse("openrouter", res);
        }
        res.body?.cancel?.().catch(() => {});
        const err = new Error(`Error al consultar OpenRouter (${res.status}).`);
        err.httpStatus = res.status;
        throw err;
      }
    );
    const list = Array.isArray(data.data) ? data.data : [];
    const freeItems = list
      .filter((m) => String(m.id || "").endsWith(":free"))
      .map((m) => ({
        id: m.id,
        label: m.name ? `${m.name}` : m.id
      }));

    const combined = [
      { id: "openrouter/free", label: "Auto-Router Gratis (Elige un modelo :free activo)" },
      ...freeItems.filter((m) => m.id !== "openrouter/free")
    ];

    liveModelsByProvider.set("openrouter", combined);
    liveSyncedByProvider.set("openrouter", "public");
    return combined;
  }

  if (providerId === "mistral") {
    const data = await fetchModelsJson(
      "https://api.mistral.ai/v1/models",
      { headers: { Authorization: `Bearer ${apiKey}` } },
      signal,
      async (res) => {
        if (res.status === 429) {
          recordProviderRateLimitFromResponse("mistral", res);
        }
        res.body?.cancel?.().catch(() => {});
        if (trackAuthFailure && (res.status === 401 || res.status === 403)) {
          markTokenRejectedInSession(scope, apiKey);
          recordAuthFailure(scope);
        }
        const err = new Error(`Error al consultar Mistral (${res.status}).`);
        err.httpStatus = res.status;
        throw err;
      }
    );
    recordAuthSuccess(scope);
    const list = Array.isArray(data.data) ? data.data : [];
    const filtered = list
      .filter((m) => {
        const id = String(m.id || "").toLowerCase();
        return !id.includes("embed") && !id.includes("moderation") && !id.includes("ocr") && !id.includes("voxtral");
      })
      .map((m) => ({ id: m.id, label: m.id }));

    liveSyncedByProvider.set("mistral", computeTokenFingerprint(scope, apiKey));
    if (filtered.length > 0) {
      const preferred = [
        "codestral-latest",
        "devstral-small-latest",
        "devstral-medium-latest",
        "mistral-small-latest",
        "magistral-small-latest"
      ];
      filtered.sort((a, b) => {
        const ia = preferred.indexOf(a.id);
        const ib = preferred.indexOf(b.id);
        if (ia !== -1 || ib !== -1) {
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        }
        return a.id.localeCompare(b.id);
      });
      liveModelsByProvider.set("mistral", filtered);
    }
    return filtered;
  }

  return getProviderModels(providerId);
}

function formatGroqLabel(id) {
  if (id === "openai/gpt-oss-120b") return "OpenAI GPT-OSS 120B (Gratis y ultrarrápido)";
  if (id === "openai/gpt-oss-20b") return "OpenAI GPT-OSS 20B (Instantáneo)";
  if (id === "qwen/qwen3.8-27b") return "Qwen 3.8 27B (Código y razonamiento)";
  return id;
}

function scoreGroqModel(id) {
  const lower = id.toLowerCase();
  if (lower === "openai/gpt-oss-120b") return 1;
  if (lower === "openai/gpt-oss-20b") return 2;
  if (lower.includes("gpt-oss")) return 3;
  if (lower.includes("qwen") || lower.includes("kimi") || lower.includes("llama-4") || lower.includes("deepseek")) return 4;
  return 5;
}

function scoreGoogleModel(id) {
  if (id.startsWith("gemini-3") && id.includes("flash-lite")) return 1;
  if (id.startsWith("gemini-3")) return 2;
  if (id.includes("flash-lite")) return 3;
  if (id.startsWith("gemini-2.5-flash")) return 4;
  if (id.startsWith("gemini-")) return 5;
  if (id.startsWith("gemma-") && id.includes("-it")) return 6;
  return 7;
}

export async function streamAiCompletion({
  providerId,
  model,
  apiKey,
  systemPrompt,
  history,
  onChunk,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  const provider = (Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null) ?? AI_PROVIDERS.gemini;
  const scope = aiScope(provider.id);

  // 1. Verificar bloqueo progresivo por fuerza bruta antes de cualquier llamada de red
  assertNotLockedOut(scope);

  // 2. Validar formato pre-vuelo de la API Key
  const fmt = validateCredentialFormat(provider.id, apiKey);
  if (!fmt.valid) {
    throw new CredentialFormatError(fmt.reason, fmt.code);
  }
  const cleanKey = fmt.clean;

  // 3. Impedir reenvío de clave ya rechazada (401/403) en la sesión actual y serializar intentos no verificados
  return withAuthLockoutGuard(
    scope,
    async () => {
      if (isTokenRejectedInSession(scope, cleanKey)) {
        const err = new Error(
          `${providerLabel(provider.id)} rechazó esta clave previamente en esta sesión. Ingresá una nueva API Key.`
        );
        err.httpStatus = 401;
        err.rejectedInSession = true;
        throw err;
      }

      if (provider.protocol === "gemini") {
        return streamGeminiWithFallback({
          model,
          apiKey: cleanKey,
          systemPrompt,
          history,
          onChunk,
          onFallbackNotice,
          onModelsSynced,
          signal
        });
      }

      return streamOpenAiWithFallback({
        provider,
        model,
        apiKey: cleanKey,
        systemPrompt,
        history,
        onChunk,
        onFallbackNotice,
        onModelsSynced,
        signal
      });
    },
    { token: cleanKey, signal }
  );
}

async function ensureLiveModelsSynced(providerId, syncToken, apiKey, signal, onModelsSynced) {
  if (liveSyncedByProvider.get(providerId) === syncToken) return;
  try {
    const live = await fetchLiveFreeModels(providerId, apiKey, signal, { trackAuthFailure: false });
    if (live.length > 0) {
      onModelsSynced?.(providerId, live);
    }
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      throw isAbortError(err) ? err : createAbortError();
    }
    // Continuar con lista base; el endpoint de generación validará la clave
  }
}

function estimatePromptChars(systemPrompt, history) {
  return (
    (systemPrompt ? systemPrompt.length : 0) +
    history.reduce((sum, m) => sum + (typeof m?.content === "string" ? m.content.length : 0), 0)
  );
}

async function streamGeminiWithFallback({
  model,
  apiKey,
  systemPrompt,
  history,
  onChunk,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  let cleanRequested = String(model || "").replace(/^models\//, "");
  const keyFp = computeTokenFingerprint(aiScope("gemini"), apiKey);

  await ensureLiveModelsSynced("gemini", keyFp, apiKey, signal, onModelsSynced);

  const activeIds = getProviderModels("gemini").map((m) => m.id);
  if (
    !isFreeActiveGoogleModelId(cleanRequested) ||
    (liveSyncedByProvider.get("gemini") === keyFp && activeIds.length > 0 && !activeIds.includes(cleanRequested))
  ) {
    cleanRequested = activeIds[0] || AI_PROVIDERS.gemini.models[0].id;
  }

  const candidates = [cleanRequested, ...activeIds].filter(
    (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
  );

  let lastError = null;
  let emittedAnyChunk = false;
  const trackedOnChunk = (text) => {
    emittedAnyChunk = true;
    onChunk(text);
  };

  for (let i = 0; i < candidates.length; i += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const candidateModel = candidates[i];
    const maxAttempts = i === 0 ? 3 : 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      try {
        if (i > 0 && attempt === 1) {
          onFallbackNotice?.(
            `Usando modelo alternativo activo (${candidateModel}) para responder sin espera.`
          );
        } else if (attempt > 1) {
          const waitMs = attempt === 2 ? 1300 : 2600;
          onFallbackNotice?.(
            `Alta demanda momentánea en ${candidateModel}; reintentando automáticamente (${attempt}/${maxAttempts})…`
          );
          await waitAbortable(waitMs, signal);
        }

        await runSingleGeminiStream({
          cleanModel: candidateModel,
          apiKey,
          systemPrompt,
          history,
          onChunk: trackedOnChunk,
          signal
        });
        return;
      } catch (rawError) {
        if (isAbortError(rawError) || (signal?.aborted && !rawError?.httpStatus)) {
          throw isAbortError(rawError) ? rawError : createAbortError();
        }
        const error = sanitizePropagatedError(rawError, "gemini", apiKey);
        if (emittedAnyChunk || error?.isNetworkFailure) {
          // Ya se mostró parte de la respuesta (reintentar duplicaría texto) o no hay red (reintentar no sirve).
          throw error;
        }
        lastError = error;
        const status = error?.httpStatus || 0;
        const msg = String(error?.message || "").toLowerCase();

        const isNotFound =
          status === 404 || msg.includes("no longer available") || msg.includes("not found");
        const isOverloaded =
          status === 503 ||
          status === 429 ||
          msg.includes("overloaded") ||
          msg.includes("high demand") ||
          msg.includes("unavailable") ||
          msg.includes("resource_exhausted");

        if (isNotFound) {
          break;
        }
        if (!isOverloaded) {
          throw error;
        }
      }
    }
  }

  if (lastError) {
    throw lastError;
  }
}

async function streamOpenAiWithFallback({
  provider,
  model,
  apiKey,
  systemPrompt,
  history,
  onChunk,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  const syncToken = provider.id === "openrouter" ? "public" : computeTokenFingerprint(aiScope(provider.id), apiKey);
  if (provider.supportsLiveModels) {
    await ensureLiveModelsSynced(provider.id, syncToken, apiKey, signal, onModelsSynced);
  }

  const activeIds = getProviderModels(provider.id).map((m) => m.id);
  let startModel = model;
  if (
    liveSyncedByProvider.get(provider.id) === syncToken &&
    activeIds.length > 0 &&
    !activeIds.includes(startModel)
  ) {
    startModel = activeIds[0];
  }

  const fallbackPool =
    provider.id === "openrouter"
      ? [startModel, "openrouter/free", ...activeIds.slice(0, 3)]
      : [startModel, ...activeIds.slice(0, 3)];

  const candidates = fallbackPool.filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);
  let lastError = null;
  let emittedAnyChunk = false;
  const trackedOnChunk = (text) => {
    emittedAnyChunk = true;
    onChunk(text);
  };

  for (let i = 0; i < candidates.length; i += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const candidateModel = candidates[i];
    try {
      if (i > 0) {
        onFallbackNotice?.(`Cambiando automáticamente a ${candidateModel}…`);
      }
      await runSingleOpenAiStream({
        providerId: provider.id,
        endpoint: provider.endpoint,
        model: candidateModel,
        apiKey,
        systemPrompt,
        history,
        onChunk: trackedOnChunk,
        signal
      });
      return;
    } catch (rawError) {
      if (isAbortError(rawError) || (signal?.aborted && !rawError?.httpStatus)) {
        throw isAbortError(rawError) ? rawError : createAbortError();
      }
      const error = sanitizePropagatedError(rawError, provider.id, apiKey);
      if (emittedAnyChunk || error?.isNetworkFailure) {
        // Ya se mostró parte de la respuesta (reintentar duplicaría texto) o no hay red (reintentar no sirve).
        throw error;
      }
      lastError = error;
      const status = error?.httpStatus || 0;
      const msg = String(error?.message || "").toLowerCase();
      const canFallback =
        status === 404 ||
        status === 429 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        msg.includes("model_not_found") ||
        msg.includes("decommissioned") ||
        msg.includes("not found") ||
        msg.includes("rate limit");

      if (!canFallback) {
        throw error;
      }
    }
  }

  if (lastError) {
    throw lastError;
  }
}

function waitAbortable(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const timerApi = getTimerApi();
  return new Promise((resolve, reject) => {
    let onAbort = null;
    const timer = timerApi.setTimeout(() => {
      if (onAbort) {
        signal?.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    if (signal) {
      onAbort = () => {
        timerApi.clearTimeout(timer);
        reject(createAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function createFetchConnectSignal(parentSignal, timeoutMs = 45000) {
  const timerApi = getTimerApi();
  const controller = new AbortController();
  let onParentAbort = null;
  const abort = (reason) => {
    if (!controller.signal.aborted) {
      controller.abort(reason || createAbortError());
    }
  };
  if (parentSignal?.aborted) {
    abort(parentSignal.reason);
    return { signal: controller.signal, abort, clearTimer: () => {}, cleanup: () => {} };
  }
  if (parentSignal) {
    onParentAbort = () => abort(parentSignal.reason);
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  let timer = timerApi.setTimeout(() => {
    abort(new DOMException("Tiempo de espera agotado al conectar con el servidor de IA.", "TimeoutError"));
  }, timeoutMs);
  if (timer && typeof timer.unref === "function") {
    timer.unref();
  }
  const clearTimer = () => {
    if (timer) {
      timerApi.clearTimeout(timer);
      timer = 0;
    }
  };
  return {
    signal: controller.signal,
    abort,
    clearTimer,
    cleanup: () => {
      clearTimer();
      if (onParentAbort) {
        parentSignal?.removeEventListener("abort", onParentAbort);
        onParentAbort = null;
      }
    }
  };
}

async function cancelReaderBounded(reader, timeoutMs = 1000) {
  if (!reader || typeof reader.cancel !== "function") return;
  const timerApi = getTimerApi();
  let timerId = 0;
  try {
    await Promise.race([
      Promise.resolve(reader.cancel()).catch(() => {}),
      new Promise((resolve) => {
        timerId = timerApi.setTimeout(() => {
          timerId = 0;
          resolve();
        }, timeoutMs);
        if (timerId && typeof timerId.unref === "function") {
          timerId.unref();
        }
      })
    ]);
  } catch {
    // Ignorar errores secundarios al cancelar el lector
  } finally {
    if (timerId) {
      timerApi.clearTimeout(timerId);
      timerId = 0;
    }
  }
}

async function runSingleGeminiStream({ cleanModel, apiKey, systemPrompt, history, onChunk, signal }) {
  const isGemma = cleanModel.toLowerCase().startsWith("gemma-");
  const supportsThinking = /^gemini-(2\.5|3)/i.test(cleanModel) && !isGemma;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;

  const contents = history.map((msg, idx) => {
    const text =
      isGemma && idx === 0 && msg.role === "user"
        ? `${systemPrompt}\n\nConsulta del usuario:\n${msg.content}`
        : msg.content;
    return {
      role: msg.role === "assistant" ? "model" : "user",
      parts: [{ text }]
    };
  });

  const generationConfig = { temperature: getAiTemperature() };
  if (supportsThinking) {
    generationConfig.thinkingConfig = { thinkingBudget: getThinkingBudget() };
  }

  const bodyPayload = {
    contents,
    generationConfig
  };
  if (!isGemma) {
    bodyPayload.systemInstruction = { parts: [{ text: systemPrompt }] };
  }

  const connect = createFetchConnectSignal(signal);
  try {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(bodyPayload),
        signal: connect.signal
      });
    } catch (fetchErr) {
      if (!signal?.aborted && connect.signal.reason?.name === "TimeoutError") {
        throw connect.signal.reason;
      }
      throw fetchErr;
    } finally {
      connect.clearTimer();
    }

    if (!res.ok) {
      const { message: errMsg, data: errBody } = await extractApiErrorDetails(res, `Gemini (${cleanModel})`, apiKey);
      if (res.status === 429) {
        recordProviderRateLimitFromResponse("gemini", res, null, Date.now(), {
          errorBody: errBody,
          errorMessage: errMsg
        });
      }
      const { isNonKey403, isKeyRejected } = classifyGeminiHttpError(res.status, errMsg);
      if (isKeyRejected) {
        const scope = aiScope("gemini");
        markTokenRejectedInSession(scope, apiKey);
        recordAuthFailure(scope);
      }
      const err = new Error(errMsg);
      err.httpStatus = res.status;
      if (isNonKey403) err.nonKeyForbidden = true;
      throw err;
    }

    recordProviderRateLimitFromResponse("gemini", res);
    recordAuthSuccess(aiScope("gemini"));

    let lastUsage = null;
    let outputChars = 0;
    const promptChars = estimatePromptChars(systemPrompt, history);

    try {
      await consumeSseStream(
        res.body,
        (jsonStr) => {
          const payload = JSON.parse(jsonStr);
          if (payload?.error?.message) {
            const streamErr = new Error(redactSensitiveTokens(`Gemini (${cleanModel}): ${payload.error.message}`, [apiKey]));
            streamErr.httpStatus = Number(payload.error.code) || 500;
            throw streamErr;
          }
          if (payload?.usageMetadata && typeof payload.usageMetadata === "object") {
            lastUsage = {
              promptTokens: payload.usageMetadata.promptTokenCount || 0,
              completionTokens: payload.usageMetadata.candidatesTokenCount || 0,
              totalTokens: payload.usageMetadata.totalTokenCount || 0
            };
          }
          const parts = payload?.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (part?.thought) {
                continue;
              }
              if (typeof part.text === "string" && part.text.length > 0) {
                outputChars += part.text.length;
                onChunk(part.text);
              }
            }
          }
        },
        connect.signal,
        45000,
        (reason) => connect.abort(reason)
      );
    } catch (streamErr) {
      if (isAbortError(streamErr, signal) && outputChars > 0) {
        recordProviderLocalUsage("gemini", {
          ...(lastUsage || {}),
          completionTokens: lastUsage?.completionTokens || Math.max(1, Math.round(outputChars / 4)),
          estimatedChars: outputChars
        });
      }
      throw streamErr;
    }
    recordProviderLocalUsage("gemini", {
      ...(lastUsage || {}),
      estimatedChars: promptChars + outputChars
    });
  } finally {
    connect.cleanup();
  }
}

async function runSingleOpenAiStream({ providerId, endpoint, model, apiKey, systemPrompt, history, onChunk, signal }) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`
  };

  if (providerId === "openrouter") {
    const origin =
      typeof window !== "undefined" ? window.location?.origin || "https://github.io" : "https://github.io";
    headers["HTTP-Referer"] = origin;
    headers["X-Title"] = "Studio IDE";
  }

  const messages = [
    { role: "system", content: systemPrompt },
    ...history.map((msg) => ({ role: msg.role, content: msg.content }))
  ];

  const connect = createFetchConnectSignal(signal);
  try {
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: getAiTemperature()
        }),
        signal: connect.signal
      });
    } catch (fetchErr) {
      if (!signal?.aborted && connect.signal.reason?.name === "TimeoutError") {
        throw connect.signal.reason;
      }
      throw fetchErr;
    } finally {
      connect.clearTimer();
    }

    if (!res.ok) {
      const { message: errMsg, data: errBody } = await extractApiErrorDetails(
        res,
        `${AI_PROVIDERS[providerId]?.name || providerId} (${model})`,
        apiKey
      );
      if (res.status === 429) {
        recordProviderRateLimitFromResponse(providerId, res, null, Date.now(), {
          errorBody: errBody,
          errorMessage: errMsg
        });
      }
      if (res.status === 401 || res.status === 403) {
        const scope = aiScope(providerId);
        markTokenRejectedInSession(scope, apiKey);
        recordAuthFailure(scope);
      }
      const err = new Error(errMsg);
      err.httpStatus = res.status;
      throw err;
    }

    recordProviderRateLimitFromResponse(providerId, res);
    recordAuthSuccess(aiScope(providerId));

    let lastUsage = null;
    let outputChars = 0;
    const promptChars = estimatePromptChars(systemPrompt, history);

    try {
      await consumeSseStream(
        res.body,
        (jsonStr) => {
          const payload = JSON.parse(jsonStr);
          if (payload?.error?.message) {
            const streamErr = new Error(
              redactSensitiveTokens(`${AI_PROVIDERS[providerId]?.name || providerId} (${model}): ${payload.error.message}`, [apiKey])
            );
            streamErr.httpStatus = Number(payload.error.code || payload.error.status) || 500;
            throw streamErr;
          }
          const usageObj = payload?.usage || payload?.x_groq?.usage || null;
          if (usageObj && typeof usageObj === "object") {
            lastUsage = {
              promptTokens: usageObj.prompt_tokens || 0,
              completionTokens: usageObj.completion_tokens || 0,
              totalTokens: usageObj.total_tokens || 0
            };
          }
          const delta = payload?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) {
            outputChars += delta.length;
            onChunk(delta);
          }
        },
        connect.signal,
        45000,
        (reason) => connect.abort(reason)
      );
    } catch (streamErr) {
      if (isAbortError(streamErr, signal) && outputChars > 0) {
        recordProviderLocalUsage(providerId, {
          ...(lastUsage || {}),
          completionTokens: lastUsage?.completionTokens || Math.max(1, Math.round(outputChars / 4)),
          estimatedChars: outputChars
        });
      }
      throw streamErr;
    }
    recordProviderLocalUsage(providerId, {
      ...(lastUsage || {}),
      estimatedChars: promptChars + outputChars
    });
  } finally {
    connect.cleanup();
  }
}

function readChunkWithAbortAndTimeout(reader, signal, chunkTimeoutMs) {
  if (signal?.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason : createAbortError();
    return Promise.reject(reason);
  }
  const timerApi = getTimerApi();
  return new Promise((resolve, reject) => {
    let settled = false;
    let timerId = 0;
    let onAbort = null;
    const cleanup = () => {
      if (timerId) {
        timerApi.clearTimeout(timerId);
        timerId = 0;
      }
      if (onAbort && signal) {
        signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    if (signal) {
      onAbort = () => {
        const reason = signal.reason instanceof Error ? signal.reason : createAbortError();
        fail(reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (chunkTimeoutMs > 0 && Number.isFinite(chunkTimeoutMs)) {
      timerId = timerApi.setTimeout(() => {
        fail(new DOMException("Tiempo de espera agotado esperando datos del flujo de IA.", "TimeoutError"));
      }, chunkTimeoutMs);
      if (timerId && typeof timerId.unref === "function") {
        timerId.unref();
      }
    }
    Promise.resolve(reader.read()).then(
      (chunk) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(chunk);
      },
      (err) => {
        fail(err);
      }
    );
  });
}

async function consumeSseStream(body, onDataPacket, signal = null, chunkTimeoutMs = 45000, onAbortRequest = null) {
  if (!body) {
    throw new Error("El navegador no recibió un flujo de datos válido.");
  }

  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const eventDataLines = [];
  let eventDataChars = 0;
  let receivedDone = false;

  const flushEvent = () => {
    if (eventDataLines.length === 0) {
      return;
    }
    const payload = eventDataLines.join("\n").trim();
    eventDataLines.length = 0;
    eventDataChars = 0;
    if (!payload) {
      return;
    }
    if (payload === "[DONE]") {
      receivedDone = true;
      return;
    }
    try {
      onDataPacket(payload);
    } catch (err) {
      if (err instanceof SyntaxError) {
        return;
      }
      throw err;
    }
  };

  const processLine = (rawLine) => {
    if (receivedDone) return;
    if (rawLine === "") {
      flushEvent();
      return;
    }
    if (rawLine.startsWith(":")) {
      return;
    }
    if (rawLine === "data") {
      eventDataLines.push("");
      eventDataChars += 1;
      if (eventDataChars > MAX_SSE_BUFFER_CHARS) {
        throw new Error("El flujo SSE superó el límite de tamaño de evento permitido.");
      }
      return;
    }
    if (rawLine.startsWith("data:")) {
      let val = rawLine.slice(5);
      if (val.startsWith(" ")) {
        val = val.slice(1);
      }
      eventDataLines.push(val);
      eventDataChars += val.length + 1;
      if (eventDataChars > MAX_SSE_BUFFER_CHARS) {
        throw new Error("El flujo SSE superó el límite de tamaño de evento permitido.");
      }
    }
  };

  const drainLines = (isFinal) => {
    let pos = 0;
    while (pos < buffer.length && !receivedDone) {
      const nlIdx = buffer.indexOf("\n", pos);
      const crIdx = buffer.indexOf("\r", pos);
      let brIdx = -1;
      let brLen = 0;
      if (crIdx !== -1 && (nlIdx === -1 || crIdx < nlIdx)) {
        if (crIdx + 1 < buffer.length) {
          brIdx = crIdx;
          brLen = buffer.charCodeAt(crIdx + 1) === 10 ? 2 : 1;
        } else if (isFinal) {
          brIdx = crIdx;
          brLen = 1;
        } else {
          break;
        }
      } else if (nlIdx !== -1) {
        brIdx = nlIdx;
        brLen = 1;
      } else {
        break;
      }
      processLine(buffer.slice(pos, brIdx));
      pos = brIdx + brLen;
    }
    if (pos > 0) {
      buffer = buffer.slice(pos);
    }
  };

  try {
    while (!receivedDone) {
      const { value, done } = await readChunkWithAbortAndTimeout(reader, signal, chunkTimeoutMs);
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_SSE_BUFFER_CHARS) {
        throw new Error("El flujo SSE superó el límite de tamaño de evento permitido.");
      }
      drainLines(false);
    }

    if (receivedDone) {
      // Cerrar la lectura/socket de inmediato al recibir [DONE] sin esperar timeout del servidor
      await cancelReaderBounded(reader, 500);
      onAbortRequest?.();
      return;
    }

    drainLines(true);
    if (!receivedDone && buffer.length > 0) {
      processLine(buffer);
    }
    if (!receivedDone) {
      flushEvent();
    }
  } catch (err) {
    onAbortRequest?.(err);
    await cancelReaderBounded(reader, 1000);
    throw err;
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // El lector ya fue liberado
    }
  }
}

const AI_TEMP_STORAGE_KEY = "studio_ai_temp";
const AI_BUDGET_STORAGE_KEY = "studio_ai_budget";
const AI_THINKING_SPEED_STORAGE_KEY = "studio_ai_thinking_speed";

export function getAiThinkingSpeed() {
  try {
    const val = getStorageArea("localStorage")?.getItem(AI_THINKING_SPEED_STORAGE_KEY);
    if (val === "baja" || val === "media" || val === "alta") return val;
  } catch (_) { /* entorno restringido */ }
  return "media";
}

export function setAiThinkingSpeed(speed) {
  try {
    getStorageArea("localStorage")?.setItem(AI_THINKING_SPEED_STORAGE_KEY, String(speed));
  } catch (_) { /* entorno restringido */ }
}

export function getThinkingBudget(speed = getAiThinkingSpeed()) {
  switch (speed) {
    case "baja":
      return 1024;
    case "alta":
      return 16384;
    case "media":
    default:
      return 4096;
  }
}

export function getAiTemperature() {
  try {
    const val = parseFloat(getStorageArea("localStorage")?.getItem(AI_TEMP_STORAGE_KEY));
    if (!isNaN(val) && val >= 0 && val <= 2) return val;
  } catch (_) { /* entorno restringido */ }
  return 0.25;
}

export function setAiTemperature(temp) {
  try {
    getStorageArea("localStorage")?.setItem(AI_TEMP_STORAGE_KEY, String(temp));
  } catch (_) { /* entorno restringido */ }
}

export function getAiContextBudget() {
  try {
    const val = getStorageArea("localStorage")?.getItem(AI_BUDGET_STORAGE_KEY);
    if (val === "compact") return 8000;
    if (val === "large") return 40000;
  } catch (_) { /* entorno restringido */ }
  return 16000;
}

export function setAiContextBudget(mode) {
  try {
    getStorageArea("localStorage")?.setItem(AI_BUDGET_STORAGE_KEY, String(mode));
  } catch (_) { /* entorno restringido */ }
}

async function extractApiErrorDetails(res, label, secret = "") {
  try {
    const data = await res.json();
    const rawDetail = String(data?.error?.message || data?.detail || data?.message || JSON.stringify(data));
    const redactedDetail = redactSensitiveTokens(rawDetail, [secret]);
    const detail = redactedDetail.length > 500 ? `${redactedDetail.slice(0, 500)}…` : redactedDetail;
    return {
      data,
      message: redactSensitiveTokens(`${label} (${res.status}): ${detail}`, [secret])
    };
  } catch {
    return {
      data: null,
      message: `${label}: error HTTP ${res.status}. Verificá tu clave gratuita o probá otro modelo de la lista.`
    };
  }
}
