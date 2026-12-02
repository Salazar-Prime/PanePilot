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

The initial completions were image-edited from the original; their prompts are
saved in `variant-prompts.md`. The production glass master then received the
owner-requested **deterministic pixel correction**, not another AI redraw:

- It copies the original hybrid's shared left-side pixels exactly, except for two
  small technical annotations and a narrow blend next to the old center seam.
- The existing right-side pixels receive bounded, separate mint/forest color
  curves fitted from the overlap, with a smooth continuation of local lighting.
  Their positions and contours are not resampled or redrawn.
- The original hybrid and the standalone blueprint remain byte-for-byte unchanged.

`color-match.json` records the exact-pixel proof and seven color-sample regions,
all with zero copied-channel difference. This is an exact match in the copied
regions, not a claim that an unseen original right glass half exists. The pre-match
completion is retained internally under `sources/` for reproducibility.

Each matching `.svg` embeds its PNG; these are not vector tracings.
`panepilot-mark.svg` remains a legacy exploratory vector, not production artwork.
The masters include a dark backdrop; the glass lighting is baked in, not alpha
transparency.

Run `npm run icons:match` on macOS to repeat the deterministic correction and export
the app sizes. `npm run icons:generate` only re-exports the current full-glass master.
After the master is prepared, this exporter only uniformly resizes the
complete master: no cropping, added mask, color adjustment, filters, new geometry,
or small-size redraws. Only the full-glass variant is used in the app. It uses a
hidden, disposable Electron renderer and never launches PanePilot or its backends.
`npm run icons:check` checks the copied pixels and color regions, the master and
original reference hashes, every export hash/dimension, and all ten native macOS
16–512 point 1×/2× representations. `node scripts/match-icon-glass.mjs --check`
checks only the pixel match and also works outside macOS.

`build/icon.icns` is the macOS bundle icon, `build/icon.png` is the 1024 px native
window/Dock fallback, and `build/icon-ui.png` is the 128 px sidebar/loading asset.
The SVG favicon wrappers embed the same resized image, without recoloring it.

Build and install a new app bundle to update an installed icon. Do not patch a
signed running app or clear global Finder/Dock caches as part of icon generation.
