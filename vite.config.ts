import { defineConfig, loadEnv, type Plugin, type Connect } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY_BYTES = 16 * 1024;
const SITEVERIFY_TIMEOUT_MS = 5000;

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      res.setHeader(key, value);
    }
  }
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string | null> {
  const { promise, resolve, reject } = Promise.withResolvers<string | null>();
  const chunks: Buffer[] = [];
  let total = 0;
  let done = false;

  const finish = (value: string | null) => {
    if (done) return;
    done = true;
    req.removeListener("data", onData);
    req.removeListener("end", onEnd);
    req.removeListener("error", onError);
    req.removeListener("aborted", onAborted);
    resolve(value);
  };

  const onData = (chunk: Buffer) => {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      req.pause();
      finish(null);
      return;
    }
    chunks.push(chunk);
  };
  const onEnd = () => finish(Buffer.concat(chunks).toString("utf8"));
  const onError = (err: Error) => {
    if (done) return;
    done = true;
    reject(err);
  };
  const onAborted = () => finish(null);

  req.on("data", onData);
  req.on("end", onEnd);
  req.on("error", onError);
  req.on("aborted", onAborted);
  return promise;
}

function createVerifyMiddleware(env: Record<string, string>): Connect.NextHandleFunction {
  const capUrl = (env.CAP_VERIFY_URL || env.VITE_CAP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const siteKey = env.VITE_CAP_SITE_KEY?.trim() ?? "";
  const secret = env.CAP_SECRET?.trim() ?? "";

  return async (req, res, next) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      next();
      return;
    }
    if (pathname !== "/api/verify") {
      next();
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { success: false, error: "仅支持 POST 请求" }, { Allow: "POST" });
      return;
    }

    const resetTimer = setTimeout(() => {
      if (!res.writableEnded) {
        sendJson(res, 400, { success: false, error: "请求体读取超时" });
      }
    }, SITEVERIFY_TIMEOUT_MS);

    let rawBody: string | null;
    try {
      rawBody = await readBody(req);
    } catch {
      clearTimeout(resetTimer);
      if (!res.writableEnded) {
        sendJson(res, 400, { success: false, error: "无法读取请求体" });
      }
      return;
    }
    clearTimeout(resetTimer);
    if (res.writableEnded) return;

    if (rawBody === null) {
      if (!res.writableEnded) {
        sendJson(res, 413, { success: false, error: "请求体过大" });
      }
      return;
    }

    let token: unknown;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendJson(res, 400, { success: false, error: "请求体必须是 JSON 对象" });
        return;
      }
      token = (parsed as Record<string, unknown>).token;
    } catch {
      sendJson(res, 400, { success: false, error: "无效的 JSON 请求体" });
      return;
    }

    if (typeof token !== "string" || token.trim() === "") {
      sendJson(res, 400, { success: false, error: "缺少有效的验证令牌" });
      return;
    }

    if (!capUrl || !siteKey || !secret) {
      sendJson(res, 500, { success: false, error: "服务器验证配置缺失" });
      return;
    }

    try {
      const response = await fetch(`${capUrl}/${encodeURIComponent(siteKey)}/siteverify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, response: token, action: "demo" }),
        signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
      });

      let data: unknown;
      try {
        data = await response.json();
      } catch {
        sendJson(res, 502, { success: false, error: "验证服务返回了无效响应" });
        return;
      }

      if (!data || typeof data !== "object" || Array.isArray(data)) {
        sendJson(res, 502, { success: false, error: "验证服务返回了无效响应" });
        return;
      }

      const record = data as Record<string, unknown>;
      if (record.success === true && response.ok) {
        sendJson(res, 200, { success: true });
        return;
      }

      const rawReason = typeof record.error === "string" ? record.error.trim().slice(0, 200) : "";
      const reason = (rawReason || "验证未通过").replaceAll(secret, "***");
      sendJson(res, 200, { success: false, error: reason });
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      sendJson(res, isTimeout ? 504 : 502, {
        success: false,
        error: isTimeout ? "验证服务响应超时" : "无法连接验证服务",
      });
    }
  };
}

function capVerifyPlugin(env: Record<string, string>): Plugin {
  const middleware = createVerifyMiddleware(env);
  return {
    name: "cap-verify-middleware",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [capVerifyPlugin(env)],
  };
});
