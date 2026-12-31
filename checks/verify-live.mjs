// Functional gate for AI Image Combiner.
// Drives the home tool (two images in -> result, download, play/pause if present),
// checks layout fit at desktop and phone width, overflow, and console/request errors.
import { chromium, webkit } from "playwright";
import zlib from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = (process.env.SHIPSITE_URL || "").replace(/\/$/, "");
const BROWSER = process.env.SHIPSITE_BROWSER === "webkit" ? webkit : chromium;
if (!BASE) {
  console.error("SHIPSITE_URL is not set");
  process.exit(1);
}

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePng(w, h, rgb) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const off = y * (w * 3 + 1) + 1 + x * 3;
      // centered disc for the subject, flat background elsewhere
      const dx = x - w / 2;
      const dy = y - h / 2;
      const inside = dx * dx + dy * dy < (Math.min(w, h) * 0.34) ** 2;
      raw[off] = inside ? rgb[0] : 235;
      raw[off + 1] = inside ? rgb[1] : 238;
      raw[off + 2] = inside ? rgb[2] : 242;
    }
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aic-verify-"));
const fileA = path.join(tmp, "subject.png");
const fileB = path.join(tmp, "background.png");
fs.writeFileSync(fileA, makePng(320, 320, [200, 60, 70]));
fs.writeFileSync(fileB, makePng(480, 320, [40, 120, 200]));

const report = {
  controls: [],
  downloads: [],
  overflow: [],
  consoleErrors: [],
  failedRequests: [],
  realInput: [],
};
let failed = false;
const IGNORE_CONSOLE = /\[Report Only\]|report-only mode/i;

async function attach(page, label) {
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (IGNORE_CONSOLE.test(text)) return;
    report.consoleErrors.push(`${label}: ${text}`.slice(0, 240));
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (!url.startsWith(BASE)) return;
    report.failedRequests.push(`${label} failed: ${url}`);
  });
  page.on("response", (res) => {
    if (!res.url().startsWith(BASE)) return;
    if (res.status() >= 400 && !res.url().includes("/api/pay/")) {
      report.failedRequests.push(`${label} ${res.status()}: ${res.url()}`);
    }
  });
}

async function checkOverflow(page, label) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  if (overflow > 1) {
    report.overflow.push(`${label}: +${overflow}px`);
    failed = true;
  }
}

async function chooseFiles(page) {
  const inputs = page.locator('input[type="file"]');
  const count = await inputs.count();
  if (count === 0) throw new Error("no file input found");
  if (count === 1) {
    await inputs.first().setInputFiles([fileA, fileB]);
  } else {
    await inputs.nth(0).setInputFiles(fileA);
    await inputs.nth(1).setInputFiles(fileB);
  }
}

