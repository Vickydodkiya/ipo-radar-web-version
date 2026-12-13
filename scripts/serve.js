#!/usr/bin/env node
// scripts/serve.js — tiny static server for previewing site/ (no dependencies).
//   node scripts/serve.js [--port 8080] [--base /ipo-radar/]
// --base mounts the site under a sub-path, exactly like GitHub project pages (user.github.io/<repo>/):
// anything requested outside that path is a 404, which is how absolute-path mistakes get caught.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const PORT = Number(arg("--port", process.env.PORT || 8080));
let BASE = arg("--base", "/");
if (!BASE.startsWith("/")) BASE = "/" + BASE;
if (!BASE.endsWith("/")) BASE += "/";
const ROOT = path.resolve(__dirname, "..", "site");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8" };

function serve() {
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, "http://localhost").pathname); } catch (_) { res.writeHead(400); return res.end("bad request"); }
    if (BASE !== "/" && p === BASE.slice(0, -1)) { res.writeHead(301, { Location: BASE }); return res.end(); }
    if (!p.startsWith(BASE)) { res.writeHead(404); return res.end("not found"); }
    let rel = p.slice(BASE.length);
    if (!rel || rel.endsWith("/")) rel += "index.html";
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("not found"); }
      // like GitHub Pages: files may be cached for a few minutes
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "max-age=600" });
      res.end(buf);
    });
  });
  server.listen(PORT, () => console.log(`IPO Radar preview: http://localhost:${PORT}${BASE}`));
  return server;
}
if (require.main === module) serve();
module.exports = { serve };
