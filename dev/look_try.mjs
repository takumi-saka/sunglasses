// 確かめ用: フォルダの JPEG を偽の一覧に出し、1 枚ずつ編集で開いて、選んだルックで現像した画を撮る（2026-12-25。film_try.mjs のルック版）
// 使い方: node dev/look_try.mjs <配信の番号> <JPEG のフォルダ> <書き出し先> <playwright の index.mjs> <ルックの id,…>
import fs from "node:fs";
import path from "node:path";
const [, , port, dir, outDir, pwPath, lookArg] = process.argv;
const looks = lookArg.split(",");
const { chromium } = await import(pwPath);
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("エラー", e.message));
const files = fs.readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f)).sort();
const list = files.map((name, i) => ({ id: 900 + i, volume: "external_primary", name, dateTaken: 1722680717000 - i * 1000, dateModified: 1793721351, size: fs.statSync(path.join(dir, name)).size, width: 2944, height: 1963, folder: "DCIM/Camera/Raw/" }));
await page.route("**/dev/_data/list.json", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify(list) }));
const file = (r) => r.fulfill({ contentType: "image/jpeg", body: fs.readFileSync(path.join(dir, decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop()))) });
await page.route("**/data/*", file);
await page.route("**/dev/_data/thumbs/*", file);
await page.goto(`http://127.0.0.1:${port}/?fake=1`);
await page.waitForSelector(".tile", { timeout: 60000 });
await page.waitForTimeout(2500);
const on = () => page.evaluate(() => [...document.querySelectorAll(".ed-lk.is-on")].map((b) => b.dataset.look));
const tap = async (look) => { await page.locator(`.ed-lk[data-look="${look}"]`).click(); await page.waitForTimeout(1500); };
for (const name of files) {
  await page.evaluate((n) => [...document.querySelectorAll(".tile")].find((x) => x._item && x._item.name === n).click(), name);
  await page.waitForFunction(() => document.getElementById("photo-canvas").style.opacity === "1", null, { timeout: 90000 });
  await page.evaluate(() => document.querySelector('.tab[data-group="core"]').click());
  await page.waitForTimeout(1000);
  const first = await on();
  for (const l of first) await tap(l);
  for (const l of looks) {
    await tap(l);
    await page.locator("#ed-photo").screenshot({ path: path.join(outDir, name.replace(/\.\w+$/, "") + "__" + l + ".png") });
    console.log(name, l, await on());
    await tap(l);
  }
  for (const l of first) await tap(l);
  await page.evaluate(() => window.__sunglassesBack());
  await page.waitForTimeout(900);
}
await browser.close();
