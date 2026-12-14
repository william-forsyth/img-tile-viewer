# img-tile-viewer

Local, offline media viewer that displays multiple images and videos in a margin-less tile grid. Desktop only. Never hosted online.

## Quick Start

Two ways to run, both offline:

1. **Browser** — open `index.html` directly in any modern browser. No server, no build, no install. All Electron-specific code is feature-detected behind `if (window.electronAPI)`, so the file still works standalone.
2. **Desktop app** — `npm install` once, then `npm start` to launch the Electron build (frameless window pinnable to the taskbar). See [Desktop App (Electron)](#desktop-app-electron).

## Architecture

The UI is a **single self-contained `index.html`** with inline CSS and JS. The viewer logic itself has **zero runtime dependencies** — no CDNs, no web fonts, no icon libraries, no JS frameworks. This is a hard constraint and must stay true: anything bundled into the shipped app is the Electron runtime only, never a web library inside `index.html`.

Dropped/selected files are loaded via `URL.createObjectURL()`. **Media is never copied into the project folder** — it is referenced directly from the user's filesystem.

Three URL schemes are in play, depending on where the file came from (`sidebarFileUrl()` picks between the last two):

| Source | Scheme | Why |
|---|---|---|
| Drag-drop / file picker | `blob:` | `URL.createObjectURL(File)` |
| Sidebar folder — **image** | `local-file://` | Custom `protocol.handle` in `main.js`, `?v=<mtimeMs>` busts Chromium's cache on same-name swaps |
| Sidebar folder — **video** | `file://` | Chromium's media pipeline rejects custom schemes — see [Gotchas](#gotchas) |

### Electron wrapper (desktop app)

`index.html` is wrapped in Electron so it can ship as a standalone Windows `.exe` (no third-party browser needed — Electron bundles its own Chromium). The wrapper is thin:

| File | Role |
|---|---|
| `main.js` | Main process: creates the frameless `BrowserWindow`, registers `window:*`, `folder:*` and `file:*` IPC handlers (including `file:trash` / `folder:trash`, which move media and folders to the Recycle Bin via `shell.trashItem` and validate the target first), serves the custom `local-file://` scheme via `protocol.handle`, lists folder media through `listMediaDir()`, persists window size/position to a JSON file in `app.getPath('userData')`, suppresses the default menu |
| `preload.js` | Exposes a minimal `window.electronAPI` (minimize/maximize/close/fullscreen + maximize/fullscreen change callbacks) via `contextBridge`. `contextIsolation: true`, `nodeIntegration: false` |
| `package.json` | Electron + electron-builder devDeps, `start`/`build` scripts, NSIS installer build target |
| `scripts/launch.js` | Dev launcher for `npm start` — spawns Electron with `ELECTRON_RUN_AS_NODE` stripped (see [Gotchas](#gotchas)) |
| `scripts/gen-icon.js` | One-shot generator for `assets/icon.ico` (3×2 tile-grid motif). Already run; kept for reproducibility |
| `assets/icon.ico` | App icon (taskbar, Alt+Tab, window) |

The `index.html` ↔ main-process boundary is IPC only. The renderer never touches Node. Window-chrome markup/CSS/JS lives inline in `index.html` like everything else, guarded by `if (window.electronAPI)`.

## Constraints

- **Offline only** — no network requests, no external resources
- **Dark theme** — matte dark background (#0e0e0e), muted controls
- **Desktop optimised** — no mobile/touch considerations
- **No web libraries** — no fonts, icons, or JS frameworks from the web
- **Font stack**: `"SF Mono", "Cascadia Code", "Fira Code", "JetBrains Mono", "Consolas", monospace` (system-installed only)

### Supported formats

- **Images**: `.jpg .jpeg .png .gif .webp .bmp .svg .avif`
- **Video**: `.mp4 .m4v .mov .webm`

Only containers Chromium actually decodes are listed. Deliberately excluded, verified with `canPlayType()`: `.mkv`/`.avi` (no demuxer) and `.ogv` (Theora was removed in Chrome 123). Listing an undecodable format produces a tile that can never play, so **check `canPlayType()` before adding one**. `.mov` and `.m4v` work by content sniffing even though `video/quicktime` reports unsupported.

Extension lists live in two places that can't share a constant across the process boundary — keep them in sync: `VIDEO_EXTS`/`MEDIA_EXTS` in `main.js`, and `videoExts`/`mediaExts` in `index.html`.

## UI States

### 1. Drop Zone (initial)
Full-screen dark canvas with a centered dashed-border box. Accepts drag-and-drop or click-to-browse. Transitions to grid view once media is loaded.

### 2. Media Grid (viewing)
- CSS Grid fills the viewport with a margin-less tile layout
- Media uses `object-fit: contain` — no cropping, aspect ratios preserved
- Grid is centered with `position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%)`
- Row heights are computed from aspect ratios via `fitGrid()` so rows pack tightly with letterboxing only above/below the entire grid
- Additional files can be dropped onto the grid at any time
- **Right-click a tile** for the tile context menu (*View Side-by-Side…*, *View Metadata*, *Delete to Recycle Bin*). It shares the `#context-menu` element and `showContextMenu()` with the sidebar tree; both are driven by item tables (`TILE_CTX_ITEMS`, `SIDEBAR_CTX_ITEMS`) where each entry can carry an optional `show(arg)` predicate, so a new action is a one-line append
- **Every tile is an `<img>`, video included** — a video tile shows a poster frame extracted by `makeVideoThumb()` (seek a hidden `<video>`, draw to canvas, encode webp). Keeping tiles uniform is what lets `fitGrid()` stay `naturalWidth`-based with no video branch. Video tiles get `.tile.video`, whose `::after` draws the ▶ play badge.

### 3. Focus View (single item)
Clicking a tile opens `#focus-overlay`, which holds both `#focus-img` and `#focus-video`; `openFocus()` shows one and hides the other based on file type (`.video` class on the overlay). `←`/`→` navigate, Esc / × / backdrop-click close.

For video:
- Uses **native `<video controls>`** — play/pause, scrub, volume, fullscreen. No custom control bar; this is the deliberate zero-dependency choice
- Autoplays with sound on open (the opening click is the user activation Chromium requires)
- `Space` toggles play/pause regardless of which element holds DOM focus
- Zoom/pan is **disabled** — the wheel and pan-drag handlers early-return via `focusIsVideo()`, since dragging would fight the scrubber
- The prompt (✎) button is hidden — the drawer reads the whole file over IPC hunting PNG text chunks, which is a pointless large read on a video
- Playback stops **immediately** on close/navigate, before the 180 ms fade; `releaseFocusVideo()` then clears `src` and calls `load()` to drop the decoder

### 3b. Side-by-Side View (2–3 images)
*View Side-by-Side…* arms pick mode (`#grid.picking`: the grid dims, the cursor becomes a crosshair and `#pick-hint` shows). The next tile click supplies the partner, and `openSplit()` reuses `#focus-overlay` with a `.split` class. The compare set is `splitItems`, which holds imgData **objects** rather than indices, because `images[]` re-indexes on render/delete. Slots are `#focus-img`, `#focus-img-b` and `#focus-img-c`. `layoutSplit()` gives every image one shared height, `min(H, W / Σaspect)`, so they pack edge to edge with no gap. A `ResizeObserver` on the overlay re-runs it.

A round `#split-add` **+** on the right shows on mouse move, using the same 2 s timer as the nav arrows, and is hidden (`.split-full`) once 3 images are in. It opens `#film-strip`, a bottom strip listing the grid's non-video images, in **add mode**: thumbs already in the compare are outlined and locked, and clicking another appends it.

Hovering an image shows two per-slot buttons, positioned by `placeSlotBtns()` from the slot's offsets: an **×** top-centre (`#split-remove`) and a **swap** bottom-centre (`#split-swap`, the `--icon-swap` SVG data-URI used as a CSS mask). × removes that image; removing one of two drops to normal single focus on the survivor. Swap sets `swapSlot` and opens the strip in **swap mode**: the outgoing image dims with the swap icon pinned mid-image (`.swapping`), and its thumb is wrapped in `span.swap-out`, which badges it with the same icon. Clicking a thumb replaces that slot; clicking another compare image trades the two places, so swap doubles as reordering. The strip auto-closes after each click. Esc, × and a backdrop click close only the strip, and `closeFilmStrip()` is what clears swap state. **Images only** — the overlay holds a single `<video>`, and a second decoder courts the exhaustion trap in [Gotchas](#gotchas). Zoom/pan, the nav arrows and the prompt button are all off, the prompt drawer is forced hidden by CSS (`#focus-overlay.split #prompt-drawer`), and any re-render cancels pick mode because the picked index would no longer line up.

In Electron (not fullscreen) the split overlay gets `padding-top: 32px` so the row clears the window-chrome strip; without it the top of each image, and the × buttons with it, sat under `#drag-strip`. `layoutSplit()` subtracts that padding from the available height, so keep the two in step.

### 4. Controls Overlay
Appears on mouse movement, fades out after ~2 seconds of inactivity. Stays visible while hovered.

| Control | Position | Action |
|---------|----------|--------|
| **x** | Top-right | Clear all media, return to drop zone |
| **+** | Top-left | Open file picker to add more media |
| **Slider** | Bottom-center | Adjust columns per row (1–10) |
| **Esc** | Keyboard | Close the confirm modal / context menu / pick mode / film strip, else close focus view, else clear all |

### 4b. Toast (bottom-right)
`showToast(message, onUndo)` drives `#toast`. With an undo callback it stays until resolved and `#toast-bar` drains via a CSS keyframe; without one it's a plain notice that self-hides. Only used for deletes so far.

### 5. Window Chrome (Electron only)
A frameless-window drag strip (`#drag-strip`) with custom min/maximize/close buttons (`#win-controls`), hidden when running in a plain browser. `F11` toggles fullscreen and shows a brief fading hint; window chrome hides in fullscreen. The maximize glyph swaps between `□`/`❐` via the `onMaximizeChange` callback.

## Grid Layout Rules

Auto-column logic (`defaultColumns`):
- 1 item = 1 column
- 2+ items = `ceil(n / 2)` columns, min 2, capped at 10

The slider overrides auto-columns when adjusted. Clearing resets to auto.

Row heights are aspect-ratio-aware: `fitGrid()` waits for all tile images to load, computes the minimum aspect ratio per row, sizes rows so the most-portrait item in each row fills its cell height, then scales the whole grid down if it exceeds the viewport. Because video tiles are poster `<img>`s, videos participate in this at their true aspect ratio with no special-casing.

## Code Conventions

- All JS is wrapped in an IIFE — no globals
- CSS custom properties defined in `:root` for theming
- Items sorted by natural filename order on add (`localeCompare` with `numeric: true`)
- Controls use `backdrop-filter: blur(12px)` with semi-transparent backgrounds
- Grid rebuilds DOM on every render (item count is small, simplicity over optimisation)
- **Media type is decided by file extension, not MIME.** Sidebar entries use a fake file object (`makeSidebarFile()`) that has a `name` but no `type`, and real `.mov`/`.m4v` drops often arrive with an empty `type`. `isVideo(name)` / `isVideoItem(imgData)` are the single source of truth
- Thumbnails funnel through `makeThumb()`, which branches by type and shares `canvasThumb()`. It returns the original URL as a fallback for images, but **`null`** for a video that won't posterise — never the original, since that would put a `.mp4` in an `<img src>`. A `null` sets `thumbFailed`, which keeps the item out of the `ensureThumbs()` queue so it isn't retried forever (an mtime change still re-queues it via `thumbStale`)

## Desktop App (Electron)

### Develop / run
```
npm install      # once
npm start        # launches the Electron app (via scripts/launch.js)
```
`npm start` goes through `scripts/launch.js`, **not** `electron .` directly — that launcher is what makes startup reliable (see [Gotchas](#gotchas)).

### Build a distributable
```
npm run build    # → dist/img-viewer-setup.exe
```
`npm run build` is a two-step chain defined by the `scripts` in `package.json`:

1. **`prebuild`** (`node scripts/prepare-wincodesign.js`) runs automatically first — npm fires any `pre<name>` script before `<name>`. It pre-seeds the winCodeSign cache so electron-builder doesn't hit the symlink-privilege failure (see [Gotchas](#gotchas)).
2. **`build`** (`electron-builder --win`) then reads the `build` config in `package.json`, bundles the `build.files` (`index.html`, `main.js`, `preload.js`, `assets/**`) plus the Electron runtime, and emits the configured `win.target`.

The target is **NSIS** (`build.win.target: ["nsis"]`, configured under `build.nsis`). Produces one artifact in `dist/` (gitignored):
- **NSIS installer** `img-viewer-setup.exe` — a one-click, per-user installer. Running it installs the app to `%LOCALAPPDATA%\Programs\img-viewer\img-viewer.exe` (a fixed path) and creates Start Menu + desktop shortcuts. Pin to the taskbar from the running app or a shortcut — it stays valid across launches.

> **Build process changed (portable → NSIS).** This used to build a single self-extracting `img-viewer.exe` (`win.target: ["portable"]`). That target unpacked to a *different temp folder on every launch*, so pinning the running app captured a temp path that was gone by the next launch — breaking the pin with "the item this shortcut refers to has been changed or moved." We switched to an NSIS installer, which installs to a stable location (what taskbar pinning needs). Net effect on workflow: the build now emits an **installer** you run once (and re-run to update), not a portable exe you copy around. `npm start` / dev iteration is unchanged.

### Updating the app (it's no longer just an HTML file)
The shipped `.exe` embeds a **copy** of `index.html` taken at build time. Editing `index.html` does **not** update an already-running copy of the app. To roll out a change:

1. Edit `index.html` (and/or `main.js`/`preload.js`).
2. **Bump `version` in `package.json`.** NSIS uses the version to recognise the run as an upgrade rather than a fresh install. It mostly works if you forget, but bumping is the clean path and avoids edge cases where the installer decides nothing changed.
3. `npm run build`.
4. **Quit the app first**, then run the freshly built `img-viewer-setup.exe`. It overwrites the installed copy in place at `%LOCALAPPDATA%\Programs\img-viewer\`; existing taskbar pins and shortcuts keep working. If `img-viewer.exe` is still running, Windows can't replace the file in place and the install will fail or prompt.

For quick iteration during development, just use `npm start` — it loads `index.html` live from disk, so no rebuild is needed to see changes (restart the app to pick them up). Rebuild only when you need a new installer.

When changing `main.js`/`preload.js`/`package.json`, also confirm they're listed in the electron-builder `build.files` array in `package.json` or they won't be bundled.

## Gotchas

- **`ELECTRON_RUN_AS_NODE` breaks `npm start`.** If this env var is set in the shell (it is on the dev's machine), the `electron` binary runs as plain Node, so `require('electron')` returns the binary *path string* instead of the API — `app`/`BrowserWindow` come back `undefined` and the app crashes with `Cannot read properties of undefined (reading 'whenReady')`. **This cannot be fixed inside `main.js`** (by then Electron has already booted as Node with no GUI). `scripts/launch.js` is the fix: it spawns Electron with the var stripped. Always launch via `npm start`, never `electron .` directly. If `npm run build` ever misbehaves the same way, apply the same env strip.
- **Renderer has no Node.** `contextIsolation: true` / `nodeIntegration: false`. The renderer can only reach the main process through the `electronAPI` surface in `preload.js`; add new IPC there, don't expose Node.
- **Keep `index.html` dependency-free.** The zero-web-library rule still holds for the renderer. Electron/electron-builder are dev/runtime wrappers; never pull a web font, icon set, or JS framework into `index.html`.
- **Browser fallback must keep working.** Every Electron call in `index.html` is guarded by `if (window.electronAPI)` — preserve that so the file still opens standalone in a browser. Test both modes after UI changes.
- **Video cannot use the `local-file://` protocol handler.** Chromium's media pipeline refuses custom schemes outright: a `<video>` pointed at `local-file://…` fails with `MEDIA_ERR_SRC_NOT_SUPPORTED` (error code 4) no matter what the handler returns. Adding `Accept-Ranges`/206 range support does **not** help, and neither does `protocol.registerSchemesAsPrivileged({ stream: true })` — both were tried and both still fail. Sidebar videos therefore use plain `file://` URLs, which Chromium's built-in handler serves with ranged, seekable reads (a deep seek into a 27 MB file lands in ~40 ms) and same-origin canvas access for poster extraction. **Don't "unify" the two schemes** — routing video back through `local-file://` breaks playback entirely. Images stay on `local-file://`; only `sidebarFileUrl()` knows the difference.
- **Testing video is easy to get wrong.** Two traps hit during development: (1) a very short clip finishes during the test and reads as "autoplay didn't work" — use a clip of several seconds; (2) repeated test runs in one long-lived browser session exhaust media decoders and every subsequent video stalls at `readyState 0` with no error — restart the browser before concluding anything is broken.
- **Deleting an image doesn't delete it yet.** Windows exposes no restore-from-Recycle-Bin API and Electron wraps none, so **undo delays the trash rather than reversing it**: `deleteImage()` pulls the item out of `images[]` and renders it away immediately, and `shell.trashItem()` only fires when the 6 s grace window closes. The file is therefore still on disk while the toast is up. Two consequences to keep intact: (1) the grace window is force-committed in `openFolder()` (awaited, so the trash lands before the re-list — this also covers the refresh button), `clearAll()` and a `beforeunload` listener, so it can't outlive the session; (2) `pendingPaths` must be checked in the add-loop of `handleFolderChanged()`, or any unrelated change in the watched folder re-adds the tile the user just deleted — the path is gone from `images[]` but still on disk, so it reads as brand new.
- **Unwatch a folder before trashing it.** `fs.watch` holds a directory handle, so `deleteFolder()` unwatches the folder and its expanded descendants before calling `folder:trash`. On failure the folder is left collapsed; re-expand to restore the watcher.
- **Use `isInside(child, parent)` for path containment**, not bare `startsWith` — that matched `C:bc` against `C:b`. It normalises separators and compares on a trailing `/`.
- **Window-state persistence is best-effort.** `main.js` writes bounds to `userData/window-state.json` on resize/move (skipped while maximized/fullscreen). A corrupt file falls back to defaults silently.
- **`npm run build` winCodeSign symlink failure.** electron-builder downloads `winCodeSign-2.6.0.7z` and extracts it with 7-Zip's `-snld` flag, which tries to create the archive's two macOS `.dylib` symlinks as real Windows symlinks — that needs the symlink-create privilege (admin or Developer Mode), which the dev machine lacks, so the build aborts with `Cannot create symbolic link : A required privilege is not held by the client`. Fix: `scripts/prepare-wincodesign.js` (run automatically by `npm run build` via the npm `prebuild` hook) pre-seeds `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0\` by extracting the archive *without* `-snld` (and skipping the unused `darwin/` folder), so electron-builder gets a cache hit and never runs the failing extraction. It's idempotent — re-running the build re-uses the seeded cache. Alternative one-time fix: enable Windows Developer Mode (Settings → System → For developers), which grants the privilege.

## Design Guidelines

When making UI changes, use the frontend design skill:
`C:\Users\wfors\.claude\skills\frontend-design.skill`

Key principles from the skill:
- Bold aesthetic direction — industrial-minimal dark tool
- No generic AI aesthetics (no Inter, no purple gradients)
- CSS-only animations preferred
- Commit to the dark, utilitarian tone

## Handover Procedure

When asked to hand over work to another agent, create a handover document in `docs/handovers/` with the format `YYYY-MM-DD-brief-description.md`.

**Handover to Senior Agent** (usually Claude Opus)
- Document the specific problem encountered
- List all approaches tried and their results
- Provide your hypothesis for resolution
- Include current branch state, relevant errors, and reproduction steps
- Assume the senior agent is unfamiliar with the context and needs to ramp up quickly

**Handover to Junior Agent** (usually Claude Haiku or Sonnet)
- Treat as offloading non-critical grunt work for a cheaper resource
- Clearly delineate the discrete task(s) to complete
- Provide context on what's already done and why
- List acceptance criteria or definition of done
- Include any blockers or gotchas learned so far

**Handover to Peer** (same model, next shift)
- Treat like handing off to the next shift the next day
- Summarize progress made and current state
- List next steps in order of priority
- Document any decisions made and their rationale
- Include fresh perspective notes if something seemed off

## PR Review Workflow

When asked to review an open PR:

1. List open PRs: `gh pr list --state open --json number,title,labels`
2. Filter for PRs that are **unlabeled** or have the `changes-made` label (skip `needs-changes` and `approved`)
3. For each PR to review:
   - Fetch metadata: `gh pr view <number> --json title,body,files,commits`
   - Fetch the diff: `gh pr diff <number>`
   - Read any existing review comments: `gh pr view <number> --comments`
4. Post a structured review comment via `gh pr comment <number> --body "..."` with:
   - **Summary** — one sentence on what the PR does
   - **Findings** — numbered list of issues, concerns, or questions (omit section if none)
   - **Recommendations** — numbered list of suggested changes (omit section if none)
   - **Verdict** — `Approved` or `Changes requested`
5. Apply a label based on verdict:
   - `Approved` → `gh pr edit <number> --add-label approved`
   - `Changes requested` → `gh pr edit <number> --add-label needs-changes`

**PR label reference:** `needs-changes` = review found issues | `changes-made` = feedback actioned, ready for re-review | `approved` = signed off, ready to merge

## PR Cleanup Workflow

When asked to action PR review comments:

1. List open PRs with `needs-changes` label: `gh pr list --state open --label needs-changes --json number,title`
2. For each PR:
   - Check out the branch: `gh pr checkout <number>`
   - Read the full review comment thread: `gh pr view <number> --comments`
   - Action each finding from the review comment (make code changes, verify with lint/build)
   - If the build passes, push to `dev`: `git push origin dev`
   - Post a follow-up comment via `gh pr comment <number> --body "..."` with:
     - **Changes made** — bulleted list of what was addressed, mapped to original finding numbers
     - Closing line: "Ready for re-review."
   - Swap labels: `gh pr edit <number> --remove-label needs-changes --add-label changes-made`