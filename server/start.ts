import { createServer } from "node:http";
import { buildClient } from "./client.ts";
import { api, listenForRefresh, isLocalRequest } from "./api.ts";
import { startDB, stopDB } from "./db.ts";

const demo = process.argv.includes("--demo");
const port = Number(process.env.PORT || (demo ? 5175 : 5173));
const host = "127.0.0.1";
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535)
  throw new Error("Choose a valid unprivileged PORT.");
const address = `${host}:${port}`;
const origin = `http://${address}`;

if (demo) {
  process.env.CG_TEST = "1";
  process.env.CG_LIVE_REVIEW = "1";
}
const files = await buildClient(demo);
await startDB();
if (demo) await (await import("./demo.ts")).seedFictionalWorkspace();
await listenForRefresh();

const server = createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  const path = req.url ?? "";
  const apiRequest = path.startsWith("/api/");
  if (!isLocalRequest(req, port)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Use the local workspace address." }));
    return;
  }
  if (apiRequest) void api(req, res, port);
  else {
    const asset = files.get(path.split("?")[0]);
    if (!asset || !["GET", "HEAD"].includes(req.method ?? "")) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:",
    );
    res.setHeader("Content-Type", asset.type + "; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.end(asset.body);
  }
});
server.on("error", async (error) => {
  console.error("Could not start the local workspace.", error.message);
  await stopDB();
  process.exitCode = 1;
});
server.listen(port, host, () =>
  console.log(`CommonGround • Local workspace   ${origin}`),
);
async function shutdown() {
  server.close();
  server.closeAllConnections();
  await stopDB();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
