import { settings, saveSettings, fmt, REFERENCES, homography, applyH, orderCorners } from "./common.js";
import { snapToCorner } from "./snap.js";

const $ = (id) => document.getElementById(id);
const ACCENT = "#ffd34d", REF_COLOR = "#4ade80";
const PALETTE = ["#ffd34d", "#60a5fa", "#f472b6", "#a78bfa", "#fb923c", "#34d399"];

let st = null; // state for the current photo
let snapOn = localStorage.getItem("precise-ruler:snap") !== "0";

export function initPrecision(goHome) {
  // Reference picker
  let refId = localStorage.getItem("precise-ruler:ref") || "a4";
  const list = $("ref-list");
  const renderRefs = () => {
    list.innerHTML = "";
    REFERENCES.forEach(r => {
      const b = document.createElement("button");
      b.className = r.id === refId ? "on" : "";
      b.innerHTML = `${r.name}<small>${r.note}</small>`;
      b.onclick = () => { refId = r.id; localStorage.setItem("precise-ruler:ref", refId); renderRefs(); };
      list.appendChild(b);
    });
    $("ref-custom").classList.toggle("hidden", refId !== "custom");
  };
  renderRefs();
  $("ref-w").value = localStorage.getItem("precise-ruler:cw") || "";
  $("ref-h").value = localStorage.getItem("precise-ruler:ch") || "";

  const getRef = () => {
    const r = REFERENCES.find(x => x.id === refId);
    if (r.id !== "custom") return r;
    const w = parseFloat($("ref-w").value), h = parseFloat($("ref-h").value);
    if (!(w > 0 && h > 0)) return null;
    localStorage.setItem("precise-ruler:cw", w); localStorage.setItem("precise-ruler:ch", h);
    return { ...r, w: Math.max(w, h), h: Math.min(w, h), name: `${w} × ${h} mm` };
  };

  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const ref = getRef();
    if (!ref) { alert("Enter the width and height of your reference in millimetres."); return; }
    const img = await loadImage(file);
    startPhoto(img, ref);
  };
  $("p-file-cam").addEventListener("change", onFile);
  $("p-file").addEventListener("change", onFile);

  $("p-back").onclick = () => {
    if (st) { st = null; showStart(); } else goHome();
  };
  $("p-unit").onclick = () => {
    settings.unit = settings.unit === "cm" ? "in" : "cm"; saveSettings();
    $("p-unit").textContent = settings.unit === "cm" ? "cm" : "in";
    draw();
  };
  $("p-undo").onclick = undo;
  const snapBtn = $("p-snap");
  const renderSnap = () => { snapBtn.textContent = snapOn ? "Snap: on" : "Snap: off"; snapBtn.classList.toggle("on", snapOn); };
  snapBtn.onclick = () => { snapOn = !snapOn; localStorage.setItem("precise-ruler:snap", snapOn ? "1" : "0"); renderSnap(); };
  renderSnap();
  $("p-next").onclick = next;
  $("p-zoom").onclick = () => {
    if (!st) return;
    const c = $("p-canvas").getBoundingClientRect();
    zoomAt(c.width / 2, c.height / 2, st.view.z > 1.5 ? 1 / st.view.z : 3);
  };
  setupPointer();
  window.addEventListener("resize", () => { if (st) { fitView(); draw(); } });
}

export function openPrecision() {
  $("p-unit").textContent = settings.unit === "cm" ? "cm" : "in";
  if (!st) showStart();
}

function showStart() {
  $("p-start").classList.remove("hidden");
  $("p-stage").classList.add("hidden");
  $("p-bottom").classList.add("hidden");
  $("p-step").textContent = "Take a photo";
  $("p-sub").textContent = "Reference and object on the same flat surface";
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  await img.decode();
  // Limit very large photos to keep things fast; 4096 px still gives sub-mm detail.
  const max = 4096;
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return c;
}

function startPhoto(img, ref) {
  st = { img, ref, step: "corners", corners: [], H: null, mmPerPx: null, lines: [], view: { s: 1, z: 1, x: 0, y: 0 }, drag: null };
  $("p-start").classList.add("hidden");
  $("p-stage").classList.remove("hidden");
  $("p-bottom").classList.remove("hidden");
  requestAnimationFrame(() => { fitView(); updateHeader(); draw(); });
}

function updateHeader() {
  if (!st) return;
  if (st.step === "corners") {
    $("p-step").textContent = `Tap the 4 corners of the reference`;
    $("p-sub").textContent = `${st.corners.length} of 4 · drag to fine-tune · pinch to zoom`;
    $("p-next").textContent = "Next";
    $("p-next").disabled = st.corners.length < 4;
  } else {
    $("p-step").textContent = "Tap two points to measure";
    const tol = st.mmPerPx ? `Tap precision ≈ ±${(st.mmPerPx * 1.5).toFixed(st.mmPerPx < 0.2 ? 2 : 1)} mm near the reference` : "";
    $("p-sub").textContent = tol;
    $("p-next").textContent = "Corners";
    $("p-next").disabled = false;
  }
}

