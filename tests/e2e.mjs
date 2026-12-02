// Uçtan uca (E2E) test: VeresiyePro penceresini ham CDP (WebSocket) ile sürer. Harici paket gerekmez (Node 22).
import { spawn, spawnSync } from "node:child_process";

const EXE = process.env.EXE;
const results = [];
const consoleErrors = [];
let app = null;
let cdp = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log("WATCHDOG: 6 dakika doldu, test zorla kapatıldı"); process.exit(2); }, 360000);

function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pend = new Map();
    ws.onopen = () => res({
      send: (method, params = {}) => new Promise((r, j) => {
        const i = ++id;
        pend.set(i, { r, j });
        ws.send(JSON.stringify({ id: i, method, params }));
      }),
      close: () => { try { ws.close(); } catch {} },
    });
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && pend.has(d.id)) {
        const p = pend.get(d.id); pend.delete(d.id);
        d.error ? p.j(new Error(d.error.message)) : p.r(d.result);
      } else if (d.method === "Runtime.exceptionThrown") {
        consoleErrors.push("EXC " + JSON.stringify(d.params).slice(0, 250));
      } else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") {
        consoleErrors.push("CONSOLE " + JSON.stringify(d.params.args?.map((a) => a.value ?? a.description)).slice(0, 250));
      }
    };
    ws.onerror = () => rej(new Error("ws hata"));
  });
}

async function launch() {
  app = spawn(EXE, [], { stdio: "ignore" });
  let last = "";
  let navTried = false;
  for (let i = 0; i < 90; i++) {
    try {
      const list = await (await fetch("http://127.0.0.1:9222/json/list")).json();
      const sig = JSON.stringify(list.map((x) => [x.type, x.url, x.title]));
      if (sig !== last) { last = sig; console.log("t=" + i + "s HEDEFLER: " + sig); }
      let t = list.find((x) => x.type === "page" && /tauri\.localhost|localhost/.test(x.url) && /Veresiye/.test(x.title));
      if (!t && i >= 15 && !navTried) {
        const blank = list.find((x) => x.type === "page");
        if (blank) {
          navTried = true;
          console.log("15 sn geçti, sayfa yüklenmedi; elle gezinme deneniyor: " + blank.url + " | " + blank.title);
          const c = await connect(blank.webSocketDebuggerUrl);
          await c.send("Runtime.enable");
          await c.send("Page.enable").catch(() => {});
          const r = await c.send("Page.navigate", { url: "http://tauri.localhost/" }).catch((e) => ({ hata: e.message }));
          console.log("navigate sonucu: " + JSON.stringify(r));
          await sleep(5000);
          const ev2 = await c.send("Runtime.evaluate", { expression: "location.href + ' | ' + document.title + ' | ' + (document.body?document.body.innerText.length:-1)", returnByValue: true }).catch((e) => ({ hata: e.message }));
          console.log("navigate sonrası: " + JSON.stringify(ev2));
          c.close();
        }
      }
      if (t) {
        console.log("HEDEF: " + t.url + " | " + t.title);
        cdp = await connect(t.webSocketDebuggerUrl);
        await cdp.send("Runtime.enable");
        for (let k = 0; k < 20; k++) {
          const href = await ev("location.href").catch(() => "?");
          const len = await ev("document.body ? document.body.innerText.length : -1").catch(() => -2);
          if (!String(href).startsWith("about:") && len > 0) return;
          await sleep(1000);
        }
        const html = await ev("document.documentElement.outerHTML").catch((e) => "ERR " + e.message);
        console.log("YÜKLENMEDİ. href=" + (await ev("location.href").catch(() => "?")) + " html=" + String(html).replace(/\s+/g, " ").slice(0, 900));
        console.log("Hatalar: " + consoleErrors.slice(0, 5).join(" | "));
        return;
      }
    } catch (e) { if (i % 10 === 0) console.log("t=" + i + "s bekleniyor: " + e.message); }
    await sleep(1000);
  }
  throw new Error("Uygulamanın penceresi bulunamadı (CDP)");
}

async function quit() {
  try { cdp?.close(); } catch {}
  spawnSync("taskkill", ["/F", "/IM", "veresiye-pos.exe"], { stdio: "ignore" });
  await sleep(4000);
}

