// The Go worker and the SDK share a private Unix socket. The SDK key stays server-side.
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { panel } from "./panel.js";

const dir = await mkdtemp(join(tmpdir(), "subs-sdk-"));
const socket = join(dir, "sdk.sock");
let last;
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://sdk");
    const key = req.headers["x-panel-key"],
      base = req.headers["x-panel-url"];
    if (!key || !base) {
      res.writeHead(503).end();
      return;
    }
    if (!last || key !== last.key || base !== last.base)
      last = { key, base, api: panel(base, key) };
    const { api } = last;
    let data;
    if (req.method === "GET" && url.pathname === "/users") {
      data = await api.list(
        Number(url.searchParams.get("after") || 0),
        Number(url.searchParams.get("limit") || 50),
      );
    } else if (req.method === "GET" && /^\/users\/\d+$/.test(url.pathname)) {
      data = await api.subscription(Number(url.pathname.slice(7)));
    } else if (req.method === "GET" && url.pathname === "/tariffs") {
      data = await api.tariffNames();
    } else if (req.method === "POST" && url.pathname.startsWith("/bot/")) {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536)
          throw Object.assign(new Error(), { status: 413 });
      }
      data = {
        results: [await api.rpc(url.pathname.slice(5), JSON.parse(body))],
      };
    } else {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(data));
  } catch (err) {
    const status = err.status || 502;
    res.writeHead(status, { "content-type": "application/json" }).end(
      JSON.stringify({
        error: {
          code: status === 404 ? "not_found" : "sdk",
          message: "Ошибка SDK (" + status + ")",
        },
      }),
    );
  }
});
await new Promise((ok, fail) => server.once("error", fail).listen(socket, ok));
const bot = spawn(process.env.BOT_BINARY || "./subs-bot", [], {
  env: { ...process.env, SUBS_SDK_SOCKET: socket },
  stdio: "inherit",
});
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => bot.kill(sig));
try {
  process.exitCode = await new Promise((ok, fail) => {
    bot.once("error", fail);
    bot.once("exit", (code, signal) =>
      ok(code ?? (signal === "SIGTERM" ? 0 : 1)),
    );
  });
} finally {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
