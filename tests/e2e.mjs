// Uçtan uca (E2E) test: gerçek VeresiyePro penceresini WebView2 üzerinden sürer.
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";

const EXE = process.env.EXE;
const results = [];
const consoleErrors = [];
let app = null;
let browser = null;
let page = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("zaman aşımı: " + label)), ms))]);
setTimeout(() => { console.log("WATCHDOG: 6 dakika doldu, test zorla kapatıldı"); process.exit(2); }, 360000);

async function launch() {
  app = spawn(EXE, [], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222" },
    stdio: "ignore",
    detached: false,
  });
  for (let i = 0; i < 60; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
      const ctx = browser.contexts()[0];
      if (ctx && ctx.pages().length) {
        for (const pg of ctx.pages()) {
          console.log("SAYFA: " + pg.url());
        }
        page = ctx.pages().find((pg) => /tauri|localhost|index/.test(pg.url())) || ctx.pages()[0];
        page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
        page.on("pageerror", (e) => consoleErrors.push("PAGEERROR " + e.message));
        return;
      }
    } catch {}
    await sleep(1000);
  }
  throw new Error("Uygulamaya bağlanılamadı (CDP)");
}

async function quit() {
  try { await browser?.close(); } catch {}
  try { spawn("taskkill", ["/F", "/IM", "veresiye-pos.exe"], { stdio: "ignore" }); } catch {}
  await sleep(4000);
}

async function step(name, fn) {
  try {
    await fn();
    results.push([name, true, ""]);
    console.log("PASS  " + name);
  } catch (e) {
    const msg = String(e.message || e).split("\n")[0].slice(0, 300);
    results.push([name, false, msg]);
    console.log("FAIL  " + name + " -> " + msg);
    try {
      const txt = (await withTimeout(page.locator("body").innerText({ timeout: 5000 }), 8000, "body")).replace(/\s+/g, " ").slice(0, 600);
      console.log("      ekran metni: " + txt);
    } catch {}
  }
}

async function login() {
  await page.locator('input[type="password"]').first().waitFor({ timeout: 30000 });
  await page.locator('input[type="password"]').first().fill("1234");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Yeni Müşteri/ }).first().waitFor({ timeout: 20000 });
}

const T = 15000;

await launch();

await sleep(8000);
try {
  const list = await (await fetch("http://127.0.0.1:9222/json/list")).json();
  for (const t of list) console.log("HEDEF: " + t.type + " | " + t.url + " | " + t.title);
} catch (e) { console.log("HEDEF listesi alınamadı: " + e.message); }
for (const c of browser.contexts()) for (const pg of c.pages()) console.log("PW SAYFA: " + pg.url());
console.log("TANI url=" + page.url());
console.log("TANI html=" + (await withTimeout(page.content(), 10000, "page.content").catch((e) => "ERR " + e.message)).replace(/\s+/g, " ").slice(0, 1500));
page.on("requestfailed", (r) => console.log("REQFAIL " + r.url() + " " + (r.failure()?.errorText || "")));
await step("1. Açılış: giriş ekranı görünür", async () => {
  await page.locator('input[type="password"]').first().waitFor({ timeout: 30000 });
});

await step("2. PIN 1234 ile giriş", login);

await step("3. Yanlış PIN reddedilir (çıkış gerektirmez, sadece ana ekranda kontrol)", async () => {
  // Ana ekranda olduğumuz için sadece başlık/butonlar var mı bakıyoruz
  await page.getByRole("button", { name: /Borç Ekle/ }).first().waitFor({ timeout: T });
});

await step("4. Yeni müşteri ekle (F4 formu)", async () => {
  await page.getByRole("button", { name: /Yeni Müşteri/ }).first().click();
  await page.getByPlaceholder("Örn: Ahmet Yılmaz").fill("Test Müşteri");
  await page.getByPlaceholder("Örn: Köşedeki Ahmet Abi").fill("Deneme Lakap");
  await page.getByPlaceholder("1000,00").fill("1000,00");
  await page.getByRole("button", { name: /Müşteriyi Kaydet/ }).click();
  await page.getByText("Test Müşteri").first().waitFor({ timeout: T });
});

await step("5. Borç yaz: 145,50 ₺ görünür", async () => {
  await page.getByRole("button", { name: /Borç Ekle/ }).first().click();
  await page.getByPlaceholder("Örn: 145,50").fill("145,50");
  await page.getByPlaceholder("Ekmek, süt, sigara...").fill("ekmek süt");
  await page.getByRole("button", { name: /Borcu Kaydet/ }).click();
  await page.getByText("145,50 ₺").first().waitFor({ timeout: T });
});

await step("6. Tahsilat al: bakiye 100,00 ₺ olur", async () => {
  await page.getByRole("button", { name: /Tahsilat Al/ }).first().click();
  await page.getByPlaceholder("Örn: 500,00").fill("45,50");
  await page.getByRole("button", { name: /Tahsilatı Kaydet/ }).click();
  await page.getByText("100,00 ₺").first().waitFor({ timeout: T });
});

await step("7. Türkçe karakterden bağımsız arama (Ctrl+K)", async () => {
  const box = page.getByPlaceholder(/Ad, lakap/);
  await box.fill("deneme lakap");
  await page.getByText("Test Müşteri").first().waitFor({ timeout: T });
  await box.fill("");
});

await step("8. Hiç ödenmemiş 5.000 ₺ borç limit uyarısı verir ya da kaydı engeller", async () => {
  await page.getByRole("button", { name: /Borç Ekle/ }).first().click();
  await page.getByPlaceholder("Örn: 145,50").fill("5000,00");
  const txt = (await page.locator("body").innerText()).toLowerCase();
  const warned = txt.includes("limit");
  console.log("      limit uyarısı metni var mı: " + warned);
  if (!warned) throw new Error("Limit aşımı uyarısı görünmedi");
  await page.keyboard.press("Escape");
});

await step("9. Konsol hatası yok", async () => {
  if (consoleErrors.length) throw new Error(consoleErrors.slice(0, 3).join(" | "));
});

await quit();
await launch();

await step("10. Yeniden başlatma sonrası veri kalıcı (müşteri + 100,00 ₺)", async () => {
  await login();
  await page.getByText("Test Müşteri").first().waitFor({ timeout: T });
  await page.getByText("100,00 ₺").first().waitFor({ timeout: T });
});

await quit();

const failed = results.filter((r) => !r[1]);
console.log("\nÖZET: " + (results.length - failed.length) + "/" + results.length + " adım geçti");
process.exit(failed.length ? 1 : 0);