async function ev(expr) {
  const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("JS hata: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function waitFor(expr, label, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try { if (await ev(expr)) return; } catch {}
    await sleep(300);
  }
  throw new Error("zaman aşımı: " + label);
}
// Büyük/küçük harf ve Türkçe İ/ı farkından bağımsız (CSS uppercase başlıklar için).
const NORM = `(x)=>x.toLowerCase().replace(/ı/g,'i').replace(/i\u0307/g,'i')`;
const bodyHas = (txt) => `(!!document.body && (${NORM})(document.body.innerText).includes((${NORM})(${JSON.stringify(txt)})))`;
const exists = (sel) => `!!document.querySelector(${JSON.stringify(sel)})`;
async function setVal(sel, v) {
  const ok = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return false;
    const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(v)});
    el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
  if (!ok) throw new Error("alan bulunamadı: " + sel);
}
async function clickText(re) {
  const ok = await ev(`(()=>{const r=new RegExp(${JSON.stringify(re)});const b=[...document.querySelectorAll('button')].find(x=>r.test(x.innerText)&&!x.disabled);if(!b)return false;b.click();return true;})()`);
  if (!ok) throw new Error("buton bulunamadı: " + re);
}
async function key(k, code, vk) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: code || k, windowsVirtualKeyCode: vk || 0, text: k.length === 1 ? k : undefined });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: code || k, windowsVirtualKeyCode: vk || 0 });
  await sleep(250);
}
const ENTER = ["Enter", "Enter", 13], ESC = ["Escape", "Escape", 27], DEL = ["Delete", "Delete", 46], DOWN = ["ArrowDown", "ArrowDown", 40];
async function typeText(t) { await cdp.send("Input.insertText", { text: t }); await sleep(200); }
async function step(name, fn) {
  try {
    await fn();
    results.push([name, true]);
    console.log("PASS  " + name);
  } catch (e) {
    results.push([name, false]);
    console.log("FAIL  " + name + " -> " + String(e.message).slice(0, 300));
    try {
      const txt = String(await ev("document.body.innerText")).replace(/\s+/g, " ");
      console.log("      ekran metni (baş): " + txt.slice(0, 300));
      console.log("      ekran metni (son): " + txt.slice(-700));
      console.log("      odak: " + (await ev(`(()=>{const a=document.activeElement;return a?a.tagName+'#'+(a.id||'')+'.'+(a.getAttribute('placeholder')||a.innerText||'').slice(0,60):'yok'})()`)));
    } catch {}
  }
}
async function login() {
  // Oturum hatırlanmışsa (yeniden açılışta) doğrudan ana ekran gelir.
  await waitFor(`${exists('input[type="password"]')} || ${bodyHas("Yeni Müşteri")}`, "PIN alanı veya ana ekran", 30000);
  if (await ev(bodyHas("Yeni Müşteri"))) return;
  await setVal('input[type="password"]', "1234");
  await ev(`document.querySelector('input[type="password"]').form.requestSubmit()`);
  await waitFor(bodyHas("Yeni Müşteri"), "ana ekran", 20000);
}

await launch();
await sleep(3000);
console.log("TANI: " + JSON.stringify(await ev(`({href:location.href,ready:document.readyState,title:document.title,len:document.body?document.body.innerText.length:-1,text:(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,200)})`).catch((e) => "ERR " + e.message)));

