import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import "./setup.js";

import {
  CHAT_THREADS_STORAGE_PREFIX,
  MAX_CHAT_THREADS_PER_PROJECT,
  deriveThreadTitle,
  initChatController
} from "../js/ai/chatController.js";
import { createChatSettingsPanel, inspectInvalidApiKeyChars } from "../js/ai/chatSettingsPanel.js";
import { clearApiKey, getApiKey, saveApiKey, saveProviderId } from "../js/ai/providers.js";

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
    apiKeyInput,
    providerHelpEl,
    scrollBody,
    streamContainer,
    composerForm,
    promptInput,
    submitBtn,
    clearChatBtn,
    restore() {
      document.getElementById = origGetById;
    }
  };
}

function makeGeminiSseResponse(replyText) {
  const chunk = `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text: replyText }] } }]
  })}\n\n`;
  const encoder = new TextEncoder();
  const bytes = encoder.encode(chunk);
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

describe("v1.6 — Feedback inmediato de API keys inválidas", () => {
  let fixture;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    saveProviderId("gemini");
    fixture = buildChatDomFixture();
  });

  afterEach(() => {
    fixture?.restore();
    clearApiKey("gemini");
    localStorage.clear();
    sessionStorage.clear();
  });

  test("muestra aviso inmediato en input y paste ante caracteres no Latin-1, de control o espacios sin filtrar la clave", () => {
    const panel = createChatSettingsPanel({
      isDestroyed: () => false,
      isPanelVisible: () => false
    });

    try {
      // Caso 1: caracteres no Latin-1 (ej. zero-width space copiado desde iPad)
      const brokenUnicodeKey = "AIzaSySecretoUnicode\u200B998877665544332211";
      fixture.apiKeyInput.value = brokenUnicodeKey;
      fixture.apiKeyInput.dispatchEvent(new Event("input"));

      assert.equal(getApiKey("gemini"), "", "No debe guardar una clave con caracteres no Latin-1");
      assert.match(fixture.providerHelpEl.textContent, /Unicode|Latin-1|no se guardó/i);
      assert.equal(fixture.providerHelpEl.classList.contains("is-error"), true);
      assert.equal(fixture.apiKeyInput.getAttribute("aria-invalid"), "true");
      assert.equal(
        fixture.providerHelpEl.textContent.includes("SecretoUnicode"),
        false,
        "El aviso jamás debe filtrar el contenido de la clave"
      );

      // Caso 2: caracteres de control / saltos de línea
      const controlKey = "AIzaSySecretoCRLF123456\r\n789012345678";
      fixture.apiKeyInput.value = controlKey;
      fixture.apiKeyInput.dispatchEvent(new Event("input"));

      assert.equal(getApiKey("gemini"), "", "No debe guardar una clave con saltos de línea");
      assert.match(fixture.providerHelpEl.textContent, /control|saltos de línea/i);
      assert.equal(fixture.providerHelpEl.textContent.includes("SecretoCRLF"), false);

      // Caso 3: evento paste con comillas tipográficas (iPad)
      let defaultPrevented = false;
      const pasteEvent = new Event("paste", { cancelable: true });
      pasteEvent.preventDefault = () => {
        defaultPrevented = true;
      };
      pasteEvent.clipboardData = {
        getData: () => "“AIzaSySecretoPaste1234567890123456”"
      };
      fixture.apiKeyInput.dispatchEvent(pasteEvent);

      assert.equal(defaultPrevented, true, "Debe bloquear el pegado roto en paste");
      assert.match(fixture.providerHelpEl.textContent, /Unicode|Latin-1|no se guardó/i);
      assert.equal(fixture.providerHelpEl.textContent.includes("SecretoPaste"), false);

      // Caso 4: espacios internos
      assert.match(inspectInvalidApiKeyChars("AIzaSy 123456"), /espacios internos/i);
      assert.equal(inspectInvalidApiKeyChars("AIzaSyValidKey_1234567890"), "");
    } finally {
      panel.destroy();
    }
  });
});

