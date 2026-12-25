import test from "node:test";
import assert from "node:assert/strict";

import es from "../js/i18n/locales/es.js";
import en from "../js/i18n/locales/en.js";
import pt from "../js/i18n/locales/pt.js";
import fr from "../js/i18n/locales/fr.js";
import de from "../js/i18n/locales/de.js";
import it from "../js/i18n/locales/it.js";

const ALL_LOCALES = { es, en, pt, fr, de, it };
const NON_BASE_LOCALES = { en, pt, fr, de, it };

function extractPlaceholders(str) {
  const matches = [];
  const re = /\{([a-zA-Z0-9_.-]+)\}/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    matches.push(m[1]);
  }
  return matches.sort();
}

// Términos técnicos/marcas/etiquetas cortas legítimamente idénticos en múltiples idiomas
const IDENTICAL_ALLOWLIST = new Set([
  "common.ok",
  "editor.wrap",
  "editor.symbols",
  "drawer.tab.console",
  "status.console",
  "status.online",
  "status.offline",
  "preview.console",
  "settings.language.label",
  "settings.tab.editor",
  "settings.shortcuts.cat.editor",
  "settings.about.readmeLink",
  "settings.pwa.version",
  "github.branch.label",
  "github.openGist",
  "assistant.tokenCounter.title",
  // Abreviaturas / formatos cortos o palabras idénticas entre idiomas romances
  "common.default",
  "common.none",
  "rail.repo.label",
  "explorer.autosave",
  "explorer.exportZip",
  "preview.autoreload",
  "status.cursor",
  "status.cursorSel",
  "settings.models.quotaReady",
  "settings.models.quotaReset",
  "settings.models.quotaBalance",
  "settings.models.badgeConnected",
  "settings.models.badgeDisconnected",
  "settings.models.verify",
  "settings.models.activeBtn",
  "settings.models.configureBtn",
  "settings.storage.fallback",
  "settings.shortcuts.cat.general",
  "settings.shortcuts.cat.navigation",
  "settings.shortcuts.cat.file",
  "settings.shortcuts.cat.panels",
  "settings.shortcuts.cat.search",
  "settings.tab.models",
  "settings.tab.storage",
  "settings.tab.appearance",
  "settings.tab.shortcuts",
  "settings.tab.about",
  "topbar.assistant",
  "assistant.title",
  "assistant.cmd.test",
  "assistant.thinking.low",
  "github.connect",
  "github.backupGist",
  "github.publishVisibility.private",
  "github.publishVisibility.public",
  "settings.models.simExit",
  "settings.models.simPreset.ready",
  "settings.models.simPreset.active",
  "settings.models.simPreset.reset",
  "settings.models.badgeSimulated",
  "settings.models.reqSingular",
  "settings.models.reqPlural",
  "settings.models.quotaReadyOpenRouter",
  // Frases legítimamente idénticas entre español y portugués / nombres técnicos (cognados exactos)
  "editor.panel.aria",
  "editor.symbolBar",
  "status.zen.title",
  "settings.models.connectedBadge",
  "settings.models.configureTitle",
  "quickOpen.commandsTitle",
  "project.tpl.ts.name",
  "preview.title.rust",
  "preview.title.go",
  "preview.title.java",
  "preview.title.csharp",
  "preview.title.c",
  "preview.title.cpp",
  "preview.useRemoteCompiler",
  "cRunner.modeAuto",
  "cRunner.modeWandbox",
  "cRunner.modeWasm"
]);

function looksLikeMultiWordSpanishSentence(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  return true;
}

test("i18n: paridad exacta de 100% de claves entre es y en/pt/fr/de/it", () => {
  const baseKeys = Object.keys(es).sort();
  assert.ok(baseKeys.length >= 500, `Se esperaban >= 500 claves en es.js, se encontraron ${baseKeys.length}`);

  for (const [code, dict] of Object.entries(NON_BASE_LOCALES)) {
    const keys = Object.keys(dict).sort();
    const missing = baseKeys.filter((k) => !Object.prototype.hasOwnProperty.call(dict, k));
    const extra = keys.filter((k) => !Object.prototype.hasOwnProperty.call(es, k));
    assert.deepEqual(missing, [], `[${code}] faltan ${missing.length} clave(s): ${missing.slice(0, 10).join(", ")}`);
    assert.deepEqual(extra, [], `[${code}] sobran ${extra.length} clave(s): ${extra.slice(0, 10).join(", ")}`);
  }
});

test("i18n: integridad de placeholders {param} en los 6 idiomas", () => {
  const baseKeys = Object.keys(es);
  for (const [code, dict] of Object.entries(NON_BASE_LOCALES)) {
    const mismatches = [];
    for (const key of baseKeys) {
      const esPh = extractPlaceholders(es[key]);
      const locPh = extractPlaceholders(dict[key] || "");
      if (esPh.join("|") !== locPh.join("|")) {
        mismatches.push(`${key}: es=[${esPh.join(",")}] vs ${code}=[${locPh.join(",")}]`);
      }
    }
    assert.deepEqual(mismatches, [], `[${code}] placeholders incompatibles: ${mismatches.join("; ")}`);
  }
});

