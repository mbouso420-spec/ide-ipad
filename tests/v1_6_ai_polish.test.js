import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import "./setup.js";

import {
  CHAT_THREADS_STORAGE_PREFIX,
  MAX_CUSTOM_THREAD_TITLE_LEN,
  deriveThreadTitle,
  initChatController,
  sanitizeCustomThreadTitle
} from "../js/ai/chatController.js";
import {
  clearApiKey,
  getProviderLocalUsage,
  isAbortError,
  saveApiKey,
  saveProviderId,
  streamAiCompletion
} from "../js/ai/providers.js";
import { resetAuthSecurityState } from "../js/security/credentialGuard.js";

const TEST_GEMINI_KEY = "AIzaSyPolishTestGeminiKey_12345678901";
const TEST_GROQ_KEY = "gsk_PolishTestGroqKey_1234567890abcdef";

function buildChatDomFixture() {
  const panel = document.createElement("aside");
  panel.id = "panel-assistant";

  const settingsDrawer = document.createElement("div");
  settingsDrawer.id = "chat-settings-drawer";
  const providerSelect = document.createElement("select");
  providerSelect.id = "ai-provider-select";
  const modelSelect = document.createElement("select");
  modelSelect.id = "ai-model-select";
  const apiKeyInput = document.createElement("input");
  apiKeyInput.id = "ai-api-key-input";
  apiKeyInput.type = "password";
  const providerHelpEl = document.createElement("p");
  providerHelpEl.id = "ai-provider-help";
  const keyStatusBtn = document.createElement("button");
  keyStatusBtn.id = "chat-key-status-btn";
  const clearKeyBtn = document.createElement("button");
  clearKeyBtn.id = "ai-clear-key-btn";
  const clearChatBtn = document.createElement("button");
  clearChatBtn.id = "btn-ai-clear-chat";

  settingsDrawer.appendChild(providerSelect);
  settingsDrawer.appendChild(modelSelect);
  settingsDrawer.appendChild(apiKeyInput);
  settingsDrawer.appendChild(providerHelpEl);
  settingsDrawer.appendChild(clearKeyBtn);

  const extraTabsBar = document.createElement("div");
  extraTabsBar.id = "chat-extra-tabs";
  extraTabsBar.hidden = true;

  const scrollBody = document.createElement("div");
  scrollBody.id = "chat-scroll-body";
  const streamContainer = document.createElement("div");
  streamContainer.id = "chat-stream";
  scrollBody.appendChild(streamContainer);

  const composerForm = document.createElement("form");
  composerForm.id = "chat-composer-form";
  const promptInput = document.createElement("textarea");
  promptInput.id = "chat-prompt-input";
  const submitBtn = document.createElement("button");
  submitBtn.id = "chat-submit-btn";
  const tokenCounterEl = document.createElement("span");
  tokenCounterEl.id = "chat-token-counter";
  composerForm.appendChild(promptInput);
  composerForm.appendChild(submitBtn);
  composerForm.appendChild(tokenCounterEl);

  panel.appendChild(keyStatusBtn);
  panel.appendChild(clearChatBtn);
  panel.appendChild(settingsDrawer);
  panel.appendChild(extraTabsBar);
  panel.appendChild(scrollBody);
  panel.appendChild(composerForm);

  const byId = new Map([
    ["panel-assistant", panel],
    ["chat-settings-drawer", settingsDrawer],
    ["ai-provider-select", providerSelect],
    ["ai-model-select", modelSelect],
    ["ai-api-key-input", apiKeyInput],
    ["ai-provider-help", providerHelpEl],
    ["chat-key-status-btn", keyStatusBtn],
    ["ai-clear-key-btn", clearKeyBtn],
    ["btn-ai-clear-chat", clearChatBtn],
    ["chat-extra-tabs", extraTabsBar],
    ["chat-scroll-body", scrollBody],
    ["chat-stream", streamContainer],
    ["chat-composer-form", composerForm],
    ["chat-prompt-input", promptInput],
    ["chat-submit-btn", submitBtn],
    ["chat-token-counter", tokenCounterEl]
  ]);

  const origGetById = document.getElementById;
  document.getElementById = (id) => byId.get(id) || origGetById.call(document, id);

  return {
    panel,
    scrollBody,
    streamContainer,
    composerForm,
    promptInput,
    submitBtn,
    restore() {
      document.getElementById = origGetById;
    }
  };
}

function makeGeminiSseResponse(replyText) {
  const chunk = `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text: replyText }] } }]
  })}\n\n`;
  const bytes = new TextEncoder().encode(chunk);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      }
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}

function dispatchKey(el, key) {
  const ev = new KeyboardEvent("keydown", { key, cancelable: true });
  ev.preventDefault = () => {};
  el.dispatchEvent(ev);
}

