// Throw-away TLS terminator for tests and for proving an HTTPS origin on loopback.
// Usage: node scripts/tls-proxy.mjs <listenPort> <targetPort> <certPem> <keyPem>
import fs from "node:fs";
import http from "node:http";
import https from "node:https";

const [listen, target, cert, key] = process.argv.slice(2);
if (!listen || !target || !cert || !key) {
  console.error("usage: tls-proxy.mjs <listen> <target> <cert> <key>");
  process.exit(2);
}
https
  .createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
    const headers = { ...req.headers, "x-forwarded-for": req.socket.remoteAddress ?? "", "x-forwarded-proto": "https" };
    const up = http.request({ host: "127.0.0.1", port: Number(target), method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => { res.statusCode = 502; res.end(); });
    req.pipe(up);
  })
  .listen(Number(listen), "127.0.0.1", () => console.log(`tls-proxy https://localhost:${listen} -> http://127.0.0.1:${target}`));
