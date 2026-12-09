#!/usr/bin/env node
// Compare a capture with a Figma render: prints the share of differing pixels and writes
// a diff image (differences in magenta over a faded copy of the capture).
//
//   node scripts/compare.mjs <capture.png> <figma.png> <diff.png> [--threshold 24]
//
// Both images should be 1440x900 at 1x. Uses headless Chromium's canvas, so it needs no image libraries.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [a, b, out, flag, value] = process.argv.slice(2);
if (!a || !b || !out) {
  console.error("usage: node scripts/compare.mjs <capture.png> <figma.png> <diff.png> [--threshold 24]");
  process.exit(2);
}
const threshold = flag === "--threshold" ? Number(value) : 24;
const dataUrl = (file) => `data:image/png;base64,${readFileSync(resolve(file)).toString("base64")}`;

const { chromium } = await import("@playwright/test");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const result = await page.evaluate(async ({ left, right, threshold }) => {
    const load = (src) => new Promise((done, fail) => { const img = new Image(); img.onload = () => done(img); img.onerror = fail; img.src = src; });
    const [x, y] = await Promise.all([load(left), load(right)]);
    const width = Math.min(x.width, y.width);
    const height = Math.min(x.height, y.height);
    const pixels = (img) => {
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, width, height);
    };
    const p = pixels(x);
    const q = pixels(y);
    const diff = new ImageData(width, height);
    let changed = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      const delta = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
      if (delta > threshold) {
        changed += 1;
        diff.data.set([255, 0, 200, 255], i);
      } else {
        const grey = 255 - (255 - (p.data[i] + p.data[i + 1] + p.data[i + 2]) / 3) * 0.25;
        diff.data.set([grey, grey, grey, 255], i);
      }
    }
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d").putImageData(diff, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { changed, total: width * height, sizes: [x.width, x.height, y.width, y.height], png: btoa(binary) };
  }, { left: dataUrl(a), right: dataUrl(b), threshold });
  writeFileSync(resolve(out), Buffer.from(result.png, "base64"));
  const share = ((result.changed / result.total) * 100).toFixed(2);
  console.log(`${share}% of pixels differ (threshold ${threshold}); sizes ${result.sizes.join("x").replace(/x(\d+)x/, "x$1 vs ")}; diff -> ${resolve(out)}`);
} finally {
  await browser.close();
}
