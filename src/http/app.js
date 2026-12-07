import { SECURITY_HEADERS } from "./securityHeaders.js";
import http from "node:http";

import { createRouter } from "./router.js";
import { createStaticServer, safeSegments } from "./static.js";
import { badRequestUrl, badJson, notFound, methodNotAllowed, payloadTooLarge, toErrorResponse, HttpCode } from "./httpErrors.js";

import fs from "node:fs";
import path from "node:path";

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const DEFAULT_MAX_BODY_BYTES = 1_000_000;

const isApiPath = (pathname) => pathname === "/api" || pathname.startsWith("/api/");

function parseRequestUrl(rawUrl) {
  const raw = rawUrl ?? "/";
  if (!raw.startsWith("/")) throw badRequestUrl();
  const q = raw.indexOf("?");
  return {
    pathname: q === -1 ? raw : raw.slice(0, q),
    query: new URLSearchParams(q === -1 ? "" : raw.slice(q + 1)),
  };
}

function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) return reject(payloadTooLarge());

    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return; 
      size += chunk.length;
      if (size > limit) {
        failed = true;
        chunks.length = 0;
        reject(payloadTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") return resolve(undefined);
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(badJson());
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body, { headers = {}, headOnly = false } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const base = { ...SECURITY_HEADERS, "Content-Length": Buffer.byteLength(payload) };
  if (body !== undefined) base["Content-Type"] = "application/json; charset=utf-8";
  res.writeHead(status, { ...base, ...headers });
  res.end(headOnly ? undefined : payload);
}

/**
 * Builds the web server (it does not start listening; server.js does that).
 * RegisterRoutes(router) 
 * A route handler receives { req, params, query, body } and returns { status?, body? }.
 * It never writes to the response itself, and it may throw: every error leaves through one door.
 */
export function createApp({
  publicDir,
  registerRoutes,
  logger = console,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
} = {}) {
  if (typeof publicDir !== "string" || publicDir === "") {
    throw new TypeError("createApp needs a publicDir");
  }

  // Determine at start-up whether the production frontend build exists.
  let publicDirExists = false;
  try {
    fs.accessSync(publicDir);
    publicDirExists = true;
  } catch {
    publicDirExists = false;
  }

  const router = createRouter();
  router.get("/health", () => ({ status: 200, body: { status: "ok" } }));
  if (registerRoutes) registerRoutes(router);
  const serveStatic = createStaticServer(publicDir);

  async function handle(req, res) {
    const { pathname, query } = parseRequestUrl(req.url);
    const route = router.match(req.method, pathname);
    const headOnly = req.method === "HEAD";

    if (route.kind === "found") {
      const body = BODY_METHODS.has(req.method) ? await readJsonBody(req, maxBodyBytes) : undefined;
      const result = await route.handler({ req, params: route.params, query, body });
      const status = result?.status ?? (result?.body === undefined ? 204 : 200);
      return sendJson(res, status, result?.body, { headOnly });
    }

    if (route.kind === "method_not_allowed") {
      throw methodNotAllowed(route.allow);
    }

    if (isApiPath(pathname)) throw notFound("No such API route");
    if (req.method !== "GET" && req.method !== "HEAD") {
      throw methodNotAllowed(["GET", "HEAD"]);
    }

    if (!publicDirExists) {
      res.writeHead(503, {
        "Content-Type": "application/json; charset=utf-8",
        ...SECURITY_HEADERS,
      });
      res.end(
        JSON.stringify({
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "The production frontend build is not available. Run `npm run client:build` to generate it.",
          },
        }),
      );
      return;
    }

    // Validate path safety before attempting to serve. 
    const segments = safeSegments(pathname);
    if (!segments) throw notFound("File not found");

    try {
      return await serveStatic(req, res, pathname);
    } catch (error) {
      // SPA fallback: when a safe, extensionless, single-segment path is not
      // found as a file, serve index.html so the React router can handle the
      // route on direct navigation or refresh. 
      if (
        error.code === HttpCode.NOT_FOUND &&
        req.method === "GET" &&
        pathname !== "/index.html" &&
        path.extname(pathname) === "" &&
        !pathname.slice(1).includes("/")
      ) {
        try {
          return await serveStatic(req, res, "/index.html");
        } catch {
          //if index.html is missing, fall through to the original error handler below
        }
      }
      throw error;
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy(); 
        return;
      }
      const { status, headers, body } = toErrorResponse(error, logger);
      sendJson(res, status, body, { headers, headOnly: req.method === "HEAD" });
    });
  });
}
