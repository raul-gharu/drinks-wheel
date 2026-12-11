// Client-side drink finder. Circles are voted from image gradients (no network).
// COCO-SSD, when it loads, adds cups, wine glasses and bottles the circles missed.

const DRINK_CLASSES = new Set(["cup", "wine glass", "bottle"]);

let modelPromise = null;

export function preloadModel() {
  if (!modelPromise) {
    modelPromise = import("https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/+esm")
      .then((mod) => mod.load({ base: "lite_mobilenet_v2" }))
      .catch(() => null);
  }
  return modelPromise;
}

export async function detectDrinks(source, status = () => {}) {
  status("Looking for glasses…");
  const found = await findCircles(source, status);

  status("Checking with the recognition model…");
  const model = await Promise.race([
    preloadModel(),
    new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
  ]);
  if (model) {
    try {
      const boxes = await Promise.race([
        findBoxes(model, source),
        new Promise((resolve) => setTimeout(() => resolve([]), 10000)),
      ]);
      mergeBoxes(found, boxes, source.width, source.height);
    } catch {
      // The circle pass still stands if the model fails mid-way.
    }
  }

  sortReadingOrder(found);
  return found;
}

async function findCircles(source, status) {
  const maxW = 640;
  const scale = Math.min(1, maxW / source.width);
  const sw = Math.max(8, Math.round(source.width * scale));
  const sh = Math.max(8, Math.round(source.height * scale));
  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(source, 0, 0, sw, sh);
  const frame = sctx.getImageData(0, 0, sw, sh);

  const gray = new Float32Array(sw * sh);
  const d = frame.data;
  for (let i = 0; i < gray.length; i++) {
    gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  }
  const blurred = blurFloat(gray, sw, sh, 1.15);
  const { gx, gy, mag } = sobel(blurred, sw, sh);

  const sample = [];
  for (let i = 0; i < mag.length; i += 7) sample.push(mag[i]);
  sample.sort((a, b) => a - b);
  const edgeThr = sample[Math.floor(sample.length * 0.86)] || 1;

  const ex = [];
  const ey = [];
  const ux = [];
  const uy = [];
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const m = mag[y * sw + x];
      if (m < edgeThr) continue;
      ex.push(x);
      ey.push(y);
      ux.push(gx[y * sw + x] / m);
      uy.push(gy[y * sw + x] / m);
    }
  }
  let step = 1;
  if (ex.length > 48000) step = Math.ceil(ex.length / 48000);

  const peaks = [];
  const acc = new Float32Array(sw * sh);
  const norm = new Float32Array(sw * sh);
  for (let rad = 7; rad <= 36; rad++) {
    if (rad === 18) status("Checking the smaller glasses…");
    acc.fill(0);
    for (let i = 0; i < ex.length; i += step) {
      const px = ex[i];
      const py = ey[i];
      const vx = ux[i];
      const vy = uy[i];
      for (const sign of [1, -1]) {
        const cx = Math.round(px + sign * rad * vx);
        const cy = Math.round(py + sign * rad * vy);
        if (cx > 1 && cy > 1 && cx < sw - 2 && cy < sh - 2) acc[cy * sw + cx] += 1;
      }
    }
    const smooth = blurFloat(acc, sw, sh, 1.35);
    for (let i = 0; i < smooth.length; i++) norm[i] = smooth[i] / rad;

    for (let y = 2; y < sh - 2; y++) {
      for (let x = 2; x < sw - 2; x++) {
        const v = norm[y * sw + x];
        if (v < 0.5) continue;
        if (
          v >= norm[(y - 1) * sw + x] &&
          v >= norm[(y + 1) * sw + x] &&
          v >= norm[y * sw + (x - 1)] &&
          v >= norm[y * sw + (x + 1)]
        ) {
          peaks.push({ score: v, x, y, rad });
        }
      }
    }
    if ((rad & 3) === 0) await yieldFrame();
  }

  peaks.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const peak of peaks) {
    if (Math.min(peak.x, peak.y, sw - 1 - peak.x, sh - 1 - peak.y) < peak.rad + 2) continue;
    if (kept.some((k) => dist(peak.x, peak.y, k.x, k.y) < Math.max(peak.rad, k.rad) * 0.75)) continue;
    const contrast = ringContrast(frame, sw, sh, peak.x, peak.y, peak.rad);
    if (contrast < 26) continue;
    kept.push(peak);
  }

  // A second, stricter-contrast pass for faint rims the badges-or-strong-rim pass missed.
  const faint = [];
  for (const peak of peaks) {
    if (peak.score < 0.5 || peak.score >= 0.7) continue;
    if (Math.min(peak.x, peak.y, sw - 1 - peak.x, sh - 1 - peak.y) < peak.rad + 2) continue;
    if (kept.some((k) => dist(peak.x, peak.y, k.x, k.y) < Math.max(peak.rad, k.rad) * 0.8)) continue;
    if (faint.some((k) => dist(peak.x, peak.y, k.x, k.y) < Math.max(peak.rad, k.rad) * 0.8)) continue;
    const contrast = ringContrast(frame, sw, sh, peak.x, peak.y, peak.rad);
    if (contrast < 48) continue;
    faint.push(peak);
  }

  const sx = source.width / sw;
  const sy = source.height / sh;
  const seeds = [...kept, ...faint].map((p) => ({
    cx: p.x * sx,
    cy: p.y * sy,
    seed: p.rad * ((sx + sy) / 2),
    score: p.score,
  }));

  status("Fitting each glass…");
  const full = source.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, source.width, source.height);
  const drinks = [];
  for (const seed of seeds) {
    const grown = growEllipse(full, seed, seeds);
    if (!grown) continue;
    if (drinks.some((d) => dist(d.cx, d.cy, grown.cx, grown.cy) < Math.min(d.rx, grown.rx) * 0.85)) continue;
    drinks.push(grown);
    if (drinks.length % 4 === 0) await yieldFrame();
  }
  return drinks;
}

