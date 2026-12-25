import "./setup.js";
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const p = await import("../js/ai/providers.js");
const { createErrorMarkersController } = await import("../js/editor/errorMarkersController.js");
const { buildLoopGuardRuntime } = await import("../js/preview/loopGuard.js");

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("Fase 2 QA — regresiones de bugs de Fase 1", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    p.setKeyStorageMode("local");
  });

  test("Bug 1: OpenRouter (endpoint público) no marca la clave como verificada", () => {
    const src = read("js/ai/chatSettingsPanel.js");
    assert.match(src, /if \(targetKey && targetProviderId !== "openrouter"\) \{\s*keyChecks\.set\(/);
  });

  test("Bug 2: cuota restante > 0 pero < 0.5% reporta 'warning' y no 'active'", () => {
    const t0 = Date.UTC(2026, 10, 26, 14, 0, 0);
    const res = new Response("{}", {
      status: 200,
      headers: {
        "x-ratelimit-limit-tokens": "100000",
        "x-ratelimit-remaining-tokens": "100",
        "x-ratelimit-reset-tokens": "45s"
      }
    });
    p.recordProviderRateLimitFromResponse("groq", res, null, t0);
    const st = p.getProviderQuotaStatus("groq", t0 + 1000);
    assert.equal(st.state, "warning");
    assert.equal(st.availablePct, 1);
  });

  test("Bug 3: localUsage migra a sessionStorage y se borra al rotar la API key", () => {
    p.recordProviderLocalUsage("groq", { totalTokens: 10 });
    assert.ok(localStorage.getItem("ide.ai.localUsage.groq"));
    p.setKeyStorageMode("session");
    assert.equal(localStorage.getItem("ide.ai.localUsage.groq"), null);
    assert.ok(sessionStorage.getItem("ide.ai.localUsage.groq"));
    p.saveApiKey("groq", "gsk_ValidFormatGroqKey1234567890abcd1");
    assert.equal(sessionStorage.getItem("ide.ai.localUsage.groq"), null);
    assert.equal(localStorage.getItem("ide.ai.localUsage.groq"), null);
  });

  test("Bug 4: replaceLiveMarkers deduplica (línea, mensaje) y no reporta cambios en la segunda corrida", () => {
    const c = createErrorMarkersController({ enableGlobalRuler: false });
    const issues = [
      { line: 3, message: "url rota", severity: "warning" },
      { line: 3, message: "url rota", severity: "warning" }
    ];
    const r1 = c.replaceLiveMarkers("a.css", issues);
    assert.equal(r1.changed, true);
    assert.equal(r1.markers.length, 1);
    const r2 = c.replaceLiveMarkers("a.css", issues);
    assert.equal(r2.changed, false);
  });

  test("Bug 5: onAccept del autocompletado fallback dispara notifyDocEdited (live lint)", () => {
    const src = read("js/editor/fallbackEditor.js");
    const m = src.match(/onAccept\(item, wordRange\) \{[\s\S]*?\n {4}\}\n {2}\}\);/);
    assert.ok(m, "onAccept localizado");
    assert.match(m[0], /notifyDocEdited\(textarea\.value\)/);
    assert.doesNotMatch(m[0], /onDocChange\(/);
  });

  test("Bug 6: LoopGuard no dispara falso positivo tras ocultar la pestaña (heartbeat detenido)", () => {
    let fakeNow = 0;
    let hiddenHandler = null;
    const doc = {
      hidden: false,
      addEventListener: (ev, fn) => {
        if (ev === "visibilitychange") hiddenHandler = fn;
      }
    };
    const sandbox = {
      document: doc,
      Date: { now: () => fakeNow },
      Error,
      console: { error() {} },
      setInterval: () => 7,
      clearInterval() {},
      clearTimeout() {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(buildLoopGuardRuntime(100), sandbox);
    doc.hidden = true;
    hiddenHandler();
    fakeNow = 5000;
    assert.doesNotThrow(() => vm.runInNewContext("__studioLoopGuard(1)", sandbox));
    // Un bucle realmente infinito sigue detectándose
    fakeNow = 5300;
    assert.throws(() => {
      for (let i = 0; i < 64; i++) vm.runInNewContext("__studioLoopGuard(2)", sandbox);
    }, (err) => err?.isLoopGuardError === true);
  });
});
