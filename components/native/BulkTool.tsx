"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_OUTPUT_EDGE, buildCutout, loadImage, num } from "./combine-engine";

type Subject = { id: string; name: string; img: HTMLImageElement; url: string; sample?: boolean };
type Result = {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
  format: "jpg" | "png";
  sample?: boolean;
};
type ToolState = "idle" | "working" | "done" | "error";
type Plan = "free" | "paid";

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const BATCH_LIMIT = 50;

function uid(): string {
  return Math.random().toString(36).slice(2);
}

type ComposeOptions = {
  scale: number;
  shadowDirection: number;
  shadowSoftness: number;
};

function compose(bg: HTMLImageElement, cutout: HTMLCanvasElement, opts: ComposeOptions): HTMLCanvasElement {
  const bw = bg.naturalWidth || bg.width || 1;
  const bh = bg.naturalHeight || bg.height || 1;
  const edge = Math.min(1, MAX_OUTPUT_EDGE / Math.max(bw, bh));
  const W = Math.max(1, Math.round(bw * edge));
  const H = Math.max(1, Math.round(bh * edge));
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.drawImage(bg, 0, 0, W, H);

  // Subject is sized to ~70% of the output height, then scaled by the shared scale setting.
  const cw = cutout.width || 1;
  const ch = cutout.height || 1;
  let sh = H * 0.7 * opts.scale;
  let sw = (sh * cw) / ch;
  if (sw > W * 0.9) {
    sw = W * 0.9;
    sh = (sw * ch) / cw;
  }
  const x = (W - sw) / 2;
  const y = H * 0.9 - sh;

  // Shadow silhouette.
  const sil = document.createElement("canvas");
  sil.width = Math.max(1, Math.round(sw));
  sil.height = Math.max(1, Math.round(sh));
  const sctx = sil.getContext("2d");
  if (sctx) {
    sctx.fillStyle = "#000000";
    sctx.globalCompositeOperation = "source-over";
    sctx.drawImage(cutout, 0, 0, sil.width, sil.height);
    sctx.globalCompositeOperation = "source-in";
    sctx.fillStyle = "#000000";
    sctx.fillRect(0, 0, sil.width, sil.height);
  }

  const rad = (opts.shadowDirection * Math.PI) / 180;
  const dist = (0.02 + (opts.shadowSoftness / 100) * 0.04) * W;
  const dx = Math.cos(rad) * dist;
  const dy = Math.sin(rad) * dist;
  const blur = Math.round((opts.shadowSoftness / 100) * 26);
  ctx.save();
  ctx.globalAlpha = 0.35;
  try {
    ctx.filter = `blur(${blur}px)`;
  } catch {
    /* filter unsupported */
  }
  ctx.drawImage(sil, x + dx, y + dy, sw, sh);
  ctx.restore();

  ctx.drawImage(cutout, x, y, sw, sh);
  return cv;
}

async function makeSampleFile(kind: "background" | "subject", index: number): Promise<File> {
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d");
  if (!ctx) throw new Error("canvas_unavailable");
  if (kind === "background") {
    cv.width = 1200;
    cv.height = 800;
    const g = ctx.createLinearGradient(0, 0, 0, 800);
    g.addColorStop(0, "#efe7dc");
    g.addColorStop(0.72, "#d9cbb8");
    g.addColorStop(0.74, "#a58a6a");
    g.addColorStop(1, "#8d7355");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1200, 800);
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    for (let i = 0; i < 6; i += 1) ctx.fillRect(i * 220 + 40, 0, 70, 592);
  } else {
    cv.width = 800;
    cv.height = 800;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 800, 800);
    const colours = ["#2563eb", "#16a34a", "#e2e8f0", "#111827", "#b45309"];
    const body = colours[index % colours.length];
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.roundRect(200, 250, 340, 330, 48);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(545, 410, 78, 0, Math.PI * 2);
    ctx.lineWidth = 34;
    ctx.strokeStyle = body;
    ctx.stroke();
    ctx.fillStyle = "rgba(0,0,0,0.16)";
    ctx.beginPath();
    ctx.ellipse(370, 600, 190, 22, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    cv.toBlob((b) => (b ? resolve(b) : reject(new Error("blob_failed"))), "image/png");
  });
  return new File([blob], `sample-${kind}-${index + 1}.png`, { type: "image/png" });
}