function ringContrast(frame, w, h, cx, cy, rad) {
  let ir = 0;
  let ig = 0;
  let ib = 0;
  let ic = 0;
  let or = 0;
  let og = 0;
  let ob = 0;
  let oc = 0;
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const ix = Math.round(cx + Math.cos(a) * rad * 0.55);
    const iy = Math.round(cy + Math.sin(a) * rad * 0.55);
    const ox = Math.round(cx + Math.cos(a) * rad * 1.35);
    const oy = Math.round(cy + Math.sin(a) * rad * 1.35);
    if (ix > 0 && iy > 0 && ix < w && iy < h) {
      const p = (iy * w + ix) * 4;
      ir += frame.data[p];
      ig += frame.data[p + 1];
      ib += frame.data[p + 2];
      ic++;
    }
    if (ox > 0 && oy > 0 && ox < w && oy < h) {
      const p = (oy * w + ox) * 4;
      or += frame.data[p];
      og += frame.data[p + 1];
      ob += frame.data[p + 2];
      oc++;
    }
  }
  if (!ic || !oc) return 0;
  const dr = ir / ic - or / oc;
  const dg = ig / ic - og / oc;
  const db = ib / ic - ob / oc;
  return Math.hypot(dr, dg, db);
}

function growEllipse(image, seed, seeds) {
  const w = image.width;
  const h = image.height;
  const table = localTable(image, seed.cx, seed.cy, seeds);
  const limit = Math.min(Math.max(w, h) * 0.2, Math.max(seed.seed * 5.2, 90));
  let radius = null;
  for (let rad = Math.max(8, seed.seed * 1.05); rad < limit; rad += 3) {
    let close = 0;
    let seen = 0;
    for (let k = 0; k < 28; k++) {
      const a = (k / 28) * Math.PI * 2;
      const x = Math.round(seed.cx + Math.cos(a) * rad);
      const y = Math.round(seed.cy + Math.sin(a) * rad);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      seen++;
      if (colourDist(pixel(image, x, y), table) < 42) close++;
    }
    if (seen && close / seen >= 0.46) {
      radius = rad;
      break;
    }
  }
  if (!radius) radius = Math.min(limit, seed.seed * 2.6);
  let bottom = radius;
  let run = 0;
  for (let dist = radius; dist < limit; dist++) {
    const y = Math.round(seed.cy + dist);
    if (y >= h) break;
    if (colourDist(pixel(image, Math.round(seed.cx), y), table) < 42) {
      run++;
      if (run >= 4) {
        bottom = dist - 4;
        break;
      }
    } else {
      run = 0;
      bottom = dist;
    }
  }
  const rx = clamp(radius * 0.96, seed.seed, w * 0.16);
  const extra = Math.max(radius, Math.min(bottom, radius * 1.85));
  const cy = seed.cy + Math.max(0, (extra - radius) / 2);
  const ry = clamp((radius + extra) / 2, seed.seed, h * 0.18);
  if (rx < 8 || ry < 8) return null;
  return { cx: seed.cx, cy, rx, ry };
}