describe("v1.6 — Múltiples conversaciones por proyecto en el Asistente IA", () => {
  let fixture;
  let origFetch;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    saveProviderId("gemini");
    saveApiKey("gemini", "AIzaSyTestMultiChatKey_123456789012345");
    fixture = buildChatDomFixture();
    origFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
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
        activeFile: { id: "app.js", name: "app.js", path: "app.js", lang: "js", content: "const a = 1;" },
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

  test("monta la barra táctil dinámicamente, crea nuevos chats, cambia entre conversaciones y deriva títulos seguros", async () => {
    globalThis.fetch = async () => makeGeminiSseResponse("Respuesta simulada OK");
    const chat = createController();

    try {
      const threadsBar = fixture.panel.querySelector("#chat-threads-bar");
      const threadSelect = fixture.panel.querySelector("#chat-thread-select");
      const newBtn = fixture.panel.querySelector("#btn-chat-new-thread");
      const deleteBtn = fixture.panel.querySelector("#btn-chat-delete-thread");

      assert.ok(threadsBar, "Debe montar dinámicamente #chat-threads-bar");
      assert.ok(threadSelect, "Debe montar selector #chat-thread-select");
      assert.ok(newBtn, "Debe montar botón #btn-chat-new-thread");
      assert.ok(deleteBtn, "Debe montar botón #btn-chat-delete-thread");

      // Migración transparente de historial previo al cargar proyecto A
      chat.setProject("proj-A", [
        { role: "user", content: "<script>alert(1)</script> Primera consulta muy larga para probar recorte" },
        { role: "assistant", content: "Respuesta migrada A1" }
      ]);

      const persistedRaw = localStorage.getItem(`${CHAT_THREADS_STORAGE_PREFIX}proj-A`);
      assert.ok(persistedRaw, "Debe persistir hilos migrados en localStorage");
      assert.equal(threadSelect.children.length, 1);
      assert.equal(
        threadSelect.children[0].textContent,
        deriveThreadTitle([
          { role: "user", content: "<script>alert(1)</script> Primera consulta muy larga para probar recorte" }
        ])
      );
      assert.ok(threadSelect.children[0].textContent.length <= 32, "El título automático debe acotarse a ~32 caracteres");
      assert.equal(threadSelect.querySelector("script"), null, "El título del selector nunca debe inyectar HTML");

      const firstThreadId = chat.getThreads()[0].id;

      // Crear nuevo chat desde botón "+ Nuevo"
      newBtn.click();
      assert.equal(chat.getThreads().length, 2);
      assert.equal(threadSelect.children.length, 2);
      assert.equal(chat.getThreads()[0].title, "Nueva conversación");
      assert.equal(fixture.streamContainer.querySelectorAll(".chat-user-capsule").length, 0);

      // Enviar mensaje en el segundo hilo
      await submitPrompt("Segunda conversación sobre CSS");
      assert.equal(chat.getThreads()[0].title, "Segunda conversación sobre CSS");
      const secondThreadId = chat.getThreads()[0].id;

      // Cambiar de vuelta a la primera conversación desde el selector
      threadSelect.value = firstThreadId;
      threadSelect.dispatchEvent(new Event("change"));
      const capsulesFirst = fixture.streamContainer.querySelectorAll(".chat-user-capsule");
      assert.equal(capsulesFirst.length, 1);
      assert.match(capsulesFirst[0].textContent, /Primera consulta muy larga/);
      assert.equal(capsulesFirst[0].textContent.includes("Segunda conversación sobre CSS"), false);

      // Volver a la segunda conversación y eliminarla
      threadSelect.value = secondThreadId;
      threadSelect.dispatchEvent(new Event("change"));
      const capsulesSecond = fixture.streamContainer.querySelectorAll(".chat-user-capsule");
      assert.equal(capsulesSecond.length, 1);
      assert.match(capsulesSecond[0].textContent, /Segunda conversación sobre CSS/);

      deleteBtn.click();
      assert.equal(chat.getThreads().length, 1);
      assert.equal(chat.getThreads()[0].id, firstThreadId);
    } finally {
      chat.destroy();
      assert.equal(fixture.panel.querySelector("#chat-threads-bar"), null, "destroy() debe desmontar la barra");
    }
  });

  test("respeta el límite máximo de 5 conversaciones por proyecto y aísla proyectos distintos cancelando streams activos", async () => {
    let abortedCount = 0;
    let releaseBlockedStream = null;
    let shouldBlock = false;

    globalThis.fetch = async (_url, init) => {
      if (shouldBlock) {
        return await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedCount += 1;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
          releaseBlockedStream = () => {
            _resolve(makeGeminiSseResponse("Stream tardío que no debe mezclarse"));
          };
        });
      }
      return makeGeminiSseResponse("OK");
    };

    const chat = createController();
    try {
      chat.setProject("proj-limit", []);

      // Crear 6 conversaciones con mensajes; el límite debe mantener como máximo 5
      for (let i = 1; i <= 6; i += 1) {
        await submitPrompt(`Conversación número ${i}`);
        if (i < 6) {
          chat.createNewThread();
        }
      }

      const threads = chat.getThreads();
      assert.equal(threads.length, MAX_CHAT_THREADS_PER_PROJECT, "Máximo 5 conversaciones por proyecto");
      assert.equal(threads[0].title, "Conversación número 6");
      assert.equal(
        threads.some((t) => t.title === "Conversación número 1"),
        false,
        "La conversación más antigua debe descartarse al superar el límite de 5"
      );

      // Iniciar un stream lento en proj-limit y cambiar inmediatamente a proj-B
      shouldBlock = true;
      const pendingSubmit = submitPrompt("Mensaje en vuelo en proj-limit");
      await new Promise((r) => setTimeout(r, 15));

      chat.setProject("proj-B", [{ role: "user", content: "Hola proyecto B" }, { role: "assistant", content: "Respuesta B" }]);
      await pendingSubmit;
      releaseBlockedStream?.();
      await new Promise((r) => setTimeout(r, 20));

      assert.ok(abortedCount >= 1, "Cambiar de proyecto debe abortar el stream activo del proyecto anterior");
      assert.equal(chat.getThreads().length, 1, "proj-B debe tener sus propios hilos aislados");
      assert.equal(chat.getThreads()[0].title, "Hola proyecto B");
      const capsulesProjB = fixture.streamContainer.querySelectorAll(".chat-user-capsule");
      assert.equal(capsulesProjB.length, 1);
      assert.equal(capsulesProjB[0].textContent, "Hola proyecto B");
      const projBStored = JSON.parse(localStorage.getItem(`${CHAT_THREADS_STORAGE_PREFIX}proj-B`) || "{}");
      assert.equal(projBStored.threads?.[0]?.messages?.[1]?.content, "Respuesta B");
      assert.equal(
        JSON.stringify(projBStored).includes("Mensaje en vuelo en proj-limit"),
        false,
        "No deben mezclarse mensajes entre proyectos"
      );

      // Volver a proj-limit y comprobar que sus 5 hilos siguen persistidos en localStorage
      shouldBlock = false;
      chat.setProject("proj-limit");
      assert.equal(chat.getThreads().length, MAX_CHAT_THREADS_PER_PROJECT);
      assert.equal(chat.getThreads()[0].title, "Conversación número 6");
    } finally {
      chat.destroy();
    }
  });
});