describe("v1.6 — Renombrar hilos de chat IA inline con persistencia", () => {
  let fixture;
  let origFetch;
  let origPrompt;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    saveProviderId("gemini");
    saveApiKey("gemini", TEST_GEMINI_KEY);
    fixture = buildChatDomFixture();
    origFetch = globalThis.fetch;
    origPrompt = window.prompt;
    window.prompt = () => {
      throw new Error("No debe invocarse window.prompt()");
    };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    window.prompt = origPrompt;
    fixture?.restore();
    clearApiKey("gemini");
    localStorage.clear();
    sessionStorage.clear();
  });

  function createController() {
    return initChatController({
      initialPanelVisible: false,
      getContextSnapshot: () => ({
        projectName: "demo",
        activeFile: { id: "app.js", name: "app.js", path: "app.js", lang: "js", content: "const x = 1;" },
        otherOpenFiles: [],
        projectFiles: [],
        selection: null
      }),
      getTokenContextSnapshot: () => ({
        activeFile: null,
        otherOpenFiles: [],
        selection: null
      }),
      onConversationChange: () => {}
    });
  }

  async function submitPrompt(promptText) {
    fixture.promptInput.value = promptText;
    const ev = new Event("submit", { cancelable: true });
    ev.preventDefault = () => {};
    fixture.composerForm.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 25));
  }

  test("renombra inline con Enter, cancela con Escape, persiste customTitle: true y no se sobrescribe al enviar más mensajes", async () => {
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/models") || urlStr.includes("/models?")) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      return makeGeminiSseResponse("Respuesta IA simulada");
    };

    const chat = createController();
    try {
      chat.setProject("proj-rename", [
        { role: "user", content: "Consulta inicial automática" },
        { role: "assistant", content: "Respuesta inicial" }
      ]);

      const threadSelect = fixture.panel.querySelector("#chat-thread-select");
      const renameBtn = fixture.panel.querySelector("#btn-chat-rename-thread");
      const renameInput = fixture.panel.querySelector("#chat-thread-rename-input");
      const renameWrap = fixture.panel.querySelector(".chat-thread-rename-wrap");

      assert.ok(renameBtn, "Debe existir botón táctil de renombrar en #chat-threads-bar");
      assert.ok(renameInput, "Debe existir input inline de renombrado");
      assert.equal(renameWrap.hidden, true, "El input inline arranca oculto");

      // Abrir inline y cancelar con Escape no modifica el título
      renameBtn.click();
      assert.equal(renameWrap.hidden, false);
      assert.equal(threadSelect.hidden, true);
      renameInput.value = "Nombre descartado";
      dispatchKey(renameInput, "Escape");
      assert.equal(renameWrap.hidden, true);
      assert.equal(threadSelect.hidden, false);
      assert.equal(chat.getThreads()[0].title, "Consulta inicial automática");
      assert.equal(chat.getThreads()[0].customTitle, false);

      // Renombrar con título largo + caracteres de control + HTML potencialmente peligroso
      renameBtn.click();
      const rawCustom = "<b>Refactor\n\tauth</b> con nombre personalizado super largo que supera los 48 caracteres";
      renameInput.value = rawCustom;
      dispatchKey(renameInput, "Enter");

      const expectedClean = sanitizeCustomThreadTitle(rawCustom);
      assert.ok(expectedClean.length <= MAX_CUSTOM_THREAD_TITLE_LEN, "El título personalizado debe acotarse a máx. 48 caracteres");
      assert.equal(expectedClean.includes("\n"), false);
      assert.equal(chat.getThreads()[0].title, expectedClean);
      assert.equal(chat.getThreads()[0].customTitle, true);
      assert.equal(threadSelect.children[0].textContent, expectedClean);
      assert.equal(threadSelect.querySelector("b"), null, "El título no debe inyectar HTML");

      // Verificar persistencia en localStorage con customTitle: true
      const storedAfterRename = JSON.parse(localStorage.getItem(`${CHAT_THREADS_STORAGE_PREFIX}proj-rename`) || "{}");
      assert.equal(storedAfterRename.threads?.[0]?.customTitle, true);
      assert.equal(storedAfterRename.threads?.[0]?.title, expectedClean);

      // Enviar otro mensaje en el mismo hilo: NO debe sobrescribir el título personalizado
      await submitPrompt("Nuevo mensaje que no debe pisar el título");
      assert.equal(chat.getThreads()[0].title, expectedClean);
      assert.equal(chat.getThreads()[0].customTitle, true);
      assert.equal(threadSelect.children[0].textContent, expectedClean);

      // Recargar el proyecto desde localStorage: el título personalizado se preserva
      chat.setProject("proj-other", []);
      chat.setProject("proj-rename", []);
      assert.equal(chat.getThreads()[0].title, expectedClean);
      assert.equal(chat.getThreads()[0].customTitle, true);

      // Confirmar con campo vacío restaura el título automático y limpia customTitle
      renameBtn.click();
      renameInput.value = "   ";
      dispatchKey(renameInput, "Enter");

      const expectedAuto = deriveThreadTitle([{ role: "user", content: "Consulta inicial automática" }]);
      assert.equal(chat.getThreads()[0].title, expectedAuto);
      assert.equal(chat.getThreads()[0].customTitle, false);
      const storedAfterReset = JSON.parse(localStorage.getItem(`${CHAT_THREADS_STORAGE_PREFIX}proj-rename`) || "{}");
      assert.equal(storedAfterReset.threads?.[0]?.customTitle, undefined);
      assert.equal(storedAfterReset.threads?.[0]?.title, expectedAuto);
    } finally {
      chat.destroy();
    }
  });
});

