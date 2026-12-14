// Corner snapping: Harris corner detection in a small window around the tap,
// followed by sub-pixel refinement (quadratic fit of the response peak).
// This places points on real image corners far more precisely than a finger can.

let grayCache = null; // { img, data, w, h }

function grayOf(img) {
  if (grayCache && grayCache.img === img) return grayCache;
  const ctx = img.getContext("2d", { willReadFrequently: true });
  const { data } = ctx.getImageData(0, 0, img.width, img.height);
  const g = new Float32Array(img.width * img.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]) / 255;
  grayCache = { img, data: g, w: img.width, h: img.height };
  return grayCache;
}

/**
 * @param img     canvas holding the photo
 * @param p       [x, y] tap position in image pixels
 * @param radius  search radius in image pixels
 * @returns snapped [x, y], or null when there is no clear corner nearby
 */
export function snapToCorner(img, p, radius) {
  const G = grayOf(img);
  // Work on a downsampled grid when the search area is large, so corners of
  // the right size are found and it stays fast.
  const step = Math.max(1, Math.round(radius / 30));
  const R = Math.ceil(radius / step);
  const pad = 3;
  const N = 2 * (R + pad) + 1;
  const cx = Math.round(p[0]), cy = Math.round(p[1]);
  const I = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let sx = cx + (x - R - pad) * step, sy = cy + (y - R - pad) * step;
    sx = Math.max(0, Math.min(G.w - 1, sx)); sy = Math.max(0, Math.min(G.h - 1, sy));
    I[y * N + x] = G.data[sy * G.w + sx];
  }
  // Sobel gradients
  const Ixx = new Float32Array(N * N), Iyy = new Float32Array(N * N), Ixy = new Float32Array(N * N);
  for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
    const a = (dx, dy) => I[(y + dy) * N + x + dx];
    const gx = (a(1, -1) + 2 * a(1, 0) + a(1, 1)) - (a(-1, -1) + 2 * a(-1, 0) + a(-1, 1));
    const gy = (a(-1, 1) + 2 * a(0, 1) + a(1, 1)) - (a(-1, -1) + 2 * a(0, -1) + a(1, -1));
    const k = y * N + x;
    Ixx[k] = gx * gx; Iyy[k] = gy * gy; Ixy[k] = gx * gy;
  }
  // Harris response with a 5×5 window
  const W = [1, 4, 6, 4, 1];
  const Rm = new Float32Array(N * N);
  let best = -Infinity, bx = -1, by = -1;
  for (let y = pad; y < N - pad; y++) for (let x = pad; x < N - pad; x++) {
    let sxx = 0, syy = 0, sxy = 0;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const w = W[i + 2] * W[j + 2], k = (y + j) * N + x + i;
      sxx += w * Ixx[k]; syy += w * Iyy[k]; sxy += w * Ixy[k];
    }
    const det = sxx * syy - sxy * sxy, tr = sxx + syy;
    const r = det - 0.05 * tr * tr;
    Rm[y * N + x] = r;
    // Prefer corners close to the tap: mild distance penalty.
    const d2 = ((x - R - pad) ** 2 + (y - R - pad) ** 2) / (R * R + 1);
    const score = r * (1 - 0.35 * d2);
    if (score > best) { best = score; bx = x; by = y; }
  }
  // Threshold: the corner must stand out clearly from surface texture nearby.
  const vals = Array.from(Rm).filter(v => v > 0).sort((a, b) => a - b);
  const p90 = vals.length ? vals[Math.floor(vals.length * 0.9)] : 0;
  if (!(best > 20 && best > 3 * p90)) return null;
  // Sub-pixel: fit a parabola through the peak in x and y.
  const at = (x, y) => Rm[y * N + x];
  let ox = 0, oy = 0;
  if (bx > pad && bx < N - pad - 1) {
    const l = at(bx - 1, by), c = at(bx, by), r = at(bx + 1, by);
    const den = l - 2 * c + r; if (den < 0) ox = Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den));
  }
  if (by > pad && by < N - pad - 1) {
    const u = at(bx, by - 1), c = at(bx, by), d = at(bx, by + 1);
    const den = u - 2 * c + d; if (den < 0) oy = Math.max(-0.5, Math.min(0.5, 0.5 * (u - d) / den));
  }
  let sx = cx + (bx + ox - R - pad) * step, sy = cy + (by + oy - R - pad) * step;
  // If we searched on a coarse grid, repeat at full resolution around the result.
  if (step > 1) {
    const fine = snapToCorner(img, [sx, sy], step * 3);
    if (fine) return fine;
  }
  return [sx, sy];
}
