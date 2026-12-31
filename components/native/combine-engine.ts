// Client-side cutout + compositing engine for the combine-two-images tool.
export const MAX_SUBJECT_WORK = 1100;
export const MAX_OUTPUT_EDGE = 1600;

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode_failed"));
    img.src = url;
  });
}

function borderClusters(src: Uint8ClampedArray, w: number, h: number): number[][] {
  const samples: number[][] = [];
  const stepX = Math.max(1, Math.floor(w / 48));
  const stepY = Math.max(1, Math.floor(h / 48));
  const take = (x: number, y: number) => {
    const j = (y * w + x) * 4;
    samples.push([src[j], src[j + 1], src[j + 2]]);
  };
  for (let x = 0; x < w; x += stepX) {
    take(x, 0);
    take(x, h - 1);
  }
  for (let y = 0; y < h; y += stepY) {
    take(0, y);
    take(w - 1, y);
  }
  if (!samples.length) return [[255, 255, 255]];
  const k = Math.min(3, samples.length);
  const centers: number[][] = [];
  for (let i = 0; i < k; i++) {
    const s = samples[Math.floor((i * samples.length) / k)];
    centers.push([s[0], s[1], s[2]]);
  }
  for (let iter = 0; iter < 10; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const s of samples) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const dr = s[0] - centers[c][0];
        const dg = s[1] - centers[c][1];
        const db = s[2] - centers[c][2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      sums[best][0] += s[0];
      sums[best][1] += s[1];
      sums[best][2] += s[2];
      sums[best][3] += 1;
    }
    for (let c = 0; c < centers.length; c++) {
      if (sums[c][3] > 0) {
        centers[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
      }
    }
  }
  return centers;
}

function boxBlur(alpha: Uint8ClampedArray, w: number, h: number, radius: number): void {
  const tmp = new Uint8ClampedArray(alpha.length);
  const win = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = -radius; x <= radius; x++) {
      sum += alpha[row + Math.min(w - 1, Math.max(0, x))];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      const outX = Math.min(w - 1, Math.max(0, x - radius));
      const inX = Math.min(w - 1, Math.max(0, x + radius + 1));
      sum += alpha[row + inX] - alpha[row + outX];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) {
      sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    }
    for (let y = 0; y < h; y++) {
      alpha[y * w + x] = sum / win;
      const outY = Math.min(h - 1, Math.max(0, y - radius));
      const inY = Math.min(h - 1, Math.max(0, y + radius + 1));
      sum += tmp[inY * w + x] - tmp[outY * w + x];
    }
  }
}

/** Remove the plain background of the subject photo (flood from the border against border colour clusters). */
export function buildCutout(img: HTMLImageElement, feather: number): HTMLCanvasElement {
  const maxEdge = Math.max(img.naturalWidth, img.naturalHeight) || 1;
  const scale = Math.min(1, MAX_SUBJECT_WORK / maxEdge);
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.drawImage(img, 0, 0, w, h);
  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(0, 0, w, h);
  } catch {
    return cv;
  }
  const src = imageData.data;
  const centers = borderClusters(src, w, h);
  const n = w * h;
  const dist = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let best = 1e9;
    for (const c of centers) {
      const dr = src[j] - c[0];
      const dg = src[j + 1] - c[1];
      const db = src[j + 2] - c[2];
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      if (d < best) best = d;
    }
    dist[i] = best;
  }
  const t0 = 18;
  const t1 = 48;
  const bg = new Uint8Array(n);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!bg[i] && dist[i] < t1) {
      bg[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  const alpha = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    if (bg[i]) {
      alpha[i] = 0;
    } else if (dist[i] < t1 + 10) {
      alpha[i] = Math.round(Math.max(0, Math.min(1, (dist[i] - t0) / (t1 - t0 + 10))) * 255);
    } else {
      alpha[i] = 255;
    }
  }
  const radius = Math.round((feather * Math.max(w, h)) / 700);
  if (radius > 0) boxBlur(alpha, w, h, Math.min(radius, 24));
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    imageData.data[j + 3] = alpha[i];
  }
  ctx.putImageData(imageData, 0, 0);
  return cv;
}

export function silhouetteOf(cutout: HTMLCanvasElement): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = cutout.width;
  cv.height = cutout.height;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.globalCompositeOperation = "source-in";
  ctx.drawImage(cutout, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  return cv;
}

export function num(v: string, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
