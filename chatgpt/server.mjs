import http from "node:http";
import { Owner, redirect } from "./client.mjs";
process.umask(0o077);
const owner = new Owner();
try {
  await owner.init();
} catch {
  process.exit(1);
}
function serve(port, handler) {
  const server = http.createServer(
    { requestTimeout: 10000, headersTimeout: 7000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none';frame-ancestors 'none'",
      );
      try {
        await handler(req, res);
      } catch {
        res.statusCode = 400;
        res.end("Request unavailable. Please retry from ShawarmaAgentPWA.");
      }
    },
  );
  server.on("error", () => process.exit(1));
  server.listen(port, "0.0.0.0");
}
serve(1455, async (req, res) => {
  if (
    req.method !== "GET" ||
    req.headers.host !== "127.0.0.1:1455" ||
    !req.url.startsWith("/auth/callback?")
  )
    throw Error();
  await owner.finish(new URL(req.url, redirect));
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(
    "ShawarmaAgentPWA: подключение подтверждено. Закройте эту вкладку и вернитесь в Студию.",
  );
});
serve(8787, async (req, res) => {
  if (req.headers.origin || req.headers["sec-fetch-site"]) throw Error();
  res.setHeader("Content-Type", "application/json");
  if (req.method === "GET" && req.url === "/status")
    return res.end(JSON.stringify(owner.status()));
  if (
    req.method !== "POST" ||
    req.headers["content-type"] !== "application/json"
  )
    throw Error();
  let size = 0;
  const chunks = [];
  for await (const data of req) {
    size += data.length;
    if (size > 512 * 1024) throw Error();
    chunks.push(data);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const paths = {
    "/login": () => owner.start(),
    "/logout": () => owner.logout(),
    "/generate": () => owner.generate(body),
    "/models": () => owner.models(),
  };
  if (!Object.hasOwn(paths, req.url)) throw Error();
  res.end(JSON.stringify(await paths[req.url]()));
});
