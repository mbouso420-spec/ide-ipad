import "./setup.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { sanitizeSvgMarkup, buildSafeImageDataUrl } from "../js/preview/previewUtils.js";
import {
  bundleHtmlWithFolderAssets,
  buildWorkspaceAssetMap,
  extractReferencedAssetPaths,
  extractTextAssetPaths
} from "../js/preview/htmlBundler.js";
import {
  buildRuntimeAssetsBridgeScript,
  isSensitivePreviewAssetPath
} from "../js/preview/html/assetResolver.js";
import { buildConsoleBridgeScript } from "../js/preview/html/consoleBridge.js";
import { buildMarkdownPreview } from "../js/preview/markdownPreview.js";
import { initLivePreviewModal } from "../js/ui/livePreviewModal.js";
import { isImageFile, getImageMimeType, MAX_IMPORT_FILE_BYTES, MAX_GITHUB_IMAGE_BYTES } from "../js/storage/fileImport.js";
import { downloadBatchBlobs } from "../js/github/githubService.js";
import { createGithubLazySync } from "../js/workspace/githubLazySync.js";

const SAMPLE_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    scripts.push(m[1]);
  }
  return scripts;
}

describe("HTML Live Preview Images & AppSec Hardening", () => {
  test("1. Runtime bridge VM: intercepts style.backgroundImage, style.setProperty, setAttribute('style'), SVG <image>, input.src, dynamic <style> & insertAdjacentHTML without watching 'style' in MutationObserver", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/hero.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/bg.jpg", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/icon.svg", isBinary: false, content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>' }
    ]);

    const bridgeHtml = buildRuntimeAssetsBridgeScript(
      "",
      fileMap,
      true,
      (entry, refPath, mimeResolver) => buildSafeImageDataUrl(entry, refPath, { mimeResolver })?.src || null
    );

    assert.ok(bridgeHtml.includes('attributeFilter: ["src", "srcset", "poster"]'));
    assert.ok(!bridgeHtml.includes('"poster", "style"'));

    const [scriptCode] = extractInlineScripts(bridgeHtml);
    assert.ok(scriptCode);

    // Lightweight DOM + CSSStyleDeclaration mock inside VM
    function FakeStyle() {
      this._props = Object.create(null);
      this._cssText = "";
    }
    FakeStyle.prototype.setProperty = function (prop, val) {
      this._props[prop] = val;
    };
    Object.defineProperty(FakeStyle.prototype, "backgroundImage", {
      configurable: true,
      enumerable: true,
      get() { return this._props["background-image"] || ""; },
      set(v) { this._props["background-image"] = v; }
    });
    Object.defineProperty(FakeStyle.prototype, "background", {
      configurable: true,
      enumerable: true,
      get() { return this._props.background || ""; },
      set(v) { this._props.background = v; }
    });
    Object.defineProperty(FakeStyle.prototype, "cssText", {
      configurable: true,
      enumerable: true,
      get() { return this._cssText; },
      set(v) { this._cssText = v; }
    });

    function FakeElement(tagName) {
      this.nodeType = 1;
      this.tagName = tagName;
      this._attrs = Object.create(null);
      this._nsAttrs = Object.create(null);
      this.style = new FakeStyle();
      this.children = [];
      this.parentElement = null;
      this._innerHTML = "";
      this.textContent = "";
    }
    FakeElement.prototype.setAttribute = function (name, value) {
      this._attrs[String(name).toLowerCase()] = String(value);
    };
    FakeElement.prototype.setAttributeNS = function (ns, name, value) {
      this._nsAttrs[`${ns}:${name}`] = String(value);
    };
    FakeElement.prototype.getAttribute = function (name) {
      const k = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    };
    FakeElement.prototype.querySelectorAll = function () {
      return this.children;
    };
    Object.defineProperty(FakeElement.prototype, "firstElementChild", {
      configurable: true,
      get() { return this.children[0] || null; }
    });
    Object.defineProperty(FakeElement.prototype, "innerHTML", {
      configurable: true,
      get() { return this._innerHTML; },
      set(v) { this._innerHTML = String(v); }
    });
    FakeElement.prototype.insertAdjacentHTML = function (_pos, htmlStr) {
      const child = new FakeElement("IMG");
      const m = /src="([^"]+)"/.exec(String(htmlStr));
      if (m) child._attrs.src = m[1];
      this.children.push(child);
    };

    function FakeInput() {
      FakeElement.call(this, "INPUT");
    }
    FakeInput.prototype = Object.create(FakeElement.prototype);
    Object.defineProperty(FakeInput.prototype, "src", {
      configurable: true,
      get() { return this._attrs.src || ""; },
      set(v) { this._attrs.src = String(v); }
    });

    const sandbox = {
      Object,
      Array,
      String,
      RegExp,
      Number,
      Boolean,
      Math,
      JSON,
      Promise,
      decodeURIComponent,
      Element: FakeElement,
      HTMLInputElement: FakeInput,
      CSSStyleDeclaration: FakeStyle,
      document: { hidden: false, documentElement: new FakeElement("HTML"), addEventListener() {} },
      addEventListener() {}
    };
    sandbox.window = sandbox;

    vm.runInNewContext(scriptCode, sandbox);

    // 1. el.style.backgroundImage
    const box = new FakeElement("DIV");
    box.style.backgroundImage = "url('img/hero.png')";
    assert.match(box.style.backgroundImage, /^url\("data:image\/png;base64,/);

    // 2. el.style.background + uppercase URL()
    box.style.background = "URL(img/bg.jpg) center/cover";
    assert.match(box.style.background, /url\("data:image\/jpeg;base64,/);

    // 3. el.style.setProperty
    box.style.setProperty("background-image", "url('./img/hero.png')");
    assert.match(box.style._props["background-image"], /data:image\/png;base64,/);

    // 4. el.style.cssText
    box.style.cssText = "background-image: url('img/icon.svg');";
    assert.match(box.style.cssText, /data:image\/svg\+xml;charset=utf-8,/);

    // 5. el.setAttribute("style", ...)
    box.setAttribute("style", "background-image: url('img/hero.png')");
    assert.match(box.getAttribute("style"), /data:image\/png;base64,/);

    // 6. SVG <image> href & setAttributeNS xlink:href
    const svgImg = new FakeElement("image");
    svgImg.setAttribute("href", "img/hero.png");
    assert.match(svgImg.getAttribute("href"), /^data:image\/png;base64,/);
    svgImg.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "img/bg.jpg");
    assert.match(svgImg._nsAttrs["http://www.w3.org/1999/xlink:xlink:href"], /^data:image\/jpeg;base64,/);

    // 7. HTMLInputElement.prototype.src + protocol-relative //cdn
    const inp = new FakeInput();
    inp.src = "img/hero.png";
    assert.match(inp.src, /^data:image\/png;base64,/);
    inp.src = "//cdn.example.com/button.png";
    assert.equal(inp.src, "https://cdn.example.com/button.png");

    // 8. insertAdjacentHTML synchronously scans inserted nodes
    const container = new FakeElement("DIV");
    container.insertAdjacentHTML("beforeend", '<img src="img/hero.png">');
    assert.match(container.children[0].getAttribute("src"), /^data:image\/png;base64,/);
  });

  test("2. Large (>768 KB) CSS background-image inlines in <style>, linked CSS and inline style='' without starving stylesheets", () => {
    const largeB64 = "A".repeat(1_600_000); // ~1.2 MB raw > old 1 MB cap
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/hero.jpg", isBinary: true, base64: largeB64, content: "" },
      { path: "css/a.css", content: '.from-link { background-image: url("../img/hero.jpg"); }' },
      { path: "css/b.css", content: ".second-sheet { color: green; }" }
    ]);
    const html = `<!DOCTYPE html>
<html>
<head>
  <style>.inline-style-tag { background-image: url("img/hero.jpg"); }</style>
  <link rel="stylesheet" href="css/a.css">
  <link rel="stylesheet" href="css/b.css">
</head>
<body>
  <div style="background-image: url('img/hero.jpg')"></div>
</body>
</html>`;

    const out = bundleHtmlWithFolderAssets("index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('.inline-style-tag { background-image: url("data:image/jpeg;base64,'));
    assert.ok(out.includes('.from-link { background-image: url("data:image/jpeg;base64,'));
    assert.ok(out.includes(".second-sheet { color: green; }"));
    assert.ok(out.includes("style=\"background-image: url('data:image/jpeg;base64,"));
  });

  test("3. SVG <style><![CDATA[...]]></style> is unwrapped cleanly without fatal XML ]]> corruption", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
      <style><![CDATA[.st0 { fill: #ff0000; }]]></style>
      <rect class="st0" width="20" height="20"/>
    </svg>`;
    const cleaned = sanitizeSvgMarkup(svg);
    assert.ok(cleaned);
    assert.ok(!cleaned.includes("CDATA"), "must not leave broken ![CDATA[ token");
    assert.ok(!cleaned.includes("]]>"), "must not leave illegal ]]> in XML CharData");
    assert.ok(cleaned.includes(".st0 { fill: #ff0000; }"));

    const built = buildSafeImageDataUrl({ path: "logo.svg", isBinary: false, content: svg }, "logo.svg");
    assert.ok(built && built.src.startsWith("data:image/svg+xml;charset=utf-8,"));
  });

  test("4. buildSafeImageDataUrl normalizes URL-safe Base64 (-/_ and missing padding) and data: prefixes for raster images", () => {
    const urlSafeNoPad = "iVBORw0KGgo-_w"; // length 14 -> pads to 16 with ==, replaces -/_ with +//
    const builtUrlSafe = buildSafeImageDataUrl({ path: "a.png", isBinary: true, base64: urlSafeNoPad }, "a.png");
    assert.ok(builtUrlSafe);
    assert.equal(builtUrlSafe.src, "data:image/png;base64,iVBORw0KGgo+/w==");

    const prefixed = `data:image/webp;base64,${SAMPLE_PNG_B64}`;
    const builtPrefixed = buildSafeImageDataUrl({ path: "b.webp", isBinary: true, base64: prefixed }, "b.webp");
    assert.ok(builtPrefixed);
    assert.equal(builtPrefixed.src, `data:image/webp;base64,${SAMPLE_PNG_B64}`);
  });

  test("5. ES Module image imports (import logo from './logo.png' and './icon.svg') export data URLs", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "src/app.js", content: 'import logo from "./logo.png"; import icon from "./icon.svg"; console.log(logo, icon);' },
      { path: "src/logo.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "src/icon.svg", isBinary: false, content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>' }
    ]);
    const out = bundleHtmlWithFolderAssets(
      "index.html",
      '<html><body><script type="module" src="src/app.js"></script></body></html>',
      fileMap,
      null,
      (c) => c,
      null,
      true
    );
    assert.match(out, /__studioDefine\("src\/logo\.png"[\s\S]*?exports\.default = "data:image\/png;base64,/);
    assert.match(out, /__studioDefine\("src\/icon\.svg"[\s\S]*?exports\.default = "data:image\/svg\+xml;charset=utf-8,/);
  });

  test("6. Static HTML/CSS resolves public/ and static/ root paths even without <script> tags", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "public/images/logo.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "static/bg/hero.webp", isBinary: true, base64: SAMPLE_PNG_B64, content: "" }
    ]);
    const html = `<!DOCTYPE html>
<html>
<head><style>.hero { background-image: url("/bg/hero.webp"); }</style></head>
<body>
  <picture>
    <source srcset="/images/logo.png 2x">
    <img src="/images/logo.png" alt="Logo">
  </picture>
</body>
</html>`;
    const out = bundleHtmlWithFolderAssets("index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('url("data:image/webp;base64,'));
    assert.ok(out.includes('srcset="data:image/png;base64,'));
    assert.ok(out.includes('src="data:image/png;base64,'));
  });

  test("7. isSensitivePreviewAssetPath blocks secret/credential SVGs, sensitive dirs, and .env/.key/.vault while allowing static raster game images in img/", () => {
    assert.equal(isSensitivePreviewAssetPath("img/secret-level.png"), false);
    assert.equal(isSensitivePreviewAssetPath("img/secret-level.png", { forRuntimeBridge: true }), true);
    assert.equal(isSensitivePreviewAssetPath("icons/credentials-badge.svg"), true);
    assert.equal(isSensitivePreviewAssetPath("secrets/logo.png"), true);
    assert.equal(isSensitivePreviewAssetPath("secrets/api-keys.json"), true);
    assert.equal(isSensitivePreviewAssetPath("tokens.json"), true);
    assert.equal(isSensitivePreviewAssetPath(".env"), true);
    assert.equal(isSensitivePreviewAssetPath("studio-ide-claves.vault.json"), true);
    assert.equal(isSensitivePreviewAssetPath("data/my_secret_config.json"), true);

    const fileMap = buildWorkspaceAssetMap([
      { path: ".env", content: "SUPER_SECRET=12345" },
      { path: "studio-ide-claves.vault.json", content: '{"secret":"vault"}' },
      { path: "img/secret-level.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" }
    ]);
    const html = `<html>
<head><link rel="stylesheet" href="../studio-ide-claves.vault.json"></head>
<body>
  <img src="img/secret-level.png">
  <script src="../.env"></script>
  <script>console.log("ok");</script>
</body>
</html>`;
    const out = bundleHtmlWithFolderAssets("sub/index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('src="data:image/png;base64,'));
    assert.ok(!out.includes("SUPER_SECRET=12345"));
    assert.ok(!out.includes('"secret":"vault"'));
  });

  test("8. buildRuntimeAssetsBridgeScript excludes non-media binaries (.pdf) so they cannot starve mobile 8 MB budget", () => {
    const pdfEntry = { path: "a_manual.pdf", isBinary: true, base64: "A".repeat(7_500_000), content: "" };
    const photoEntry = { path: "z_photo.png", isBinary: true, base64: "B".repeat(500_000), content: "" };
    const bridge = buildRuntimeAssetsBridgeScript(
      "",
      buildWorkspaceAssetMap([pdfEntry, photoEntry]),
      true,
      (entry, refPath, mimeResolver) => buildSafeImageDataUrl(entry, refPath, { mimeResolver })?.src || null,
      undefined,
      { maxChars: 8 * 1024 * 1024 }
    );
    assert.ok(!bridge.includes("a_manual.pdf"), "PDF binary must not consume runtime media budget");
    assert.ok(bridge.includes("z_photo.png"), "Image must remain included in runtime bridge");
  });

  test("9. Decodes HTML entities (&quot;, &amp;), handles spaces around '=', '>' in attributes, uppercase URL(), and rewrites //host to https://host", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/rock&roll.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/bg.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "styles.css", content: ".ext { background: url(//cdn.example.com/bg.png); }" }
    ]);
    const html = `<html>
<head><link rel = stylesheet href = styles.css></head>
<body>
  <img alt="a > b" src = "img/rock&amp;roll.png">
  <img src="//cdn.example.com/photo.jpg">
  <div style = "background-image: URL(&quot;img/bg.png&quot;)"></div>
</body>
</html>`;
    const out = bundleHtmlWithFolderAssets("index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('alt="a > b" src="data:image/png;base64,'));
    assert.ok(out.includes('src="https://cdn.example.com/photo.jpg"'));
    assert.ok(out.includes('url("https://cdn.example.com/bg.png")'));
    assert.ok(out.includes("style=\"background-image: URL('data:image/png;base64,") || out.includes("style=\"background-image: url('data:image/png;base64,"));
  });

  test("10. Honors <base href> in extractReferencedAssetPaths & runtimeAssetsBridge, and skips <head> inside <style> for CSP placement", () => {
    const html = `<!DOCTYPE html>
<html>
<style>/* <head> decoy */ .x::before { content: "<head>"; }</style>
<head>
  <base href="/assets/">
</head>
<body>
  <img src="banner.png">
  <script>console.log("hi");</script>
</body>
</html>`;

    const extracted = extractReferencedAssetPaths("pages/home.html", html, { includeMedia: true });
    assert.ok(extracted.includes("assets/banner.png"), `expected assets/banner.png in ${JSON.stringify(extracted)}`);

    const fileMap = buildWorkspaceAssetMap([
      { path: "assets/banner.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" }
    ]);
    const out = bundleHtmlWithFolderAssets("pages/home.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('src="data:image/png;base64,'));
    assert.ok(out.includes('"baseDir":"assets"'), "runtimeAssetsBridge must receive assetBaseDir (dir), not scopeDir");
    const cspIdx = out.indexOf('http-equiv="Content-Security-Policy"');
    const styleCloseIdx = out.indexOf("</style>");
    assert.ok(cspIdx > styleCloseIdx, "CSP meta must be injected after real <head>, not inside <style>");
  });

  test("11. Markdown preview resolves case-insensitive & NFD/NFC accented local image paths, and extractTextAssetPaths resolves >4 duplicate basenames & htmlBaseDir", () => {
    const nfdName = "img/disen\u0303o.PNG";
    const nfcRef = "img/dise\u00f1o.png";
    const mdHtml = buildMarkdownPreview(
      { path: "README.md", shortName: "README.md", content: `![Cover](${nfcRef})` },
      buildWorkspaceAssetMap([{ path: nfdName, isBinary: true, base64: SAMPLE_PNG_B64, content: "" }])
    );
    assert.ok(mdHtml.includes('src="data:image/png;base64,'));

    const allFiles = Array.from({ length: 8 }, (_, i) => ({ path: `products/p${i}/cover.jpg` }));
    const deps = extractTextAssetPaths("site/js/gallery.js", 'const pic = "p6/cover.jpg"; const pic2 = "photos/hero.png";', allFiles, {
      htmlBaseDir: "site"
    });
    assert.ok(deps.includes("products/p6/cover.jpg"));
    assert.ok(deps.includes("site/photos/hero.png"));
  });

  test("12. livePreviewModal: loads inline <script> & NFD/NFC lazy GitHub images, restricts action:'download' to sql mode, and consoleBridge fails closed without nonce", async () => {
    // Console bridge fail-closed check when bridgeNonce is empty
    const noNonceBridge = buildConsoleBridgeScript(false, { bridgeNonce: "" });
    const [bridgeCode] = extractInlineScripts(noNonceBridge);
    const postedBridge = [];
    const bridgeWinListeners = [];
    const parentMock = { postMessage(msg) { postedBridge.push(msg); } };
    const bridgeCtx = {
      Date, Error, Math, Number, String, Array, Object, JSON, RegExp,
      parent: parentMock,
      console: { log() {}, warn() {}, error() {} },
      setInterval: () => 1, clearInterval() {}, clearTimeout() {},
      location: { hash: "", assign() {}, replace() {} },
      history: { pushState() {}, replaceState() {} },
      document: { hidden: false, cookie: "", getElementById: () => null, addEventListener() {} },
      addEventListener(type, fn) { if (type === "message") bridgeWinListeners.push(fn); }
    };
    bridgeCtx.window = bridgeCtx;
    bridgeCtx.self = bridgeCtx;
    bridgeCtx.globalThis = bridgeCtx;
    vm.runInNewContext(bridgeCode, bridgeCtx);
    for (const fn of bridgeWinListeners) {
      fn({ source: parentMock, data: { source: "studio-ide-repl", action: "eval", code: "1 + 1" } });
    }
    assert.equal(postedBridge.length, 0, "REPL must fail closed when bridgeNonce is empty");

    // LivePreviewModal: inline <script> + NFD/NFC lazy loading + download blocked in web mode
    const origAdd = window.addEventListener;
    const origRemove = window.removeEventListener;
    const msgListeners = new Set();
    window.addEventListener = (type, fn, opts) => {
      if (type === "message") {
        msgListeners.add(fn);
        opts?.signal?.addEventListener?.("abort", () => msgListeners.delete(fn), { once: true });
      }
    };
    window.removeEventListener = (type, fn) => {
      if (type === "message") msgListeners.delete(fn);
    };

    document.body.children = [];
    const dialog = document.createElement("dialog");
    dialog.id = "preview-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    iframe.contentWindow = { postMessage() {} };
    const consoleList = document.createElement("div");
    consoleList.id = "preview-console-list";
    dialog.append(iframe, consoleList);
    document.body.appendChild(dialog);

    const nfdImg = { path: "img/caf\u0065\u0301.png", shortName: "caf\u0065\u0301.png", isBinary: true, contentLoaded: false, blobSha: "sha-nfd" };
    const inlineJsImg = { path: "img/from-inline.png", shortName: "from-inline.png", isBinary: true, contentLoaded: false, blobSha: "sha-inline" };
    const loadedPaths = [];

    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-img-test",
      ensureFilesLoaded: async (list) => {
        for (const f of list) {
          loadedPaths.push(f.path);
          f.contentLoaded = true;
          f.base64 = SAMPLE_PNG_B64;
        }
      },
      getWorkspaceSnapshot: () => ({
        projectId: "proj-img",
        activeFileId: "index.html",
        files: [
          {
            path: "index.html",
            shortName: "index.html",
            content: '<html><body><img src="img/caf\u00e9.png"><script>const x = "img/from-inline.png";</script></body></html>'
          },
          nfdImg,
          inlineJsImg
        ]
      })
    });

    const origCreateObjectURL = URL.createObjectURL;
    let downloadTriggered = false;
    URL.createObjectURL = () => {
      downloadTriggered = true;
      return "blob:test";
    };

    try {
      await modal.openPreview();
      assert.ok(loadedPaths.includes(nfdImg.path), "NFD accented image must be loaded via NFC reference");
      assert.ok(loadedPaths.includes(inlineJsImg.path), "Image referenced in inline <script> must be loaded transitively");
      assert.ok(iframe.srcdoc.includes("data:image/png;base64,"));

      // Attempt action:"download" from web sandbox -> must be ignored!
      for (const fn of msgListeners) {
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: {
            source: "studio-ide-preview",
            nonce: "nonce-img-test",
            action: "download",
            filename: "evil.txt",
            content: "drive-by",
            mime: "text/plain;charset=utf-8"
          }
        });
      }
      assert.equal(downloadTriggered, false, "action:'download' must be blocked outside sandboxMode==='sql'");
    } finally {
      modal.destroy();
      URL.createObjectURL = origCreateObjectURL;
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    }
  });

  test("13. Extra iPad/Web image formats (.jfif, .heic, .tiff, .apng, .cur) and SVG missing xmlns auto-injection", () => {
    assert.equal(isImageFile("foto.jfif"), true);
    assert.equal(isImageFile("foto.HEIC"), true);
    assert.equal(isImageFile("scan.tiff"), true);
    assert.equal(isImageFile("anim.apng"), true);
    assert.equal(isImageFile("cursor.cur"), true);
    assert.equal(getImageMimeType("foto.jfif"), "image/jpeg");
    assert.equal(getImageMimeType("foto.heic"), "image/heic");
    assert.equal(getImageMimeType("scan.tiff"), "image/tiff");
    assert.equal(getImageMimeType("anim.apng"), "image/apng");
    assert.equal(getImageMimeType("cursor.cur"), "image/x-icon");

    const builtSvg = buildSafeImageDataUrl(
      { path: "icons/badge.svg", isBinary: false, content: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>' },
      "icons/badge.svg"
    );
    assert.ok(builtSvg);
    const decodedSvg = decodeURIComponent(builtSvg.src.split(",")[1]);
    assert.match(decodedSvg, /<svg\s+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/i);
  });

  test("14. Apostrophes, '>' in prior attr, spaces in srcset/unquoted url(), data-src, image-set(), GH Pages prefix & ../ fallback", () => {
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/men's.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/mi foto.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/lazy banner.webp", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/set-1x.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/set-2x.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/banner.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" },
      { path: "img/parent-pic.png", isBinary: true, base64: SAMPLE_PNG_B64, content: "" }
    ]);

    const html = `<!DOCTYPE html>
<html>
<head>
  <style>
    .unquoted-space { background-image: url(img/mi foto.png); }
    .retina-set { background-image: image-set("img/set-1x.png" 1x, "img/set-2x.png" 2x); }
  </style>
</head>
<body>
  <img alt="a > b" src="img/men's.png">
  <img srcset="img/mi foto.png 2x">
  <img src="/mi-repo/img/banner.png">
  <img src="../img/parent-pic.png">
  <img data-src="img/lazy banner.webp">
  <script>console.log("ok");</script>
</body>
</html>`;

    const extracted = extractReferencedAssetPaths("index.html", html, { includeMedia: true });
    assert.ok(extracted.includes("img/men's.png"));
    assert.ok(extracted.includes("img/mi foto.png"));
    assert.ok(extracted.includes("img/lazy banner.webp"));
    assert.ok(extracted.includes("img/set-1x.png"));
    assert.ok(extracted.includes("img/set-2x.png"));
    assert.ok(extracted.includes("img/banner.png"));

    const out = bundleHtmlWithFolderAssets("index.html", html, fileMap, null, (c) => c, null, true);
    assert.ok(out.includes('.unquoted-space { background-image: url("data:image/png;base64,'));
    assert.ok(out.includes('image-set("data:image/png;base64,'));
    assert.ok(out.includes('alt="a > b" src="data:image/png;base64,'));
    assert.ok(out.includes(`srcset="data:image/png;base64,${SAMPLE_PNG_B64} 2x"`));
    const pngCount = (out.match(/\bsrc="data:image\/png;base64,/g) || []).length;
    assert.equal(pngCount, 3, "men's.png, /mi-repo/img/banner.png and ../img/parent-pic.png must all inline");
  });

  test("15. Runtime bridge deprioritizes already statically inlined images & prioritizes JSON-referenced images under tight budget", () => {
    const bigStaticB64 = "A".repeat(400);
    const dynamicB64 = "B".repeat(300);
    const jsonReferencedB64 = "C".repeat(300);
    const fileMap = buildWorkspaceAssetMap([
      { path: "img/static-hero.png", isBinary: true, base64: bigStaticB64, content: "" },
      { path: "img/gallery-1.png", isBinary: true, base64: dynamicB64, content: "" },
      { path: "extra/catalog.png", isBinary: true, base64: jsonReferencedB64, content: "" },
      { path: "data/catalog.json", content: JSON.stringify([{ image: "extra/catalog.png" }]) }
    ]);

    const out = bundleHtmlWithFolderAssets(
      "index.html",
      `<html><body><img src="img/static-hero.png"><div id="app"></div><script>fetch("data/catalog.json");</script></body></html>`,
      fileMap,
      null,
      (c) => c,
      null,
      true,
      { maxRuntimeAssetChars: 950 }
    );
    const scriptMatches = extractInlineScripts(out);
    const runtimeScript = scriptMatches.find((s) => s.includes('"urls":'));
    assert.ok(runtimeScript, "Runtime bridge script must be present");
    assert.ok(runtimeScript.includes('"extra/catalog.png"'), "JSON-referenced image must get top runtime priority");
    assert.ok(runtimeScript.includes('"img/gallery-1.png"'), "Non-static image must not be starved by static hero");
    assert.ok(!runtimeScript.includes('"img/static-hero.png"'), "Already statically inlined hero must yield budget");
  });

  test("16. livePreviewModal loads unique-suffix lazy images, githubLazySync heals empty binary & survives QuotaExceededError", async () => {
    const origAdd = window.addEventListener;
    const origRemove = window.removeEventListener;
    window.addEventListener = () => {};
    window.removeEventListener = () => {};

    document.body.children = [];
    const dialog = document.createElement("dialog");
    dialog.id = "preview-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    iframe.contentWindow = { postMessage() {} };
    const consoleList = document.createElement("div");
    consoleList.id = "preview-console-list";
    dialog.append(iframe, consoleList);
    document.body.appendChild(dialog);

    const uniqueSuffixImg = { path: "public/gallery/hero.png", shortName: "hero.png", isBinary: true, contentLoaded: false, blobSha: "sha-uniq" };
    const siblingImg = { path: "archive/hero.png", shortName: "hero.png", isBinary: true, contentLoaded: false, blobSha: "sha-arch" };
    const preloadedPaths = [];

    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-suffix",
      ensureFilesLoaded: async (list) => {
        for (const f of list) {
          preloadedPaths.push(f.path);
          f.contentLoaded = true;
          f.base64 = SAMPLE_PNG_B64;
        }
      },
      getWorkspaceSnapshot: () => ({
        projectId: "proj-uniq",
        activeFileId: "index.html",
        files: [
          { path: "index.html", shortName: "index.html", content: '<html><body><img src="/gallery/hero.png"></body></html>' },
          uniqueSuffixImg,
          siblingImg
        ]
      })
    });

    try {
      await modal.openPreview();
      assert.ok(preloadedPaths.includes("public/gallery/hero.png"), "Unique suffix lazy image must be downloaded");
      assert.ok(iframe.srcdoc.includes(`src="data:image/png;base64,${SAMPLE_PNG_B64}"`));
    } finally {
      modal.destroy();
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    }

    // githubLazySync: heals binary with contentLoaded:true but base64:null + survives QuotaExceededError in cacheBatchFn
    const brokenCachedImg = {
      id: "img/broken.png",
      path: "img/broken.png",
      shortName: "broken.png",
      isBinary: true,
      contentLoaded: true,
      base64: null,
      blobSha: "sha-broken"
    };
    let projectsList = [{ id: "gh-1", kind: "github", github: { owner: "o", repo: "r", branch: "main" } }];
    let filesList = [brokenCachedImg];
    const lazySync = createGithubLazySync({
      getActiveProject: () => projectsList[0],
      setProjects: (p) => { projectsList = p; },
      getTreeEntries: () => [],
      setTreeEntries: () => {},
      getFilesOnly: () => filesList,
      setFilesOnly: (f) => { filesList = f; },
      getOpenTabIds: () => [],
      setOpenTabIds: () => {},
      getActiveFileId: () => null,
      setActiveFileId: () => {},
      persistTabsState: async () => {},
      renderWorkspaceView: () => {},
      renderTabs: () => {},
      explorer: { setOfflineRepoState() {}, setAutosaveStatus() {}, renderTree() {}, renderProjects() {} },
      editor: { dropFileState() {} },
      getSplitController: () => null,
      cacheAndSyncGithubFileFn: async () => ({ deleted: false }),
      cacheBatchFn: async () => {
        const quotaErr = new Error("QuotaExceededError");
        quotaErr.name = "QuotaExceededError";
        throw quotaErr;
      },
      getGithubToken: () => "",
      fetchSingleRepoBlob: async () => ({ isBinary: true, base64: SAMPLE_PNG_B64, content: "" }),
      downloadBatchBlobs: async ({ items }) => items.map((it) => ({
        path: it.path,
        blobSha: it.blobSha,
        isBinary: true,
        base64: SAMPLE_PNG_B64,
        content: ""
      })),
      markProjectOfflineCached: async () => {},
      listProjects: async () => projectsList
    });

    await lazySync.ensureFilesLoaded([brokenCachedImg]);
    assert.equal(brokenCachedImg.base64, SAMPLE_PNG_B64, "Heals missing base64 and keeps payload in memory despite IndexedDB quota failure");
    assert.equal(brokenCachedImg.contentLoaded, true);
  });

  test("17. downloadBatchBlobs retries transient 503 failures and rejects corrupt binary Base64", async () => {
    const origFetch = globalThis.fetch;
    let attempts = 0;
    try {
      globalThis.fetch = async (url) => {
        const str = String(url);
        if (str.endsWith("/sha-flaky")) {
          attempts += 1;
          if (attempts < 3) {
            return new Response(JSON.stringify({ message: "Service Unavailable" }), { status: 503 });
          }
          return new Response(JSON.stringify({ encoding: "base64", content: SAMPLE_PNG_B64 }), { status: 200 });
        }
        return new Response(JSON.stringify({ encoding: "base64", content: "not!valid!base64" }), { status: 200 });
      };

      const progress = [];
      const okRes = await downloadBatchBlobs({
        token: "",
        owner: "o",
        repo: "r",
        items: [{ path: "img/flaky.png", blobSha: "sha-flaky", isBinary: true }],
        retryDelayMs: 0,
        throwOnFailure: true,
        onProgress: (d, t) => progress.push([d, t])
      });
      assert.equal(attempts, 3);
      assert.equal(okRes.length, 1);
      assert.equal(okRes[0].base64, SAMPLE_PNG_B64);
      assert.deepEqual(progress, [[0, 1], [1, 1]]);

      await assert.rejects(
        downloadBatchBlobs({
          token: "",
          owner: "o",
          repo: "r",
          items: [{ path: "img/bad.png", blobSha: "sha-corrupt", isBinary: true }],
          retryDelayMs: 0,
          throwOnFailure: true
        }),
        /Base64/
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("18. consoleBridge capture-phase listener logs deduplicated warnings when <img> fails to load", () => {
    const bridgeHtml = buildConsoleBridgeScript(false, { bridgeNonce: "nonce-img-err" });
    const [scriptCode] = extractInlineScripts(bridgeHtml);
    const posted = [];
    const errorListeners = [];
    const sandbox = {
      Date, Error, Math, Number, String, Array, Object, JSON, RegExp,
      parent: { postMessage(msg) { posted.push(msg); } },
      console: { log() {}, warn() {}, error() {} },
      setInterval: () => 1, clearInterval() {}, clearTimeout() {},
      location: { hash: "", assign() {}, replace() {} },
      history: { pushState() {}, replaceState() {} },
      document: { hidden: false, cookie: "", getElementById: () => null, addEventListener() {} },
      addEventListener(type, fn, capture) {
        if (type === "error") errorListeners.push({ fn, capture });
      }
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(scriptCode, sandbox);

    const imgCapture = errorListeners.find((l) => l.capture === true);
    assert.ok(imgCapture, "Capture error listener for <img> must be registered");

    const brokenImgEl = { tagName: "IMG", getAttribute: () => "img/missing.png", src: "img/missing.png" };
    imgCapture.fn({ target: brokenImgEl });
    imgCapture.fn({ target: brokenImgEl }); // deduplicated
    assert.equal(posted.filter((m) => m.level === "warn").length, 1);
    assert.match(posted[0].text, /No se pudo cargar la imagen local.*img\/missing\.png/);
  });

  test("19. MAX_GITHUB_IMAGE_BYTES is 25 MB while MAX_IMPORT_FILE_BYTES stays 5 MB", () => {
    assert.equal(MAX_IMPORT_FILE_BYTES, 5 * 1024 * 1024);
    assert.equal(MAX_GITHUB_IMAGE_BYTES, 25 * 1024 * 1024);
  });

  test("20. livePreviewModal resolves unloaded images on demand via nonce-authenticated action:'resolve-asset' and blocks secrets/non-images", async () => {
    const origAdd = window.addEventListener;
    const origRemove = window.removeEventListener;
    const msgListeners = new Set();
    window.addEventListener = (type, fn, opts) => {
      if (type === "message") {
        msgListeners.add(fn);
        opts?.signal?.addEventListener?.("abort", () => msgListeners.delete(fn), { once: true });
      }
    };
    window.removeEventListener = (type, fn) => {
      if (type === "message") msgListeners.delete(fn);
    };

    document.body.children = [];
    const dialog = document.createElement("dialog");
    dialog.id = "preview-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };
    const postedToIframe = [];
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    iframe.contentWindow = { postMessage(msg) { postedToIframe.push(msg); } };
    const consoleList = document.createElement("div");
    consoleList.id = "preview-console-list";
    dialog.append(iframe, consoleList);
    document.body.appendChild(dialog);

    const extraPhoto = { path: "fotos/foto30.jpg", shortName: "foto30.jpg", isBinary: true, contentLoaded: false, blobSha: "sha-f30" };
    const modal = initLivePreviewModal({
      bindOpenButton: false,
      generateBridgeNonce: () => "nonce-on-demand",
      ensureFileLoaded: async (f) => {
        if (f.path === "fotos/foto30.jpg") {
          f.contentLoaded = true;
          f.base64 = SAMPLE_PNG_B64;
        }
      },
      ensureFilesLoaded: async () => {},
      getWorkspaceSnapshot: () => ({
        projectId: "proj-photobook",
        activeFileId: "index.html",
        files: [
          { path: "index.html", shortName: "index.html", content: "<html><body><h1>Album</h1></body></html>" },
          { path: ".env", content: "SECRET=1" },
          { path: "data.json", content: '{"a":1}' },
          extraPhoto
        ]
      })
    });

    try {
      await modal.openPreview();
      for (const fn of msgListeners) {
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "nonce-on-demand", action: "resolve-asset", requestId: "req-1", ref: "fotos/foto30.jpg", baseDir: "" }
        });
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "nonce-on-demand", action: "resolve-asset", requestId: "req-2", ref: ".env", baseDir: "" }
        });
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "wrong-nonce", action: "resolve-asset", requestId: "req-3", ref: "fotos/foto30.jpg", baseDir: "" }
        });
        fn({
          origin: "null",
          source: iframe.contentWindow,
          data: { source: "studio-ide-preview", nonce: "nonce-on-demand", action: "resolve-asset", requestId: "req-4", ref: "data.json", baseDir: "" }
        });
      }
      await new Promise((r) => setTimeout(r, 20));
      const res1 = postedToIframe.find((m) => m.requestId === "req-1");
      const res2 = postedToIframe.find((m) => m.requestId === "req-2");
      const res3 = postedToIframe.find((m) => m.requestId === "req-3");
      const res4 = postedToIframe.find((m) => m.requestId === "req-4");
      assert.ok(res1 && res1.dataUrl && res1.dataUrl.startsWith("data:image/jpeg;base64,"));
      assert.equal(res1.nonce, "nonce-on-demand");
      assert.equal(res2?.dataUrl, null, ".env must be refused");
      assert.equal(res3, undefined, "forged nonce must be ignored");
      assert.equal(res4?.dataUrl, null, "non-image data.json must be refused");
    } finally {
      modal.destroy();
      window.addEventListener = origAdd;
      window.removeEventListener = origRemove;
    }
  });

  test("21. Runtime bridge VM requests unresolved images from parent via nonce-verified postMessage and patches <img> when resolved", () => {
    const bridgeHtml = buildRuntimeAssetsBridgeScript(
      "",
      new Map(),
      true,
      () => null,
      undefined,
      { bridgeNonce: "nonce-vm-30", hasUnresolvedMedia: true }
    );
    const [scriptCode] = extractInlineScripts(bridgeHtml);
    assert.ok(scriptCode, "Bridge must emit when hasUnresolvedMedia & bridgeNonce are present");

    const posted = [];
    const msgListeners = [];
    const parentMock = { postMessage(msg) { posted.push(msg); } };
    function FakeElem(tagName) {
      this.nodeType = 1;
      this.tagName = tagName;
      this._attrs = Object.create(null);
      this.style = { setProperty() {} };
    }
    FakeElem.prototype.setAttribute = function (k, v) { this._attrs[String(k).toLowerCase()] = String(v); };
    FakeElem.prototype.getAttribute = function (k) {
      const low = String(k).toLowerCase();
      return Object.prototype.hasOwnProperty.call(this._attrs, low) ? this._attrs[low] : null;
    };
    FakeElem.prototype.removeAttribute = function (k) { delete this._attrs[String(k).toLowerCase()]; };

    const sandbox = {
      Object, Array, String, RegExp, Number, Boolean, Math, JSON, Promise, decodeURIComponent,
      parent: parentMock,
      Element: FakeElem,
      document: { hidden: false, readyState: "complete", documentElement: new FakeElem("HTML"), addEventListener() {} },
      addEventListener(type, fn) { if (type === "message") msgListeners.push(fn); }
    };
    sandbox.window = sandbox;
    vm.runInNewContext(scriptCode, sandbox);
    assert.equal(sandbox.bridgeNonce, undefined, "bridgeNonce must stay private in closure");

    const img = new FakeElem("IMG");
    img.setAttribute("src", "fotos/foto30.jpg");
    assert.equal(posted.length, 1);
    assert.equal(posted[0].action, "resolve-asset");
    assert.equal(posted[0].nonce, "nonce-vm-30");
    assert.equal(posted[0].ref, "fotos/foto30.jpg");
    assert.equal(img.getAttribute("data-studio-resolving"), "1");

    // Ignored wrong nonce
    for (const fn of msgListeners) {
      fn({
        source: parentMock,
        data: { source: "studio-ide-repl", action: "asset-resolved", nonce: "bad", requestId: posted[0].requestId, ref: "fotos/foto30.jpg", dataUrl: `data:image/png;base64,${SAMPLE_PNG_B64}` }
      });
    }
    assert.equal(img.getAttribute("src"), "fotos/foto30.jpg");

    // Matching nonce updates src cleanly
    for (const fn of msgListeners) {
      fn({
        source: parentMock,
        data: { source: "studio-ide-repl", action: "asset-resolved", nonce: "nonce-vm-30", requestId: posted[0].requestId, ref: "fotos/foto30.jpg", canonicalPath: "fotos/foto30.jpg", dataUrl: `data:image/png;base64,${SAMPLE_PNG_B64}` }
      });
    }
    assert.equal(img.getAttribute("src"), `data:image/png;base64,${SAMPLE_PNG_B64}`);
    assert.equal(img.getAttribute("data-studio-resolving"), null);
  });
});
