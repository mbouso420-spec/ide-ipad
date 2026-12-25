import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

const p = await import("../js/ai/providers.js");
const { resetAuthSecurityState, validateCredentialFormat } = await import("../js/security/credentialGuard.js");

const TEST_GROQ_KEY = "gsk_ValidFormatGroqKey1234567890abcd1";
const TEST_MISTRAL_KEY = "mistralValidFormatKey1234567890abcd";
const TEST_GEMINI_KEY = "AIzaSyValidFormatGeminiKey1234567890";

function sseResponse(lines, status = 200) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(ctrl) {
      for (const l of lines) ctrl.enqueue(enc.encode(l));
      ctrl.close();
    }
  });
  return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
}

describe("Bóveda de claves", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  test("importKeysBundle acepta claves de proveedores y aliases del PAT; ignora valores no string", () => {
    const geminiKey = "AIzaSyDummyTestKey1234567890abcdef";
    const ghPat = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
    const n = p.importKeysBundle(JSON.stringify({ gemini: ` ${geminiKey} `, groq: 42, mistral: "", github: ghPat, desconocido: "z" }));
    assert.equal(n, 2);
    assert.equal(p.getApiKey("gemini"), geminiKey);
    assert.equal(p.getApiKey("groq"), "");
    assert.equal(localStorage.getItem("ide.github.pat"), ghPat);
  });

  test("importKeysBundle con JSON inválido / null / array lanza error controlado", () => {
    assert.throws(() => p.importKeysBundle("{mal"));
    assert.throws(() => p.importKeysBundle("null"), /inválido/);
    assert.equal(p.importKeysBundle("[]"), 0);
  });

  test("export -> import ida y vuelta conserva todas las claves", () => {
    const geminiKey = "AIzaSyRoundTripGeminiKey1234567890ab";
    const openRouterKey = "sk-or-v1-roundtripopenrouterkey12345678";
    const ghPat = "ghp_RoundTripGithubPatToken1234567890ab";
    p.saveApiKey("gemini", geminiKey);
    p.saveApiKey("openrouter", openRouterKey);
    localStorage.setItem("ide.github.pat", ghPat);
    const bundle = p.exportKeysBundle();
    localStorage.clear();
    assert.equal(p.importKeysBundle(bundle), 3);
    assert.equal(p.getApiKey("openrouter"), openRouterKey);
    assert.equal(localStorage.getItem("ide.github.pat"), ghPat);
  });

  test("cambiar a modo sesión migra claves, PAT y caché, y no deja copias en localStorage", () => {
    p.saveApiKey("groq", "K");
    localStorage.setItem("ide.github.pat", "P");
    p.setKeyStorageMode("session");
    assert.equal(sessionStorage.getItem("ide.ai.key.groq"), "K");
    assert.equal(localStorage.getItem("ide.ai.key.groq"), null);
    assert.equal(sessionStorage.getItem("ide.github.pat"), "P");
    assert.equal(localStorage.getItem("ide.github.pat"), null);
    p.setKeyStorageMode("local");
    assert.equal(localStorage.getItem("ide.ai.key.groq"), "K");
  });

  test("proveedor guardado inexistente vuelve a gemini; modelo Gemini no gratuito se corrige", () => {
    localStorage.setItem("ide.ai.provider", "github");
    assert.equal(p.getSavedProviderId(), "gemini");
    localStorage.setItem("ide.ai.model.gemini", "gemini-2.5-pro");
    assert.equal(p.getSavedModel("gemini"), p.AI_PROVIDERS.gemini.models[0].id);
  });
});