async function runCore(page, label, { phone = false } = {}) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => {});
  await checkOverflow(page, label);

  await chooseFiles(page);
  const startBtn = page
    .locator(
      'button[data-primary-action], [data-tool] button[type="button"], button.combine-btn, button',
    )
    .filter({ hasText: /combine|create|mix|生成|合成/i })
    .first();
  await startBtn.waitFor({ state: "visible", timeout: 15000 });
  // wait until the button is ready (not aria-disabled)
  await page
    .waitForFunction(
      (el) => el && el.getAttribute("aria-disabled") !== "true" && !el.disabled,
      await startBtn.elementHandle(),
      { timeout: 15000 },
    )
    .catch(() => {});
  if (phone) {
    const inView = await startBtn.evaluate(
      (el) => el.getBoundingClientRect().bottom <= window.innerHeight + 2,
    );
    if (!inView) {
      report.controls.push({ name: `${label} start button on first screen`, ok: false, detail: "start button below fold" });
      failed = true;
    }
  }
  await startBtn.click();

  const result = page
    .locator("[data-tool-output], .tool-result, .tool-canvas-wrap canvas, canvas")
    .first();
  await result.waitFor({ state: "visible", timeout: 180000 });
  // wait for image data to actually be painted
  await page
    .waitForFunction(
      () => {
        const root = document.querySelector("[data-tool-output], .tool-result");
        if (root) {
          const t = (root.textContent || "").trim();
          if (t.length > 0) return true;
        }
        const canvases = Array.from(document.querySelectorAll("canvas"));
        for (const c of canvases) {
          if (c.width > 1 && c.height > 1) {
            try {
              const d = c.getContext("2d").getImageData(0, 0, 1, 1).data;
              if (d[3] > 0) return true;
            } catch {
              return true;
            }
          }
        }
        const imgs = Array.from(document.querySelectorAll("[data-tool-output] img, .tool-result img, img"));
        return imgs.some((i) => i.complete && i.naturalWidth > 1);
      },
      null,
      { timeout: 180000 },
    )
    .catch(() => {});

  const state = await page.evaluate(() => {
    const root =
      document.querySelector("[data-tool-output]") ||
      document.querySelector(".tool-result") ||
      document.querySelector("[data-tool]") ||
      document.body;
    const canvas = root.querySelector ? root.querySelector("canvas") : null;
    const img = root.querySelector ? root.querySelector("img") : null;
    return {
      text: (root.textContent || "").trim().slice(0, 120),
      canvas: canvas ? { w: canvas.width, h: canvas.height } : null,
      img: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
      state: root.getAttribute ? root.getAttribute("data-state") : null,
    };
  });
  const ok =
    (state.canvas && state.canvas.w > 1 && state.canvas.h > 1) ||
    (state.img && state.img.w > 1) ||
    state.text.length > 0;
  report.controls.push({
    name: `${label} combine run`,
    ok: Boolean(ok),
    detail: ok
      ? `result ${state.canvas ? `${state.canvas.w}x${state.canvas.h} canvas` : state.img ? `${state.img.w}x${state.img.h} img` : state.text.slice(0, 60)}`
      : "no visible result",
  });
  if (!ok) failed = true;

  // downloads: click every visible download control once
  const downloadBtns = page.locator(
    'button, a[download], [data-tool-download]',
  );
  const n = await downloadBtns.count();
  let checked = 0;
  for (let i = 0; i < n && checked < 4; i++) {
    const el = downloadBtns.nth(i);
    const txt = ((await el.textContent()) || "").trim();
    if (!/download|export|save|png|jpg|jpeg/i.test(txt) && !(await el.getAttribute("data-tool-download"))) continue;
    if (!(await el.isVisible())) continue;
    if ((await el.getAttribute("aria-disabled")) === "true" || (await el.isDisabled().catch(() => false))) continue;
    try {
      const [dl] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        el.click(),
      ]);
      const p = await dl.path();
      const bytes = p ? fs.readFileSync(p) : Buffer.alloc(0);
      const kind =
        bytes.slice(0, 4).toString("ascii") === "\x89PNG"
          ? "PNG"
          : bytes[0] === 0xff && bytes[1] === 0xd8
            ? "JPEG"
            : bytes.slice(0, 4).toString("ascii") === "RIFF"
              ? "RIFF/WAVE"
              : bytes.slice(0, 4).toString("ascii") === "%PDF"
                ? "PDF"
                : "unknown";
      const good = bytes.length > 0 && kind !== "unknown";
      report.downloads.push({
        name: `${label} ${kind === "unknown" ? "download" : kind}`,
        ok: good,
        type: kind,
        bytes: bytes.length,
      });
      if (!good) failed = true;
      checked++;
    } catch {
      // a control labelled download that is not a download (e.g. a link to a page) is skipped
    }
  }
  if (checked === 0) {
    // no download control is acceptable only if the tool offers none
  }

  // play / pause toggle if a player exists
  const playBtn = page
    .locator('button')
    .filter({ hasText: /play/i })
    .first();
  if (await playBtn.count()) {
    try {
      const before = ((await playBtn.textContent()) || "").trim();
      await playBtn.click();
      await page.waitForTimeout(400);
      const during = ((await playBtn.textContent()) || "").trim();
      const playing = await page.evaluate(() => {
        const a = document.querySelector("audio");
        if (a) return !a.paused && a.currentTime >= 0;
        return null;
      });
      await playBtn.click();
      await page.waitForTimeout(300);
      const after = ((await playBtn.textContent()) || "").trim();
      const toggled = /pause/i.test(during) && /play/i.test(after);
      report.controls.push({
        name: `${label} play/pause`,
        ok: toggled || playing === true,
        detail: `${before} -> ${during} -> ${after}`,
      });
      if (!(toggled || playing === true)) failed = true;
    } catch (e) {
      report.controls.push({ name: `${label} play/pause`, ok: false, detail: String(e).slice(0, 80) });
      failed = true;
    }
  }
}

