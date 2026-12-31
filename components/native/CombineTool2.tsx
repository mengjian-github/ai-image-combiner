"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UiStrings } from "@/lib/ui-strings";
import { MAX_OUTPUT_EDGE, buildCutout, loadImage, num, silhouetteOf } from "./combine-engine";

type SlotName = "subject" | "background";
type SlotData = { file: File; url: string; img: HTMLImageElement };
type ToolMode = "move" | "erase";
type RootState = "idle" | "working" | "done" | "error";

export type CombineToolProps = {
  ui: UiStrings;
};

export function CombineTool({ ui }: CombineToolProps) {
  const [subject, setSubject] = useState<SlotData | null>(null);
  const [background, setBackground] = useState<SlotData | null>(null);
  const [slotError, setSlotError] = useState<{ slot: SlotName; message: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [statusText, setStatusText] = useState("");
  const [resultText, setResultText] = useState("");
  const [scale, setScale] = useState("1");
  const [feather, setFeather] = useState("6");
  const [shadowDirection, setShadowDirection] = useState("45");
  const [shadowSoftness, setShadowSoftness] = useState("30");
  const [format, setFormat] = useState("jpg");
  const [mode, setMode] = useState<ToolMode>("move");
  const [plan, setPlan] = useState<"free" | "pro">("free");
  const [dragOver, setDragOver] = useState<SlotName | null>(null);
  const [downloadUrl, setDownloadUrl] = useState("");
  const [nudge, setNudge] = useState(false);

  const subjectInput = useRef<HTMLInputElement | null>(null);
  const backgroundInput = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutRef = useRef<HTMLCanvasElement | null>(null);
  const silhouetteRef = useRef<HTMLCanvasElement | null>(null);
  const placementRef = useRef({ dx: 0, dy: 0, k: 1 });
  const centerRef = useRef({ x: 0.5, y: 0.5 });
  const draggingRef = useRef<{ x: number; y: number } | null>(null);
  const doneRef = useRef(false);
  doneRef.current = done;
  const backgroundRef = useRef<SlotData | null>(null);
  backgroundRef.current = background;

  useEffect(() => {
    let alive = true;
    fetch("/api/pay/plan")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && d && (d.plan === "pro" || d.plan === "free")) setPlan(d.plan);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const acceptFile = useCallback(
    async (slot: SlotName, file: File | null | undefined) => {
      if (!file) return;
      setRunError(null);
      if (!file.type || !file.type.startsWith("image/")) {
        setSlotError({ slot, message: ui.errNotImage });
        if (slot === "subject") setSubject(null);
        else setBackground(null);
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        setSlotError({ slot, message: ui.errTooLarge });
        return;
      }
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        setSlotError(null);
        if (slot === "subject") setSubject({ file, url, img });
        else setBackground({ file, url, img });
      } catch {
        URL.revokeObjectURL(url);
        setSlotError({ slot, message: ui.errDecode });
      }
    },
    [ui],
  );

  const renderComposite = useCallback(() => {
    const canvas = canvasRef.current;
    const cutout = cutoutRef.current;
    const bg = backgroundRef.current;
    if (!canvas || !cutout || !bg) return;
    const edge = Math.max(bg.img.naturalWidth, bg.img.naturalHeight) || 1;
    const bgScale = Math.min(1, MAX_OUTPUT_EDGE / edge);
    const w = Math.max(1, Math.round(bg.img.naturalWidth * bgScale));
    const h = Math.max(1, Math.round(bg.img.naturalHeight * bgScale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bg.img, 0, 0, w, h);

    const s = num(scale, 1);
    const soft = Math.max(0, Math.min(100, num(shadowSoftness, 30)));
    const dir = num(shadowDirection, 45);
    const k = (h * 0.62 * s) / Math.max(1, cutout.height);
    const dw = cutout.width * k;
    const dh = cutout.height * k;
    const dx = centerRef.current.x * w - dw / 2;
    const dy = centerRef.current.y * h - dh / 2;
    placementRef.current = { dx, dy, k };

    if (soft > 0) {
      if (!silhouetteRef.current) silhouetteRef.current = silhouetteOf(cutout);
      const sil = silhouetteRef.current;
      const rad = (dir * Math.PI) / 180;
      const off = h * 0.015 + soft * h * 0.0012;
      ctx.save();
      ctx.globalAlpha = 0.45;
      try {
        ctx.filter = `blur(${Math.max(1, (soft * h) / 600)}px)`;
      } catch {
        /* blur unsupported: plain shadow */
      }
      ctx.drawImage(sil, dx + Math.cos(rad) * off, dy + Math.sin(rad) * off, dw, dh);
      ctx.restore();
    }
    ctx.drawImage(cutout, dx, dy, dw, dh);

    try {
      setDownloadUrl(canvas.toDataURL(format === "png" ? "image/png" : "image/jpeg", 0.92));
    } catch {
      setDownloadUrl("");
    }
  }, [format, scale, shadowDirection, shadowSoftness]);

  useEffect(() => {
    if (!doneRef.current) return;
    const subjectSlot = subject;
    if (subjectSlot && featherChangedRef.current) {
      cutoutRef.current = buildCutout(subjectSlot.img, Math.max(0, Math.min(24, num(feather, 6))));
      silhouetteRef.current = null;
      featherChangedRef.current = false;
    }
    renderComposite();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale, shadowDirection, shadowSoftness, format, feather]);
  const featherChangedRef = useRef(false);

  const finishRender = useCallback(
    (label: string) => {
      setResultText(ui.resultReady.replace("{kind}", label));
      setDone(true);
      setMode("move");
    },
    [ui],
  );

  const run = useCallback(async () => {
    if (working) return;
    if (!subject || !background) {
      const first = !subject ? subjectInput.current : backgroundInput.current;
      if (first) first.focus();
      setNudge(true);
      setTimeout(() => setNudge(false), 1200);
      return;
    }
    setRunError(null);
    setWorking(true);
    await new Promise((r) => setTimeout(r, 30));
    try {
      const cutout = buildCutout(subject.img, Math.max(0, Math.min(24, num(feather, 6))));
      cutoutRef.current = cutout;
      silhouetteRef.current = null;
      featherChangedRef.current = false;
      centerRef.current = { x: 0.5, y: 0.5 };
      renderComposite();
      finishRender(format === "png" ? "PNG" : "JPG");
    } catch {
      setRunError(ui.errGeneric);
      setDone(false);
    } finally {
      setWorking(false);
    }
  }, [background, feather, finishRender, format, renderComposite, subject, ui, working]);

  const swapSlots = useCallback(() => {
    const nextSubject = background;
    const nextBackground = subject;
    setSubject(nextSubject);
    setBackground(nextBackground);
    setSlotError(null);
    setStatusText(ui.swappedNote);
    if (doneRef.current) {
      setDone(false);
      setResultText("");
      setDownloadUrl("");
      cutoutRef.current = null;
    }
  }, [background, subject, ui]);

  const makeSampleFile = async (
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    w: number,
    h: number,
    name: string,
  ): Promise<File> => {
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d");
    if (ctx) draw(ctx, w, h);
    const blob = await new Promise<Blob | null>((resolve) => cv.toBlob(resolve, "image/png"));
    return new File([blob ?? new Blob()], name, { type: "image/png" });
  };

  const loadSample = useCallback(async () => {
    setRunError(null);
    setSlotError(null);
    const subjectFile = await makeSampleFile(
      (ctx, w, h) => {
        ctx.fillStyle = "#f4f1ea";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#2f5f8f";
        ctx.beginPath();
        ctx.roundRect(w * 0.24, h * 0.28, w * 0.44, h * 0.46, w * 0.06);
        ctx.fill();
        ctx.strokeStyle = "#2f5f8f";
        ctx.lineWidth = w * 0.06;
        ctx.beginPath();
        ctx.arc(w * 0.72, h * 0.5, w * 0.13, -Math.PI / 2, Math.PI / 2);
        ctx.stroke();
        ctx.fillStyle = "#e9c98a";
        ctx.beginPath();
        ctx.roundRect(w * 0.3, h * 0.22, w * 0.32, h * 0.07, w * 0.03);
        ctx.fill();
      },
      900,
      900,
      "sample-mug.png",
    );
    const bgFile = await makeSampleFile(
      (ctx, w, h) => {
        const wall = ctx.createLinearGradient(0, 0, 0, h);
        wall.addColorStop(0, "#f6efe2");
        wall.addColorStop(1, "#e2d3ba");
        ctx.fillStyle = wall;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#b98b5e";
        ctx.fillRect(0, h * 0.62, w, h * 0.38);
        ctx.fillStyle = "#9a6f47";
        ctx.fillRect(0, h * 0.62, w, h * 0.03);
      },
      1200,
      800,
      "sample-table.png",
    );
    const sUrl = URL.createObjectURL(subjectFile);
    const bUrl = URL.createObjectURL(bgFile);
    try {
      const [sImg, bImg] = await Promise.all([loadImage(sUrl), loadImage(bUrl)]);
      setSubject({ file: subjectFile, url: sUrl, img: sImg });
      setBackground({ file: bgFile, url: bUrl, img: bImg });
      backgroundRef.current = { file: bgFile, url: bUrl, img: bImg };
      setStatusText(ui.sampleLoaded);
      setDone(false);
      setResultText("");
      setWorking(true);
      await new Promise((r) => setTimeout(r, 30));
      const cutout = buildCutout(sImg, Math.max(0, Math.min(24, num(feather, 6))));
      cutoutRef.current = cutout;
      silhouetteRef.current = null;
      featherChangedRef.current = false;
      centerRef.current = { x: 0.5, y: 0.5 };
      renderComposite();
      finishRender(format === "png" ? "PNG" : "JPG");
    } catch {
      setRunError(ui.errGeneric);
    } finally {
      setWorking(false);
    }
  }, [feather, finishRender, format, renderComposite, ui]);

  const eraseAt = (cx: number, cy: number) => {
    const cutout = cutoutRef.current;
    const canvas = canvasRef.current;
    if (!cutout || !canvas) return;
    const { dx, dy, k } = placementRef.current;
    const px = (cx - dx) / Math.max(0.0001, k);
    const py = (cy - dy) / Math.max(0.0001, k);
    const ctx = cutout.getContext("2d");
    if (!ctx) return;
    const r = Math.max(4, cutout.width * 0.045);
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    const grad = ctx.createRadialGradient(px, py, r * 0.55, px, py, r);
    grad.addColorStop(0, "rgba(0,0,0,1)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    renderComposite();
    const octx = canvas.getContext("2d");
    if (octx) {
      octx.save();
      octx.strokeStyle = "#b23a1c";
      octx.lineWidth = Math.max(2, canvas.width * 0.004);
      octx.beginPath();
      octx.arc(cx, cy, r * k, 0, Math.PI * 2);
      octx.stroke();
      octx.restore();
    }
  };

  const canvasPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, rect.width);
    const sy = canvas.height / Math.max(1, rect.height);
    return { x: (clientX - rect.left) * sx, y: (clientY - rect.top) * sy, rect };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!done) return;
    const pt = canvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    if (mode === "erase") {
      eraseAt(pt.x, pt.y);
      return;
    }
    draggingRef.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!done) return;
    if (mode === "erase") {
      if (e.buttons === 1) {
        const pt = canvasPoint(e.clientX, e.clientY);
        if (pt) eraseAt(pt.x, pt.y);
      }
      return;
    }
    const drag = draggingRef.current;
    if (!drag) return;
    const pt = canvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    const dx = (e.clientX - drag.x) / Math.max(1, pt.rect.width);
    const dy = (e.clientY - drag.y) / Math.max(1, pt.rect.height);
    drag.x = e.clientX;
    drag.y = e.clientY;
    centerRef.current = {
      x: Math.max(-0.2, Math.min(1.2, centerRef.current.x + dx)),
      y: Math.max(-0.2, Math.min(1.2, centerRef.current.y + dy)),
    };
    renderComposite();
  };

  const onPointerUp = () => {
    draggingRef.current = null;
  };

  const rootState: RootState = slotError || runError ? "error" : working ? "working" : done ? "done" : "idle";
  const ready = Boolean(subject && background);
  const outputText = [statusText, resultText].filter(Boolean).join(" ");
  const pngBlocked = format === "png" && plan !== "pro";
  const ext = format === "png" ? "png" : "jpg";

  const onDrop = (slot: SlotName) => (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(null);
    const file = e.dataTransfer?.files?.[0];
    if (file) void acceptFile(slot, file);
  };

  const slotBox = (slot: SlotName) => {
    const data = slot === "subject" ? subject : background;
    const err = slotError && slotError.slot === slot ? slotError.message : null;
    return (
      <div
        className={`tool-slot${dragOver === slot ? " is-drag" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(slot);
        }}
        onDragLeave={() => setDragOver((v) => (v === slot ? null : v))}
        onDrop={onDrop(slot)}
      >
        <div className="tool-slot-head">
          <span className="tool-step" aria-hidden="true">
            {slot === "subject" ? "1" : "2"}
          </span>
          <label htmlFor={slot}>{slot === "subject" ? ui.subjectLabel : ui.backgroundLabel}</label>
        </div>
        <p className="tool-hint">{slot === "subject" ? ui.subjectHint : ui.backgroundHint}</p>
        <div className="tool-slot-body">
          <input
            ref={slot === "subject" ? subjectInput : backgroundInput}
            className="tool-file-input"
            id={slot}
            name={slot}
            data-input={slot}
            type="file"
            accept="image/*"
            onChange={(e) => {
              void acceptFile(slot, e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {data ? <img className="tool-slot-thumb" src={data.url} alt="" /> : null}
          {data ? <span className="tool-slot-name">{data.file.name}</span> : null}
        </div>
        {err ? (
          <p className="tool-error" role="alert" data-slot-error={slot}>
            {err}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="tool ss-tool"
      id="tool"
      data-capability="combine-two-images"
      data-operation="combine"
      data-state={rootState}
      data-tool-root
    >
      <div className="tool-pair">
        {slotBox("subject")}
        {slotBox("background")}
      </div>

      <div className="tool-opt-grid">
        <div className="tool-opt-row">
          <label htmlFor="scale">{ui.optScale}</label>
          <input
            id="scale"
            name="scale"
            type="number"
            inputMode="decimal"
            min="0.4"
            max="2"
            step="0.05"
            value={scale}
            onChange={(e) => {
              featherChangedRef.current = false;
              setScale(e.target.value);
            }}
          />
        </div>
        <div className="tool-opt-row">
          <label htmlFor="feather">{ui.optFeather}</label>
          <input
            id="feather"
            name="feather"
            type="number"
            inputMode="numeric"
            min="0"
            max="24"
            step="1"
            value={feather}
            onChange={(e) => {
              featherChangedRef.current = true;
              setFeather(e.target.value);
            }}
          />
        </div>
        <div className="tool-opt-row">
          <label htmlFor="shadow-direction">{ui.optShadowDirection}</label>
          <input
            id="shadow-direction"
            name="shadow-direction"
            type="number"
            inputMode="numeric"
            min="0"
            max="360"
            step="5"
            value={shadowDirection}
            onChange={(e) => setShadowDirection(e.target.value)}
          />
        </div>
        <div className="tool-opt-row">
          <label htmlFor="shadow-softness">{ui.optShadowSoftness}</label>
          <input
            id="shadow-softness"
            name="shadow-softness"
            type="number"
            inputMode="numeric"
            min="0"
            max="100"
            step="5"
            value={shadowSoftness}
            onChange={(e) => setShadowSoftness(e.target.value)}
          />
        </div>
        <div className="tool-opt-row">
          <label htmlFor="format">{ui.optFormat}</label>
          <select id="format" name="format" value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="jpg">{ui.formatJpg}</option>
            <option value="png">{ui.formatPng}</option>
          </select>
        </div>
      </div>

      <div className="tool-run-row">
        <button
          type="button"
          className="tool-primary ss-primary"
          data-primary
          data-tool-primary
          aria-disabled={working}
          aria-busy={working}
          onClick={() => {
            void run();
          }}
        >
          {working ? ui.workingShort : ready ? ui.combine : ui.addBoth}
        </button>
        <button type="button" className="tool-ghost" onClick={swapSlots}>
          {ui.swap}
        </button>
      </div>

      <div className="tool-example" data-shipsite-sample-block>
        <div className="tool-example-row">
          <button type="button" className="tool-ghost" data-shipsite-sample onClick={() => void loadSample()}>
            {ui.trySample}
          </button>
          <span className="tool-example-hint">{ui.trySampleHint}</span>
        </div>
        <p className="tool-note tool-example-output" data-tool-output data-shipsite-sample-output aria-live="polite">
          {outputText || ui.resultIdle}
        </p>
      </div>

      {nudge ? (
        <p className="tool-hint" role="status">
          {ui.addBothHint}
        </p>
      ) : null}

      {runError ? (
        <p className="tool-error" role="alert">
          {runError}
        </p>
      ) : null}

      {working ? (
        <div>
          <div
            className="tool-progress"
            role="progressbar"
            aria-label={ui.working}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={70}
          >
            <i style={{ width: "70%" }} />
          </div>
          <p className="tool-status">{ui.working}</p>
        </div>
      ) : null}

      <div className="tool-result" hidden={!done}>
        <div className="tool-stage">
          <div className="tool-canvas-wrap">
            <canvas
              ref={canvasRef}
              data-workbench-canvas
              width={960}
              height={640}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              aria-label={ui.canvasLabel}
            />
          </div>
          <div className="tool-side">
            <div className="tool-mode-row">
              <button type="button" className="tool-mode" aria-pressed={mode === "move"} onClick={() => setMode("move")}>
                {ui.moveBtn}
              </button>
              <button type="button" className="tool-mode" aria-pressed={mode === "erase"} onClick={() => setMode("erase")}>
                {ui.eraseBtn}
              </button>
            </div>
            <p className="tool-hint">{mode === "erase" ? ui.eraseHint : ui.moveHint}</p>
            {pngBlocked ? (
              <p className="tool-note">
                {ui.pngProNote}{" "}
                <a
                  href="/api/pay/checkout?plan=pro"
                  data-shipsite-checkout
                  data-product="pro"
                  data-shipsite-cta
                  data-shipsite-moment="export"
                  data-shipsite-offer="pro"
                >
                  {ui.getPro}
                </a>
              </p>
            ) : null}
            <a
              className={`tool-download ss-primary${pngBlocked ? " is-disabled" : ""}`}
              href={downloadUrl || "#"}
              download={done && downloadUrl && !pngBlocked ? `composite.${ext}` : undefined}
              aria-disabled={pngBlocked}
              data-download
              onClick={(e) => {
                if (pngBlocked || !downloadUrl) e.preventDefault();
              }}
            >
              {format === "png" ? ui.downloadPng : ui.downloadJpg}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
