# PanePilot original icon

`panepilot-hybrid.png` is the owner-selected original 1254 × 1254 PNG, preserved
byte-for-byte. Its SHA-256 is
`2e2575b43c4047544e86a709a01c6d78396928d3c9d80592596026cbd1a47041`.

This original is the only shipping artwork. Its shape, P proportions, glass
shading, glow, blueprint lines, and dark backdrop are not reconstructed or edited.
The source is opaque: its glass appearance is baked-in lighting, not alpha
transparency. Keeping the exact original includes keeping that backdrop.

`panepilot-hybrid.svg` embeds the unchanged original raster; it is not a vector
redraw. Earlier full-glass and full-blueprint SVG/PNG explorations and the measured
foreground SVG remain here for reference only. They do not match the original
exactly and are not used by the app.

Run `npm run icons:generate` on macOS to export the original at the required sizes.
The exporter only uniformly resizes the complete image: no cropping, added mask,
color adjustment, filters, new geometry, or small-size redraws. It uses a hidden,
disposable Electron renderer and never launches PanePilot or its backends.
`npm run icons:check` checks the approved original hash, every export hash and
dimension, and all ten native macOS 16–512 point 1×/2× representations.

`build/icon.icns` is the macOS bundle icon, `build/icon.png` is the 1024 px native
window/Dock fallback, and `build/icon-ui.png` is the 128 px sidebar/loading asset.
The SVG favicon wrappers embed the same resized image, without recoloring it.

Build and install a new app bundle to update an installed icon. Do not patch a
signed running app or clear global Finder/Dock caches as part of icon generation.