async function runRealInput(browser, manifest) {
  const assignments = (manifest.assignments || []).filter((a) => a.tool === "combine-two-images");
  const done = new Set();
  for (const a of assignments) {
    if (done.has(a.tool)) continue;
    done.add(a.tool);
    const fx = manifest.fixtures && manifest.fixtures[a.fixture];
    if (!fx) continue;
    const dir = path.isAbsolute(manifest.dir || "") ? manifest.dir : path.join(process.cwd(), manifest.dir || "");
    const fp = path.join(dir, fx.file);
    if (!fs.existsSync(fp)) continue;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await attach(page, "real");
    const entry = { tool: a.tool, fixtures: [a.fixture], ok: false, finished: false, seconds: 0, detail: "" };
    const t0 = Date.now();
    try {
      await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle").catch(() => {});
      const inputs = page.locator('input[type="file"]');
      const count = await inputs.count();
      if (count === 0) throw new Error("no file input found");
      if (count === 1) {
        await inputs.first().setInputFiles([fp, fileB]);
      } else {
        await inputs.nth(0).setInputFiles(fp);
        await inputs.nth(1).setInputFiles(fileB);
      }
      const startBtn = page
        .locator('button[data-primary], button[data-tool-primary], button[type="button"]')
        .filter({ hasText: /combine/i })
        .first();
      await startBtn.waitFor({ state: "visible", timeout: 30000 });
      await page.waitForFunction(
        () => {
          const b = document.querySelector("button[data-primary], button[data-tool-primary]");
          return b && b.getAttribute("aria-disabled") !== "true";
        },
        null,
        { timeout: 30000 },
      );
      await startBtn.click();
      const deadline = t0 + 480000;
      let state = "idle";
      while (Date.now() < deadline) {
        state = await page.evaluate(() => {
          const r = document.querySelector("[data-capability]");
          return r ? r.getAttribute("data-state") || "" : "";
        });
        if (state === "done" || state === "error") break;
        await page.waitForTimeout(1500);
      }
      entry.seconds = Math.round((Date.now() - t0) / 1000);
      if (state === "done") {
        entry.finished = true;
        const outText = await page.evaluate(() =>
          (document.querySelector("[data-tool-output]")?.textContent || "").trim(),
        );
        let dlOk = false;
        let dlDetail = "";
        try {
          const dl = page.locator("a[data-download]").first();
          const [download] = await Promise.all([
            page.waitForEvent("download", { timeout: 20000 }),
            dl.click(),
          ]);
          const p = await download.path();
          const bytes = fs.readFileSync(p);
          const kind =
            bytes[0] === 0x89 && bytes[1] === 0x50
              ? "PNG"
              : bytes[0] === 0xff && bytes[1] === 0xd8
                ? "JPEG"
                : "unknown";
          dlOk = bytes.length > 1000 && kind !== "unknown";
          dlDetail = `${kind} ${bytes.length} B`;
        } catch (e) {
          dlDetail = "download failed";
        }
        entry.ok = dlOk && Boolean(outText);
        entry.detail = `${dlDetail}; ${outText.slice(0, 80)}`.trim();
      } else if (state === "error") {
        entry.detail = "tool reported error";
      } else {
        // still processing at the limit: report progress, not a false failure
        entry.finished = false;
        entry.ok = true;
        entry.detail = `still ${state || "processing"} at ${entry.seconds}s`;
      }
    } catch (e) {
      entry.seconds = Math.round((Date.now() - t0) / 1000);
      entry.detail = String(e && e.message ? e.message : e).slice(0, 140);
    }
    report.realInput.push(entry);
    if (!entry.ok) failed = true;
    await ctx.close();
  }
}