describe("v1.6 — Conteo de tokens estimados al cancelar un stream a la mitad", () => {
  let origFetch;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetAuthSecurityState();
    origFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    localStorage.clear();
    sessionStorage.clear();
  });

  test("stream OpenAI-compatible (Groq) abortado tras recibir texto parcial registra uso local estimado", async () => {
    const partialText = "Respuesta parcial de cuarenta caracteres!"; // 41 chars -> round(41/4) = 10 tokens
    const controller = new AbortController();

    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      const enc = new TextEncoder();
      let sent = false;
      const body = new ReadableStream({
        pull(ctrl) {
          if (!sent) {
            sent = true;
            ctrl.enqueue(
              enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: partialText } }] })}\n\n`)
            );
            return;
          }
          return new Promise(() => {});
        }
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };

    let received = "";
    await assert.rejects(
      streamAiCompletion({
        providerId: "groq",
        model: "llama-3.3-70b-versatile",
        apiKey: TEST_GROQ_KEY,
        systemPrompt: "Sos un asistente útil.",
        history: [{ role: "user", content: "Explicame closures" }],
        signal: controller.signal,
        onChunk(delta) {
          received += delta;
          controller.abort();
        }
      }),
      (err) => isAbortError(err)
    );

    assert.equal(received, partialText);
    const usage = getProviderLocalUsage("groq");
    assert.equal(usage.requests, 1, "Debe registrar 1 consulta parcial al abortar con texto recibido");
    assert.equal(
      usage.tokens,
      Math.max(1, Math.round(partialText.length / 4)),
      "Debe registrar tokens estimados según los caracteres recibidos"
    );
  });

  test("stream Gemini abortado tras recibir texto parcial registra uso local estimado", async () => {
    const partialText = "Texto parcial de Gemini para probar aborto controlado."; // 54 chars -> round(54/4) = 14
    const controller = new AbortController();

    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/models") || urlStr.includes("/models?")) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      const enc = new TextEncoder();
      let sent = false;
      const body = new ReadableStream({
        pull(ctrl) {
          if (!sent) {
            sent = true;
            ctrl.enqueue(
              enc.encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: partialText }] } }] })}\n\n`)
            );
            return;
          }
          return new Promise(() => {});
        }
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };

    await assert.rejects(
      streamAiCompletion({
        providerId: "gemini",
        model: "gemini-2.5-flash",
        apiKey: TEST_GEMINI_KEY,
        systemPrompt: "Sistema",
        history: [{ role: "user", content: "Hola" }],
        signal: controller.signal,
        onChunk() {
          controller.abort();
        }
      }),
      (err) => isAbortError(err)
    );

    const usage = getProviderLocalUsage("gemini");
    assert.equal(usage.requests, 1);
    assert.equal(usage.tokens, Math.max(1, Math.round(partialText.length / 4)));
  });

  test("stream abortado ANTES de recibir cualquier chunk (0 chars) NO incrementa el uso local", async () => {
    const controller = new AbortController();

    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      const body = new ReadableStream({
        pull() {
          setTimeout(() => controller.abort(), 10);
          return new Promise(() => {});
        }
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };

    let chunks = 0;
    await assert.rejects(
      streamAiCompletion({
        providerId: "groq",
        model: "llama-3.3-70b-versatile",
        apiKey: `${TEST_GROQ_KEY}9`,
        systemPrompt: "Sistema",
        history: [{ role: "user", content: "Hola" }],
        signal: controller.signal,
        onChunk() {
          chunks += 1;
        }
      }),
      (err) => isAbortError(err)
    );

    assert.equal(chunks, 0);
    const usage = getProviderLocalUsage("groq");
    assert.equal(usage.requests, 0, "No debe incrementar requests si no llegó ningún chunk");
    assert.equal(usage.tokens, 0, "No debe incrementar tokens si no llegó ningún chunk");
  });
});
