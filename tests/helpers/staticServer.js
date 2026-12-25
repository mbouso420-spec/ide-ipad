import http from "node:http";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json"
});

/**
 * Crea un servidor HTTP estático seguro para pruebas E2E y scripts locales.
 * Protege contra path traversal, symlinks externos, URI malformado y directorios sin index.html.
 */
export function createStaticServer(rootDir, options = {}) {
  const realRootDir = fs.realpathSync(rootDir);
  const rootPrefix = realRootDir.endsWith(path.sep) ? realRootDir : realRootDir + path.sep;
  const mimeTypes = { ...DEFAULT_MIME_TYPES, ...(options.mimeTypes || {}) };
  const extraHeaders = options.headers || {};

  return http.createServer((req, res) => {
    let decodedPath;
    try {
      const cleanUrl = (req.url || "/").split("?")[0].split("#")[0];
      decodedPath = decodeURIComponent(cleanUrl);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    const relativePath = decodedPath.replace(/^\/+/, "") || "index.html";
    const resolvedPath = path.resolve(realRootDir, relativePath);

    if (resolvedPath !== realRootDir && !resolvedPath.startsWith(rootPrefix)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(resolvedPath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    let realFilePath;
    try {
      realFilePath = fs.realpathSync(resolvedPath);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    if (realFilePath !== realRootDir && !realFilePath.startsWith(rootPrefix)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let stat;
    try {
      stat = fs.statSync(realFilePath);
      if (stat.isDirectory()) {
        const indexPath = path.join(realFilePath, "index.html");
        if (!fs.existsSync(indexPath)) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        realFilePath = fs.realpathSync(indexPath);
        if (!realFilePath.startsWith(rootPrefix)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Forbidden");
          return;
        }
        stat = fs.statSync(realFilePath);
      }
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    if (!stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const ext = path.extname(realFilePath).toLowerCase();
    const contentType = mimeTypes[ext] || "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders
    });

    const stream = fs.createReadStream(realFilePath);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("Internal Server Error");
    });
    stream.pipe(res);
  });
}

/**
 * Inicia el servidor estático en 127.0.0.1 con puerto efímero y devuelve `{ server, baseUrl, port, close }`.
 */
export async function startStaticServer(rootDir, options = {}) {
  const host = options.host || "127.0.0.1";
  const port = options.port ?? 0;
  const server = createStaticServer(rootDir, options);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}`;

  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
    });

  return { server, baseUrl, port: actualPort, close };
}
