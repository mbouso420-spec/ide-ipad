/**
 * Renderizador seguro 100% offline de documentos Markdown (.md / README.md) para Vista Previa.
 */

import {
  escapeHtml,
  isBlockedPreviewUrlScheme,
  normalizePreviewUrlRef,
  resolveRelativePath,
  buildSafeImageDataUrl,
  sanitizeSvgMarkup,
  safeEncodeURIComponent,
  normalizeNfc,
  normalizePath
} from "./previewUtils.js";

export function buildMarkdownPreview(mdFile, assetMap = null, options = {}) {
  const isAssetMapInstance = assetMap instanceof Map;
  const resolvedOptions =
    options && typeof options === "object" && Object.keys(options).length > 0
      ? options
      : (!isAssetMapInstance && assetMap && typeof assetMap === "object" ? assetMap : {});
  const resolvedAssetMap = isAssetMapInstance
    ? assetMap
    : (resolvedOptions.assetMap instanceof Map ? resolvedOptions.assetMap : null);
  const strictOffline = resolvedOptions?.strictOffline === true;
  const baseDir = mdFile?.path ? mdFile.path.split("/").slice(0, -1).join("/") : "";
  const renderedBody = renderMarkdownDocumentHtml(mdFile?.content || "", {
    assetMap: resolvedAssetMap,
    baseDir,
    strictOffline
  });
  const safeTitle = escapeHtml(mdFile?.shortName || mdFile?.path || "Documento");
  const cspContent = strictOffline
    ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none';"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; base-uri 'none'; form-action 'none';";

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${cspContent}">
  <title>${safeTitle}</title>
  <style>
    :root {
      --bg: oklch(15% 0.011 255);
      --card: oklch(20.5% 0.014 255);
      --code-bg: oklch(18% 0.013 255);
      --border: oklch(33% 0.016 255 / 0.65);
      --ink: oklch(94.5% 0.007 255);
      --ink-2: oklch(83% 0.011 255);
      --muted: oklch(67% 0.014 255);
      --accent: oklch(74% 0.13 252);
      --font-body: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      padding: 28px 24px 48px;
      background: var(--bg);
      color: var(--ink-2);
      font-family: var(--font-body);
      font-size: 15px;
      line-height: 1.68;
    }
    .md-article {
      max-width: 760px;
      margin: 0 auto;
    }
    .md-toc {
      margin: 0 0 1.4em;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--card);
      overflow: hidden;
    }
    .md-toc details {
      margin: 0;
    }
    .md-toc summary {
      cursor: pointer;
      padding: 10px 14px;
      font-size: 13px;
      font-weight: 600;
      color: var(--ink);
      user-select: none;
      list-style: none;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .md-toc summary::-webkit-details-marker { display: none; }
    .md-toc summary::before {
      content: "▸";
      color: var(--accent);
      font-size: 12px;
      transition: transform 140ms ease;
    }
    .md-toc details[open] summary::before {
      transform: rotate(90deg);
    }
    .md-toc-list {
      margin: 0;
      padding: 6px 14px 12px 20px;
      border-top: 1px solid var(--border);
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 13.5px;
    }
    .md-toc-item { margin: 0; }
    .md-toc-item a {
      text-decoration: none;
      color: var(--ink-2);
    }
    .md-toc-item a:hover {
      color: var(--accent);
      text-decoration: underline;
    }
    .md-toc-level-2 { padding-left: 12px; }
    .md-toc-level-3 { padding-left: 24px; }
    .md-toc-level-4 { padding-left: 36px; }
    .md-toc-level-5 { padding-left: 48px; }
    .md-toc-level-6 { padding-left: 60px; }
    h1, h2, h3, h4, h5, h6 {
      color: var(--ink);
      margin: 1.4em 0 0.55em;
      line-height: 1.3;
      overflow-wrap: break-word;
      scroll-margin-top: 16px;
    }
    h1 { font-size: 1.75rem; border-bottom: 1px solid var(--border); padding-bottom: 0.35em; margin-top: 0; }
    h2 { font-size: 1.35rem; border-bottom: 1px solid var(--border); padding-bottom: 0.25em; }
    h3 { font-size: 1.12rem; }
    p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
    ul, ol { padding-left: 1.5em; }
    li + li { margin-top: 0.28em; }
    .md-task-list {
      list-style: none;
      padding-left: 0.25em;
    }
    .md-task-item {
      list-style: none;
    }
    .md-task-label {
      display: inline-flex;
      align-items: flex-start;
      gap: 8px;
      cursor: pointer;
    }
    .md-task-checkbox {
      margin-top: 0.3em;
      width: 15px;
      height: 15px;
      accent-color: var(--accent);
      cursor: pointer;
      flex-shrink: 0;
    }
    a { color: var(--accent); text-underline-offset: 0.18em; }
    code {
      font-family: var(--font-mono);
      font-size: 0.86em;
      padding: 0.15em 0.4em;
      border-radius: 5px;
      background: var(--card);
      color: var(--ink);
    }
    .md-code-block {
      margin: 0 0 1em;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--code-bg);
      overflow: hidden;
    }
    .md-code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--card);
      user-select: none;
    }
    .md-code-lang {
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .md-code-block pre {
      margin: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
    }
    pre {
      padding: 14px 16px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--code-bg);
      overflow-x: auto;
    }
    pre code {
      padding: 0;
      background: transparent;
      font-size: 13px;
      line-height: 1.6;
    }
    blockquote {
      padding: 8px 14px;
      border-left: 3px solid var(--accent);
      background: var(--card);
      border-radius: 0 6px 6px 0;
      color: var(--ink-2);
    }
    hr {
      border: 0;
      border-top: 1px solid var(--border);
      margin: 1.6em 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    th, td {
      border: 1px solid var(--border);
      padding: 8px 12px;
      text-align: left;
    }
    th {
      background: var(--card);
      color: var(--ink);
      font-weight: 600;
    }
    .md-empty {
      color: var(--muted);
      font-style: italic;
    }
    .md-image, .md-article img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      margin: 12px 0;
      border: 1px solid var(--border);
      background: repeating-conic-gradient(var(--card) 0% 25%, transparent 0% 50%) 50% / 12px 12px;
      display: block;
    }
    .md-blocked-img {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 5px;
      border: 1px dashed var(--border);
      background: var(--card);
      color: var(--muted);
      font-size: 0.88em;
      font-style: italic;
    }
  </style>
