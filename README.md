# Precise Ruler

Camera measuring app (web app, installable on Android from Chrome).

- **AR measure**: live WebXR measuring (Chrome on ARCore phones). Median-of-24 point locking, AR anchors, and a saved scale calibration.
- **Precision (photo)**: perspective correction (homography) from a known reference (A4, bank card, custom) plus Harris corner snapping with sub-pixel refinement, for millimetre-level measuring of flat objects.

Build: `npm install && npm run build`. Pushing to `main` publishes to GitHub Pages.
