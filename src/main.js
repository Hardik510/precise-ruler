import { settings, saveSettings } from "./common.js";
import { arSupported, startAR, bindARControls } from "./ar.js";
import { initPrecision, openPrecision } from "./precision.js";

const $ = (id) => document.getElementById(id);

function show(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === id));
}
const goHome = () => { show("home"); renderHome(); };

function renderHome() {
  const s = settings;
  $("calib-status").textContent = s.arCalibratedAt
    ? `Calibrated ${new Date(s.arCalibratedAt).toLocaleDateString()} · correction ${s.arScale >= 1 ? "+" : ""}${((s.arScale - 1) * 100).toFixed(1)}%`
    : "Not calibrated yet. Recommended before measuring.";
  document.querySelectorAll("#unit-seg button").forEach(b => b.classList.toggle("on", b.dataset.unit === s.unit));
}

document.querySelectorAll("#unit-seg button").forEach(b => b.onclick = () => {
  settings.unit = b.dataset.unit; saveSettings(); renderHome();
});

let arOK = false;
arSupported().then(ok => {
  arOK = ok;
  $("ar-support").textContent = ok
    ? ""
    : "AR isn't available here. Open this page in Chrome on an ARCore phone (like the Galaxy S25 Ultra), with \"Google Play Services for AR\" installed.";
  $("btn-calibrate").disabled = !ok;
});

async function launchAR(knownMM) {
  if (!arOK) { alert("AR needs Chrome on an ARCore-supported Android phone."); return; }
  try {
    await startAR({ calibrateKnownMM: knownMM, exit: goHome });
    show("ar-overlay");
  } catch (e) {
    alert("Couldn't start AR: " + (e && e.message ? e.message : e) + "\n\nMake sure camera access is allowed and Google Play Services for AR is up to date.");
    goHome();
  }
}

$("btn-ar").onclick = () => launchAR(null);
$("btn-precision").onclick = () => { show("precision"); openPrecision(); };

// AR has to start straight from a tap, so the calibration choices are buttons.
$("btn-calibrate").onclick = () => $("calib-choose").classList.toggle("hidden");
document.querySelectorAll("#calib-choose [data-mm]").forEach(b => b.onclick = () => launchAR(parseFloat(b.dataset.mm)));
$("calib-custom-go").onclick = () => {
  const v = parseFloat($("calib-mm").value);
  if (!(v > 20)) { alert("Enter a length of at least 20 mm."); return; }
  launchAR(v);
};

bindARControls();
initPrecision(goHome);
goHome();

// Offline support
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}
