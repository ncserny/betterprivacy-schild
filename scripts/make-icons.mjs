// Renders static/icons/icon.svg (the BetterPrivacy shield on a transparent background) to the PNG sizes Chrome asks for.
//   node scripts/make-icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ICONS = join(dirname(fileURLToPath(import.meta.url)), "..", "static", "icons");
const svg = readFileSync(join(ICONS, "icon.svg"), "utf-8");
const browser = await chromium.launch();
for (const size of [16, 32, 48, 128]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  writeFileSync(join(ICONS, `${size}.png`), await page.screenshot({ omitBackground: true }));
  await page.close();
}
await browser.close();
