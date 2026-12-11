// Removes one drink by cloning nearby table texture into its ellipse,
// then solving a small Poisson blend so the seam takes on the surrounding light.
// OpenCV's built-in inpaint blurs wood grain into a flat disc, so this keeps the grain.

export async function eraseDrink(imageData, drink, others) {
  const w = imageData.width;
  const h = imageData.height;
  const rx = Math.max(4, drink.rx * 1.16);
  const ry = Math.max(4, drink.ry * 1.28);
  const cx = drink.cx;
  const cy = drink.cy;
  const x0 = Math.max(1, Math.floor(cx - rx - 2));
  const y0 = Math.max(1, Math.floor(cy - ry - 2));
  const x1 = Math.min(w - 2, Math.ceil(cx + rx + 2));
  const y1 = Math.min(h - 2, Math.ceil(cy + ry + 2));
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw < 4 || bh < 4) return;

  const mask = new Uint8Array(bw * bh);
  const inside = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy > 1) continue;
      if (coveredByOther(x, y, others)) continue;
      mask[(y - y0) * bw + (x - x0)] = 1;
      inside.push([x, y]);
    }
  }
  if (inside.length < 12) return;

  const offset = chooseOffset(imageData, cx, cy, rx, ry, others);
  const data = imageData.data;
  const baseR = new Float32Array(bw * bh);
  const baseG = new Float32Array(bw * bh);
  const baseB = new Float32Array(bw * bh);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const s = ((y - y0) * bw + (x - x0));
      const p = (y * w + x) * 4;
      baseR[s] = data[p];
      baseG[s] = data[p + 1];
      baseB[s] = data[p + 2];
    }
  }

  const dx = offset ? offset.dx : 0;
  const dy = offset ? offset.dy : 0;
  const shift = offset ? offset.shift : [0, 0, 0];

  function srcAt(x, y) {
    const xx = clamp(Math.round(x + dx), 0, w - 1);
    const yy = clamp(Math.round(y + dy), 0, h - 1);
    const p = (yy * w + xx) * 4;
    return [data[p] + shift[0], data[p + 1] + shift[1], data[p + 2] + shift[2]];
  }

  const cur = [baseR.slice(), baseG.slice(), baseB.slice()];
  const nxt = [baseR.slice(), baseG.slice(), baseB.slice()];
  for (const [x, y] of inside) {
    const s = (y - y0) * bw + (x - x0);
    const c = srcAt(x, y);
    cur[0][s] = c[0];
    cur[1][s] = c[1];
    cur[2][s] = c[2];
    nxt[0][s] = c[0];
    nxt[1][s] = c[1];
    nxt[2][s] = c[2];
  }

  const passes = Math.min(48, 10 + Math.round(Math.max(rx, ry) / 4));
  for (let iter = 0; iter < passes; iter++) {
    for (const [x, y] of inside) {
      const s = (y - y0) * bw + (x - x0);
      const g = srcAt(x, y);
      const gN = srcAt(x, y - 1);
      const gS = srcAt(x, y + 1);
      const gW = srcAt(x - 1, y);
      const gE = srcAt(x + 1, y);
      for (let c = 0; c < 3; c++) {
        const n = sample(cur[c], mask, bw, x0, y0, x, y - 1, baseChannel(c, x, y - 1));
        const so = sample(cur[c], mask, bw, x0, y0, x, y + 1, baseChannel(c, x, y + 1));
        const we = sample(cur[c], mask, bw, x0, y0, x - 1, y, baseChannel(c, x - 1, y));
        const ea = sample(cur[c], mask, bw, x0, y0, x + 1, y, baseChannel(c, x + 1, y));
        const lap = g[c] - (gN[c] + gS[c] + gW[c] + gE[c]) / 4;
        nxt[c][s] = (n + so + we + ea) / 4 + lap;
      }
    }
    const swap = cur[0];
    cur[0] = nxt[0];
    nxt[0] = swap;
    const swapG = cur[1];
    cur[1] = nxt[1];
    nxt[1] = swapG;
    const swapB = cur[2];
    cur[2] = nxt[2];
    nxt[2] = swapB;
    if (iter % 16 === 15) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  // Soften only the rim of the patch so the wood grain in the middle stays put.
  const blur = boxBlur(cur, bw, bh, 2);
  for (const [x, y] of inside) {
    const s = (y - y0) * bw + (x - x0);
    const edge = distToEdge(mask, bw, bh, x - x0, y - y0);
    const feather = Math.max(3, Math.min(9, Math.min(rx, ry) * 0.16));
    const grain = clamp(edge / feather, 0, 1);
    const p = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) {
      const sharp = cur[c][s];
      const soft = blur[c][s];
      data[p + c] = clamp(soft * (1 - grain) + sharp * grain, 0, 255);
    }
    data[p + 3] = 255;
  }

  function baseChannel(channel, x, y) {
    const xx = clamp(x, 0, w - 1);
    const yy = clamp(y, 0, h - 1);
    const p = (yy * w + xx) * 4 + channel;
    return data[p];
  }
}

function sample(buf, mask, bw, x0, y0, x, y, outside) {
  const lx = x - x0;
  const ly = y - y0;
  if (ly < 0 || lx < 0 || ly >= mask.length / bw || lx >= bw) return outside;
  const s = ly * bw + lx;
  return mask[s] ? buf[s] : outside;
}

