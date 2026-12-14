import * as THREE from "three";
import { settings, saveSettings, fmt, median } from "./common.js";

// Accuracy measures used here:
// 1. Each point is the per-axis median of ~24 hit-test samples taken while you hold
//    still, which removes the frame-to-frame jitter of surface detection.
// 2. Points are attached to AR anchors, so they move with ARCore's map as it refines
//    (instead of drifting when tracking corrects itself).
// 3. A saved calibration factor (from measuring a known length) corrects the phone's
//    overall scale error.
// 4. The live reticle is lightly smoothed for display only; locked points use raw samples.

const $ = (id) => document.getElementById(id);
const SAMPLES = 24;
const YELLOW = 0xffd34d;

let renderer, scene, camera, reticle, session, refSpace, viewerSpace, hitSource;
let lastHit = null;      // { pos: Vector3, result: XRHitTestResult }
let smoothPos = null;
let sampling = null;     // { pts: [], resolve }
let measures = [];       // { a: Point, b: Point|null, line: Mesh, labelEl }
let calib = null;        // { knownMM } when calibrating
let onExit = null;

export async function arSupported() {
  try { return !!(navigator.xr && await navigator.xr.isSessionSupported("immersive-ar")); }
  catch (e) { return false; }
}

function setupThree() {
  if (renderer) return;
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  renderer.domElement.style.display = "none";
  document.body.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 30);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2));

  const ring = new THREE.RingGeometry(0.012, 0.016, 48).rotateX(-Math.PI / 2);
  reticle = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0018, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: YELLOW, depthTest: false }));
  reticle.add(dot);
  reticle.renderOrder = 10;
  reticle.matrixAutoUpdate = false;
  reticle.visible = false;
  scene.add(reticle);
  window.addEventListener("resize", () => renderer && !renderer.xr.isPresenting && renderer.setSize(window.innerWidth, window.innerHeight));
}

export async function startAR({ calibrateKnownMM = null, exit }) {
  setupThree();
  onExit = exit;
  calib = calibrateKnownMM ? { knownMM: calibrateKnownMM } : null;
  const overlay = $("ar-overlay");
  session = await navigator.xr.requestSession("immersive-ar", {
    requiredFeatures: ["hit-test", "dom-overlay"],
    optionalFeatures: ["anchors", "local-floor"],
    domOverlay: { root: overlay },
  });
  renderer.xr.setReferenceSpaceType("local");
  // Render (and let Chrome draw the camera feed) at the screen's full resolution
  // instead of the lower default, which looks blurry on high-density screens.
  try {
    const native = XRWebGLLayer.getNativeFramebufferScaleFactor(session);
    if (native > 0) renderer.xr.setFramebufferScaleFactor(Math.min(native, 2));
  } catch (e) { /* keep the default */ }
  await renderer.xr.setSession(session);
  refSpace = renderer.xr.getReferenceSpace();
  viewerSpace = await session.requestReferenceSpace("viewer");
  hitSource = await session.requestHitTestSource({ space: viewerSpace });

  overlay.classList.add("active");
  // Taps on buttons must not also count as a screen tap.
  overlay.querySelectorAll("button").forEach(b => b.addEventListener("beforexrselect", (e) => e.preventDefault()));
  session.addEventListener("select", () => addPoint());
  session.addEventListener("end", cleanup);

  $("ar-unit").textContent = settings.unit === "cm" ? "cm" : "in";
  $("ar-calib-banner").classList.toggle("hidden", !calib);
  if (calib) $("ar-calib-banner").innerHTML = `<b>Calibration:</b> measure your reference (${fmt(calib.knownMM, "cm")} long). Place a point at each end.`;
  $("ar-sheet").classList.add("hidden");
  renderer.setAnimationLoop(onFrame);
}

export function bindARControls() {
  $("ar-exit").onclick = () => session && session.end();
  $("ar-add").onclick = () => addPoint();
  $("ar-undo").onclick = undo;
  $("ar-clear").onclick = clearAll;
  $("ar-unit").onclick = () => {
    settings.unit = settings.unit === "cm" ? "in" : "cm"; saveSettings();
    $("ar-unit").textContent = settings.unit === "cm" ? "cm" : "in";
  };
}

const scale = () => (calib ? 1 : settings.arScale || 1);
const lenMM = (a, b) => a.distanceTo(b) * 1000 * scale();

