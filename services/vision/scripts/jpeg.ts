// Encodes the PNG fixtures as JPEG data URLs (quality 0.85), like the desktop helper does, using Chromium.
// Falls back to the PNG data URLs when Playwright/Chromium is unavailable (it is a dev tool, not a project dependency).
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

export async function toJpegDataUrls(dir: string, names: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: any };
    const browser = await chromium.launch();
    const page = await browser.newPage();
    for (const n of names) {
      const png = "data:image/png;base64," + readFileSync(`${dir}/${n}.png`).toString("base64");
      out[n] = await page.evaluate(async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")!.drawImage(img, 0, 0);
        return c.toDataURL("image/jpeg", 0.85);
      }, png);
    }
    await browser.close();
  } catch (e) {
    console.error("Could not encode JPEG with Chromium; falling back to PNG fixtures:", (e as Error).message.slice(0, 120));
    for (const n of names) out[n] = "data:image/png;base64," + readFileSync(`${dir}/${n}.png`).toString("base64");
  }
  return out;
}
