import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const assets = readdirSync("dist/assets")
  .map((n) => "/assets/" + n)
  .concat(["/index.html", "/manifest.webmanifest", "/wrap.png", "/icon-192.png", "/icon-512.png", "/maskable.png"]);
const push = readFileSync("push-worker.js", "utf8");
const hash = createHash("sha256");
hash.update(push);
for (const path of assets) hash.update(readFileSync("dist" + path));
writeFileSync(
  "dist/sw.js",
  push +
    `\nconst name='shawarma-${hash.digest("hex").slice(0, 16)}', assets=${JSON.stringify(assets)};
self.addEventListener('install',e=>e.waitUntil(caches.open(name).then(c=>c.addAll(assets))));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('shawarma-')&&k!==name).map(k=>caches.delete(k))))));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url); if(e.request.mode==='navigate' && u.origin===location.origin && u.pathname==='/'){e.respondWith(fetch(e.request).catch(()=>caches.open(name).then(c=>c.match('/index.html'))));return} if(e.request.method==='GET' && u.origin===location.origin && !u.search && assets.includes(u.pathname)) e.respondWith(caches.open(name).then(c=>c.match(e.request)).then(hit=>hit||fetch(e.request)))});`,
);