function localTable(image, cx, cy, seeds) {
  const w = image.width;
  const h = image.height;
  const win = 220;
  const rs = [];
  const gs = [];
  const bs = [];
  for (let y = Math.max(0, cy - win); y < Math.min(h, cy + win); y += 4) {
    for (let x = Math.max(0, cx - win); x < Math.min(w, cx + win); x += 4) {
      let blocked = false;
      for (const s of seeds) {
        const reach = Math.max(60, s.seed * 2.1);
        if ((x - s.cx) ** 2 + (y - s.cy) ** 2 < reach * reach) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const p = pixel(image, x, y);
      rs.push(p[0]);
      gs.push(p[1]);
      bs.push(p[2]);
    }
  }
  if (rs.length < 40) return [126, 93, 58];
  return [median(rs), median(gs), median(bs)];
}

async function findBoxes(model, source) {
  const boxes = [];
  const full = await model.detect(source, 30, 0.4);
  pushDrinkBoxes(boxes, full, 0, 0, 1, 1);
  const cols = 2;
  const rows = 3;
  const tile = document.createElement("canvas");
  const tctx = tile.getContext("2d", { willReadFrequently: true });
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const tw = source.width / cols;
      const th = source.height / rows;
      const x = Math.max(0, col * tw - tw * 0.18);
      const y = Math.max(0, row * th - th * 0.18);
      const w = Math.min(source.width - x, tw * 1.36);
      const h = Math.min(source.height - y, th * 1.36);
      tile.width = 420;
      tile.height = Math.max(8, Math.round(420 * (h / w)));
      tctx.drawImage(source, x, y, w, h, 0, 0, tile.width, tile.height);
      const preds = await model.detect(tile, 15, 0.35);
      pushDrinkBoxes(boxes, preds, x, y, w / tile.width, h / tile.height);
    }
  }
  return boxes;
}

function pushDrinkBoxes(out, preds, ox, oy, sx, sy) {
  for (const p of preds) {
    if (!DRINK_CLASSES.has(p.class) || p.score < 0.45) continue;
    const x = ox + p.bbox[0] * sx;
    const y = oy + p.bbox[1] * sy;
    const w = p.bbox[2] * sx;
    const h = p.bbox[3] * sy;
    out.push({ cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, score: p.score });
  }
}

function mergeBoxes(drinks, boxes, width, height) {
  const areaCap = width * height * 0.12;
  for (const box of boxes) {
    if (box.rx * 2 * box.ry * 2 > areaCap) continue;
    if (box.rx < 10 || box.ry < 10) continue;
    const overlap = drinks.some((d) => dist(d.cx, d.cy, box.cx, box.cy) < Math.max(d.rx, box.rx) * 0.75);
    if (overlap) continue;
    drinks.push({ cx: box.cx, cy: box.cy, rx: box.rx * 0.96, ry: box.ry * 0.96 });
  }
}

function sortReadingOrder(drinks) {
  drinks.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
}

function pixel(image, x, y) {
  const xx = Math.max(0, Math.min(image.width - 1, x | 0));
  const yy = Math.max(0, Math.min(image.height - 1, y | 0));
  const i = (yy * image.width + xx) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

function colourDist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function dist(x1, y1, x2, y2) {
  return Math.hypot(x1 - x2, y1 - y2);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function median(values) {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  return a[a.length >> 1];
}

function blurFloat(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const k = new Float32Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        s += src[y * w + xx] * k[i + r];
      }
      tmp[y * w + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        s += tmp[yy * w + x] * k[i + r];
      }
      out[y * w + x] = s;
    }
  }
  return out;
}

function sobel(gray, w, h) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = gray[i - w - 1];
      const b = gray[i - w];
      const c = gray[i - w + 1];
      const d0 = gray[i - 1];
      const f = gray[i + 1];
      const g = gray[i + w - 1];
      const hh = gray[i + w];
      const ii = gray[i + w + 1];
      const sx = -a + c - 2 * d0 + 2 * f - g + ii;
      const sy = -a - 2 * b - c + g + 2 * hh + ii;
      gx[i] = sx;
      gy[i] = sy;
      mag[i] = Math.hypot(sx, sy);
    }
  }
  return { gx, gy, mag };
}

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
