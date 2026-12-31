// @ts-nocheck
// Superseded by CombineTool2.tsx (kept so older imports still resolve).
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import type { UiStrings } from "@/lib/ui-strings";

type ToolState = "empty" | "ready" | "working" | "success" | "error";
type SlotKey = "subject" | "background";

type Slot = {
  file: File | null;
  url: string;
};

type Props = {
  strings: UiStrings;
};

const MAX_INPUT_EDGE = 1400;
const MAX_OUTPUT_EDGE = 1600;
const MAX_FILE_BYTES = 40 * 1024 * 1024;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      /* fall through to <img> decode */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("decode"));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Cutout = { canvas: HTMLCanvasElement; trimmed: { x: number; y: number; w: number; h: number } };

/**
 * Extract the subject from its photo.
 * - A PNG/WebP with real transparency keeps its own alpha.
 * - Anything else gets a border flood-fill matte: pixels connected to the
 *   frame edge and close to the edge colour become background, then the matte
 *   is softened by `feather` passes for a non-staircase edge.
 */
async function cutoutSubject(
  bitmap: ImageBitmap | HTMLImageElement,
  feather: number,
  tolerance: number,
): Promise<Cutout> {
  const iw = "naturalWidth" in bitmap ? bitmap.naturalWidth : bitmap.width;
  const ih = "naturalHeight" in bitmap ? bitmap.naturalHeight : bitmap.height;
  const scale = Math.min(1, MAX_INPUT_EDGE / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("context");
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  const px = image.data;

  // Does the source already carry meaningful transparency?
  let transparent = 0;
  for (let i = 3; i < px.length; i += 4 * 7) {
    if (px[i] < 200) transparent++;
  }
  const hasAlpha = transparent > (px.length / 4 / 7) * 0.02;

  if (!hasAlpha) {
    const alpha = new Uint8Array(w * h).fill(255);
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let qh = 0;
    let qt = 0;

    const push = (idx: number, r: number, g: number, b: number) => {
      if (visited[idx]) return;
      visited[idx] = 1;
      const o = idx * 4;
      const dr = px[o] - r;
      const dg = px[o + 1] - g;
      const db = px[o + 2] - b;
      if (dr * dr + dg * dg + db * db <= tolerance * tolerance * 3) {
        queue[qt++] = idx;
      }
    };

    // Seed from every border pixel using its own colour as reference so a
    // gradient wall stays background.
    for (let x = 0; x < w; x++) {
      const top = x;
      const bottom = (h - 1) * w + x;
      push(top, px[top * 4], px[top * 4 + 1], px[top * 4 + 2]);
      push(bottom, px[bottom * 4], px[bottom * 4 + 1], px[bottom * 4 + 2]);
    }
    for (let y = 0; y < h; y++) {
      const left = y * w;
      const right = y * w + w - 1;
      push(left, px[left * 4], px[left * 4 + 1], px[left * 4 + 2]);
      push(right, px[right * 4], px[right * 4 + 1], px[right * 4 + 2]);
    }

    const tol2 = tolerance * tolerance * 3;
    while (qh < qt) {
      const idx = queue[qh++];
      alpha[idx] = 0;
      const o = idx * 4;
      const r = px[o];
      const g = px[o + 1];
      const b = px[o + 2];
      const x = idx % w;
      const y = (idx - x) / w;
      const neighbours = [
        x > 0 ? idx - 1 : -1,
        x < w - 1 ? idx + 1 : -1,
        y > 0 ? idx - w : -1,
        y < h - 1 ? idx + w : -1,
      ];
      for (const n of neighbours) {
        if (n < 0 || visited[n]) continue;
        visited[n] = 1;
        const no = n * 4;
        const dr = px[no] - r;
        const dg = px[no + 1] - g;
        const db = px[no + 2] - b;
        if (dr * dr + dg * dg + db * db <= tol2) {
          queue[qt++] = n;
        }
      }
    }

    // If almost everything was eaten, keep the photo whole rather than
    // returning nothing.
    let kept = 0;
    for (let i = 0; i < alpha.length; i++) if (alpha[i]) kept++;
    if (kept < alpha.length * 0.02) {
      alpha.fill(255);
    }

    for (let i = 0; i < w * h; i++) px[i * 4 + 3] = alpha[i];
  }

  // Soften the alpha edge: box blur limited to alpha only, `feather` passes.
  if (feather > 0) {
    const a = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) a[i] = px[i * 4 + 3];
    let src = a;
    let dst = new Uint8Array(w * h);
    for (let pass = 0; pass < feather; pass++) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sum = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= w) continue;
              sum += src[yy * w + xx];
              n++;
            }
          }
          dst[y * w + x] = Math.round(sum / n);
        }
      }
      const tmp = src;
      src = dst;
      dst = tmp;
    }
    for (let i = 0; i < w * h; i++) px[i * 4 + 3] = src[i];
  }

  ctx.putImageData(image, 0, 0);

  // Trim to the opaque bounding box.
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { canvas, trimmed: { x: 0, y: 0, w, h } };
  }
  return { canvas, trimmed: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
) {
  const scale = Math.max(dw / sw, dh / sh);
  const cw = sw * scale;
  const ch = sh * scale;
  ctx.drawImage(source, (dw - cw) / 2, (dh - ch) / 2, cw, ch);
}

