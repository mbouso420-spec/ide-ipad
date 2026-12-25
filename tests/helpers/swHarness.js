import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROOT_DIR } from "./appMeta.js";

/**
 * Crea un objeto Response simulado ligero compatible con los handlers del Service Worker en VM.
 */
export function createMockSwResponse(
  url,
  { status = 200, body = "ok", type = "basic", contentLength = null, contentType = "text/html" } = {}
) {
  const normalizedUrl = typeof url === "string" ? url : url?.url || "";
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "",
    type,
    url: normalizedUrl,
    headers: {
      get(name) {
        const lower = String(name).toLowerCase();
        if (lower === "content-length") return contentLength !== null ? String(contentLength) : null;
        if (lower === "content-type") return contentType;
        return null;
      }
    },
    clone() {
      return createMockSwResponse(normalizedUrl, { status, body, type, contentLength, contentType });
    },
    async text() {
      return String(body ?? "");
    }
  };
}

/**
 * Harness VM unificado para probar `sw.js` sin duplicar mocks de caches/self/Request/Response.
 */
export function createSwHarness({
  rootDir = ROOT_DIR,
  origin = "https://ide.local",
  href = `${origin}/sw.js`,
  fetch: customFetch,
  initialCacheNames = [],
  normalizeRelativeKeys = false,
  useNativeResponse = false,
  exposeGlobals = [],
  console: customConsole = { warn: () => {}, error: () => {}, log: () => {} },
  selfAsSandbox = false
} = {}) {
  const swCode = fs.readFileSync(path.join(rootDir, "sw.js"), "utf8");
  const listeners = new Map();
  const cacheBuckets = new Map();
  const fetchCalls = [];
  const cachePuts = [];
  let skipWaitingCalls = 0;
  let lastFetchInit = null;

  const getBucket = (name) => {
    if (!cacheBuckets.has(name)) {
      const store = new Map();
      cacheBuckets.set(name, {
        store,
        async keys() {
          return Array.from(store.keys()).map((u) => ({ url: u }));
        },
        async match(req) {
          const key = typeof req === "string" ? req : req?.url;
          if (store.has(key)) return store.get(key);
          if (normalizeRelativeKeys && typeof key === "string") {
            const rel = key.replace(`${origin}/`, "./");
            return store.get(rel);
          }
          return undefined;
        },
        async put(req, res) {
          const key = typeof req === "string" ? req : req?.url;
          store.set(key, res);
          cachePuts.push({ cache: name, key, res });
        },
        async delete(req) {
          const key = typeof req === "string" ? req : req?.url;
          return store.delete(key);
        }
      });
    }
    return cacheBuckets.get(name);
  };

  for (const name of initialCacheNames) {
    getBucket(name);
  }

  class MockRequest {
    constructor(u, init = {}) {
      this.url = typeof u === "string" ? u : u?.url || "";
      this.method = init.method || "GET";
      this.mode = init.mode || "cors";
      this.cache = init.cache || "default";
      Object.assign(this, init);
    }
  }

  class MockResponse {
    constructor(body, init = {}) {
      this._body = String(body ?? "");
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? (this.status === 200 ? "OK" : "");
      this.ok = this.status >= 200 && this.status < 300;
      this.type = init.type || "basic";
      this.url = init.url || "";
      const rawHeaders = init.headers || {};
      this.headers =
        rawHeaders && typeof rawHeaders.get === "function"
          ? rawHeaders
          : {
              get(name) {
                const target = String(name).toLowerCase();
                for (const [k, v] of Object.entries(rawHeaders)) {
                  if (k.toLowerCase() === target) return v;
                }
                return null;
              }
            };
    }
    clone() {
      return new MockResponse(this._body, {
        status: this.status,
        statusText: this.statusText,
        type: this.type,
        url: this.url,
        headers: this.headers
      });
    }
    async text() {
      return this._body;
    }
  }

  const sandbox = {
    URL,
    Request: MockRequest,
    Response: useNativeResponse ? Response : MockResponse,
    Headers,
    Set,
    Map,
    Promise,
    Number,
    Math,
    Array,
    Date,
    Error,
    TypeError,
    AbortController,
    setTimeout,
    clearTimeout,
    console: customConsole,
    location: { origin, href },
    fetch: async (input, init) => {
      lastFetchInit = init || null;
      const url = typeof input === "string" ? input : input?.url || "";
      fetchCalls.push({ inputType: typeof input, url, init });
      if (customFetch) {
        return customFetch(input, init, sandbox);
      }
      return createMockSwResponse(url, { status: 200, body: "<html>ok</html>" });
    },
    caches: {
      open: async (name) => getBucket(name),
      keys: async () => Array.from(cacheBuckets.keys()),
      delete: async (name) => cacheBuckets.delete(name)
    }
  };

  const selfObj = selfAsSandbox
    ? sandbox
    : {
        location: { origin, href },
        AbortController
      };
  selfObj.addEventListener = (type, fn) => listeners.set(type, fn);
  selfObj.skipWaiting = () => {
    skipWaitingCalls += 1;
    return Promise.resolve();
  };
  selfObj.clients = { claim: async () => {} };
  sandbox.self = selfObj;

  const exportSnippet = exposeGlobals
    .map((name) => `if (typeof ${name} !== "undefined") globalThis.__${name} = ${name};`)
    .join("\n");

  vm.runInNewContext(`${swCode}\n${exportSnippet}`, sandbox);

  const exposed = {};
  for (const name of exposeGlobals) {
    exposed[name] = sandbox[`__${name}`];
  }

  return {
    swCode,
    sandbox,
    listeners,
    cacheBuckets,
    fetchCalls,
    cachePuts,
    exposed,
    getBucket,
    makeMockRes: createMockSwResponse,
    getSkipWaitingCalls: () => skipWaitingCalls,
    getLastFetchInit: () => lastFetchInit,
    async triggerInstall() {
      const fn = listeners.get("install");
      if (typeof fn !== "function") throw new Error("sw.js no registró listener 'install'");
      let waitPromise = null;
      fn({ waitUntil: (p) => { waitPromise = p; } });
      await waitPromise;
    },
    async triggerActivate() {
      const fn = listeners.get("activate");
      if (typeof fn !== "function") throw new Error("sw.js no registró listener 'activate'");
      let waitPromise = null;
      fn({ waitUntil: (p) => { waitPromise = p; } });
      await waitPromise;
    },
    triggerFetch(requestInit) {
      const fn = listeners.get("fetch");
      if (typeof fn !== "function") throw new Error("sw.js no registró listener 'fetch'");
      let responsePromise = null;
      let responded = false;
      const request =
        typeof requestInit === "string"
          ? { method: "GET", mode: "cors", cache: "default", url: requestInit }
          : requestInit;
      fn({
        request,
        respondWith: (p) => {
          responded = true;
          responsePromise = p;
        }
      });
      return { responded, responsePromise };
    },
    triggerMessage(data) {
      const fn = listeners.get("message");
      if (typeof fn !== "function") throw new Error("sw.js no registró listener 'message'");
      fn({ data });
    }
  };
}
