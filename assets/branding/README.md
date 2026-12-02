# PanePilot icon family

Three 1254 × 1254 PNG masters are kept separately:

- **`panepilot-glass.png` — the main app icon.** The full glass finish, without
  blueprint construction lines. Used by the native bundle, Dock/window fallback,
  top-left sidebar, loading screen, and favicon.
- **`panepilot-hybrid.png` — separate half-and-half artwork.** The owner's exact
  original PNG, unchanged; SHA-256
  `2e2575b43c4047544e86a709a01c6d78396928d3c9d80592596026cbd1a47041`.
- **`panepilot-blueprint.png` — separate full-blueprint artwork.** A complete
  construction-line presentation of the same mark, for use outside the app.

The glass and blueprint variants were made with built-in image editing from the
original, preserving its intended contours, palette and material treatment rather
than substituting the earlier simplified vector redraw. Their exact edit prompts
are saved in `variant-prompts.md`. They are edited completions, not pixel-identical
copies of unseen halves. Each matching `.svg` embeds its PNG; these are not vector
tracings. `panepilot-mark.svg` remains a legacy exploratory vector, not production
artwork. The masters include a dark backdrop; the glass lighting is baked in,
not alpha transparency.

Run `npm run icons:generate` on macOS to export the full-glass master at the required
app sizes. After the image-editing step, this exporter only uniformly resizes the
complete master: no cropping, added mask, color adjustment, filters, new geometry,
or small-size redraws. The hybrid and blueprint never become app inputs. It uses a
hidden, disposable Electron renderer and never launches PanePilot or its backends.
`npm run icons:check` checks the shipping master and original reference hashes,
every export hash and dimension, and all ten native macOS 16–512 point 1×/2×
representations.

`build/icon.icns` is the macOS bundle icon, `build/icon.png` is the 1024 px native
window/Dock fallback, and `build/icon-ui.png` is the 128 px sidebar/loading asset.
The SVG favicon wrappers embed the same resized image, without recoloring it.

Build and install a new app bundle to update an installed icon. Do not patch a
signed running app or clear global Finder/Dock caches as part of icon generation.