function makePoint(pos) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.004, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
  mesh.renderOrder = 5;
  mesh.position.copy(pos);
  scene.add(mesh);
  return { pos: pos.clone(), mesh, anchor: null, offset: new THREE.Vector3() };
}

function makeLine() {
  const g = new THREE.CylinderGeometry(0.0012, 0.0012, 1, 8, 1, true);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: YELLOW, depthTest: false, transparent: true, opacity: 0.95 }));
  m.renderOrder = 4;
  scene.add(m);
  return m;
}

const UP = new THREE.Vector3(0, 1, 0);
function placeSegment(mesh, a, b) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  mesh.visible = len > 1e-4;
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.scale.set(1, Math.max(len, 1e-4), 1);
  mesh.quaternion.setFromUnitVectors(UP, d.normalize());
}

function makeLabel() {
  const el = document.createElement("div");
  el.className = "label";
  $("ar-labels").appendChild(el);
  return el;
}

// Collect several hit samples while the user holds still and take the median.
function sampleStablePoint() {
  return new Promise((resolve) => { sampling = { pts: [], resolve, frames: 0 }; });
}

async function addPoint() {
  if (sampling || !lastHit) return;
  $("crosshair").classList.add("locking");
  $("ar-add").disabled = true;
  const res = await sampleStablePoint();
  $("crosshair").classList.remove("locking");
  $("ar-add").disabled = false;
  if (!res) { $("ar-hint").textContent = "Couldn't lock. Hold steady and try again"; return; }
  try { navigator.vibrate && navigator.vibrate(18); } catch (e) { /* ignore */ }

  const p = makePoint(res.pos);
  // Anchor the point so it stays put as ARCore refines its map.
  if (res.anchor) res.anchor.then(a => { p.anchor = a; p.needsOffset = true; }).catch(() => {});

  const open = measures[measures.length - 1];
  if (open && !open.b) {
    open.b = p;
    open.labelEl.classList.remove("live");
    if (calib) showCalibSheet(open);
  } else {
    measures.push({ a: p, b: null, line: makeLine(), labelEl: makeLabel() });
    measures[measures.length - 1].labelEl.classList.add("live");
  }
}


function undo() {
  if (sampling) return;
  const m = measures[measures.length - 1];
  if (!m) return;
  if (m.b) { removePoint(m.b); m.b = null; m.labelEl.classList.add("live"); $("ar-sheet").classList.add("hidden"); }
  else { removePoint(m.a); scene.remove(m.line); m.labelEl.remove(); measures.pop(); }
}

function removePoint(p) {
  scene.remove(p.mesh);
  try { p.anchor && p.anchor.delete(); } catch (e) { /* ignore */ }
}

function clearAll() {
  if (sampling) return;
  while (measures.length) undo();
  $("ar-sheet").classList.add("hidden");
}

function showCalibSheet(m) {
  const raw = m.a.pos.distanceTo(m.b.pos) * 1000;
  const factor = calib.knownMM / raw;
  const sheet = $("ar-sheet");
  sheet.classList.remove("hidden");
  const ok = factor > 0.85 && factor < 1.15;
  sheet.innerHTML = ok
    ? `Measured <b>${raw.toFixed(1)} mm</b>, real length <b>${calib.knownMM} mm</b>.<br>Your phone reads ${((1 / factor - 1) * 100).toFixed(1)}% ${factor < 1 ? "long" : "short"}. Save this correction?
       <div class="actions"><button class="pill" id="cal-retry">Retry</button><button class="pill primary" id="cal-save">Save</button></div>`
    : `Measured <b>${raw.toFixed(1)} mm</b>, which is too far from ${calib.knownMM} mm to be the same edge. Check the points sit exactly on the reference's ends and try again.
       <div class="actions"><button class="pill primary" id="cal-retry">Retry</button></div>`;
  sheet.querySelectorAll("button").forEach(b => b.addEventListener("beforexrselect", (e) => e.preventDefault()));
  $("cal-retry").onclick = () => { undo(); undo(); sheet.classList.add("hidden"); };
  if (ok) $("cal-save").onclick = () => {
    settings.arScale = factor; settings.arCalibratedAt = new Date().toISOString(); settings.arCalibRef = calib.knownMM; saveSettings();
    session.end();
  };
}

