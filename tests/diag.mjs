import { spawn, spawnSync } from "node:child_process";
const EXE = process.env.EXE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log("WATCHDOG diag"); process.exit(0); }, 150000);
const events = [];
function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url); let id = 0; const pend = new Map();
    ws.onopen = () => res({ send: (m, p = {}) => new Promise((r, j) => { const i = ++id; pend.set(i, { r, j }); ws.send(JSON.stringify({ id: i, method: m, params: p })); setTimeout(() => { if (pend.has(i)) { pend.delete(i); r({ zamanAsimi: m }); } }, 12000); }) });
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.j(new Error(d.error.message)) : p.r(d.result); } else if (d.method) events.push(d); };
    ws.onerror = () => rej(new Error("ws"));
  });
}
const app = spawn(EXE, [], { stdio: "ignore" });
let target = null;
for (let i = 0; i < 40 && !target; i++) {
  try { const l = await (await fetch("http://127.0.0.1:9222/json/list")).json(); target = l.find((x) => x.type === "page"); } catch {}
  await sleep(1000);
}
console.log("HEDEF: " + JSON.stringify(target && [target.url, target.title]));
await sleep(10000);
const l2 = await (await fetch("http://127.0.0.1:9222/json/list")).json();
console.log("10 sn sonra: " + JSON.stringify(l2.map((x) => [x.type, x.url, x.title])));
const c = await connect(target.webSocketDebuggerUrl);
for (const m of ["Runtime.enable", "Network.enable", "Log.enable", "Page.enable"]) console.log(m + " -> " + JSON.stringify(await c.send(m)));
console.log("Sayfa durumu: " + JSON.stringify(await c.send("Runtime.evaluate", { expression: "location.href+' | '+document.readyState+' | '+document.title+' | '+(document.body?document.body.innerText.length:-1)", returnByValue: true })));
const ft = await c.send("Page.getFrameTree");
console.log("Frame: " + JSON.stringify(ft).slice(0, 400));
c.send("Page.reload", { ignoreCache: true }).then((r) => console.log("reload -> " + JSON.stringify(r)));
await sleep(12000);
const counts = {};
for (const e of events) counts[e.method] = (counts[e.method] || 0) + 1;
console.log("Olay sayıları: " + JSON.stringify(counts));
for (const e of events) {
  if (e.method === "Network.responseReceived") console.log("YANIT " + e.params.response.status + " " + e.params.response.url + " " + e.params.response.mimeType);
  if (e.method === "Network.loadingFailed") console.log("YÜKLEME HATASI " + JSON.stringify(e.params).slice(0, 300));
  if (e.method === "Runtime.exceptionThrown") console.log("JS ISTISNA " + JSON.stringify(e.params.exceptionDetails).slice(0, 500));
  if (e.method === "Runtime.consoleAPICalled") console.log("KONSOL " + e.params.type + " " + JSON.stringify(e.params.args.map((a) => a.value ?? a.description)).slice(0, 300));
  if (e.method === "Log.entryAdded") console.log("LOG " + JSON.stringify(e.params.entry).slice(0, 300));
  if (e.method === "Network.requestWillBeSent") console.log("İSTEK " + e.params.request.url);
}
const fin = await c.send("Runtime.evaluate", { expression: "document.documentElement.outerHTML.slice(0,700)", returnByValue: true });
console.log("HTML: " + JSON.stringify(fin).replace(/\\n/g, " ").slice(0, 900));
spawnSync("taskkill", ["/F", "/IM", "veresiye-pos.exe"], { stdio: "ignore" });
process.exit(0);