function chooseOffset(image, cx, cy, rx, ry, others) {
  const w = image.width;
  const h = image.height;
  let best = null;
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    for (const mul of [1.3, 1.75, 2.3, 2.9]) {
      const dx = Math.round(Math.cos(a) * rx * 2 * mul);
      const dy = Math.round(Math.sin(a) * ry * 2 * mul);
      if (!patchInside(cx, cy, rx, ry, dx, dy, w, h)) continue;
      if (patchHitsDrink(cx + dx, cy + dy, rx, ry, others, cx, cy)) continue;
      const scored = scorePatch(image, cx, cy, rx, ry, dx, dy);
      const distance = Math.hypot(dx, dy) / Math.max(w, h);
      const score = scored.colour + scored.bad * 110 + distance * 12;
      if (!best || score < best.score) best = { score, dx, dy, shift: scored.shift, bad: scored.bad };
    }
  }
  if (!best || best.bad > 0.45) {
    // Still take the least contaminated patch if every nearby spot is busy.
    if (!best) return null;
  }
  return best;
}

function scorePatch(image, cx, cy, rx, ry, dx, dy) {
  let dr = 0;
  let dg = 0;
  let db = 0;
  let n = 0;
  const dest = [];
  const src = [];
  for (let k = 0; k < 28; k++) {
    const a = (k / 28) * Math.PI * 2;
    const x = Math.round(cx + Math.cos(a) * rx * 1.42);
    const y = Math.round(cy + Math.sin(a) * ry * 1.42);
    const xs = x + dx;
    const ys = y + dy;
    if (!inImage(image, x, y) || !inImage(image, xs, ys)) continue;
    const pd = pixel(image, x, y);
    const ps = pixel(image, xs, ys);
    dest.push(pd);
    src.push(ps);
    dr += pd[0] - ps[0];
    dg += pd[1] - ps[1];
    db += pd[2] - ps[2];
    n++;
  }
  if (!n) return { colour: 999, bad: 1, shift: [0, 0, 0] };
  const shift = [dr / n, dg / n, db / n];
  const mean = [
    dest.reduce((s, p) => s + p[0], 0) / n,
    dest.reduce((s, p) => s + p[1], 0) / n,
    dest.reduce((s, p) => s + p[2], 0) / n,
  ];
  let colour = 0;
  for (let i = 0; i < n; i++) {
    colour += Math.hypot(dest[i][0] - src[i][0], dest[i][1] - src[i][1], dest[i][2] - src[i][2]);
  }
  colour /= n;
  let bad = 0;
  let seen = 0;
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const rad = 0.3 + (k % 4) * 0.18;
    const x = Math.round(cx + dx + Math.cos(a) * rx * rad);
    const y = Math.round(cy + dy + Math.sin(a) * ry * rad);
    if (!inImage(image, x, y)) continue;
    const p = pixel(image, x, y);
    if (isSticker(p)) return { colour: 999, bad: 1, shift: [0, 0, 0] };
    const away = Math.hypot(p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]);
    if (away > 58) bad++;
    seen++;
  }
  return { colour, bad: seen ? bad / seen : 1, shift };
}

function isSticker(p) {
  return p[0] > 150 && p[1] < 120 && p[2] < 120 && p[0] > p[1] * 1.35;
}

function patchInside(cx, cy, rx, ry, dx, dy, w, h) {
  const xs = [cx + dx - rx, cx + dx + rx];
  const ys = [cy + dy - ry, cy + dy + ry];
  return xs.every((x) => x > 1 && x < w - 2) && ys.every((y) => y > 1 && y < h - 2);
}

function patchHitsDrink(cx, cy, rx, ry, others, skipX, skipY) {
  const points = [[cx, cy]];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    points.push([cx + Math.cos(a) * rx * 0.85, cy + Math.sin(a) * ry * 0.85]);
  }
  for (const drink of others) {
    if (Math.hypot(drink.cx - skipX, drink.cy - skipY) < 2 && Math.abs(drink.rx - rx) < 2) continue;
    for (const [x, y] of points) {
      const dx = (x - drink.cx) / (drink.rx * 0.92);
      const dy = (y - drink.cy) / (drink.ry * 0.92);
      if (dx * dx + dy * dy <= 1) return true;
    }
  }
  return false;
}

function coveredByOther(x, y, others) {
  for (const drink of others) {
    const dx = (x - drink.cx) / (drink.rx * 0.9);
    const dy = (y - drink.cy) / (drink.ry * 0.9);
    if (dx * dx + dy * dy <= 1) return true;
  }
  return false;
}

function pixel(image, x, y) {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2]];
}

function inImage(image, x, y) {
  return x >= 0 && y >= 0 && x < image.width && y < image.height;
}

function distToEdge(mask, bw, bh, x, y) {
  for (let r = 1; r <= 16; r++) {
    const steps = 8;
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const xx = Math.round(x + Math.cos(a) * r);
      const yy = Math.round(y + Math.sin(a) * r);
      if (xx < 0 || yy < 0 || xx >= bw || yy >= bh || !mask[yy * bw + xx]) return r;
    }
  }
  return 16;
}

function boxBlur(channels, bw, bh, radius) {
  const out = channels.map((src) => blurChannel(src, bw, bh, radius));
  return out;
}

function blurChannel(src, bw, bh, radius) {
  const tmp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  const win = radius * 2 + 1;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) {
        const xx = Math.max(0, Math.min(bw - 1, x + i));
        sum += src[y * bw + xx];
      }
      tmp[y * bw + x] = sum / win;
    }
  }
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) {
        const yy = Math.max(0, Math.min(bh - 1, y + i));
        sum += tmp[yy * bw + x];
      }
      dst[y * bw + x] = sum / win;
    }
  }
  return dst;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
