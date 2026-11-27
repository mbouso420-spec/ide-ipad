import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  AI_PROVIDERS,
  evaluateQuotaRecord,
  fetchLiveFreeModels,
  formatQuotaResetLabel,
  getNextOfficialQuotaResetAt,
  getProviderLocalUsage,
  getProviderQuotaStatus,
  hasStoredCredentials,
  parseRateLimitResetDurationMs,
  recordProviderLocalUsage,
  recordProviderRateLimitFromResponse,
  saveApiKey,
  setKeyStorageMode,
  streamAiCompletion
} from "../js/ai/providers.js";
import { QUOTA_SIMULATION_PRESETS, initSettingsModal } from "../js/ui/settingsModal.js";
import { THEME_CATALOG } from "../js/ui/themeManager.js";
import { keyboardRouter } from "../js/ui/keyboardRouter.js";
import { resetAuthSecurityState } from "../js/security/credentialGuard.js";

const TEST_GEMINI_KEY = "AIzaSyQuotaTestGeminiKey1234567890ab";
const TEST_GROQ_KEY = "gsk_QuotaTestGroqKey1234567890abcdef";
const TEST_MISTRAL_KEY = "mistralQuotaTestKey1234567890abcdef";

function createMockEl(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  if (attrs.id) el.id = attrs.id;
  if (attrs.class) el.className = attrs.class;
  if (attrs.type) el.type = attrs.type;
  if (attrs.checked !== undefined) el.checked = attrs.checked;
  if (attrs.value !== undefined) el.value = attrs.value;
  for (const [k, v] of Object.entries(attrs)) {
    if (!["id", "class", "type", "checked", "value"].includes(k)) {
      el.setAttribute(k, v);
    }
  }
  for (const ch of children) {
    el.appendChild(ch);
  }
  return el;
}

function buildSettingsDom({ openModelsTab = false } = {}) {
  document.body.children = [];
  const dialog = createMockEl("dialog", { id: "settings-dialog" });
  dialog.open = false;
  dialog.showModal = function () {
    this.open = true;
  };
  dialog.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };

  const btnClose = createMockEl("button", { id: "btn-close-settings" });
  const tabAppearance = createMockEl("button", {
    class: openModelsTab ? "settings-tab-btn" : "settings-tab-btn is-active",
    "data-tab": "appearance",
    "aria-selected": String(!openModelsTab)
  });
  const tabModels = createMockEl("button", {
    class: openModelsTab ? "settings-tab-btn is-active" : "settings-tab-btn",
    "data-tab": "models",
    "aria-selected": String(openModelsTab)
  });

  const selectTheme = createMockEl("select", { id: "select-theme" });
  const themeGrid = createMockEl("div", { id: "settings-theme-grid" });
  const panelAppearance = createMockEl("section", { class: "settings-tab-panel", "data-tab": "appearance" }, [
    selectTheme,
    themeGrid
  ]);
  panelAppearance.hidden = openModelsTab;

  const tokensPct = createMockEl("span", { id: "models-tokens-pct" });
  const meterFill = createMockEl("div", { id: "models-meter-fill" });
  const meterTrack = createMockEl("div", { class: "models-meter-track" }, [meterFill]);
  const tokensDetail = createMockEl("span", { id: "models-tokens-detail" });
  const tokensRemaining = createMockEl("span", { id: "models-tokens-remaining" });
  const simToggleBtn = createMockEl("button", { id: "btn-models-sim-toggle", type: "button", "aria-pressed": "false" });
  const simBar = createMockEl("div", { id: "models-sim-bar" });
  simBar.hidden = true;
  const modelsList = createMockEl("div", { id: "settings-active-models-list" });
  const panelModels = createMockEl("section", { class: "settings-tab-panel", "data-tab": "models" }, [
    tokensPct,
    meterTrack,
    tokensDetail,
    tokensRemaining,
    simToggleBtn,
    simBar,
    modelsList
  ]);
  panelModels.hidden = !openModelsTab;

  dialog.append(btnClose, tabAppearance, tabModels, panelAppearance, panelModels);
  document.body.appendChild(dialog);
  return { dialog, tabAppearance, tabModels, selectTheme, themeGrid, tokensPct, simToggleBtn, simBar, modelsList };
}