const tmp = new THREE.Vector3();
function project(v) {
  const xrCam = renderer.xr.getCamera();
  const cam = xrCam.cameras && xrCam.cameras.length ? xrCam.cameras[0] : xrCam;
  tmp.copy(v).project(cam);
  return { x: (tmp.x + 1) / 2 * window.innerWidth, y: (1 - tmp.y) / 2 * window.innerHeight, visible: tmp.z < 1 && tmp.z > -1 };
}

function onFrame(time, frame) {
  if (!frame) return;
  const hits = hitSource ? frame.getHitTestResults(hitSource) : [];
  if (hits.length) {
    const pose = hits[0].getPose(refSpace);
    const p = pose.transform.position;
    const pos = new THREE.Vector3(p.x, p.y, p.z);
    lastHit = { pos, result: hits[0] };
    // Display smoothing for the reticle only.
    smoothPos = smoothPos ? smoothPos.lerp(pos, 0.35) : pos.clone();
    reticle.matrix.fromArray(pose.transform.matrix);
    reticle.matrix.setPosition(smoothPos);
    reticle.visible = true;
    $("crosshair").classList.add("found");
  } else {
    lastHit = null; reticle.visible = false; smoothPos = null;
    $("crosshair").classList.remove("found");
  }

  // Sampling for a stable point
  if (sampling) {
    sampling.frames++;
    if (lastHit) sampling.pts.push(lastHit.pos.clone());
    if (sampling.pts.length >= SAMPLES || sampling.frames > SAMPLES * 3) {
      const pts = sampling.pts;
      let res = null;
      if (pts.length >= 6) {
        const pos = new THREE.Vector3(median(pts.map(v => v.x)), median(pts.map(v => v.y)), median(pts.map(v => v.z)));
        // Anchors must be created while this frame is active.
        let anchor = null;
        try {
          if (frame.createAnchor) anchor = frame.createAnchor(new XRRigidTransform({ x: pos.x, y: pos.y, z: pos.z }), refSpace);
        } catch (e) { anchor = null; }
        res = { pos, anchor };
      }
      const r = sampling.resolve; sampling = null; r(res);
    }
  }

  // Follow anchors as ARCore refines its map.
  const tracked = frame.trackedAnchors;
  measures.forEach(m => [m.a, m.b].forEach(p => {
    if (!p || !p.anchor || !tracked || !tracked.has(p.anchor)) return;
    const ap = frame.getPose(p.anchor.anchorSpace, refSpace);
    if (!ap) return;
    const a = ap.transform.position;
    const apos = new THREE.Vector3(a.x, a.y, a.z);
    if (p.needsOffset) { p.offset.subVectors(p.pos, apos); p.needsOffset = false; }
    p.pos.copy(apos).add(p.offset);
    p.mesh.position.copy(p.pos);
  }));

  // Lines, labels and the readout
  let readout = null;
  measures.forEach((m, i) => {
    const end = m.b ? m.b.pos : (lastHit ? smoothPos : null);
    if (!end) { m.line.visible = false; m.labelEl.style.display = "none"; return; }
    placeSegment(m.line, m.a.pos, end);
    const mm = lenMM(m.a.pos, end);
    const mid = new THREE.Vector3().addVectors(m.a.pos, end).multiplyScalar(0.5);
    const s = project(mid);
    m.labelEl.style.display = s.visible ? "block" : "none";
    m.labelEl.style.left = `${s.x}px`; m.labelEl.style.top = `${s.y}px`;
    m.labelEl.textContent = fmt(mm);
    if (i === measures.length - 1) readout = mm;
  });

  $("ar-readout").textContent = readout != null ? fmt(readout) : "—";
  const open = measures[measures.length - 1];
  $("ar-hint").textContent = sampling ? "Hold still…"
    : !lastHit ? "Move your phone slowly to find a surface"
    : open && !open.b ? "Aim at the end point and tap"
    : calib ? "Aim at one end of the reference and tap"
    : "Aim at a starting point and tap";

  renderer.render(scene, camera);
}

function cleanup() {
  renderer.setAnimationLoop(null);
  measures.forEach(m => { [m.a, m.b].forEach(p => p && removePoint(p)); scene.remove(m.line); m.labelEl.remove(); });
  measures = [];
  sampling = null; lastHit = null; smoothPos = null; reticle.visible = false;
  try { hitSource && hitSource.cancel(); } catch (e) { /* ignore */ }
  hitSource = null; session = null; calib = null;
  $("ar-overlay").classList.remove("active");
  $("ar-sheet").classList.add("hidden");
  onExit && onExit();
}
