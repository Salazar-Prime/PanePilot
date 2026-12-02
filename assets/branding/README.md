# PanePilot Command P

The selected application icon is **hybrid**: mint glass on the left and forest-green
construction lines on the right. The complete family is retained here:

- `panepilot-glass.svg` / `.png`: clean glass presentation.
- `panepilot-hybrid.svg` / `.png`: selected half-glass, half-blueprint icon.
- `panepilot-blueprint.svg` / `.png`: full construction-line presentation.
- `panepilot-mark.svg`: outlined, unlit foreground for further vector editing or Icon Composer.

Every variant shares measured 1024-unit geometry. The stem and the top, right, and
bottom bowl bands are 80 units wide. Concentric bowl corners use radii 136 and 56.
The rounded branch junction and stem cap retain the same contour in every variant.

Run `npm run icons:generate` on macOS to regenerate the family from
`scripts/generate-app-icons.mjs`; no image-generation service is needed. Run
`npm run icons:check` to verify source/export hashes, dimensions, geometry, and the
ten native macOS representations. The generator renders only synthetic SVG artwork
in a hidden, temporary Electron profile and never launches PanePilot or its backends.

`build/icon.icns` is the explicit macOS bundle icon. `build/icon.png` is its 1024 px
RGBA export, and `build/icon-ui.png` is a 128 px export with detail designed for a
32-point UI control. The iconset includes all standard 16–512 point 1x/2x images.
Fine construction grids are omitted below 128 points; the P and amber cursor remain.
The canvas outside the squircle is transparent, without a black rectangular matte.

The UI, loading view, native package, and favicon use generated assets from this
family. The glass shading is a flattened presentation for Electron's classic ICNS
distribution. The unlit foreground remains available for a future layered Icon
Composer asset; blueprint diagrams are design artwork, not Apple certification.

Build and install a new app bundle to update an existing installed icon. Replacing
resources inside an already signed installed app breaks its resource seal; do not
patch a running bundle or clear global Finder/Dock caches as part of icon generation.
