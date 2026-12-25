import { createAbortError, isAbortError, toFriendlyNetworkError } from "../net/networkErrors.js";
import {
  AuthLockoutError,
  assertNotLockedOut,
  checkAuthLockout,
  clearRejectedTokenInSession,
  computeTokenFingerprint,
  CONTROL_CHARS_RE,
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
import {
  getAiTemperature,
  getCustomOpenAiEndpoint,
  getThinkingBudget,
  isCustomModel,
  liveModelsByProvider,
  liveSyncedByProvider,
  registerProviderRuntime,
  validateCustomOpenAiBaseUrl
} from "./providers/credentialsStore.js";
import {
  getProviderQuotaStatus,
  parseRateLimitResetDurationMs,
  recordProviderLocalUsage,
  recordProviderRateLimitFromResponse
} from "./providers/quotaTracker.js";

export { isAbortError };
export {
  clearApiKey,
  exportKeysBundle,
  getAiContextBudget,
  getAiTemperature,
  getAiThinkingSpeed,
  getApiKey,
  getCustomOpenAiEndpoint,
  getKeyStorageMode,
  getSavedModel,
  getSavedProviderId,
  getSyncCredentialsBackupPayload,
  getThinkingBudget,
  hasStoredCredentials,
  importKeysBundle,
  isCustomModel,
  isLoopbackEndpointUrl,
  notifyCredentialsUpdated,
  saveApiKey,
  saveModel,
  saveProviderId,
  setAiContextBudget,
  setAiTemperature,
  setAiThinkingSpeed,
  setCustomOpenAiEndpoint,
  setKeyStorageMode,
  syncCredentialsBackup,
  validateCustomOpenAiBaseUrl
} from "./providers/credentialsStore.js";
export {
  evaluateQuotaRecord,
  formatQuotaResetLabel,
  getNextOfficialQuotaResetAt,
  getProviderLocalUsage,
  getProviderQuotaStatus,
  getUtcDayKey,
  parseRateLimitResetDurationMs,
  recordProviderLocalUsage,
  recordProviderRateLimitFromResponse
} from "./providers/quotaTracker.js";

function aiScope(providerId) {
  return `ai:${providerId || "unknown"}`;
}

function getTimerApi() {
  return typeof window !== "undefined" ? window : globalThis;
}

const MAX_SSE_BUFFER_CHARS = 2 * 1024 * 1024;

export function getProviderModels(providerId) {
  return liveModelsByProvider.get(providerId) || getProviderConfig(providerId)?.models || [];
}

export const PROVIDER_SHORT_NAMES = {
  gemini: "Google Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  custom: "Servidor personalizado"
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
      { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview (Recomendado, cuota gratuita)", contextWindow: 1000000 },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Rápido, cuota gratuita)", contextWindow: 1000000 },
      { id: "gemma-4-31b-it", label: "Gemma 4 31B IT (Abierto, 256K, cuota gratuita)", contextWindow: 256000 },
      { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B IT (Abierto MoE, rápido, 256K)", contextWindow: 256000 }
    ]
  },
  groq: {
    id: "groq",
    name: "Groq (GPT-OSS y Qwen 3.8)",
    protocol: "openai",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "gsk_…",
    helpText: "100% gratis sin tarjeta en console.groq.com/keys. Incluye GPT-OSS 120B, GPT-OSS 20B y Qwen 3.8.",
    contextWindow: 131072,
    freeQuota: "30 req/min · Modelos abiertos de producción ultrarrápidos",
    resetCadence: "Tokens/min (TPM) cada 60 s · cuota diaria (RPD/TPD) cada 24 h (en vivo)",
    consoleUrl: "https://console.groq.com/settings/limits",
    consoleLabel: "Consola Groq",
    models: [
      { id: "openai/gpt-oss-120b", label: "OpenAI GPT-OSS 120B (Gratis y ultrarrápido)", contextWindow: 131072 },
      { id: "openai/gpt-oss-20b", label: "OpenAI GPT-OSS 20B (Instantáneo, cuota amplia)", contextWindow: 131072 },
      { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B (Código y razonamiento)", contextWindow: 131072 }
    ]
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter (Modelos :free Gratis)",
    protocol: "openai",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "sk-or-v1-…",
    helpText: "Gratis sin tarjeta en openrouter.ai/keys (50 RPD <$10 créditos o 1000 RPD ≥$10). El modo Auto-Router elige siempre un modelo :free activo.",
    contextWindow: 16000,
    freeQuota: "20 req/min · 50 RPD (<$10) o 1000 RPD (≥$10)",
    resetCadence: "20 req/min · cuota diaria de modelos :free a las 00:00 UTC",
    consoleUrl: "https://openrouter.ai/settings/keys",
    consoleLabel: "Panel OpenRouter",
    models: [
      { id: "openrouter/free", label: "Auto-Router Gratis (Elige un modelo :free activo)", contextWindow: 16000 },
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", label: "NVIDIA Nemotron 3 Ultra (:free, 1M)", contextWindow: 1000000 },
      { id: "nvidia/nemotron-3.5-super-vl:free", label: "NVIDIA Nemotron 3.5 Super VL (:free, 128K)", contextWindow: 131072 },
      { id: "nvidia/nemotron-3.5-lightning:free", label: "NVIDIA Nemotron 3.5 Lightning (:free, 1M, rápido)", contextWindow: 1000000 },
      { id: "google/gemma-4-31b-it:free", label: "Google Gemma 4 31B (:free, 256K)", contextWindow: 256000 },
      { id: "google/gemma-4-26b-a4b-it:free", label: "Google Gemma 4 26B A4B (:free, 256K)", contextWindow: 256000 },
      { id: "z-ai/glm-5.3:free", label: "Z.ai GLM 5.3 (:free, 1M)", contextWindow: 1048576 }
    ]
  },
  mistral: {
    id: "mistral",
    name: "Mistral / Codestral (API Key)",
    protocol: "openai",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    supportsLiveModels: true,
    keyPlaceholder: "Clave de console.mistral.ai…",
    helpText: "Requiere una API Key con acceso API habilitado o créditos en console.mistral.ai (el nivel Free sin créditos puede devolver HTTP 402 en llamadas externas).",
    contextWindow: 256000,
    freeQuota: "Según tu plan o créditos activos en console.mistral.ai",
    resetCadence: "Límites por minuto y mensuales según tu plan de API Mistral",
    consoleUrl: "https://console.mistral.ai/usage",
    consoleLabel: "Consola Mistral",
    models: [
      { id: "codestral-latest", label: "Codestral (Especialista en código, 256K)", contextWindow: 256000 },
      { id: "devstral-small-latest", label: "Devstral Small (Agente de programación, 256K)", contextWindow: 256000 },
      { id: "mistral-small-latest", label: "Mistral Small 4 (Rápido, razonamiento y código, 256K)", contextWindow: 256000 }
    ]
  }
};

/**
 * Proveedor opcional BYO OpenAI-compatible (Ollama, LM Studio, vLLM o endpoint HTTPS propio).
 * Se exporta por separado de `AI_PROVIDERS` para mantener compatibilidad con los 4 proveedores cloud integrados.
 */
export const CUSTOM_PROVIDER_CONFIG = {
  id: "custom",
  name: "Personalizado (OpenAI-compatible)",
  protocol: "openai",
  endpoint: "",
  supportsLiveModels: true,
  optionalKey: true,
  keyPlaceholder: "Opcional para localhost, o sk-…",
  helpText: "Conectá un servidor OpenAI-compatible (Ollama, LM Studio, vLLM o endpoint HTTPS propio). Solo se permite HTTP en localhost/127.0.0.1.",
  contextWindow: 32768,
  freeQuota: "Según tu servidor local o proveedor externo",
  resetCadence: "Sin límite local (depende de tu endpoint)",
  consoleUrl: "",
  consoleLabel: "",
  models: [
    { id: "local-model", label: "Modelo por defecto (o escribí el ID abajo)", contextWindow: 32768 }
  ]
};

function getProviderConfig(providerId) {
  if (Object.hasOwn(AI_PROVIDERS, providerId)) return AI_PROVIDERS[providerId];
  if (providerId === "custom") return CUSTOM_PROVIDER_CONFIG;
  return null;
}

/**
 * Devuelve la capacidad máxima de tokens de contexto del modelo activo o del proveedor.
 * @param {string} providerId
 * @param {string} [modelId]
 * @returns {number}
 */
export function getModelContextWindow(providerId, modelId) {
  const provider = getProviderConfig(providerId);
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

function isSafeCustomModelId(modelId) {
  return typeof modelId === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(modelId.trim());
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

registerProviderRuntime({
  catalog: AI_PROVIDERS,
  getProviderModels,
  isValidSavedModel: (providerId, modelId) => {
    if (providerId === "custom") return isSafeCustomModelId(modelId);
    if (isCustomModel(providerId, modelId) && isSafeCustomModelId(modelId)) return true;
    if (providerId === "gemini") return isFreeActiveGoogleModelId(modelId);
    if (providerId === "groq") return isActiveGroqChatModelId(modelId);
    return true;
  }
});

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
  const label = providerLabel(providerId);

  if (providerId === "custom") {
    const customCheck = validateCustomOpenAiBaseUrl(getCustomOpenAiEndpoint());
    if (!customCheck.valid) {
      return { status: "invalid", message: customCheck.reason };
    }
    const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
    if (CONTROL_CHARS_RE.test(cleanKey)) {
      return { status: "invalid", formatInvalid: true, message: "La clave contiene caracteres de control inválidos." };
    }
    if (!cleanKey && !customCheck.isLoopback) {
      return { status: "invalid", formatInvalid: true, message: "Para endpoints remotos HTTPS ingresá tu API Key." };
    }
    const headers = cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {};
    const connect = createFetchConnectSignal(signal, 15000);
    try {
      const res = await fetch(`${customCheck.normalized}/models`, { headers, signal: connect.signal });
      res.body?.cancel?.().catch(() => {});
      if (res.ok || res.status === 429) {
        return { status: "valid", rateLimited: res.status === 429, message: `Servidor personalizado conectado (${customCheck.normalized}).` };
      }
      if (res.status === 401 || res.status === 403) {
        return { status: "invalid", httpStatus: res.status, message: `El servidor personalizado rechazó la clave (${res.status}).` };
      }
      return { status: "unknown", message: `El servidor respondió HTTP ${res.status} al consultar /models.` };
    } catch (error) {
      if (signal?.aborted || (isAbortError(error) && !connect.signal.aborted)) throw error;
      return { status: "offline", message: "No se pudo conectar con el servidor personalizado (verificá URL y CORS)." };
    } finally {
      connect.cleanup();
    }
  }

  const check = Object.hasOwn(KEY_CHECK_ENDPOINTS, providerId) ? KEY_CHECK_ENDPOINTS[providerId] : null;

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
  if (providerId !== "openrouter" && providerId !== "custom" && trackAuthFailure) {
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
  if (providerId === "custom") {
    const customCheck = validateCustomOpenAiBaseUrl(getCustomOpenAiEndpoint());
    if (!customCheck.valid) {
      throw new Error(customCheck.reason);
    }
    const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
    if (CONTROL_CHARS_RE.test(cleanKey)) {
      throw new CredentialFormatError("La clave contiene caracteres de control inválidos.", "ERR_CONTROL_CHARS");
    }
    const headers = cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {};
    const data = await fetchModelsJson(
      `${customCheck.normalized}/models`,
      { headers },
      signal,
      async (res) => {
        res.body?.cancel?.().catch(() => {});
        const err = new Error(`Error al consultar el servidor personalizado (${res.status}).`);
        err.httpStatus = res.status;
        throw err;
      }
    );
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const parsed = list
      .map((m) => {
        const id = String(m?.id || m?.name || "").trim();
        if (!id) return null;
        const ctx = Number(m?.context_length || m?.context_window || m?.max_context_length || m?.inputTokenLimit);
        const item = { id, label: m?.displayName || m?.name || id };
        if (Number.isFinite(ctx) && ctx > 0) item.contextWindow = Math.floor(ctx);
        return item;
      })
      .filter(Boolean);
    liveSyncedByProvider.set("custom", customCheck.normalized);
    if (parsed.length > 0) {
      liveModelsByProvider.set("custom", parsed);
    }
    return parsed;
  }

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
        const ctx = Number(m.inputTokenLimit);
        const item = {
          id,
          label: m.displayName ? `${m.displayName} (${id})` : id
        };
        if (Number.isFinite(ctx) && ctx > 0) item.contextWindow = Math.floor(ctx);
        return item;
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
      .map((m) => {
        const ctx = Number(m.context_window || m.context_length);
        const item = {
          id: m.id,
          label: formatGroqLabel(m.id)
        };
        if (Number.isFinite(ctx) && ctx > 0) item.contextWindow = Math.floor(ctx);
        return item;
      });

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
      .map((m) => {
        const ctx = Number(m.context_length || m.top_provider?.context_length);
        const item = {
          id: m.id,
          label: m.name ? `${m.name}` : m.id
        };
        if (Number.isFinite(ctx) && ctx > 0) item.contextWindow = Math.floor(ctx);
        return item;
      });

    const combined = [
      { id: "openrouter/free", label: "Auto-Router Gratis (Elige un modelo :free activo)", contextWindow: 16000 },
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
      .map((m) => {
        const ctx = Number(m.max_context_length || m.context_length);
        const item = { id: m.id, label: m.id };
        if (Number.isFinite(ctx) && ctx > 0) item.contextWindow = Math.floor(ctx);
        return item;
      });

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
  if (id === "gemini-3-flash-preview") return 0;
  if (id.startsWith("gemini-3") && id.includes("flash-lite")) return 1;
  if (id.startsWith("gemini-3")) return 2;
  if (id.includes("flash-lite")) return 3;
  if (id.startsWith("gemini-")) return 4;
  if (id.startsWith("gemma-") && id.includes("-it")) return 5;
  return 6;
}

export async function streamAiCompletion({
  providerId,
  model,
  apiKey,
  systemPrompt,
  history,
  onChunk,
  onReasoning,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  const provider = getProviderConfig(providerId) ?? AI_PROVIDERS.gemini;
  const scope = aiScope(provider.id);

  if (provider.id === "custom") {
    const customCheck = validateCustomOpenAiBaseUrl(getCustomOpenAiEndpoint());
    if (!customCheck.valid) {
      throw new Error(customCheck.reason);
    }
    const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
    if (CONTROL_CHARS_RE.test(cleanKey)) {
      throw new CredentialFormatError("La clave contiene caracteres de control inválidos.", "ERR_CONTROL_CHARS");
    }
    if (!cleanKey && !customCheck.isLoopback) {
      throw new CredentialFormatError("Para servidores remotos HTTPS ingresá una API Key.", "ERR_EMPTY");
    }
    return streamOpenAiWithFallback({
      provider: { ...provider, endpoint: `${customCheck.normalized}/chat/completions`, syncTokenOverride: customCheck.normalized },
      model,
      apiKey: cleanKey,
      systemPrompt,
      history,
      onChunk,
      onReasoning,
      onFallbackNotice,
      onModelsSynced,
      signal
    });
  }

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
          onReasoning,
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
        onReasoning,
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

function extractRetryAfterMs(res, errorBody = null, errorMessage = "") {
  const retryHeader = res?.headers?.get?.("retry-after");
  if (retryHeader) {
    const ms = parseRateLimitResetDurationMs(retryHeader);
    if (ms > 0) return ms;
  }
  const details = errorBody?.error?.details;
  if (Array.isArray(details)) {
    for (const item of details) {
      if (item && typeof item === "object" && item.retryDelay != null) {
        const ms = parseRateLimitResetDurationMs(item.retryDelay);
        if (ms > 0) return ms;
      }
    }
  }
  const msgMatch = String(errorMessage || "").match(/retry in\s+([0-9]+(?:\.[0-9]+)?(?:ms|s|m|h))/i);
  if (msgMatch) {
    return parseRateLimitResetDurationMs(msgMatch[1]);
  }
  return 0;
}

const MAX_TRANSIENT_RETRY_WAIT_MS = 10_000;

async function streamGeminiWithFallback({
  model,
  apiKey,
  systemPrompt,
  history,
  onChunk,
  onReasoning,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  let cleanRequested = String(model || "").replace(/^models\//, "");
  const keyFp = computeTokenFingerprint(aiScope("gemini"), apiKey);

  await ensureLiveModelsSynced("gemini", keyFp, apiKey, signal, onModelsSynced);

  const activeIds = getProviderModels("gemini").map((m) => m.id);
  const keepCustomModel = isCustomModel("gemini", cleanRequested) && isSafeCustomModelId(cleanRequested);
  if (
    !keepCustomModel &&
    (!isFreeActiveGoogleModelId(cleanRequested) ||
      (liveSyncedByProvider.get("gemini") === keyFp && activeIds.length > 0 && !activeIds.includes(cleanRequested)))
  ) {
    cleanRequested = activeIds[0] || AI_PROVIDERS.gemini.models[0].id;
  }

  const candidates = [cleanRequested, ...activeIds].filter(
    (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
  );

  let lastError = null;
  let emittedAnyChunk = false;
  let pendingRetryWaitMs = 0;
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
    pendingRetryWaitMs = 0;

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
          const fallbackDelay = attempt === 2 ? 1300 : 2600;
          const waitMs =
            pendingRetryWaitMs > 0
              ? Math.min(pendingRetryWaitMs, MAX_TRANSIENT_RETRY_WAIT_MS)
              : fallbackDelay;
          const waitSecLabel = Math.max(1, Math.round(waitMs / 1000));
          onFallbackNotice?.(
            `Alta demanda momentánea en ${candidateModel}; reintentando en ${waitSecLabel}s (${attempt}/${maxAttempts})…`
          );
          await waitAbortable(waitMs, signal);
        }

        await runSingleGeminiStream({
          cleanModel: candidateModel,
          apiKey,
          systemPrompt,
          history,
          onChunk: trackedOnChunk,
          onReasoning,
          signal
        });
        return;
      } catch (rawError) {
        if (isAbortError(rawError) || (signal?.aborted && !rawError?.httpStatus)) {
          throw isAbortError(rawError) ? rawError : createAbortError();
        }
        const error = sanitizePropagatedError(rawError, "gemini", apiKey);
        if (rawError?.retryAfterMs > 0) {
          error.retryAfterMs = rawError.retryAfterMs;
        }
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
        // Si el servidor pide esperar más de 10s en este modelo, saltar rápido al siguiente candidato.
        if (error.retryAfterMs > MAX_TRANSIENT_RETRY_WAIT_MS) {
          break;
        }
        pendingRetryWaitMs = error.retryAfterMs || 0;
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
  onReasoning,
  onFallbackNotice,
  onModelsSynced,
  signal
}) {
  const syncToken =
    provider.syncTokenOverride ||
    (provider.id === "openrouter" ? "public" : computeTokenFingerprint(aiScope(provider.id), apiKey));
  if (provider.supportsLiveModels) {
    await ensureLiveModelsSynced(provider.id, syncToken, apiKey, signal, onModelsSynced);
  }

  const activeIds = getProviderModels(provider.id).map((m) => m.id);
  let startModel = String(model || "").trim();
  const keepCustomModel =
    provider.id === "custom" || (isCustomModel(provider.id, startModel) && isSafeCustomModelId(startModel));
  if (
    !keepCustomModel &&
    liveSyncedByProvider.get(provider.id) === syncToken &&
    activeIds.length > 0 &&
    !activeIds.includes(startModel)
  ) {
    startModel = activeIds[0];
  }

  const fallbackPool =
    provider.id === "custom"
      ? [startModel]
      : provider.id === "openrouter"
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
    const maxAttempts = i === 0 ? 2 : 1;
    let pendingRetryWaitMs = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      try {
        if (i > 0 && attempt === 1) {
          onFallbackNotice?.(`Cambiando automáticamente a ${candidateModel}…`);
        } else if (attempt > 1) {
          const waitMs =
            pendingRetryWaitMs > 0
              ? Math.min(pendingRetryWaitMs, MAX_TRANSIENT_RETRY_WAIT_MS)
              : 1200;
          const waitSecLabel = Math.max(1, Math.round(waitMs / 1000));
          onFallbackNotice?.(
            `Alta demanda en ${candidateModel}; reintentando en ${waitSecLabel}s (${attempt}/${maxAttempts})…`
          );
          await waitAbortable(waitMs, signal);
        }
        await runSingleOpenAiStream({
          providerId: provider.id,
          endpoint: provider.endpoint,
          model: candidateModel,
          apiKey,
          systemPrompt,
          history,
          onChunk: trackedOnChunk,
          onReasoning,
          onFallbackNotice,
          signal
        });
        return;
      } catch (rawError) {
        if (isAbortError(rawError) || (signal?.aborted && !rawError?.httpStatus)) {
          throw isAbortError(rawError) ? rawError : createAbortError();
        }
        const error = sanitizePropagatedError(rawError, provider.id, apiKey);
        if (rawError?.retryAfterMs > 0) {
          error.retryAfterMs = rawError.retryAfterMs;
        }
        if (emittedAnyChunk || error?.isNetworkFailure) {
          // Ya se mostró parte de la respuesta (reintentar duplicaría texto) o no hay red (reintentar no sirve).
          throw error;
        }
        lastError = error;
        const status = error?.httpStatus || 0;
        const msg = String(error?.message || "").toLowerCase();
        const isNotFound =
          status === 404 || msg.includes("model_not_found") || msg.includes("decommissioned") || msg.includes("not found");
        const isTransient =
          status === 429 ||
          status === 500 ||
          status === 502 ||
          status === 503 ||
          msg.includes("rate limit");

        if (isNotFound) {
          break;
        }
        if (!isTransient) {
          throw error;
        }
        // Ante 429 sin Retry-After corto, caer de inmediato al siguiente modelo si hay alternativa disponible.
        const hasNextCandidate = i + 1 < candidates.length;
        if (
          error.retryAfterMs > MAX_TRANSIENT_RETRY_WAIT_MS ||
          (status === 429 && hasNextCandidate && !(error.retryAfterMs > 0 && error.retryAfterMs <= 5000)) ||
          (status === 500 && hasNextCandidate)
        ) {
          break;
        }
        pendingRetryWaitMs = error.retryAfterMs || 0;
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

async function runSingleGeminiStream({ cleanModel, apiKey, systemPrompt, history, onChunk, onReasoning, signal }) {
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
      const retryMs = extractRetryAfterMs(res, errBody, errMsg);
      if (retryMs > 0) err.retryAfterMs = retryMs;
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
                if (typeof part.text === "string" && part.text.length > 0) {
                  onReasoning?.(part.text);
                }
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

async function runSingleOpenAiStream({ providerId, endpoint, model, apiKey, systemPrompt, history, onChunk, onReasoning, onFallbackNotice, signal }) {
  const headers = {
    "Content-Type": "application/json"
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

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
        `${getProviderConfig(providerId)?.name || providerId} (${model})`,
        apiKey
      );
      if (res.status === 429) {
        recordProviderRateLimitFromResponse(providerId, res, null, Date.now(), {
          errorBody: errBody,
          errorMessage: errMsg
        });
      }
      if (res.status === 401 || res.status === 403) {
        if (providerId !== "custom") {
          const scope = aiScope(providerId);
          markTokenRejectedInSession(scope, apiKey);
          recordAuthFailure(scope);
        }
      }
      const err = new Error(errMsg);
      err.httpStatus = res.status;
      const retryMs = extractRetryAfterMs(res, errBody, errMsg);
      if (retryMs > 0) err.retryAfterMs = retryMs;
      throw err;
    }

    if (providerId !== "custom") {
      recordProviderRateLimitFromResponse(providerId, res);
      recordAuthSuccess(aiScope(providerId));
    }

    let lastUsage = null;
    let outputChars = 0;
    let notifiedReasoning = false;
    const promptChars = estimatePromptChars(systemPrompt, history);

    try {
      await consumeSseStream(
        res.body,
        (jsonStr) => {
          const payload = JSON.parse(jsonStr);
          if (payload?.error?.message) {
            const streamErr = new Error(
              redactSensitiveTokens(`${getProviderConfig(providerId)?.name || providerId} (${model}): ${payload.error.message}`, [apiKey])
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
          const deltaObj = payload?.choices?.[0]?.delta;
          const reasoningDelta =
            typeof deltaObj?.reasoning_content === "string"
              ? deltaObj.reasoning_content
              : typeof deltaObj?.reasoning === "string"
                ? deltaObj.reasoning
                : "";
          if (reasoningDelta.length > 0) {
            if (typeof onReasoning === "function") {
              onReasoning(reasoningDelta);
            } else if (!notifiedReasoning && outputChars === 0) {
              notifiedReasoning = true;
              onFallbackNotice?.("Razonando…");
            }
          }
          const delta = deltaObj?.content;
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