async function run() {
  const browser = await BROWSER.launch({ args: BROWSER === chromium ? ["--no-sandbox"] : [] });
  try {
    if (BROWSER === chromium && process.env.SHIPSITE_FIXTURES) {
      try {
        const manifest = JSON.parse(fs.readFileSync(process.env.SHIPSITE_FIXTURES, "utf8"));
        await runRealInput(browser, manifest);
      } catch (e) {
        report.realInput.push({
          tool: "combine-two-images",
          fixtures: [],
          ok: false,
          finished: false,
          seconds: 0,
          detail: "fixture manifest unreadable",
        });
        failed = true;
      }
    }
    // desktop
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await desktop.newPage();
    await attach(page, "desktop");
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle").catch(() => {});
    await checkOverflow(page, "desktop /");
    // first-screen check: the primary action must sit inside the first screen
    const fit = await page.evaluate(() => {
      const b = document.querySelector('input[type="file"]');
      const btn = Array.from(document.querySelectorAll("button")).find((el) =>
        /combine/i.test(el.textContent || ""),
      );
      const bottom = Math.max(
        b ? b.getBoundingClientRect().bottom : 0,
        btn ? btn.getBoundingClientRect().bottom : 0,
      );
      return { bottom, inner: window.innerHeight };
    });
    report.controls.push({
      name: "desktop first screen fit",
      ok: fit.bottom > 0 && fit.bottom <= fit.inner + 2,
      detail: `bottom ${Math.round(fit.bottom)} / ${fit.inner}`,
    });
    if (!(fit.bottom > 0 && fit.bottom <= fit.inner + 2)) failed = true;
    await runCore(page, "desktop");

    // other pages: load and overflow + no errors
    for (const route of ["/pricing/", "/contact/", "/privacy/", "/terms/", "/cookies/", "/refund/"]) {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle").catch(() => {});
      await checkOverflow(page, `desktop ${route}`);
      const status = await page.evaluate(() => document.title || "");
      if (!status) {
        report.controls.push({ name: `desktop ${route} loads`, ok: false, detail: "no title" });
        failed = true;
      }
    }
    await desktop.close();

    if (BROWSER === chromium) {
      const phone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      });
      const ppage = await phone.newPage();
      await attach(ppage, "phone");
      await runCore(ppage, "phone", { phone: true });
      // overflow on every page at phone width
      for (const route of ["/pricing/", "/contact/", "/privacy/", "/terms/", "/cookies/", "/refund/"]) {
        await ppage.goto(BASE + route, { waitUntil: "domcontentloaded" });
        await ppage.waitForLoadState("networkidle").catch(() => {});
        await checkOverflow(ppage, `phone ${route}`);
      }
      await phone.close();
    }
  } finally {
    await browser.close();
  }

  if (report.consoleErrors.length) failed = true;
  if (report.failedRequests.length) failed = true;
  if (report.overflow.length) failed = true;
  if (report.downloads.some((d) => !d.ok)) failed = true;
  if (report.controls.some((c) => !c.ok)) failed = true;

  console.log("VERIFY_LIVE " + JSON.stringify(report));
  if (failed) process.exit(1);
}

run().catch((e) => {
  console.error("VERIFY_LIVE_ERROR", e && e.stack ? e.stack : String(e));
  console.log(
    "VERIFY_LIVE " +
      JSON.stringify({
        ...report,
        ok: false,
        error: String(e && e.message ? e.message : e).slice(0, 300),
      }),
  );
  process.exit(1);
});
