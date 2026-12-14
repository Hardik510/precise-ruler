// Settings, unit formatting and small maths helpers.

const KEY = "precise-ruler:v1";

export const settings = (() => {
  let s = { unit: "cm", arScale: 1, arCalibratedAt: null, arCalibRef: null };
  try { s = { ...s, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch (e) { /* ignore */ }
  return s;
})();

export function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
}

// Format a length given in millimetres.
export function fmt(mm, unit = settings.unit) {
  if (!isFinite(mm)) return "—";
  if (unit === "in") {
    const inches = mm / 25.4;
    if (inches >= 12) {
      const ft = Math.floor(inches / 12);
      return `${ft}′ ${(inches - ft * 12).toFixed(2)}″`;
    }
    return `${inches.toFixed(inches < 10 ? 3 : 2)}″`;
  }
  if (mm < 100) return `${mm.toFixed(1)} mm`;
  if (mm < 1000) return `${(mm / 10).toFixed(2)} cm`;
  return `${(mm / 1000).toFixed(3)} m`;
}

export const REFERENCES = [
  { id: "a4", name: "A4 paper", w: 297, h: 210, note: "297 × 210 mm · most accurate for bigger objects" },
  { id: "card", name: "Bank / ID card", w: 85.6, h: 53.98, note: "85.60 × 53.98 mm · standard size for all bank cards" },
  { id: "letter", name: "US Letter paper", w: 279.4, h: 215.9, note: "279.4 × 215.9 mm" },
  { id: "custom", name: "Custom size", w: 100, h: 100, note: "Anything you know the exact size of" },
];

// Median of an array of numbers.
export function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---------- Homography (perspective correction) ----------

// Solve A·x = b (n×n) with Gaussian elimination and partial pivoting.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Homography mapping 4 source points to 4 destination points ([[x,y],...]).
// Points are normalised first for numerical stability.
export function homography(src, dst) {
  const norm = (pts) => {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length || 1;
    const k = Math.SQRT2 / d;
    return { pts: pts.map(p => [(p[0] - cx) * k, (p[1] - cy) * k]), T: [k, 0, -cx * k, 0, k, -cy * k, 0, 0, 1] };
  };
  const s = norm(src), d = norm(dst);
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = s.pts[i], [u, v] = d.pts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  const Hn = [...h, 1];
  // H = inv(Td) · Hn · Ts
  return mul3(inv3(d.T), mul3(Hn, s.T));
}

export function applyH(H, [x, y]) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

function mul3(a, b) {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map(v => v / det);
}

// Order 4 points clockwise starting from the top-left one.
export function orderCorners(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / 4, cy = pts.reduce((s, p) => s + p[1], 0) / 4;
  const sorted = [...pts].sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  let start = 0;
  sorted.forEach((p, i) => { if (p[0] + p[1] < sorted[start][0] + sorted[start][1]) start = i; });
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}