type Options = {
  scale: number; // 0.2..1 of output width
  shadow: boolean;
  shadowAngle: number; // degrees
  feather: number; // 0..4
  tolerance: number; // 12..80
  flip: boolean;
};

const DEFAULT_OPTIONS: Options = {
  scale: 0.46,
  shadow: true,
  shadowAngle: 60,
  feather: 1,
  tolerance: 36,
  flip: false,
};

export default function CombineTool({ strings: t }: Props) {
  const [subject, setSubject] = useState<Slot>({ file: null, url: "" });
  const [background, setBackground] = useState<Slot>({ file: null, url: "" });
  const [state, setState] = useState<ToolState>("empty");
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ jpg: string; png: string; width: number; height: number } | null>(null);
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<SlotKey | null>(null);
  const [draggingSubject, setDraggingSubject] = useState(false);

  const subjectInput = useRef<HTMLInputElement>(null);
  const backgroundInput = useRef<HTMLInputElement>(null);
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    return () => {
      if (subject.url) URL.revokeObjectURL(subject.url);
      if (background.url) URL.revokeObjectURL(background.url);
    };
  }, [subject.url, background.url]);

  const ready = Boolean(subject.file && background.file);
  const busy = state === "working";

  const assignFile = useCallback(
    (slot: SlotKey, file: File | null) => {
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        setError(t.errNotImage);
        setState("error");
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setError(t.errTooLarge);
        setState("error");
        return;
      }
      const url = URL.createObjectURL(file);
      if (slot === "subject") {
        setSubject((prev) => {
          if (prev.url) URL.revokeObjectURL(prev.url);
          return { file, url };
        });
      } else {
        setBackground((prev) => {
          if (prev.url) URL.revokeObjectURL(prev.url);
          return { file, url };
        });
      }
      setError("");
      setResult(null);
      setOffset({ x: 0, y: 0 });
      setProgress(0);
      setStage("");
    },
    [t],
  );

  // Any new input makes the previous result stale.
  useEffect(() => {
    if (subject.file && background.file) setState((s) => (s === "working" ? s : "ready"));
    else setState((s) => (s === "error" ? s : "empty"));
  }, [subject.file, background.file]);

  const pick = (slot: SlotKey) => (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    assignFile(slot, file);
    event.target.value = "";
  };

  const handleDrop = (slot: SlotKey) => (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(null);
    const file = event.dataTransfer.files?.[0] ?? null;
    assignFile(slot, file);
  };

  const swapSlots = () => {
    setSubject((prevSubject) => {
      setBackground((prevBackground) => {
        const next = {
          subject: { file: prevBackground.file, url: prevBackground.url },
          background: { file: prevSubject.file, url: prevSubject.url },
        };
        setSubject(next.subject);
        return next.background;
      });
      return prevSubject;
    });
    setResult(null);
    setOffset({ x: 0, y: 0 });
    setError("");
    setState(subject.file && background.file ? "ready" : "empty");
  };

  const loadSample = async () => {
    try {
      const make = (kind: "subject" | "background") => {
        const c = document.createElement("canvas");
        c.width = kind === "subject" ? 800 : 1200;
        c.height = kind === "subject" ? 800 : 800;
        const g = c.getContext("2d");
        if (!g) return null;
        if (kind === "subject") {
          g.fillStyle = "#f4f1ea";
          g.fillRect(0, 0, 800, 800);
          g.fillStyle = "#2f6f5e";
          g.beginPath();
          g.roundRect(240, 220, 320, 360, 36);
          g.fill();
          g.beginPath();
          g.roundRect(520, 300, 110, 160, 44);
          g.fill();
          g.fillStyle = "rgba(0,0,0,0.18)";
          g.beginPath();
          g.ellipse(400, 620, 220, 26, 0, 0, Math.PI * 2);
          g.fill();
        } else {
          const grad = g.createLinearGradient(0, 0, 0, 800);
          grad.addColorStop(0, "#d9c3a5");
          grad.addColorStop(0.62, "#b98d5f");
          grad.addColorStop(0.62, "#a97b4f");
          grad.addColorStop(1, "#8d6440");
          g.fillStyle = grad;
          g.fillRect(0, 0, 1200, 800);
          g.strokeStyle = "rgba(60,36,16,0.28)";
          g.lineWidth = 3;
          for (let y = 520; y < 800; y += 44) {
            g.beginPath();
            g.moveTo(0, y);
            g.lineTo(1200, y + 8);
            g.stroke();
          }
          g.fillStyle = "rgba(255,246,214,0.35)";
          g.beginPath();
          g.moveTo(0, 0);
          g.lineTo(430, 0);
          g.lineTo(180, 500);
          g.lineTo(0, 500);
          g.closePath();
          g.fill();
        }
        return new Promise<File | null>((resolve) =>
          c.toBlob((blob) => {
            resolve(blob ? new File([blob], `sample-${kind}.png`, { type: "image/png" }) : null);
          }, "image/png"),
        );
      };
      const [s, b] = await Promise.all([make("subject"), make("background")]);
      if (s) assignFile("subject", s);
      if (b) assignFile("background", b);
    } catch {
      setError(t.errGeneric);
      setState("error");
    }
  };

  const run = useCallback(async () => {
    if (!subject.file || !background.file) {
      setState("error");
      setError(!subject.file ? t.subjectLabel : t.backgroundLabel);
      (subject.input ?? null) as HTMLInputElement | null;
      if (!subject.file) subjectInput.current?.focus();
      else backgroundInput.current?.focus();
      return;
    }
    setState("working");
    setError("");
    setResult(null);
    setProgress(8);
    setStage(t.workingCut);
    await nextFrame();

    try {
      const [subjectBitmap, backgroundBitmap] = await Promise.all([
        loadBitmap(subject.file).catch(() => null),
        loadBitmap(background.file).catch(() => null),
      ]);
      if (!subjectBitmap || !backgroundBitmap) {
        throw new Error("decode");
      }
      setProgress(28);
      await nextFrame();

      const cutout = await cutoutSubject(subjectBitmap, options.feather, options.tolerance);
      setProgress(62);
      setStage(t.workingMerge);
      await nextFrame();

      const bgW = "naturalWidth" in backgroundBitmap ? backgroundBitmap.naturalWidth : backgroundBitmap.width;
      const bgH = "naturalHeight" in backgroundBitmap ? backgroundBitmap.naturalHeight : backgroundBitmap.height;
      const outScale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(bgW, bgH));
      const outW = Math.max(1, Math.round(bgW * outScale));
      const outH = Math.max(1, Math.round(bgH * outScale));

      const out = document.createElement("canvas");
      out.width = outW;
      out.height = outH;
      const ctx = out.getContext("2d");
      if (!ctx) throw new Error("context");
      drawCover(ctx, backgroundBitmap as CanvasImageSource, bgW, bgH, outW, outH);

      const { canvas: cutCanvas, trimmed } = cutout;
      const subjW = Math.max(1, Math.round(outW * options.scale));
      const ratio = trimmed.w / trimmed.h;
      const subjH = Math.max(1, Math.round(subjW / ratio));
      const px = outW / 2 - subjW / 2 + offset.x * outW;
      const py = outH * 0.58 - subjH / 2 + offset.y * outH;

      if (options.shadow) {
        const angle = (options.shadowAngle * Math.PI) / 180;
        const dist = outW * 0.028;
        const blur = Math.max(2, Math.round(outW * 0.014));
        try {
          ctx.save();
          ctx.filter = `blur(${blur}px)`;
          ctx.globalAlpha = 0.42;
          ctx.translate(Math.cos(angle) * dist, Math.sin(angle) * dist);
          ctx.drawImage(
            cutCanvas,
            trimmed.x,
            trimmed.y,
            trimmed.w,
            trimmed.h,
            px,
            py,
            subjW,
            subjH,
          );
          ctx.restore();
        } catch {
          /* filter unsupported: skip the soft shadow rather than fail */
        }
      }

      ctx.save();
      if (options.flip) {
        ctx.translate(px + subjW, py);
        ctx.scale(-1, 1);
        ctx.drawImage(cutCanvas, trimmed.x, trimmed.y, trimmed.w, trimmed.h, 0, 0, subjW, subjH);
      } else {
        ctx.drawImage(cutCanvas, trimmed.x, trimmed.y, trimmed.w, trimmed.h, px, py, subjW, subjH);
      }
      ctx.restore();

      setProgress(88);
      setStage(t.workingExport);
      await nextFrame();

      const png = out.toDataURL("image/png");
      const jpg = out.toDataURL("image/jpeg", 0.92);
      if (!png || png === "data:,") throw new Error("empty");
      setResult({ png, jpg, width: outW, height: outH });
      setProgress(100);
      setStage(t.resultReady);
      setState("success");

      // Anonymous usage count (never the image itself).
      fetch("/api/usage/composite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ width: outW, height: outH }),
      }).catch(() => {});
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      setError(message === "decode" ? t.errDecode : message === "context" ? t.errReadFailed : t.errGeneric);
      setState("error");
      setProgress(0);
      setStage("");
    }
  }, [subject.file, background.file, options, offset, t]);

  const onPrimary = () => {
    if (busy) return;
    if (!ready) {
      setState("empty");
      setError("");
      if (!subject.file) subjectInput.current?.focus();
      else backgroundInput.current?.focus();
      return;
    }
    void run();
  };

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!result || busy) return;
    (event.currentTarget as HTMLDivElement).setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
    setDraggingSubject(true);
  };
  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current || !result) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = (event.clientX - dragStart.current.x) / rect.width;
    const dy = (event.clientY - dragStart.current.y) / rect.height;
    setOffset({ x: dragStart.current.ox + dx, y: dragStart.current.oy + dy });
  };
  const onStagePointerUp = () => {
    dragStart.current = null;
    setDraggingSubject(false);
  };

  // Live re-render of the result when options move after a finished run.
  const rerunRef = useRef(false);
  useEffect(() => {
    if (state !== "success" || !rerunRef.current) return;
    rerunRef.current = false;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.scale, options.shadow, options.shadowAngle, options.flip, offset.x, offset.y, options.feather, options.tolerance]);

  const changeOption = <K extends keyof Options>(key: K, value: Options[K]) => {
    if (state === "success") rerunRef.current = true;
    setOptions((prev) => ({ ...prev, [key]: value }));
  };

  const reset = () => {
    setSubject((prev) => {
      if (prev.url) URL.revokeObjectURL(prev.url);
      return { file: null, url: "" };
    });
    setBackground((prev) => {
      if (prev.url) URL.revokeObjectURL(prev.url);
      return { file: null, url: "" };
    });
    setOptions(DEFAULT_OPTIONS);
    setOffset({ x: 0, y: 0 });
    setResult(null);
    setError("");
    setProgress(0);
    setStage("");
    setState("empty");
  };

  const primaryLabel = busy ? t.working : ready ? t.combine : t.addBoth;

  return (
    <div
      className="tool"
      id="tool"
      data-capability="combine-two-images"
      data-operation="combine"
      data-state={state}
      data-tool-output={result ? "ready" : undefined}
    >
      <div className="tool-pair">
        <div
          className={`tool-slot${dragging === "subject" ? " is-drag" : ""}`}
          data-filled={subject.file ? "true" : "false"}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging("subject");
          }}
          onDragLeave={() => setDragging(null)}
          onDrop={handleDrop("subject")}
        >
          <span className="tool-slot-index" aria-hidden="true">
            1
          </span>
          <label className="tool-slot-label" htmlFor="input-subject">
            {t.subjectLabel}
          </label>
          <span className="tool-slot-hint">{t.subjectHint}</span>
          {subject.url ? (
            <img className="tool-slot-thumb" src={subject.url} alt="" />
          ) : (
            <span className="tool-slot-empty" aria-hidden="true">
              +
            </span>
          )}
          <input
            id="input-subject"
            ref={subjectInput}
            className="tool-file-input"
            type="file"
            accept="image/*"
            onChange={pick("subject")}
            aria-label={t.subjectLabel}
          />
          <span className="tool-slot-action">{subject.file ? t.replaceFile : t.dropHere}</span>
        </div>

        <div
          className={`tool-slot${dragging === "background" ? " is-drag" : ""}`}
          data-filled={background.file ? "true" : "false"}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging("background");
          }}
          onDragLeave={() => setDragging(null)}
          onDrop={handleDrop("background")}
        >
          <span className="tool-slot-index" aria-hidden="true">
            2
          </span>
          <label className="tool-slot-label" htmlFor="input-background">
            {t.backgroundLabel}
          </label>
          <span className="tool-slot-hint">{t.backgroundHint}</span>
          {background.url ? (
            <img className="tool-slot-thumb" src={background.url} alt="" />
          ) : (
            <span className="tool-slot-empty" aria-hidden="true">
              +
            </span>
          )}
          <input
            id="input-background"
            ref={backgroundInput}
            className="tool-file-input"
            type="file"
            accept="image/*"
            onChange={pick("background")}
            aria-label={t.backgroundLabel}
          />
          <span className="tool-slot-action">{background.file ? t.replaceFile : t.dropHere}</span>
        </div>
      </div>

      <div className="tool-controls">
        <button
          type="button"
          className="tool-primary"
          onClick={onPrimary}
          aria-disabled={!ready || busy ? "true" : undefined}
          aria-busy={busy ? "true" : undefined}
          data-primary-action={ready ? "combine" : "waiting"}
        >
          {primaryLabel}
        </button>
        <button type="button" className="tool-sample" onClick={loadSample} data-shipsite-sample>
          {t.sampleButton}
        </button>
      </div>

      {error ? (
        <p className="tool-error" role="alert" data-tool-error>
          {error}
        </p>
      ) : null}

      <details className="tool-more">
        <summary>{t.moreOptions}</summary>
        <div className="tool-more-grid">
          <label className="tool-field">
            <span>{t.scaleLabel}</span>
            <input
              type="range"
              min={20}
              max={100}
              step={1}
              value={Math.round(options.scale * 100)}
              onChange={(e) => changeOption("scale", Number(e.target.value) / 100)}
            />
            <output>{Math.round(options.scale * 100)}%</output>
          </label>
          <label className="tool-field">
            <span>{t.featherLabel}</span>
            <input
              type="range"
              min={0}
              max={4}
              step={1}
              value={options.feather}
              onChange={(e) => changeOption("feather", Number(e.target.value))}
            />
            <output>{options.feather}</output>
          </label>
          <label className="tool-field">
            <span>{t.shadowAngle}</span>
            <input
              type="range"
              min={0}
              max={360}
              step={5}
              value={options.shadowAngle}
              onChange={(e) => changeOption("shadowAngle", Number(e.target.value))}
            />
            <output>{options.shadowAngle}°</output>
          </label>
          <label className="tool-check">
            <input
              type="checkbox"
              checked={options.shadow}
              onChange={(e) => changeOption("shadow", e.target.checked)}
            />
            <span>
              {t.shadowLabel}: {options.shadow ? t.shadowOn : t.shadowOff}
            </span>
          </label>
          <label className="tool-check">
            <input
              type="checkbox"
              checked={options.flip}
              onChange={(e) => changeOption("flip", e.target.checked)}
            />
            <span>{t.flipLabel}</span>
          </label>
          <button type="button" className="tool-quiet" onClick={swapSlots}>
            {t.swapButton}
          </button>
          <button type="button" className="tool-quiet" onClick={reset}>
            {t.resetButton}
          </button>
        </div>
      </details>

      {busy ? (
        <div className="tool-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
          <div className="tool-progress-bar" style={{ width: `${progress}%` }} />
          <p className="tool-progress-label">{stage || t.working}</p>
        </div>
      ) : null}

      {result ? (
        <div className="tool-stage" data-result>
          <div
            className="tool-stage-frame"
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
            data-draggable={draggingSubject ? "true" : "false"}
          >
            <img data-tool-output src={result.jpg} alt={t.resultAlt} width={result.width} height={result.height} />
          </div>
          <p className="tool-stage-hint">{t.dragHint}</p>
          <div className="tool-downloads">
            <a className="tool-download" href={result.jpg} download="combined.jpg">
              {t.downloadJpg}
            </a>
            <a className="tool-download tool-download-alt" href={result.png} download="combined.png">
              {t.downloadPng}
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}
