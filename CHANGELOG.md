## v1.1.1 — 2026-12-14

### Features
- Side-by-side now compares up to 3 images; a "+" opens a film strip of the grid's images to add one, and hides once 3 are in
- Hovering an image in side-by-side shows an × to remove it (removing one of two returns to single view) and a swap button that opens the film strip to replace it; picking another image already in the compare swaps their places
- "View Metadata" in the tile right-click menu opens the image with its prompt drawer
- Prompt drawer shows ComfyUI generation parameters as pills

### Bug Fixes
- Side-by-side images no longer sit under the window title-bar strip in the desktop app
- Prompt drawer can no longer appear over a side-by-side compare
- Auto-columns never drop below 2 for multiple items

**Implementation:** index.html