function next() {
  if (!st) return;
  if (st.step === "corners") {
    if (st.corners.length < 4) return;
    computeH();
    if (!st.H) { alert("Those corners don't form a usable shape. Please adjust them."); return; }
    st.step = "measure";
  } else {
    st.step = "corners";
  }
  updateHeader(); draw();
}

function undo() {
  if (!st) return;
  if (st.step === "corners") st.corners.pop();
  else if (st.lines.length) {
    const last = st.lines[st.lines.length - 1];
    if (last.b) last.b = null; else st.lines.pop();
  } else { st.step = "corners"; }
  updateHeader(); draw();
}

function computeH() {
  const c = orderCorners(st.corners);
  st.corners = c;
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const horiz = d(c[0], c[1]) + d(c[3], c[2]);
  const vert = d(c[1], c[2]) + d(c[0], c[3]);
  const L = st.ref.w, S = st.ref.h;
  const dst = horiz >= vert ? [[0, 0], [L, 0], [L, S], [0, S]] : [[0, 0], [S, 0], [S, L], [0, L]];
  st.H = homography(c, dst);
  // Millimetres per image pixel around the reference (for the precision hint).
  st.mmPerPx = (2 * (L + S)) / (horiz + vert);
}

const distMM = (a, b) => {
  const p = applyH(st.H, a), q = applyH(st.H, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
};

// ---------- View (fit, zoom, pan) ----------

function canvasSize() {
  const cv = $("p-canvas");
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  }
  return { w: r.width, h: r.height, dpr };
}

function fitView() {
  const { w, h } = canvasSize();
  const s = Math.min(w / st.img.width, h / st.img.height);
  st.view = { s, z: 1, x: (w - st.img.width * s) / 2, y: (h - st.img.height * s) / 2 };
}

const toScreen = ([x, y]) => [x * st.view.s * st.view.z + st.view.x, y * st.view.s * st.view.z + st.view.y];
const toImage = ([x, y]) => [(x - st.view.x) / (st.view.s * st.view.z), (y - st.view.y) / (st.view.s * st.view.z)];

function zoomAt(sx, sy, factor) {
  const v = st.view;
  const nz = Math.min(12, Math.max(1, v.z * factor));
  const f = nz / v.z;
  v.x = sx - (sx - v.x) * f; v.y = sy - (sy - v.y) * f; v.z = nz;
  if (nz === 1) fitView();
  draw();
}

// ---------- Drawing ----------

function draw() {
  if (!st) return;
  // Readable results for automated testing.
  window.__rulerState = st;
  window.__rulerResults = st.H ? st.lines.filter(l => l.b).map(l => distMM(l.a, l.b)) : [];
  const { w, h, dpr } = canvasSize();
  const ctx = $("p-canvas").getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
  const k = st.view.s * st.view.z;
  ctx.imageSmoothingEnabled = k < 2;
  ctx.drawImage(st.img, st.view.x, st.view.y, st.img.width * k, st.img.height * k);

  // Reference outline
  if (st.corners.length) {
    const pts = st.corners.map(toScreen);
    ctx.strokeStyle = REF_COLOR; ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    if (pts.length === 4) ctx.closePath();
    ctx.stroke();
    if (pts.length === 4) { ctx.fillStyle = REF_COLOR + "22"; ctx.fill(); }
    pts.forEach(p => handle(ctx, p, REF_COLOR, st.step === "corners"));
  }

  // Measurements
  if (st.step === "measure") {
    st.lines.forEach((ln, i) => {
      const col = PALETTE[i % PALETTE.length];
      const a = toScreen(ln.a);
      if (ln.b) {
        const b = toScreen(ln.b);
        ctx.strokeStyle = "#000a"; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        ctx.strokeStyle = col; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        handle(ctx, b, col, true);
        label(ctx, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, fmt(distMM(ln.a, ln.b)), col);
      }
      handle(ctx, a, col, true);
    });
  }
}

function handle(ctx, [x, y], col, big) {
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#000"; ctx.beginPath(); ctx.arc(x, y, big ? 9 : 6, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = col; ctx.beginPath(); ctx.arc(x, y, big ? 8 : 5, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill();
}