describe("Streaming SSE OpenAI-compatible", () => {
  test("ensambla deltas partidos en fragmentos arbitrarios, CRLF, comentarios y [DONE]", async () => {
    resetAuthSecurityState();
    const payloads = ["Hola", " ñandú", " 😀", " fin"].map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\r\n\r\n`);
    const raw = `: keep-alive\n\n${payloads.join("")}data: [DONE]\n\n`;
    // Partir en trozos de 7 bytes (corta caracteres multibyte y líneas)
    const bytes = new TextEncoder().encode(raw);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 7) chunks.push(bytes.slice(i, i + 7));
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      const body = new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } });
      return new Response(body, { status: 200 });
    };
    let out = "";
    await p.streamAiCompletion({
      providerId: "groq", model: "llama-3.3-70b-versatile", apiKey: TEST_GROQ_KEY, systemPrompt: "s",
      history: [{ role: "user", content: "hi" }], onChunk: (t) => { out += t; }
    });
    assert.equal(out, "Hola ñandú 😀 fin");
  });

  test("error 401 no reintenta con otros modelos y propaga mensaje", async () => {
    resetAuthSecurityState();
    let chatCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) return new Response("{}", { status: 401 });
      chatCalls += 1;
      return new Response(JSON.stringify({ error: { message: "Invalid API Key" } }), { status: 401 });
    };
    await assert.rejects(
      p.streamAiCompletion({ providerId: "mistral", model: "codestral-latest", apiKey: TEST_MISTRAL_KEY, systemPrompt: "s", history: [{ role: "user", content: "x" }], onChunk() {} }),
      /Invalid API Key/
    );
    assert.equal(chatCalls, 1);
  });

  test("429 en el primer modelo cae al siguiente", async () => {
    resetAuthSecurityState();
    const models = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/models")) return new Response("{}", { status: 500 });
      const m = JSON.parse(init.body).model;
      models.push(m);
      if (models.length === 1) return new Response(JSON.stringify({ error: { message: "rate limit" } }), { status: 429 });
      return sseResponse([`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`]);
    };
    let out = "";
    await p.streamAiCompletion({ providerId: "groq", model: "llama-3.1-8b-instant", apiKey: `${TEST_GROQ_KEY}2`, systemPrompt: "s", history: [{ role: "user", content: "x" }], onChunk: (t) => { out += t; } });
    assert.equal(out, "ok");
    assert.equal(models.length, 2);
    assert.notEqual(models[0], models[1]);
  });

  test("[BUG-21] si el flujo ya emitió texto y luego falla, no se reintenta con otro modelo (sin texto duplicado)", async () => {
    resetAuthSecurityState();
    let chatCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) return new Response("{}", { status: 500 });
      chatCalls += 1;
      const enc = new TextEncoder();
      let pulls = 0;
      const body = new ReadableStream({
        pull(c) {
          pulls += 1;
          if (pulls === 1) {
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "parcial" } }] })}\n\n`));
          } else {
            c.error(Object.assign(new Error("upstream overloaded"), { httpStatus: 503 }));
          }
        }
      }, { highWaterMark: 0 });
      return new Response(body, { status: 200 });
    };
    let out = "";
    await assert.rejects(
      p.streamAiCompletion({ providerId: "groq", model: "llama-3.1-8b-instant", apiKey: `${TEST_GROQ_KEY}3`, systemPrompt: "s", history: [{ role: "user", content: "x" }], onChunk: (t) => { out += t; } })
    );
    assert.equal(out, "parcial");
    assert.equal(chatCalls, 1);
  });

  test("[BUG-22] la clave de Gemini viaja en cabecera, nunca en la URL", async () => {
    resetAuthSecurityState();
    const seen = [];
    globalThis.fetch = async (url, init = {}) => {
      seen.push({ url: String(url), headers: init.headers || {} });
      if (String(url).endsWith("/models") || String(url).includes("/models?")) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      return sseResponse([`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hola" }] } }] })}\n\n`]);
    };
    let out = "";
    await p.streamAiCompletion({ providerId: "gemini", model: "gemini-2.5-flash", apiKey: TEST_GEMINI_KEY, systemPrompt: "s", history: [{ role: "user", content: "x" }], onChunk: (t) => { out += t; } });
    assert.equal(out, "hola");
    for (const s of seen) {
      assert.ok(!s.url.includes(TEST_GEMINI_KEY), `clave expuesta en URL: ${s.url}`);
    }
    assert.ok(seen.some((s) => s.headers["x-goog-api-key"] === TEST_GEMINI_KEY));
  });

  describe("Preferencias de IA: Temperatura, Presupuesto y Velocidad de Pensamiento", () => {
    test("velocidad de pensamiento por defecto es 'media' y calcula presupuestos adecuados", () => {
      localStorage.clear();
      assert.equal(p.getAiThinkingSpeed(), "media");
      assert.equal(p.getThinkingBudget("media"), 4096);
      assert.equal(p.getThinkingBudget("baja"), 1024);
      assert.equal(p.getThinkingBudget("alta"), 16384);

      p.setAiThinkingSpeed("alta");
      assert.equal(p.getAiThinkingSpeed(), "alta");
      assert.equal(p.getThinkingBudget(), 16384);
    });

    test("temperatura y presupuesto de contexto se leen y persisten correctamente", () => {
      localStorage.clear();
      assert.equal(p.getAiTemperature(), 0.25);
      p.setAiTemperature(0.7);
      assert.equal(p.getAiTemperature(), 0.7);

      assert.equal(p.getAiContextBudget(), 16000);
      p.setAiContextBudget("compact");
      assert.equal(p.getAiContextBudget(), 8000);
      p.setAiContextBudget("large");
      assert.equal(p.getAiContextBudget(), 40000);
    });
  });

  describe("Cuota en vivo, fecha de restablecimiento automático y diagnóstico de API keys", () => {
    beforeEach(() => {
      localStorage.clear();
      sessionStorage.clear();
      resetAuthSecurityState();
    });

    test("parseRateLimitResetDurationMs interpreta formatos Groq (h/m/s/ms), segundos numéricos y fechas HTTP", () => {
      const now = Date.UTC(2026, 10, 26, 14, 0, 0);
      assert.equal(p.parseRateLimitResetDurationMs("1h2m3s", now), (3600 + 120 + 3) * 1000);
      assert.equal(p.parseRateLimitResetDurationMs("7.66s", now), 7660);
      assert.equal(p.parseRateLimitResetDurationMs("500ms", now), 500);
      assert.equal(p.parseRateLimitResetDurationMs("45", now), 45_000);
      const futureIso = new Date(now + 120_000).toISOString();
      assert.equal(p.parseRateLimitResetDurationMs(futureIso, now), 120_000);
      assert.equal(p.parseRateLimitResetDurationMs("invalido", now), 0);
    });

    test("Groq: registra cabeceras x-ratelimit-* y restablece automáticamente al vencer resetAt", () => {
      const t0 = Date.UTC(2026, 10, 26, 14, 0, 0);
      const res = new Response("{}", {
        status: 200,
        headers: {
          "x-ratelimit-limit-requests": "14400",
          "x-ratelimit-remaining-requests": "14350",
          "x-ratelimit-reset-requests": "2h30m",
          "x-ratelimit-limit-tokens": "6000",
          "x-ratelimit-remaining-tokens": "0",
          "x-ratelimit-reset-tokens": "45s"
        }
      });

      p.recordProviderRateLimitFromResponse("groq", res, null, t0);

      // En t0 + 10s sigue limitado por tokens/min (reset en 35s)
      const limited = p.getProviderQuotaStatus("groq", t0 + 10_000);
      assert.equal(limited.state, "limited");
      assert.equal(limited.availablePct, 0);
      assert.match(limited.resetLabel, /Se restablece en 35 s/);

      // En t0 + 50s expiró la ventana de tokens/min pero sigue activa la de requests/día
      const active = p.getProviderQuotaStatus("groq", t0 + 50_000);
      assert.equal(active.state, "active");
      assert.equal(active.remainingTokens, null);
      assert.equal(active.remainingRequests, 14350);
      assert.ok(active.resetLabel.includes("Se restablece"));

      // Después de 2h30m ambas ventanas expiraron -> restablecimiento automático al 100%
      const reset = p.getProviderQuotaStatus("groq", t0 + 3 * 3_600_000);
      assert.equal(reset.state, "reset");
      assert.equal(reset.availablePct, 100);
      assert.equal(reset.resetLabel, "Cuota restablecida");

      // Llamada posterior sin registros vencidos vuelve a "ready" limpio
      const ready = p.getProviderQuotaStatus("groq", t0 + 4 * 3_600_000);
      assert.equal(ready.state, "ready");
      assert.equal(ready.availablePct, 100);
    });

    test("validateApiKey conserva el motivo real del servidor (Gemini) y soporta forceRevalidate", async () => {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error: { message: "API key expired. Please renew the API key." } }), {
          status: 400
        });
      const r1 = await p.validateApiKey("gemini", TEST_GEMINI_KEY);
      assert.equal(r1.status, "invalid");
      assert.match(r1.message, /rechazó la clave/);
      assert.match(r1.message, /API key expired/);

      // Sin forceRevalidate devuelve rechazo en caché de sesión sin consultar red
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      };
      const rCached = await p.validateApiKey("gemini", TEST_GEMINI_KEY);
      assert.equal(rCached.status, "invalid");
      assert.equal(rCached.rejectedInSession, true);
      assert.equal(calls, 0);

      // Con forceRevalidate re-verifica contra la red y marca válida
      const rFresh = await p.validateApiKey("gemini", TEST_GEMINI_KEY, undefined, { forceRevalidate: true });
      assert.equal(rFresh.status, "valid");
      assert.equal(calls, 1);
    });

    test("Gemini: acepta prefijo moderno AQ., preserva gemini-3.8-flash/3.5-flash-lite activos y no marca inválida clave ante 403 regional/cuota", async () => {
      // 1. Prefijo moderno AQ. de Google AI Studio
      const aqFmt = validateCredentialFormat("gemini", "AQ.Ab8RN6Lxyz1234567890abcdef");
      assert.equal(aqFmt.valid, true);

      // 2. Modelos activos en free tier AI Studio no se degradan ni sobrescriben
      localStorage.setItem("ide.ai.model.gemini", "gemini-3.8-flash");
      assert.equal(p.getSavedModel("gemini"), "gemini-3.8-flash");
      localStorage.setItem("ide.ai.model.gemini", "gemini-3.5-flash-lite");
      assert.equal(p.getSavedModel("gemini"), "gemini-3.5-flash-lite");
      localStorage.removeItem("ide.ai.model.gemini");
      assert.equal(p.getSavedModel("gemini"), "gemini-3-flash-preview");

      // 3. 403 por región/cuota sin rechazo de clave no debe marcar "invalid" ni envenenar la sesión
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error: { message: "User location is not supported for the API use." } }), {
          status: 403
        });
      const r403 = await p.validateApiKey("gemini", TEST_GEMINI_KEY);
      assert.equal(r403.status, "unknown");
      assert.equal(r403.nonKeyForbidden, true);
      assert.match(r403.message, /User location is not supported/);

      // Siguiente intento no quedó bloqueado en lista negra de sesión
      let nextCalls = 0;
      globalThis.fetch = async () => {
        nextCalls += 1;
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      };
      const rOk = await p.validateApiKey("gemini", TEST_GEMINI_KEY);
      assert.equal(rOk.status, "valid");
      assert.equal(nextCalls, 1);
    });
  });
});