await step("1. Açılış: giriş ekranı dolu ve görünür", async () => {
  await waitFor(exists('input[type="password"]'), "PIN alanı", 30000);
  await waitFor(bodyHas("PIN"), "PIN metni");
});
await step("2. PIN 1234 ile giriş", login);
await step("3. Yeni müşteri ekle", async () => {
  await clickText("Yeni Müşteri");
  await waitFor(exists('input[placeholder="Örn: Ahmet Yılmaz"]'), "müşteri formu");
  await setVal('input[placeholder="Örn: Ahmet Yılmaz"]', "Test Müşteri");
  await setVal('input[placeholder="Örn: Köşedeki Ahmet Abi"]', "Deneme Lakap");
  await setVal('input[placeholder="1000,00"]', "1000,00");
  await clickText("Müşteriyi Kaydet");
  await waitFor(`!${exists('input[placeholder="Örn: Ahmet Yılmaz"]')} && ${bodyHas("Test Müşteri")}`, "müşteri listede");
});
await step("4. Borç yaz: 145,50 ₺", async () => {
  await clickText("^\\+ Borç$");
  await waitFor(exists('input[placeholder="Örn: 145,50"]'), "borç formu");
  await setVal('input[placeholder="Örn: 145,50"]', "145,50");
  await setVal('input[placeholder="Ekmek, süt, sigara..."]', "ekmek süt");
  await clickText("Borcu Kaydet");
  await waitFor(`!${exists('input[placeholder="Örn: 145,50"]')} && ${bodyHas("145,50 ₺")}`, "bakiye 145,50");
});
await step("5. Tahsilat al: bakiye 100,00 ₺", async () => {
  await clickText("^- Tahsilat$");
  await waitFor(exists('input[placeholder="Örn: 500,00"]'), "tahsilat formu");
  await setVal('input[placeholder="Örn: 500,00"]', "45,50");
  await clickText("Tahsilatı Kaydet");
  await waitFor(`!${exists('input[placeholder="Örn: 500,00"]')} && ${bodyHas("100,00 ₺")}`, "bakiye 100,00");
});
await step("6. Türkçe karakterden bağımsız arama", async () => {
  await setVal('input[placeholder^="Ad, lakap"]', "deneme lakap");
  await waitFor(bodyHas("Test Müşteri"), "arama sonucu");
  await setVal('input[placeholder^="Ad, lakap"]', "");
});
await step("7. Limit aşımı uyarısı (1000 ₺ limit, 5000 ₺ borç)", async () => {
  await clickText("Borç Ekle");
  await waitFor(exists('input[placeholder="Örn: 145,50"]'), "borç formu");
  await setVal('input[placeholder="Örn: 145,50"]', "5000,00");
  await waitFor(`document.body.innerText.toLowerCase().includes('limit')`, "limit uyarısı", 5000);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(500);
});
await step("8a. Ana sayfada Tüm Zamanlar kartları", async () => {
  await waitFor(`${bodyHas("Tüm Zamanlar Toplam Borç")} && ${bodyHas("Tüm Zamanlar Toplam Tahsilat")}`, "tüm zamanlar kartları");
});
await step("8b. Boş aramada ↓ + Enter tam ekran defteri açar", async () => {
  await setVal('input[placeholder^="Ad, lakap"]', "");
  await ev(`document.querySelector('input[placeholder^="Ad, lakap"]').focus()`);
  await key(...DOWN);
  await key(...ENTER);
  await waitFor(`${bodyHas("Tarih & Saat")} && ${bodyHas("Tüm Zamanlar Borç (T. Borç)")} && ${exists('[data-autofocus="drawer-amount"]')}`, "tam ekran defter");
});
await step("8c. Defterde hızlı borç: 20 + Enter → en üstte, bakiye 120,00", async () => {
  await waitFor(`document.activeElement && document.activeElement.dataset.autofocus === "drawer-amount"`, "tutar kutusu odakta");
  await typeText("20");
  await key(...ENTER);
  await waitFor(`${bodyHas("120,00 ₺")} && (()=>{const tb=[...document.querySelectorAll('tbody')].pop();const td=tb&&tb.querySelector('tr td:nth-child(4)');return !!td&&td.innerText.includes("20,00");})()`, "yeni borç en üstte");
});
await step("8d. D ile düzenle: 20 → 30, Düzenlendi etiketi, bakiye 130,00", async () => {
  await waitFor(`document.activeElement && document.activeElement.dataset.autofocus === "drawer-amount"`, "tutar kutusu odakta");
  await key("d", "KeyD", 68);
  await waitFor(bodyHas("Borç Kaydını Düzenle"), "düzenleme penceresi");
  await ev(`(()=>{const el=document.activeElement;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,'30,00');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await clickText("Değişikliği Kaydet");
  await waitFor(`${bodyHas("Düzenlendi")} && ${bodyHas("130,00 ₺")}`, "düzenlendi + bakiye");
});
await step("8e. Delete + Enter ile sil: bakiye 100,00", async () => {
  await waitFor(`document.activeElement && document.activeElement.dataset.autofocus === "drawer-amount"`, "tutar kutusu odakta");
  await key(...DEL);
  await waitFor(bodyHas("Kaydı Sil"), "silme onayı");
  await key(...ENTER);
  await waitFor(`!${bodyHas("Kaydı Sil")} && ${bodyHas("100,00 ₺")}`, "silindi, bakiye 100,00");
});
await step("8f. Esc ile ana ekrana dönüş", async () => {
  await waitFor(`document.activeElement && document.activeElement.dataset.autofocus === "drawer-amount"`, "tutar kutusu odakta");
  await key(...ESC);
  await waitFor(`!${exists('[data-autofocus="drawer-amount"]')} && ${bodyHas("Yeni Müşteri")}`, "ana ekran");
});
await step("8g. Sıralama: İsme Göre (Z → A)", async () => {
  await setVal("select", "name_desc");
  await waitFor(bodyHas("Test Müşteri"), "liste duruyor");
  await setVal("select", "last_tx_desc");
});
await step("8h. Güncelleme Merkezi sürüm 1.3.0 gösterir", async () => {
  await clickText("^Güncelle");
  await waitFor(`${bodyHas("Uygulama Güncellemeleri")} && ${bodyHas("v1.3.0")}`, "güncelleme penceresi");
  await key(...ESC);
  await waitFor(`!${bodyHas("Uygulama Güncellemeleri")}`, "pencere kapandı");
});
await step("8i. Yedekle / Yükle: .db indirme düğmesi", async () => {
  await clickText("Yedekle / Yükle");
  await waitFor(bodyHas("Güncel Yedeği İndir (.db)"), "indir düğmesi");
  await key(...ESC);
});
await step("8. Konsol/JS hatası yok", async () => {
  if (consoleErrors.length) throw new Error(consoleErrors.slice(0, 3).join(" | "));
});

await quit();
await launch();
await step("9. Yeniden başlatma sonrası veri kalıcı (müşteri + 100,00 ₺)", async () => {
  await login();
  await waitFor(`${bodyHas("Test Müşteri")} && ${bodyHas("100,00 ₺")}`, "kalıcı veri", 20000);
});
await quit();

const failed = results.filter((r) => !r[1]);
console.log("\nÖZET: " + (results.length - failed.length) + "/" + results.length + " adım geçti");
process.exit(failed.length ? 1 : 0);