describe("Cuota en vivo, saneamiento AppSec y Modo Simulación", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    keyboardRouter.modalStack = [];
    if (document.documentElement.dataset) {
      delete document.documentElement.dataset.theme;
    }
  });

  test("parseRateLimitResetDurationMs limita longitud <=128, soporta us/µs y tolera nowMs inválido", () => {
    const now = Date.UTC(2026, 10, 26, 14, 0, 0);
    assert.equal(parseRateLimitResetDurationMs("250µs", now), 1);
    assert.equal(parseRateLimitResetDurationMs("500us", now), 1);
    assert.equal(parseRateLimitResetDurationMs("1s500µs", now), 1001);
    assert.equal(parseRateLimitResetDurationMs("a".repeat(129), now), 0);
    assert.equal(parseRateLimitResetDurationMs("30s", Number.NaN), 30_000);
  });

  test("formatQuotaResetLabel evita '60 min' y '1 h 60 min', maneja fechas inválidas y calendario mañana", () => {
    const t0 = new Date(2026, 10, 26, 10, 0, 0).getTime();
    const label59m59s = formatQuotaResetLabel(t0 + 3_599_000, t0);
    assert.ok(!label59m59s.includes("60 min"), `no debe mostrar 60 min: ${label59m59s}`);
    assert.ok(label59m59s.includes("(en 1 h)"), `esperado 1 h: ${label59m59s}`);

    const label1h59m59s = formatQuotaResetLabel(t0 + 7_199_000, t0);
    assert.ok(!label1h59m59s.includes("60 min"), `no debe mostrar 1 h 60 min: ${label1h59m59s}`);
    assert.ok(label1h59m59s.includes("(en 2 h)"), `esperado 2 h: ${label1h59m59s}`);

    assert.equal(formatQuotaResetLabel(Number.NaN, t0), "");
    assert.equal(formatQuotaResetLabel(Infinity, t0), "");
    assert.equal(formatQuotaResetLabel(t0 + 60_000, Number.NaN), "");

    const tomorrowMorning = new Date(2026, 10, 27, 8, 30, 0).getTime();
    const labelTomorrow = formatQuotaResetLabel(tomorrowMorning, t0);
    assert.ok(labelTomorrow.includes("mañana"), `esperado mañana: ${labelTomorrow}`);
  });

  test("AppSec: readRawQuotaRecord/getProviderQuotaStatus rechaza Arrays, __proto__, objetos maliciosos y timestamps extremos", () => {
    const now = Date.UTC(2026, 10, 26, 14, 0, 0);

    // 1. Array en localStorage
    localStorage.setItem("ide.ai.rateLimit.groq", JSON.stringify([1, 2, 3]));
    assert.equal(getProviderQuotaStatus("groq", now).state, "ready");

    // 2. Payload con __proto__ y objetos maliciosos (crash DoS en toLocaleString)
    localStorage.setItem(
      "ide.ai.rateLimit.groq",
      '{"__proto__":{"polluted":true},"remainingRequests":{"toLocaleString":null},"limitRequests":100,"retryAfterAt":"x","openRouterUsage":{"limitRemaining":{"toString":null},"limitReset":"' +
        "R".repeat(120) +
        '"}}'
    );
    const st = getProviderQuotaStatus("groq", now);
    assert.equal(({}).polluted, undefined);
    assert.equal(st.remainingRequests, null);
    assert.equal(st.retryAfterAt, null);
    assert.equal(st.openRouterUsage, null);

    // 3. Timestamp gigante (> 8.64e15) se acota a MAX_TRACKED_RESET_WINDOW_MS y nunca produce Invalid Date
    localStorage.setItem(
      "ide.ai.rateLimit.groq",
      JSON.stringify({ retryAfterAt: 9e20, limitTokens: 1000, remainingTokens: 0 })
    );
    const clamped = getProviderQuotaStatus("groq", now);
    assert.equal(clamped.state, "limited");
    assert.ok(clamped.retryAfterAt <= now + 31 * 86_400_000);
    assert.ok(!clamped.resetLabel.includes("Invalid Date"), clamped.resetLabel);
  });

  test("evaluateQuotaRecord es puro, detecta 'warning' (<=20%) y mantiene aviso 'reset' por 5 min", () => {
    const t0 = Date.UTC(2026, 10, 26, 14, 0, 0);

    // Estado warning (15% restante) sin tocar localStorage
    const warn = evaluateQuotaRecord(
      "groq",
      { limitRequests: 100, remainingRequests: 15, resetRequestsAt: t0 + 120_000 },
      t0
    );
    assert.equal(warn.state, "warning");
    assert.equal(warn.availablePct, 15);
    assert.equal(localStorage.getItem("ide.ai.rateLimit.groq"), null);

    // Persistencia de aviso 'reset' durante 5 minutos tras rollover en getProviderQuotaStatus
    const res = new Response("{}", {
      status: 429,
      headers: { "retry-after": "10" }
    });
    recordProviderRateLimitFromResponse("groq", res, null, t0);
    const r1 = getProviderQuotaStatus("groq", t0 + 15_000);
    assert.equal(r1.state, "reset");
    assert.equal(r1.availablePct, 100);
    // 2ª lectura 2 segundos después sigue mostrando "reset" (no desaparece en el siguiente tick!)
    const r2 = getProviderQuotaStatus("groq", t0 + 17_000);
    assert.equal(r2.state, "reset");
    assert.equal(r2.availablePct, 100);
    // Pasados los 5 minutos vuelve a "ready" limpio y borra storage
    const r3 = getProviderQuotaStatus("groq", t0 + 10 * 60_000);
    assert.equal(r3.state, "ready");
    assert.equal(localStorage.getItem("ide.ai.rateLimit.groq"), null);
  });

  test("Respeta modo de almacenamiento sessionStorage para cuotas", () => {
    setKeyStorageMode("session");
    const t0 = Date.UTC(2026, 10, 26, 14, 0, 0);
    const res = new Response("{}", { status: 429, headers: { "retry-after": "30" } });
    recordProviderRateLimitFromResponse("mistral", res, null, t0);
    assert.equal(localStorage.getItem("ide.ai.rateLimit.mistral"), null);
    assert.ok(sessionStorage.getItem("ide.ai.rateLimit.mistral"));
    assert.equal(getProviderQuotaStatus("mistral", t0 + 5_000).state, "limited");
  });

  test("429 seguido de fallback 200 OK sin cabeceras limpia retryAfterAt atascado", () => {
    const t0 = Date.UTC(2026, 10, 26, 14, 0, 0);
    recordProviderRateLimitFromResponse("groq", new Response("{}", { status: 429, headers: { "retry-after": "60" } }), null, t0);
    assert.equal(getProviderQuotaStatus("groq", t0 + 2_000).state, "limited");

    // Fallback exitoso 200 OK sin cabeceras x-ratelimit-*
    recordProviderRateLimitFromResponse("groq", new Response("{}", { status: 200 }), null, t0 + 3_000);
    assert.equal(getProviderQuotaStatus("groq", t0 + 3_000).state, "ready");
  });

  test("Mistral headers (tokens-minute, req-minute, tokens-month) y OpenRouter expiración diaria UTC", () => {
    const t0 = Date.UTC(2026, 10, 26, 23, 50, 0);
    const mistralRes = new Response("{}", {
      status: 200,
      headers: {
        "x-ratelimit-limit-tokens-minute": "500000",
        "x-ratelimit-remaining-tokens-minute": "75000",
        "x-ratelimit-limit-req-minute": "60",
        "x-ratelimit-remaining-req-minute": "48"
      }
    });
    recordProviderRateLimitFromResponse("mistral", mistralRes, null, t0);
    const mStatus = getProviderQuotaStatus("mistral", t0 + 1_000);
    assert.equal(mStatus.state, "warning"); // 75k / 500k = 15%
    assert.equal(mStatus.limitTokens, 500000);
    assert.equal(mStatus.remainingTokens, 75000);
    assert.equal(mStatus.limitRequests, 60);
    assert.equal(mStatus.remainingRequests, 48);

    // OpenRouter usageDaily expira al cruzar medianoche UTC
    recordProviderRateLimitFromResponse(
      "openrouter",
      new Response("{}", { status: 200 }),
      { data: { limit: 10, limit_remaining: 8.5, usage_daily: 0.25, limit_reset: "daily" } },
      t0
    );
    assert.ok(getProviderQuotaStatus("openrouter", t0 + 60_000).openRouterUsage);
    // Día UTC siguiente (00:10 UTC del día 27)
    const nextUtcDay = Date.UTC(2026, 10, 27, 0, 10, 0);
    const afterMidnight = getProviderQuotaStatus("openrouter", nextUtcDay);
    assert.equal(afterMidnight.openRouterUsage, null);
    assert.equal(afterMidnight.state, "reset");
  });

  test("Gemini 429 extrae retryDelay del cuerpo JSON y fetchLiveFreeModels registra 429", async () => {
    const before = Date.now();
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.endsWith("/models") || s.includes("/models?")) {
        return new Response(
          JSON.stringify({ models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }] }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 429,
            message: "Quota exceeded. Please retry in 34s.",
            details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" }]
          }
        }),
        { status: 429 }
      );
    };
    const ac = new AbortController();
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => origSetTimeout(fn, ms < 5000 ? 0 : ms, ...rest);
    try {
      await assert.rejects(
        streamAiCompletion({
          providerId: "gemini",
          model: "gemini-2.5-flash",
          apiKey: TEST_GEMINI_KEY,
          systemPrompt: "sys",
          history: [{ role: "user", content: "hola" }],
          onChunk() {},
          signal: ac.signal
        })
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
    const gQuota = getProviderQuotaStatus("gemini", before + 1_000);
    assert.equal(gQuota.state, "limited");
    assert.ok(gQuota.remainingMs >= 28_000 && gQuota.remainingMs <= 36_000, `retryDelay esperado ~34s, recibido ${gQuota.remainingMs}`);

    // fetchLiveFreeModels registra 429
    globalThis.fetch = async () => new Response("{}", { status: 429, headers: { "retry-after": "22" } });
    await assert.rejects(fetchLiveFreeModels("mistral", TEST_MISTRAL_KEY));
    const mQuota = getProviderQuotaStatus("mistral");
    assert.equal(mQuota.state, "limited");
    assert.ok(mQuota.remainingMs > 15_000 && mQuota.remainingMs <= 23_000);
  });

  test("SettingsModal: muestra cadencia sin API key y Modo Simulación visual sin contaminar storage", () => {
    const dom = buildSettingsDom({ openModelsTab: true });
    const modal = initSettingsModal({
      editor: null,
      getContextSnapshot: () => ({ activeFile: { content: "const x = 1;" }, otherOpenFiles: [] })
    });
    modal.open();

    // 1. Sin API key: muestra estado unconfigured con cadencia de reset de cada proveedor
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="unconfigured"'));
    assert.ok(dom.modelsList.innerHTML.includes(AI_PROVIDERS.groq.resetCadence));
    assert.equal(hasStoredCredentials(), false);
    assert.equal(localStorage.length, 0);
    assert.equal(sessionStorage.length, 0);

    // 2. Activar Modo Simulación -> preset "mixed" con los 4 estados y barras de cuota
    assert.equal(QUOTA_SIMULATION_PRESETS.length, 6);
    dom.simToggleBtn.click();
    assert.equal(dom.simBar.hidden, false);
    assert.equal(dom.simToggleBtn.getAttribute("aria-pressed"), "true");
    assert.ok(dom.tokensPct.textContent.includes("Vista previa simulada"));
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="ready"'));
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="active"'));
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="warning"'));
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="limited"'));
    assert.ok(dom.modelsList.innerHTML.includes("models-quota-bar"));
    // Cero contaminación en storage ni credenciales
    assert.equal(localStorage.length, 0);
    assert.equal(sessionStorage.length, 0);
    assert.equal(hasStoredCredentials(), false);

    // 3. Pulsar "Avanzar reset" hace rollover inmediato de Mistral (limited -> reset)
    const advanceBtn = dom.simBar.querySelector('[data-sim-action="advance-reset"]');
    assert.ok(advanceBtn, "debe existir botón Avanzar reset con cuenta regresiva activa");
    advanceBtn.click();
    assert.ok(dom.modelsList.innerHTML.includes('data-quota-state="reset"'));
    assert.ok(dom.modelsList.innerHTML.includes("Cuota restablecida"));
    assert.equal(localStorage.length, 0);

    // 4. Probar preset "warning" y preset "reset"
    const warnBtn = dom.simBar.querySelector('[data-sim-preset="warning"]');
    warnBtn.click();
    assert.ok(dom.modelsList.innerHTML.includes("Cerca del límite"));

    const resetBtn = dom.simBar.querySelector('[data-sim-preset="reset"]');
    resetBtn.click();
    assert.ok(dom.modelsList.innerHTML.includes("Cuota restablecida · 100% disponible"));

    // 5. Cerrar modal sale automáticamente del modo simulación
    modal.close();
    assert.equal(dom.simBar.hidden, true);
    assert.equal(dom.simToggleBtn.getAttribute("aria-pressed"), "false");
    assert.equal(localStorage.length, 0);
    modal.destroy();
  });

  test("SettingsModal: Theme Swatch Grid sincroniza los 10 temas y resiste localStorage envenenado", () => {
    // Envenenar localStorage antes de abrir Settings
    saveApiKey("groq", TEST_GROQ_KEY);
    localStorage.setItem(
      "ide.ai.rateLimit.groq",
      JSON.stringify({ remainingRequests: { toLocaleString: null }, limitRequests: 100, retryAfterAt: 9e20 })
    );

    let notifiedTheme = null;
    const dom = buildSettingsDom({ openModelsTab: false });
    const modal = initSettingsModal({
      editor: null,
      onThemeChange: (id) => {
        notifiedTheme = id;
      }
    });
    modal.open();

    // Swatch cards renderizados para los 10 temas
    const cards = dom.themeGrid.querySelectorAll(".theme-swatch-card");
    assert.equal(cards.length, THEME_CATALOG.length);
    assert.equal(cards.length, 10);

    // Clic en tarjeta "tokyo-night" aplica tema y sincroniza select
    const tokyoCard = dom.themeGrid.querySelector('[data-theme-id="tokyo-night"]');
    assert.ok(tokyoCard);
    tokyoCard.click();
    assert.equal(document.documentElement.dataset.theme, "tokyo-night");
    assert.equal(dom.selectTheme.value, "tokyo-night");
    assert.equal(notifiedTheme, "tokyo-night");
    assert.equal(tokyoCard.getAttribute("aria-checked"), "true");

    // En modo real con clave limitada refleja badge-limited sin crashear
    assert.ok(dom.tokensPct.textContent.includes("Límite temporal alcanzado"));
    modal.destroy();
  });

  test("SettingsModal: intervalo de cuenta regresiva solo corre en pestaña Modelos abierta y se limpia al cerrar", () => {
    let intervalsStarted = 0;
    let intervalsCleared = 0;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    let capturedCb = null;
    globalThis.setInterval = (fn) => {
      intervalsStarted += 1;
      capturedCb = fn;
      return intervalsStarted;
    };
    globalThis.clearInterval = () => {
      intervalsCleared += 1;
    };

    try {
      const dom = buildSettingsDom({ openModelsTab: false });
      const modal = initSettingsModal({ editor: null });
      modal.open();
      // En pestaña Apariencia no se arranca ningún timer
      assert.equal(intervalsStarted, 0);

      // Cambiar a pestaña Modelos y activar simulación "mixed" (tiene cuenta regresiva activa)
      dom.tabModels.click();
      dom.simToggleBtn.click();
      assert.equal(intervalsStarted, 1);
      assert.equal(typeof capturedCb, "function");

      // Cambiar a Apariencia detiene el timer
      dom.tabAppearance.click();
      assert.equal(intervalsCleared, 1);

      // Volver a Modelos reanuda el timer
      dom.tabModels.click();
      assert.equal(intervalsStarted, 2);

      // Cerrar modal detiene el timer y sale de simulación
      modal.close();
      assert.ok(intervalsCleared >= 2);
      assert.equal(dom.simBar.hidden, true);
      modal.destroy();
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  });

  test("getNextOfficialQuotaResetAt calcula reinicios UTC exactos (Gemini PST/PDT, OpenRouter UTC, Mistral mensual, Groq 24h) y formatQuotaResetLabel soporta varios días", () => {
    // 1. Gemini en invierno PT (PST = UTC-8): 2026-11-26 15:00 UTC => medianoche PT es 2026-11-27 08:00 UTC
    const winterNow = Date.UTC(2026, 10, 26, 15, 0, 0);
    const gemWinter = getNextOfficialQuotaResetAt("gemini", winterNow);
    assert.equal(gemWinter.resetKind, "daily");
    assert.equal(gemWinter.periodKey, "2026-11-26");
    assert.equal(gemWinter.resetAt, Date.UTC(2026, 10, 27, 8, 0, 0));

    // 2. Gemini en verano PT (PDT = UTC-7): 2026-07-15 15:00 UTC => medianoche PT es 2026-07-16 07:00 UTC
    const summerNow = Date.UTC(2026, 6, 15, 15, 0, 0);
    const gemSummer = getNextOfficialQuotaResetAt("gemini", summerNow);
    assert.equal(gemSummer.periodKey, "2026-07-15");
    assert.equal(gemSummer.resetAt, Date.UTC(2026, 6, 16, 7, 0, 0));

    // 3. OpenRouter: 00:00 UTC del día siguiente
    const orSched = getNextOfficialQuotaResetAt("openrouter", winterNow);
    assert.equal(orSched.resetAt, Date.UTC(2026, 10, 27, 0, 0, 0));
    assert.equal(orSched.periodKey, "2026-11-26");

    // 4. Mistral: 1° del mes siguiente 00:00 UTC
    const misSched = getNextOfficialQuotaResetAt("mistral", winterNow);
    assert.equal(misSched.resetKind, "monthly");
    assert.equal(misSched.periodKey, "2026-11");
    assert.equal(misSched.resetAt, Date.UTC(2026, 11, 1, 0, 0, 0));

    // 5. Groq: ventana móvil de 24 h sin reloj fijo previo
    const groqSched = getNextOfficialQuotaResetAt("groq", winterNow);
    assert.equal(groqSched.resetKind, "rolling24h");
    assert.equal(groqSched.resetAt, null);

    // 6. formatQuotaResetLabel para múltiples días (3 d 4 h) sin "76 h"
    const multiDayLabel = formatQuotaResetLabel(winterNow + (3 * 24 + 4) * 3_600_000, winterNow);
    assert.ok(multiDayLabel.includes("(en 3 d 4 h)"), `esperado 3 d 4 h: ${multiDayLabel}`);
  });

  test("recordProviderLocalUsage y getProviderLocalUsage acumulan, respetan sessionStorage y se reinician solos al vencer el período", () => {
    const t0 = Date.UTC(2026, 10, 26, 20, 0, 0);
    recordProviderLocalUsage("gemini", { promptTokens: 120, completionTokens: 80, totalTokens: 200 }, t0);
    recordProviderLocalUsage("gemini", { totalTokens: 350 }, t0 + 5_000);

    const active = getProviderLocalUsage("gemini", t0 + 10_000);
    assert.equal(active.requests, 2);
    assert.equal(active.tokens, 550);
    assert.equal(active.periodLabel, "hoy");

    // Cruzar medianoche PT (2026-11-27 08:05 UTC) reinicia automáticamente a 0
    const afterPtMidnight = Date.UTC(2026, 10, 27, 8, 5, 0);
    const rolled = getProviderLocalUsage("gemini", afterPtMidnight);
    assert.equal(rolled.requests, 0);
    assert.equal(rolled.tokens, 0);
    assert.equal(localStorage.getItem("ide.ai.localUsage.gemini"), null);

    // Modo sessionStorage aísla uso local y rechaza payload envenenado
    setKeyStorageMode("session");
    localStorage.setItem("ide.ai.localUsage.groq", JSON.stringify([1, 2, 3]));
    recordProviderLocalUsage("groq", { estimatedChars: 400 }, t0);
    assert.equal(localStorage.getItem("ide.ai.localUsage.groq"), null);
    assert.ok(sessionStorage.getItem("ide.ai.localUsage.groq"));
    const groqUsage = getProviderLocalUsage("groq", t0 + 1_000);
    assert.equal(groqUsage.requests, 1);
    assert.equal(groqUsage.tokens, 100);
    // Tras 24 h expira solo
    assert.equal(getProviderLocalUsage("groq", t0 + 24 * 3_600_000 + 1_000).requests, 0);
  });

  test("streamAiCompletion captura usageMetadata real de Gemini y x_groq.usage de Groq, y SettingsModal muestra uso local + reinicio sin barra engañosa de contexto", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes("generativelanguage.googleapis.com") && s.includes("streamGenerateContent")) {
        return new Response(
          "data: " +
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: "Hola!" }] } }],
              usageMetadata: { promptTokenCount: 45, candidatesTokenCount: 15, totalTokenCount: 60 }
            }) +
            "\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      if (s.includes("api.groq.com/openai/v1/chat/completions")) {
        return new Response(
          'data: {"choices":[{"delta":{"content":"Ok"}}]}\n\n' +
            'data: {"choices":[],"x_groq":{"usage":{"prompt_tokens":30,"completion_tokens":10,"total_tokens":40}}}\n\n' +
            "data: [DONE]\n\n",
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      return new Response(JSON.stringify({ models: [], data: [] }), { status: 200 });
    };

    try {
      saveApiKey("gemini", TEST_GEMINI_KEY);
      saveApiKey("groq", TEST_GROQ_KEY);

      await streamAiCompletion({
        providerId: "gemini",
        model: "gemini-2.5-flash",
        apiKey: TEST_GEMINI_KEY,
        systemPrompt: "sys",
        history: [{ role: "user", content: "hola" }],
        onChunk() {}
      });
      await streamAiCompletion({
        providerId: "groq",
        model: "llama-3.3-70b-versatile",
        apiKey: TEST_GROQ_KEY,
        systemPrompt: "sys",
        history: [{ role: "user", content: "hola" }],
        onChunk() {}
      });

      assert.equal(getProviderLocalUsage("gemini").tokens, 60);
      assert.equal(getProviderLocalUsage("groq").tokens, 40);

      const dom = buildSettingsDom({ openModelsTab: true });
      const modal = initSettingsModal({
        editor: null,
        getContextSnapshot: () => ({ activeFile: { content: "int main() { return 0; }" }, otherOpenFiles: [] })
      });
      modal.open();

      const html = dom.modelsList.innerHTML;
      assert.ok(html.includes("Uso en este dispositivo (hoy): 1 consulta · 60 tokens"));
      assert.ok(html.includes("Uso en este dispositivo (últimas 24 h): 1 consulta · 40 tokens"));
      assert.ok(html.includes("Se restablece"));
      assert.equal(html.includes("models-provider-meter"), false, "No debe mostrar barra verde engañosa de ventana de contexto");
      assert.equal(html.includes("tokens libres"), false, "No debe mostrar 'tokens libres' engañoso en tarjetas");
      assert.ok(html.includes("Archivos abiertos:"));
      modal.close();
      modal.destroy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("AI_PROVIDERS define consoleUrl HTTPS válido y consoleLabel en los 4 proveedores", () => {
    const expected = {
      gemini: { url: "https://aistudio.google.com/usage", label: "Google AI Studio" },
      groq: { url: "https://console.groq.com/settings/limits", label: "Consola Groq" },
      openrouter: { url: "https://openrouter.ai/settings/keys", label: "Panel OpenRouter" },
      mistral: { url: "https://console.mistral.ai/usage", label: "Consola Mistral" }
    };

    const ids = Object.keys(AI_PROVIDERS);
    assert.equal(ids.length, 4);
    for (const id of ids) {
      const p = AI_PROVIDERS[id];
      assert.equal(typeof p.consoleUrl, "string");
      assert.ok(p.consoleUrl.startsWith("https://"), `${id} debe usar consoleUrl HTTPS`);
      assert.doesNotThrow(() => new URL(p.consoleUrl));
      assert.equal(typeof p.consoleLabel, "string");
      assert.ok(p.consoleLabel.trim().length > 0, `${id} debe definir consoleLabel`);
      assert.equal(p.consoleUrl, expected[id].url);
      assert.equal(p.consoleLabel, expected[id].label);
    }
  });

  test("SettingsModal renderiza enlace seguro a consola oficial con target=_blank y rel=noopener noreferrer solo en proveedores conectados o simulados", () => {
    // 1. Solo Gemini conectado -> solo aparece enlace de Google AI Studio
    saveApiKey("gemini", TEST_GEMINI_KEY);
    const dom = buildSettingsDom({ openModelsTab: true });
    const modal = initSettingsModal({
      editor: null,
      getContextSnapshot: () => ({ activeFile: { content: "const a = 1;" }, otherOpenFiles: [] })
    });
    modal.open();

    const html = dom.modelsList.innerHTML;
    assert.ok(
      html.includes(
        '<a class="models-quota-console-link" href="https://aistudio.google.com/usage" target="_blank" rel="noopener noreferrer">Ver en Google AI Studio ↗</a>'
      ),
      "Debe renderizar el enlace seguro para el proveedor conectado"
    );
    assert.equal(
      html.includes("https://console.groq.com/settings/limits"),
      false,
      "No debe renderizar enlace de consola para proveedores sin API key"
    );

    // 2. Modo Simulación muestra los 4 enlaces con atributos seguros
    dom.simToggleBtn.click();
    const simHtml = dom.modelsList.innerHTML;
    for (const p of Object.values(AI_PROVIDERS)) {
      assert.ok(
        simHtml.includes(
          `<a class="models-quota-console-link" href="${p.consoleUrl}" target="_blank" rel="noopener noreferrer">Ver en ${p.consoleLabel} ↗</a>`
        ),
        `Falta enlace de consola simulado para ${p.id}`
      );
    }

    modal.close();
    modal.destroy();
  });
});