function label(ctx, x, y, text, col) {
  ctx.font = "700 16px -apple-system, Roboto, sans-serif";
  const w = ctx.measureText(text).width + 16;
  ctx.fillStyle = "#000d"; roundRect(ctx, x - w / 2, y - 30, w, 26, 7); ctx.fill();
  ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(text, x, y - 17);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Magnifier above the finger showing pixels around the point being placed.
function drawLoupe(imgPt, fingerScreen) {
  const L = $("p-loupe");
  L.classList.remove("hidden");
  const stage = $("p-stage").getBoundingClientRect();
  const size = 150;
  let lx = fingerScreen[0] - size / 2, ly = fingerScreen[1] - size - 60;
  if (ly < 8) ly = fingerScreen[1] + 60;
  lx = Math.max(8, Math.min(stage.width - size - 8, lx));
  L.style.left = `${lx}px`; L.style.top = `${ly}px`;
  const ctx = L.getContext("2d");
  // Show the area under the finger magnified 4× compared with the current view.
  const k = st.view.s * st.view.z; // screen px per image px
  const srcSpan = Math.max(10, size / (k * 4));
  ctx.imageSmoothingEnabled = srcSpan > 60;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, L.width, L.height);
  const sx = imgPt[0] - srcSpan / 2, sy = imgPt[1] - srcSpan / 2;
  ctx.drawImage(st.img, sx, sy, srcSpan, srcSpan, 0, 0, L.width, L.height);
  ctx.strokeStyle = ACCENT; ctx.lineWidth = 2;
  const c = L.width / 2;
  ctx.beginPath(); ctx.moveTo(c, c - 40); ctx.lineTo(c, c - 8); ctx.moveTo(c, c + 8); ctx.lineTo(c, c + 40);
  ctx.moveTo(c - 40, c); ctx.lineTo(c - 8, c); ctx.moveTo(c + 8, c); ctx.lineTo(c + 40, c); ctx.stroke();
  ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(c, c, 2, 0, Math.PI * 2); ctx.fill();
}

// ---------- Touch ----------

function setupPointer() {
  const cv = $("p-canvas");
  const pointers = new Map();
  let pinch = null;

  const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  const allHandles = () => {
    if (st.step === "corners") return st.corners.map((p, i) => ({ get: () => st.corners[i], set: (v) => (st.corners[i] = v) }));
    const hs = [];
    st.lines.forEach(ln => {
      hs.push({ get: () => ln.a, set: (v) => (ln.a = v) });
      if (ln.b) hs.push({ get: () => ln.b, set: (v) => (ln.b = v) });
    });
    return hs;
  };

  cv.addEventListener("pointerdown", (e) => {
    if (!st) return;
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, pos(e));
    if (pointers.size === 2) {
      st.drag = null; $("p-loupe").classList.add("hidden");
      const [p, q] = [...pointers.values()];
      pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), m: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] };
      return;
    }
    const s = pos(e);
    // Grab the nearest handle within reach, otherwise create a new point.
    let best = null, bestD = 34;
    allHandles().forEach(h => {
      const p = toScreen(h.get()); const d = Math.hypot(p[0] - s[0], p[1] - s[1]);
      if (d < bestD) { best = h; bestD = d; }
    });
    if (!best) {
      const ip = toImage(s);
      if (ip[0] < 0 || ip[1] < 0 || ip[0] > st.img.width || ip[1] > st.img.height) return;
      if (st.step === "corners") {
        if (st.corners.length >= 4) return;
        st.corners.push(ip); const i = st.corners.length - 1;
        best = { get: () => st.corners[i], set: (v) => (st.corners[i] = v) };
      } else {
        const last = st.lines[st.lines.length - 1];
        if (last && !last.b) { last.b = ip; best = { get: () => last.b, set: (v) => (last.b = v) }; }
        else { const ln = { a: ip, b: null }; st.lines.push(ln); best = { get: () => ln.a, set: (v) => (ln.a = v) }; }
      }
      updateHeader();
    }
    const hp = toScreen(best.get());
    st.drag = { h: best, off: [hp[0] - s[0], hp[1] - s[1]], id: e.pointerId };
    drawLoupe(best.get(), s);
    draw();
  });

  cv.addEventListener("pointermove", (e) => {
    if (!st || !pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, pos(e));
    if (pinch && pointers.size === 2) {
      const [p, q] = [...pointers.values()];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      st.view.x += m[0] - pinch.m[0]; st.view.y += m[1] - pinch.m[1];
      zoomAt(m[0], m[1], d / pinch.d);
      pinch = { d, m };
      return;
    }
    if (st.drag && st.drag.id === e.pointerId) {
      const s = pos(e);
      const target = [s[0] + st.drag.off[0], s[1] + st.drag.off[1]];
      const ip = toImage(target);
      ip[0] = Math.max(0, Math.min(st.img.width, ip[0])); ip[1] = Math.max(0, Math.min(st.img.height, ip[1]));
      st.drag.h.set(ip);
      if (st.step === "measure" && st.H) { /* live label updates through draw */ }
      drawLoupe(ip, s);
      draw();
    }
  });

  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (st && st.drag && st.drag.id === e.pointerId) {
      if (snapOn) {
        // Search about 14 screen pixels around the point, in image pixels.
        const radius = Math.max(4, 14 / (st.view.s * st.view.z));
        const snapped = snapToCorner(st.img, st.drag.h.get(), radius);
        if (snapped) st.drag.h.set(snapped);
      }
      st.drag = null; $("p-loupe").classList.add("hidden");
      if (st.step === "corners" && st.corners.length === 4) { computeH(); }
      draw();
    }
  };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
}