export function BulkTool() {
  const [bg, setBg] = useState<{ name: string; url: string; img: HTMLImageElement } | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [state, setState] = useState<ToolState>("idle");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [showOffer, setShowOffer] = useState(false);
  const [plan, setPlan] = useState<Plan>("free");

  const [scale, setScale] = useState(1);
  const [feather, setFeather] = useState(6);
  const [shadowDirection, setShadowDirection] = useState(45);
  const [shadowSoftness, setShadowSoftness] = useState(30);
  const [format, setFormat] = useState<"jpg" | "png">("jpg");

  const urls = useRef<string[]>([]);
  const track = useCallback((url: string) => {
    urls.current.push(url);
    return url;
  }, []);
  useEffect(() => {
    return () => {
      for (const u of urls.current) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  useEffect(() => {
    let alive = true;
    fetch("/api/pay/plan", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (!alive || !data || typeof data !== "object") return;
        const d = data as Record<string, unknown>;
        const raw = String(d.plan ?? d.tier ?? d.tierId ?? d.current ?? "free").toLowerCase();
        const paid = raw !== "" && raw !== "free" && raw !== "none" && raw !== "anonymous";
        setPlan(paid ? "paid" : "free");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const addFiles = useCallback(
    async (files: FileList | File[], target: "bg" | "subjects") => {
      setState("idle");
      setMessage("");
      const list = Array.from(files);
      for (const file of list) {
        if (!file.type.startsWith("image/")) {
          setState("error");
          setMessage(`"${file.name}" is not an image file.`);
          return;
        }
        if (file.size > MAX_FILE_BYTES) {
          setState("error");
          setMessage(`"${file.name}" is larger than 25 MB.`);
          return;
        }
        const url = track(URL.createObjectURL(file));
        let img: HTMLImageElement;
        try {
          img = await loadImage(url);
        } catch {
          setState("error");
          setMessage(`Could not read "${file.name}".`);
          return;
        }
        if (target === "bg") {
          setBg({ name: file.name, url, img });
        } else {
          setSubjects((prev) => [...prev, { id: uid(), name: file.name, img, url }]);
        }
      }
    },
    [track],
  );

  const removeSubject = useCallback((id: string) => {
    setSubjects((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const runBatch = useCallback(
    async (bgImg: HTMLImageElement, list: Subject[], sample: boolean) => {
      setState("working");
      setMessage("");
      setProgress("");
      setShowOffer(false);
      const completed: Result[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const subject = list[i];
        setProgress(`${i + 1} of ${list.length} — ${subject.name}`);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cutout = buildCutout(subject.img, num(String(feather), 6));
        const canvas = compose(bgImg, cutout, { scale, shadowDirection, shadowSoftness });
        const outFormat: "jpg" | "png" = format === "png" && (plan === "paid" || sample) ? "png" : "jpg";
        const url =
          outFormat === "png" ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.92);
        completed.push({
          id: subject.id,
          name: subject.name,
          url,
          width: canvas.width,
          height: canvas.height,
          format: outFormat,
          sample: sample || subject.sample,
        });
        setResults([...completed]);
      }
      setProgress("");
      setState("done");
      setMessage(
        sample
          ? `${completed.length} sample composites ready — marked as demo output.`
          : plan === "free" && subjects.length > 1
            ? `1 composite ready. Free runs one photo at a time — Pro applies these same settings to the other ${subjects.length - 1} photo${subjects.length - 1 === 1 ? "" : "s"} in the batch.`
            : `${completed.length} composite${completed.length === 1 ? "" : "s"} ready.`,
      );
      if (!sample) {
        const freeLimitHit = plan === "free" && subjects.length > 1;
        const pngBlocked = format === "png" && plan === "free";
        setShowOffer(freeLimitHit || pngBlocked);
      }
    },
    [feather, format, plan, scale, shadowDirection, shadowSoftness, subjects.length],
  );

  const apply = useCallback(async () => {
    if (!bg) {
      setState("error");
      setMessage("Add one background image first.");
      return;
    }
    if (!subjects.length) {
      setState("error");
      setMessage("Add at least one subject photo.");
      return;
    }
    if (plan === "paid" && subjects.length > BATCH_LIMIT) {
      setState("error");
      setMessage(`A batch runs up to ${BATCH_LIMIT} photos at a time. Split the folder into batches of ${BATCH_LIMIT}.`);
      return;
    }
    const list = plan === "paid" ? subjects.slice(0, BATCH_LIMIT) : subjects.slice(0, 1);
    await runBatch(bg.img, list, false);
  }, [bg, plan, runBatch, subjects]);

  const trySample = useCallback(async () => {
    setState("working");
    setMessage("");
    setProgress("Preparing sample photos…");
    setResults([]);
    try {
      const bgFile = await makeSampleFile("background", 0);
      const bgUrl = track(URL.createObjectURL(bgFile));
      const bgImg = await loadImage(bgUrl);
      setBg({ name: bgFile.name, url: bgUrl, img: bgImg });
      const sampleSubjects: Subject[] = [];
      for (let i = 0; i < 3; i += 1) {
        const file = await makeSampleFile("subject", i);
        const url = track(URL.createObjectURL(file));
        const img = await loadImage(url);
        sampleSubjects.push({ id: uid(), name: file.name, img, url, sample: true });
      }
      setSubjects(sampleSubjects);
      await runBatch(bgImg, sampleSubjects, true);
    } catch {
      setState("error");
      setMessage("Could not build the sample. Try uploading your own photo instead.");
    }
  }, [runBatch, track]);

  const sampleOnly = results.length > 0 && results.every((r) => r.sample);

  return (
    <div className="tool ss-tool" data-tool-root="" data-capability="bulk-background-remove" data-state={state}>
      <div className="tool-step">
        <h2 className="tool-slot-name">1. Background — one scene for the whole batch</h2>
        <div className="tool-pair">
          <label className="tool-slot-head" htmlFor="bulk-bg-input">
            <span className="tool-slot-name">{bg ? bg.name : "Background image"}</span>
            <span className="tool-hint">JPG or PNG, up to 25 MB</span>
            <input
              id="bulk-bg-input"
              className="tool-file-input"
              type="file"
              accept="image/*"
              data-tool-input="background"
              onChange={(e) => {
                const files = e.target.files;
                if (files && files.length) void addFiles(files, "bg");
                e.currentTarget.value = "";
              }}
            />
          </label>
          <div className="tool-slot-body">
            {bg ? <img className="tool-slot-thumb" src={bg.url} alt="Chosen background" /> : <span className="tool-hint">No background yet</span>}
          </div>
        </div>
      </div>

      <div className="tool-step">
        <h2 className="tool-slot-name">2. Subject photos — the whole batch at once</h2>
        <label className="tool-slot-head" htmlFor="bulk-subject-input">
          <span className="tool-slot-name">
            Subject photos{subjects.length ? ` (${subjects.length})` : ""}
          </span>
          <span className="tool-hint">Select or drop every photo in the batch, in order</span>
          <input
            id="bulk-subject-input"
            className="tool-file-input"
            type="file"
            accept="image/*"
            multiple
            data-tool-input="subjects"
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length) void addFiles(files, "subjects");
              e.currentTarget.value = "";
            }}
          />
        </label>
        {subjects.length ? (
          <div className="tool-example-row">
            {subjects.map((s) => (
              <span key={s.id} className="tool-slot-body">
                <img className="tool-slot-thumb" src={s.url} alt={s.name} />
                <button type="button" className="tool-ghost" onClick={() => removeSubject(s.id)}>
                  Remove {s.name}
                </button>
              </span>
            ))}
          </div>
        ) : (
          <p className="tool-hint">No subject photos yet. Add them all in one picker.</p>
        )}
      </div>

      <div className="tool-opt-grid">
        <label className="tool-opt-row">
          <span>Subject scale</span>
          <input
            type="range"
            min={0.4}
            max={2}
            step={0.05}
            value={scale}
            onChange={(e) => setScale(num(e.target.value, 1))}
          />
          <output>{scale.toFixed(2)}×</output>
        </label>
        <label className="tool-opt-row">
          <span>Edge feather</span>
          <input
            type="range"
            min={0}
            max={24}
            step={1}
            value={feather}
            onChange={(e) => setFeather(Math.round(num(e.target.value, 6)))}
          />
          <output>{feather}</output>
        </label>
        <label className="tool-opt-row">
          <span>Shadow direction</span>
          <input
            type="range"
            min={0}
            max={360}
            step={5}
            value={shadowDirection}
            onChange={(e) => setShadowDirection(Math.round(num(e.target.value, 45)))}
          />
          <output>{shadowDirection}°</output>
        </label>
        <label className="tool-opt-row">
          <span>Shadow softness</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={shadowSoftness}
            onChange={(e) => setShadowSoftness(Math.round(num(e.target.value, 30)))}
          />
          <output>{shadowSoftness}</output>
        </label>
        <label className="tool-opt-row">
          <span>Export format</span>
          <select value={format} onChange={(e) => setFormat(e.target.value === "png" ? "png" : "jpg")}>
            <option value="jpg">JPG</option>
            <option value="png">PNG (transparent background, Pro)</option>
          </select>
        </label>
      </div>

      <div className="tool-run-row">
        <button
          type="button"
          className="tool-primary ss-primary"
          data-tool-primary=""
          data-primary=""
          disabled={state === "working"}
          onClick={() => void apply()}
        >
          {plan === "paid" && subjects.length > 1 ? `Apply to ${subjects.length} photos` : "Apply to the batch"}
        </button>
        <span className="tool-hint">
          {plan === "paid"
            ? "One background, one shadow and one edge setting applied to every photo."
            : "Free runs one photo at a time. Pro applies the same settings to a whole batch."}
        </span>
      </div>

      <div className="tool-example" data-shipsite-sample-block="">
        <div className="tool-example-hint">
          <strong>Try a sample batch</strong>
          <span className="tool-hint">One background and three mugs, processed exactly like your own upload.</span>
        </div>
        <div className="tool-example-row">
          <button type="button" className="tool-ghost bulk-sample-btn" data-shipsite-sample="" onClick={() => void trySample()}>
            Try a sample
          </button>
        </div>
      </div>

      <div className="tool-status" aria-live="polite">
        {progress ? <p className="tool-progress">{progress}</p> : null}
        {message ? <p className={state === "error" ? "tool-error" : "tool-note"}>{message}</p> : null}
      </div>

      {showOffer ? (
        <div className="tool-note" data-offer-card="">
          <p className="tool-hint">
            <strong>Pro applies the whole batch.</strong> One background and one settings set go to up to 50 photos per batch,
            with 300 composites a month, saved presets and transparent PNG export up to 4000 px. Get Pro — $4.99 first month,
            then $9.99/month.
          </p>
          <a className="btn btn-primary" href="/api/pay/checkout?plan=pro" data-shipsite-checkout="pro">
            Get Pro — $4.99 first month
          </a>
        </div>
      ) : null}

      <div
        className="tool-result"
        data-tool-output=""
        data-state={state}
        data-shipsite-sample-output={sampleOnly ? "true" : undefined}
      >
        {results.length ? (
          <>
            <p className="tool-note">
              {results.length} composite{results.length === 1 ? "" : "s"} ready
              {sampleOnly ? " (sample demo output — not counted toward your plan)" : ""}
            </p>
            <div className="bulk-results">
              {results.map((r) => (
                <figure key={r.id} className="bulk-result">
                  <img className="tool-slot-thumb bulk-result-img" src={r.url} alt={`Composite of ${r.name}`} />
                  <figcaption className="tool-hint">
                    {r.name} · {r.width}×{r.height} · {r.format.toUpperCase()}
                  </figcaption>
                  <a className="tool-ghost" href={r.url} download={`${r.name.replace(/\.[^.]+$/, "")}-composite.${r.format}`}>
                    Download {r.name}
                  </a>
                </figure>
              ))}
            </div>
          </>
        ) : state === "idle" ? (
          <p className="tool-hint">Your composites will appear here, one download each.</p>
        ) : null}
      </div>
    </div>
  );
}