</head>
<body>
  <article class="md-article">
    ${renderedBody || '<p class="md-empty">Este archivo Markdown está vacío.</p>'}
  </article>
</body>
</html>`;
}

/**
 * Divide un documento Markdown en bloques alternos de prosa y cercos de código
 * con longitud variable de backticks (```, ````, etc.) para soportar bloques anidados.
 */
export function splitMarkdownCodeFences(rawMd, options = {}) {
  const includeOffsets = options?.includeOffsets === true;
  const source = String(rawMd || "");
  const len = source.length;
  const blocks = [];
  let proseLines = [];
  let proseStart = 0;
  let inFence = false;
  let fenceLen = 0;
  let rawHeader = "";
  let codeLines = [];
  let codeStart = 0;

  const flushProse = () => {
    if (proseLines.length === 0) return;
    const block = { type: "prose", text: proseLines.join("\n") };
    if (includeOffsets) block.startOffset = proseStart;
    blocks.push(block);
    proseLines = [];
  };

  const pushCode = (unclosed) => {
    let lang = (rawHeader.split(/\s+/)[0] || "").toLowerCase();
    if (lang.includes(":")) {
      lang = lang.split(":")[0];
    }
    let code = codeLines.join("\n");
    if (unclosed) {
      code = code.replace(/\n$/, "");
    }
    const block = {
      type: "code",
      rawHeader,
      lang,
      code,
      unclosed
    };
    if (includeOffsets) block.startOffset = codeStart;
    blocks.push(block);
  };

  let pos = 0;
  while (true) {
    const nl = source.indexOf("\n", pos);
    const rawLineEnd = nl === -1 ? len : nl;
    const lineEnd = rawLineEnd > pos && source.charCodeAt(rawLineEnd - 1) === 13 ? rawLineEnd - 1 : rawLineEnd;
    const line = source.slice(pos, lineEnd);
    const lineStart = pos;
    const nextPos = nl === -1 ? len : nl + 1;

    if (!inFence) {
      const openMatch = line.match(/^ {0,3}(`{3,})([^`]*)$/);
      if (openMatch) {
        flushProse();
        inFence = true;
        fenceLen = openMatch[1].length;
        rawHeader = openMatch[2].trim();
        codeLines = [];
        codeStart = lineStart;
      } else {
        if (proseLines.length === 0) {
          proseStart = lineStart;
        }
        proseLines.push(line);
      }
    } else {
      const closeMatch = line.match(/^ {0,3}(`{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        pushCode(false);
        inFence = false;
        fenceLen = 0;
        rawHeader = "";
        codeLines = [];
      } else {
        codeLines.push(line);
      }
    }

    if (nl === -1) break;
    pos = nextPos;
  }

  if (inFence) {
    pushCode(true);
  } else {
    flushProse();
  }

  return blocks;
}

function stripMarkdownForText(raw) {
  return String(raw || "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .trim();
}

function createUniqueSlugger() {
  const used = new Set();
  return function nextSlug(rawHeadingText) {
    const plain = stripMarkdownForText(rawHeadingText);
    const normalized =
      typeof plain.normalize === "function"
        ? plain.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        : plain;
    const base =
      normalized
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "seccion";
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let idx = 2;
    while (used.has(`${base}-${idx}`)) {
      idx += 1;
    }
    const unique = `${base}-${idx}`;
    used.add(unique);
    return unique;
  };
}

function countMarkdownHeadings(blocks) {
  let count = 0;
  for (const b of blocks) {
    if (b.type !== "prose" || !b.text) continue;
    const lines = b.text.replace(/\r\n/g, "\n").split("\n");
    for (const line of lines) {
      if (/^#{1,6}\s+.+$/.test(line.trim())) {
        count += 1;
      }
    }
  }
  return count;
}

function renderMarkdownTocNav(headings) {
  if (!Array.isArray(headings) || headings.length < 2) return "";
  const items = headings
    .map(
      (h) =>
        `<li class="md-toc-item md-toc-level-${h.level}"><a href="#${h.slug}">${escapeHtml(h.label)}</a></li>`
    )
    .join("");
  return `<nav class="md-toc" aria-label="Índice de contenidos"><details><summary>Contenido (${headings.length} secciones)</summary><ol class="md-toc-list">${items}</ol></details></nav>`;
}

export function renderMarkdownDocumentHtml(rawMd, options = {}) {
  const blocks = splitMarkdownCodeFences(rawMd);
  const totalHeadings = countMarkdownHeadings(blocks);
  const hasAnchorLinks = /\]\(#[a-zA-Z0-9_-]+\)/.test(String(rawMd || ""));
  const shouldAddHeadingIds =
    options?.headingIds === true ||
    (options?.headingIds !== false && (totalHeadings >= 2 || hasAnchorLinks));
  const headingState = {
    shouldAddHeadingIds,
    nextSlug: createUniqueSlugger(),
    headings: []
  };

  const renderedBlocks = blocks
    .map((b) => {
      if (b.type === "code") {
        const rawLang = String(b.lang || "").trim();
        const safeLang = rawLang ? escapeHtml(rawLang) : "";
        const safeLangClass = rawLang.replace(/[^a-z0-9_-]/gi, "");
        const langAttr = safeLangClass ? ` class="language-${safeLangClass}"` : "";
        const headerLabel = safeLang || "texto";
        return `<div class="md-code-block"><div class="md-code-header"><span class="md-code-lang">${headerLabel}</span></div><pre><code${langAttr}>${escapeHtml(b.code)}</code></pre></div>`;
      }
      return b.text.trim() ? renderMarkdownProseBlock(b.text, options, headingState) : "";
    })
    .filter(Boolean);

  if (options?.includeToc !== false && headingState.headings.length >= 2) {
    renderedBlocks.unshift(renderMarkdownTocNav(headingState.headings));
  }

  return renderedBlocks.join("\n");
}

function renderMarkdownProseBlock(text, options = {}, headingState = null) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let para = [];
  let listItems = [];
  let tableRows = [];
  let quoteLines = [];

  const flushPara = () => {
    if (para.length > 0) {
      out.push(`<p>${para.map((line) => formatMdInline(line, options)).join("<br>")}</p>`);
      para = [];
    }
  };
  const flushQuote = () => {
    if (quoteLines.length > 0) {
      out.push(`<blockquote>${quoteLines.map((q) => formatMdInline(q, options)).join("<br>")}</blockquote>`);
      quoteLines = [];
    }
  };
  const buildNestedListHtml = (items) => {
    let html = "";
    const stack = [];
    for (const item of items) {
      const { indent, tag, isTask, checkedAttr, text } = item;
      const top = stack[stack.length - 1];
      if (!top) {
        const cls = tag === "ul" && isTask ? ' class="md-task-list"' : "";
        html += `<${tag}${cls}>`;
        stack.push({ indent, tag, openLi: false });
      } else if (indent > top.indent) {
        const cls = tag === "ul" && isTask ? ' class="md-task-list"' : "";
        html += `<${tag}${cls}>`;
        stack.push({ indent, tag, openLi: false });
      } else {
        while (stack.length > 1 && stack[stack.length - 1].indent > indent) {
          const closed = stack.pop();
          if (closed.openLi) html += "</li>";
          html += `</${closed.tag}>`;
        }
        const cur = stack[stack.length - 1];
        if (cur.openLi) {
          html += "</li>";
          cur.openLi = false;
        }
        if (cur.tag !== tag) {
          html += `</${cur.tag}>`;
          stack.pop();
          const cls = tag === "ul" && isTask ? ' class="md-task-list"' : "";
          html += `<${tag}${cls}>`;
          stack.push({ indent, tag, openLi: false });
        }
      }
      const curTop = stack[stack.length - 1];
      if (isTask) {
        html += `<li class="md-task-item"><label class="md-task-label"><input type="checkbox" class="md-task-checkbox"${checkedAttr}><span>${formatMdInline(text, options)}</span></label>`;
      } else {
        html += `<li>${formatMdInline(text, options)}`;
      }
      curTop.openLi = true;
    }
    while (stack.length > 0) {
      const closed = stack.pop();
      if (closed.openLi) html += "</li>";
      html += `</${closed.tag}>`;
    }
    return html;
  };
  const flushList = () => {
    if (listItems.length > 0) {
      out.push(buildNestedListHtml(listItems));
      listItems = [];
    }
  };
  const flushTable = () => {
    if (tableRows.length === 0) return;
    const parsed = tableRows.map((r) =>
      r
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim())
    );
    const hasSep = parsed.length >= 2 && parsed[1].every((c) => /^:?-{2,}:?$/.test(c));
    const head = parsed[0];
    const body = hasSep ? parsed.slice(2) : parsed.slice(1);
    const thead = `<thead><tr>${head.map((h) => `<th>${formatMdInline(h, options)}</th>`).join("")}</tr></thead>`;
    const tbody =
      body.length > 0
        ? `<tbody>${body.map((row) => `<tr>${row.map((c) => `<td>${formatMdInline(c, options)}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
    out.push(`<table>${thead}${tbody}</table>`);
    tableRows = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      flushQuote();
      flushList();
      flushTable();
      continue;
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushPara();
      flushQuote();
      flushList();
      tableRows.push(trimmed);
      continue;
    }
    flushTable();

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      flushQuote();
      flushList();
      out.push("<hr>");
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      flushQuote();
      flushList();
      const lvl = hMatch[1].length;
      const rawHeading = hMatch[2];
      if (headingState?.shouldAddHeadingIds) {
        const slug = headingState.nextSlug(rawHeading);
        headingState.headings.push({
          level: lvl,
          slug,
          label: stripMarkdownForText(rawHeading) || rawHeading
        });
        out.push(`<h${lvl} id="${slug}">${formatMdInline(rawHeading, options)}</h${lvl}>`);
      } else {
        out.push(`<h${lvl}>${formatMdInline(rawHeading, options)}</h${lvl}>`);
      }
      continue;
    }

    const qMatch = trimmed.match(/^>\s?(.*)$/);
    if (qMatch) {
      flushPara();
      flushList();
      quoteLines.push(qMatch[1]);
      continue;
    }
    flushQuote();

    const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      const indent = ulMatch[1].replace(/\t/g, "  ").length;
      const taskMatch = ulMatch[2].match(/^\[([ xX])\]\s+(.+)$/);
      if (taskMatch) {
        const checkedAttr = taskMatch[1].toLowerCase() === "x" ? " checked" : "";
        listItems.push({ indent, tag: "ul", isTask: true, checkedAttr, text: taskMatch[2] });
      } else {
        listItems.push({ indent, tag: "ul", isTask: false, checkedAttr: "", text: ulMatch[2] });
      }
      continue;
    }

    const olMatch = line.match(/^(\s*)\d+\.\s+(.+)$/);
    if (olMatch) {
      flushPara();
      const indent = olMatch[1].replace(/\t/g, "  ").length;
      listItems.push({ indent, tag: "ol", isTask: false, checkedAttr: "", text: olMatch[2] });
      continue;
    }

    flushList();
    para.push(line);
  }

  flushPara();
  flushQuote();
  flushList();
  flushTable();
  return out.join("\n");
}

export function formatMdInline(str, options = {}) {
  const codes = [];
  const rawCodes = [];
  const links = [];
  const images = [];
  const assetMap = options?.assetMap || null;
  const baseDir = typeof options?.baseDir === "string" ? options.baseDir : "";

  const cleanStr = String(str ?? "").replace(/\u0000/g, "");
  let working = cleanStr.replace(/`([^`]+)`/g, (_, c) => {
    const i = codes.length;
    rawCodes.push(c);
    codes.push(`<code>${escapeHtml(c)}</code>`);
    return `\u0000C${i}\u0000`;
  });

  const restorePlainCodeTokens = (txt) =>
    String(txt ?? "").replace(/\u0000C(\d+)\u0000/g, (_, i) => rawCodes[Number(i)] ?? "");

  const applyEmphasis = (text) =>
    text
      .replace(/~~([^~\n]+)~~/g, "<del>$1</del>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^A-Za-z0-9_])__([^_\n]+)__(?=$|[^A-Za-z0-9_])/g, "$1<strong>$2</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/(^|[^A-Za-z0-9_])_([^_\n]+)_(?=$|[^A-Za-z0-9_])/g, "$1<em>$2</em>");

  // Imágenes Markdown: ![alt](url "title") — evaluar antes de escapeHtml para no alterar '&' o '\'' en rutas locales
  working = working.replace(
    /!\[([^\]]*)\]\(([^)\s\u0000]+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\)/g,
    (_, rawAlt, rawUrl, t1, t2) => {
      const alt = restorePlainCodeTokens(rawAlt);
      const title = restorePlainCodeTokens(t1 || t2 || "");
      let resolvedSrc = rawUrl;
      let builtFromSafeAsset = false;
      if (assetMap) {
        let cleanRef = rawUrl.trim().split("?")[0].split("#")[0];
        try {
          cleanRef = decodeURIComponent(cleanRef);
        } catch {
          // conservar cadena original si contiene % inválido
        }
        const lookupAsset = (key) => {
          if (!key) return null;
          const direct = assetMap.get(key);
          if (direct) return direct;
          const nfcKey = normalizeNfc(key);
          if (nfcKey !== key) {
            const nfcHit = assetMap.get(nfcKey);
            if (nfcHit) return nfcHit;
          }
          const lowerWanted = nfcKey.toLowerCase();
          for (const [k, v] of assetMap.entries()) {
            if (normalizeNfc(k).toLowerCase() === lowerWanted) {
              return v;
            }
          }
          return null;
        };
        const relPath = resolveRelativePath(baseDir, cleanRef);
        const normRef = normalizePath(cleanRef);
        const entry = lookupAsset(relPath) || lookupAsset(normRef) || lookupAsset(cleanRef) || null;
        if (entry) {
          const built = buildSafeImageDataUrl(entry, cleanRef);
          if (built) {
            resolvedSrc = built.src;
            builtFromSafeAsset = true;
          }
        }
      }
      const normCandidate = normalizePreviewUrlRef(resolvedSrc);
      let isAllowedImg = builtFromSafeAsset;
      if (!isAllowedImg) {
        if (/^data:image\/svg\+xml/i.test(normCandidate)) {
          const commaIdx = resolvedSrc.indexOf(",");
          const meta = commaIdx !== -1 ? resolvedSrc.slice(0, commaIdx).toLowerCase() : "";
          const payload = commaIdx !== -1 ? resolvedSrc.slice(commaIdx + 1) : "";
          try {
            if (meta.includes(";base64")) {
              const builtSvg = buildSafeImageDataUrl({ path: "inline.svg", isBinary: true, base64: payload }, "inline.svg");
              if (builtSvg) {
                resolvedSrc = builtSvg.src;
                isAllowedImg = true;
              }
            } else {
              const svgRaw = decodeURIComponent(payload);
              const cleaned = sanitizeSvgMarkup(svgRaw);
              if (cleaned) {
                resolvedSrc = `data:image/svg+xml;charset=utf-8,${safeEncodeURIComponent(cleaned).replace(/'/g, "%27").replace(/"/g, "%22")}`;
                isAllowedImg = true;
              }
            }
          } catch {
            isAllowedImg = false;
          }
        } else if (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(normCandidate)) {
          isAllowedImg = true;
        } else if (/^https?:\/\//i.test(normCandidate)) {
          if (options?.strictOffline === true) {
            const i = images.length;
            images.push('<span class="md-blocked-img">[Imagen externa bloqueada — Modo offline estricto]</span>');
            return `\u0000I${i}\u0000`;
          }
          isAllowedImg = true;
        } else if (
          !isBlockedPreviewUrlScheme(normCandidate) &&
          !/^blob:/i.test(normCandidate) &&
          !normCandidate.startsWith("//") &&
          !/^[a-z][a-z0-9+.-]*:/i.test(normCandidate)
        ) {
          isAllowedImg = true;
        }
      }
      if (!isAllowedImg) {
        const safeLabel = escapeHtml(alt || "imagen bloqueada");
        const i = images.length;
        images.push(`<span class="md-blocked-img">[${safeLabel}]</span>`);
        return `\u0000I${i}\u0000`;
      }
      const safeTitleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const i = images.length;
      images.push(`<img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(alt)}"${safeTitleAttr} class="md-image">`);
      return `\u0000I${i}\u0000`;
    }
  );

  working = working.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s\u0000()]+(?:\([^\s\u0000()]*\)[^\s\u0000()]*)*)\)/g,
    (fullMatch, label, url) => {
      if (isBlockedPreviewUrlScheme(url)) {
        return escapeHtml(fullMatch);
      }
      const i = links.length;
      links.push(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${applyEmphasis(escapeHtml(label))}</a>`);
      return `\u0000L${i}\u0000`;
    }
  );
  working = working.replace(
    /\[([^\]]+)\]\((mailto:[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\?[a-zA-Z0-9=&%._+-]+)?)\)/gi,
    (fullMatch, label, mailUrl) => {
      if (isBlockedPreviewUrlScheme(mailUrl)) return escapeHtml(fullMatch);
      const i = links.length;
      links.push(`<a href="${escapeHtml(mailUrl)}">${applyEmphasis(escapeHtml(label))}</a>`);
      return `\u0000L${i}\u0000`;
    }
  );
  working = working.replace(
    /\[([^\]]+)\]\((#[a-zA-Z0-9_-]+)\)/g,
    (_, label, hash) => {
      const i = links.length;
      links.push(`<a href="${escapeHtml(hash)}">${applyEmphasis(escapeHtml(label))}</a>`);
      return `\u0000L${i}\u0000`;
    }
  );

  let safe = applyEmphasis(escapeHtml(working));
  safe = safe.replace(/\u0000L(\d+)\u0000/g, (_, i) => links[Number(i)] || "");
  safe = safe.replace(/\u0000I(\d+)\u0000/g, (_, i) => images[Number(i)] || "");
  safe = safe.replace(/\u0000C(\d+)\u0000/g, (_, i) => codes[Number(i)] || "");
  return safe;
}