test("i18n: sin cadenas vacías ni frases en español copiadas sin traducir", () => {
  for (const [code, dict] of Object.entries(ALL_LOCALES)) {
    const empties = [];
    for (const [key, value] of Object.entries(dict)) {
      if (typeof value !== "string" || value.trim().length === 0) {
        empties.push(key);
      }
    }
    assert.deepEqual(empties, [], `[${code}] claves vacías o no-string: ${empties.join(", ")}`);
  }

  for (const [code, dict] of Object.entries(NON_BASE_LOCALES)) {
    const untranslated = [];
    for (const key of Object.keys(es)) {
      if (IDENTICAL_ALLOWLIST.has(key)) continue;
      if (dict[key] === es[key] && looksLikeMultiWordSpanishSentence(es[key])) {
        untranslated.push(`${key}="${es[key]}"`);
      }
    }
    assert.deepEqual(
      untranslated,
      [],
      `[${code}] posibles frases en español sin traducir (${untranslated.length}): ${untranslated.slice(0, 10).join(" | ")}`
    );
  }
});

test("i18n runtime: t(), interpolación, fallback, setLanguage(), persistencia, applyTranslations() anti-XSS y evento", async () => {
  const store = new Map();
  const dispatched = [];
  const docEl = { lang: "es" };

  function makeFakeElement(attrs = {}) {
    const attrMap = new Map(Object.entries(attrs));
    return {
      textContent: "",
      innerHTML: "__UNCHANGED__",
      getAttribute(name) {
        return attrMap.has(name) ? attrMap.get(name) : null;
      },
      setAttribute(name, val) {
        attrMap.set(name, String(val));
      },
      _attrs: attrMap
    };
  }

  const fakeNodes = [
    makeFakeElement({ "data-i18n": "common.save" }),
    makeFakeElement({ "data-i18n-placeholder": "search.replace.placeholder" }),
    makeFakeElement({ "data-i18n-title": "topbar.preview.title" }),
    makeFakeElement({ "data-i18n-aria-label": "rail.files.aria" })
  ];

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevCustomEvent = globalThis.CustomEvent;

  const fakeStorage = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    }
  };

  globalThis.localStorage = fakeStorage;
  globalThis.CustomEvent = class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.document = {
    documentElement: docEl,
    querySelectorAll(selector) {
      assert.ok(selector.includes("[data-i18n]"));
      return fakeNodes;
    }
  };
  globalThis.window = {
    localStorage: fakeStorage,
    dispatchEvent(evt) {
      dispatched.push(evt);
      return true;
    }
  };

  try {
    const mod = await import(`../js/i18n/i18n.js?t=${Date.now()}`);
    const {
      LANGUAGE_STORAGE_KEY,
      SUPPORTED_LANGUAGE_CODES,
      getLanguage,
      setLanguage,
      setLanguageAsync,
      t,
      applyTranslations
    } = mod;

    assert.deepEqual([...SUPPORTED_LANGUAGE_CODES], ["es", "en", "pt", "fr", "de", "it"]);
    assert.equal(LANGUAGE_STORAGE_KEY, "ide.ui.language");

    // setLanguageAsync -> en (lazy load real) + persistencia + <html lang> + DOM + evento
    await setLanguageAsync("en");
    assert.equal(getLanguage(), "en");
    assert.equal(docEl.lang, "en");
    assert.equal(store.get("ide.ui.language"), "en");
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, "studio:language-change");
    assert.equal(dispatched[0].detail.lang, "en");

    // applyTranslations actualiza textContent y atributos sin tocar innerHTML
    assert.equal(fakeNodes[0].textContent, en["common.save"]);
    assert.equal(fakeNodes[0].innerHTML, "__UNCHANGED__");
    assert.equal(fakeNodes[1].getAttribute("placeholder"), en["search.replace.placeholder"]);
    assert.equal(fakeNodes[2].getAttribute("title"), en["topbar.preview.title"]);
    assert.equal(fakeNodes[3].getAttribute("aria-label"), en["rail.files.aria"]);

    // Interpolación segura (no interpreta HTML)
    const xssPayload = "<img src=x onerror=alert(1)>";
    const interpolated = t("explorer.status.imageSavedAt", { path: xssPayload });
    assert.ok(interpolated.includes(xssPayload));
    assert.ok(interpolated.startsWith("Image saved to "));

    // Clave inexistente devuelve la propia clave
    assert.equal(t("clave.inexistente.xyz"), "clave.inexistente.xyz");

    // Locale inválido hace fallback seguro a español
    setLanguage("xx-UNKNOWN", { persist: true, apply: true });
    assert.equal(getLanguage(), "es");
    assert.equal(docEl.lang, "es");
    assert.equal(store.get("ide.ui.language"), "es");
    assert.equal(fakeNodes[0].textContent, es["common.save"]);

    // applyTranslations directo en elemento aislado con payload en textContent
    const isolated = makeFakeElement({ "data-i18n": "common.cancel" });
    await setLanguageAsync("it", { persist: false, apply: false });
    applyTranslations(isolated);
    assert.equal(isolated.textContent, it["common.cancel"]);
    assert.equal(isolated.innerHTML, "__UNCHANGED__");
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.CustomEvent = prevCustomEvent;
  }
});
