import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || "127.0.0.1";
const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

async function sendNotFound(response, headOnly = false) {
  let body;
  try {
    body = await readFile(resolve(ROOT, "404.html"));
  } catch {
    body = Buffer.from("Not Found");
  }
  response.writeHead(404, {
    "Cache-Control": "no-store",
    "Content-Length": body.length,
    "Content-Type": "text/html; charset=utf-8",
  });
  response.end(headOnly ? undefined : body);
}

async function handleRequest(request, response) {
  const headOnly = request.method === "HEAD";
  if (request.method !== "GET" && !headOnly) {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }

  const pathname = new URL(request.url, `http://${request.headers.host || HOST}`).pathname;
  if (pathname.startsWith("/api/")) {
    const body = JSON.stringify({ ok: false, error: "本地预览未启用审核服务" });
    response.writeHead(404, {
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body),
      "Content-Type": "application/json; charset=utf-8",
    });
    response.end(headOnly ? undefined : body);
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    await sendNotFound(response, headOnly);
    return;
  }

  let file = resolve(ROOT, `.${decodedPath}`);
  if (file !== ROOT && !file.startsWith(`${ROOT}${sep}`)) {
    await sendNotFound(response, headOnly);
    return;
  }

  try {
    const info = await stat(file);
    if (info.isDirectory()) file = resolve(file, "index.html");
    const body = await readFile(file);
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Length": body.length,
      "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] || "application/octet-stream",
    });
    response.end(headOnly ? undefined : body);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Internal Server Error");
      console.error(error);
      return;
    }
    await sendNotFound(response, headOnly);
  }
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Internal Server Error");
  });
});

server.listen(PORT, HOST, () => {
  console.log(`本地预览：http://${HOST}:${PORT}`);
  console.log("未知页面将返回自定义404；/api/* 为本地模拟接口。");
});
