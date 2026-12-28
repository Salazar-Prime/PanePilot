# Changelog

## 0.24.1 — 2026-12-28

This release adds file management actions to the SSH file browser.

- Right-click a regular file to **Rename…** or **Duplicate…** it within the same
  remote folder. Duplicate copies on the host without downloading the file;
  neither action replaces an existing destination.
- **Delete…** opens a confirmation showing the SSH host and full file path,
  with Cancel selected by default. Deletion is permanent and bypasses the Trash.
- These actions are unavailable for folders, symbolic links, and sudo listings.
  Files changed since listing require a folder refresh before retrying.

Tests were not run for this release.

The v0.24.1 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.24.0 — 2026-12-28

This release adds CSV/TSV table previews and uploads in the SSH file browser.

- Open CSV and TSV files in project Files as a scrollable table with filtering,
  column sorting, resizing, and selected-cell copying. Table and Source use
  matching column colors; sorting and filtering never rewrite the saved file.
  Local and SSH previews read up to 25 MiB; files over 1 MiB remain read-only.
- Drag local files into the remote browser or choose **Upload** to send them to
  the open folder. Batches accept up to 20 regular files totaling 1 GB, never
  overwrite existing entries, and are unavailable while sudo is unlocked.
- **Transfers** shows upload/download progress and cancellation. Completed uploads
  remain in place after cancellation or a later failure; folder refreshes preserve
  the current preview and navigation.

Tests were not run for this release at the maintainer's request.

The v0.24.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.23.1 — 2026-12-20

This patch makes it easier to clear notifications from the bottom status bar.

- Clear an individual **Responses ready** or **Blocked** notification with its
  checkmark, or use **Clear all** for the displayed category. Clearing does not
  open a session, send terminal input, or start or stop its backend.
- Failed acknowledgments remain visible for retry, and future alerts can still
  appear. **Working** and **Needs input** cannot be cleared from these lists.
- Keyboard focus moves to a neighboring session after clearing one notification
  and returns to **Working** when the category becomes empty.

The v0.23.1 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.23.0 — 2026-12-20

This release adds optional, folder-scoped sudo access to protected files in the
remote file browser.

- Use the shield or **Open with sudo** to unlock one absolute folder and its
  descendants for read-only listing, previews, and downloads. The filesystem root
  and symlinks cannot be unlocked. Normal project Files and SSH terminals are unaffected.
- Confirm the host and folder, then enter that host's sudo password. It is sent
  over the selected SSH connection and is not saved. The host needs `/usr/bin/sudo`,
  `/usr/bin/python3`, and a sudo policy that permits the helper without a terminal;
  passwordless sudo setup is not required.
- Lock manually with the shield, or let access lock when leaving the folder,
  closing/reloading the window, disconnecting, or after five minutes without
  elevated reads. Unfinished elevated reads and downloads are cancelled;
  completed local downloads remain available.

Elevated Markdown previews do not fetch external images. Download an elevated PDF
before printing it.

The v0.23.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.22.0 — 2026-12-15

This release introduces a redesigned LaTeX writing workspace and a separate SSH
file browser.

- Manuscript now opens directly in CodeMirror for every local and SSH project.
  The Classic editor and preview selector are removed; old editor preferences
  are ignored. Save shortcuts apply only to the active LaTeX source editor.
- Choose Quiet Desk, Proof Split, Focus, or Review. Chat, Comments, and Edits
  share a resizable inspector; Review pairs source markers with comments and
  inline edits. Proof Split reuses the displayed PDF beside the source without
  compiling or silently loading a newer PDF.
- Open **Explore remote files…** from an SSH device menu or Command-K to browse,
  preview highlighted source, Markdown, images, and PDFs, and download files in
  a separate window. This read-only browser can access folders outside the
  project that the SSH account can read; project Files remains project-bounded.
  Python 3 and batch-mode SSH authentication are required. Command-K's remote-file
  action targets the focused SSH project.

The v0.22.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.21.2 — 2026-12-10

This patch improves local Files responsiveness and protects the app window from
unexpected navigation.

- Local folder listings, file opens/previews, and downloads use asynchronous
  filesystem work so terminal output and other app requests can continue while
  they run. Existing file ordering and project-boundary checks are retained.
- The main window blocks navigation away from PanePilot, and application requests
  are accepted only from its own main-window document, not other pages or frames.
- Markdown image-map links use the same validated routing as ordinary links.
  A blocked navigation leaves terminals and PDF previews attached.

The v0.21.2 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.21.1 — 2026-12-07

This patch fixes Claude chats failing to start over SSH.

- Shortens the Claude launch command to fit tmux's command limit while retaining
  status tracking, session identity, and permission-mode settings.
- After updating the PanePilot client making the SSH connection, use **Force reload**
  on a failed new-chat tab to retry. PanePilot on the remote host does not need an update.

## 0.21.0 — 2026-12-07

This release adds a LaTeX editor preview and linked-project shortcuts, and improves
Claude chat recovery and status tracking.

- Try **LaTeX editor · Preview** in Manuscript for CodeMirror editing, project
  citation/reference suggestions, folding, and locally rendered math previews.
  Classic remains the default. **Show in PDF** navigates from either editor to
  the displayed PDF using SyncTeX; recompile once to generate its data and ensure
  `synctex` is installed on the project machine. PDF-to-source navigation is not included.
- Link LaTeX projects beneath a terminal project in the sidebar, including projects
  on other connections. These client-local shortcuts open an independent project;
  removing a link does not remove files, chats, or the linked project.
- Resume a Claude chat by its full session UUID in New terminal. Fresh chats use
  the live status footer for exact conversation identity rather than guessing
  from archive timestamps. New tmux-backed Claude launches report working,
  input-needed, finished, and failed turns through process-scoped hooks without
  editing Claude settings files. Existing chats gain hooks through Force reload.

The v0.21.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.20.3 — 2026-12-04

This release fixes LaTeX compilation for projects that use a configured PDF engine.

- Auto now respects latexmk configuration instead of forcing pdfLaTeX, including
  projects configured for LuaLaTeX or XeLaTeX.
- Project settings adds a LaTeX compiler choice: Auto, pdfLaTeX, LuaLaTeX, or
  XeLaTeX. The choice is saved on this PanePilot client and applies to Recompile
  and Auto compile for local and SSH projects. Existing projects default to Auto
  without changing manuscript files or latexmk configuration.

The v0.20.3 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.20.2 — 2026-12-04

This release fixes the app icon background and improves Files navigation and tabs.

- The macOS app icon now has a transparent outer background instead of a black
  border, while preserving the approved green glass artwork and its colors.
- In Files, Command + 1–9 opens the corresponding visible folder, file, or search
  result in the focused pane. The parent-folder row counts when present, and a
  missing entry never switches to a background terminal.
- Terminal tab menu and close buttons, and Files tab close buttons, appear on
  hover or keyboard focus without changing tab widths or shifting nearby tabs.

The v0.20.2 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.20.1 — 2026-12-03

This release adds PDF previews to the Files workspace.

- Open PDFs up to 32 MB directly from local or SSH projects, including paths
  followed from a terminal.
- Read continuously with page navigation and zoom, reload an updated file, and
  print the exact displayed snapshot through the native macOS print dialog.
- Each PDF retains its reading position during the current app window session.
  A failed reload keeps the last good document visible; Files and LaTeX previews
  maintain independent snapshots.

The v0.20.1 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.20.0 — 2026-12-02

This release introduces PanePilot's new glass app icon.

- The macOS application and installer use the glass artwork with native icon sizes
  from 16 to 1024 pixels.
- The sidebar, loading screen, and documentation favicon share the same artwork.

The v0.20.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.19.0 — 2026-11-24

This release improves SSH terminal creation and renaming, adds optional idle-chat
power saving, and makes completed Actions easier to notice.

- New terminals choose a free name with one bounded host read instead of repeated
  SSH probes. Connection failures report an error rather than silently falling
  back to a nonpersistent terminal. Renaming verifies the exact tmux identity and
  handles changes made from another PanePilot client without renaming another session.
- Optional **Power saving** pauses eligible idle local Codex and Claude backends
  after a configurable timeout while keeping a chosen minimum number open. Saved
  chats resume when reopened. Its settings also show separate resident-memory
  estimates for Electron, local tmux, and PanePilot-managed agent process trees.
- Successful project Actions show a brief **Run complete** pill above the status
  bar without interrupting typing or expanding the toolbar.

The v0.19.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.18.0 — 2026-11-22

This release makes frequently used project content easier to reopen while improving
terminal recovery and LaTeX editing.

- The app-wide **Markdown viewer** opens Markdown from the clipboard or a local file,
  keeps a searchable on-device history of the last 50 snapshots, and remembers its
  resizable reading layout. The main workspace split is also resizable and remembers
  its balance on this PanePilot client.
- **Actions** exposes the last used project action from its focused or hover popup.
  Ordinary terminals can be archived into restorable project tabs, and **Force
  reload** recreates a selected shell or agent backend in the same tab. Dormant SSH
  terminals recover on demand without creating duplicate workspace records.
- LaTeX source uses always-on autosave with asynchronous local/SSH writes, detects
  external changes without discarding drafts, and asks whether to load the disk
  version or keep the current editor version when changes overlap.

The v0.18.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.17.2 — 2026-10-29

This release reduces desktop resource use and keeps larger workspaces responsive.

- Terminal replay and output delivery use bounded buffers and parser feedback;
  remote browsing, terminal lifecycle checks, and shared Notes/Actions I/O yield
  the interface instead of waiting synchronously.
- Conversation archive parsing runs in a worker with bounded transcript retention.
  Editor models preserve unsaved drafts across project switches, while inactive
  clean models and image previews can be released. PDF previews retain their exact
  displayed snapshot in temporary storage and acquire pages near the viewport.
- The desktop package includes compiled renderer assets without duplicate library
  copies, preserving language/PDF workers, native terminal components, and licenses.

The v0.17.2 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.17.1 — 2026-10-28

This patch keeps selected project terminal and Files tab titles readable when a tab
strip becomes crowded:

- Tabs use their natural title widths while space is available. When space runs out,
  inactive titles may shorten, while the selected tab retains its complete title and
  controls.
- Exceptionally long selected titles wrap within the current pane instead of hiding
  characters. Selecting, renaming, reordering, or resizing minimally reveals the
  active tab without scrolling the surrounding workspace.

The v0.17.1 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed and not Apple-notarized. Signed Sparkle updates are available to
PanePilot v0.16.0 and newer; installation and restart always require user action.

## 0.15.0 — 2026-10-20

This release adds an explicit interactive mode for trusted project HTML and makes
transferred-file paths easier to copy:

- HTML files remain in sanitized, script-free **Static** preview by default. The new
  opt-in **Interactive** mode runs project JavaScript, loads bounded sibling assets
  from local or SSH projects, reflects the unsaved draft, and supports DOM, SVG,
  canvas, and controls with an explicit reload action.
- Interactive previews use a temporary opaque browser origin without Node, the
  preload bridge, or PanePilot APIs. Project reads are bounded and read-only, while
  external web assets, workers, subframes, forms, popups, and top navigation are
  blocked. This is browser isolation, not an operating-system network jail; use it
  only for trusted HTML. Fonts, media, and libraries that depend on `eval` are not
  supported.
- File-transfer **Copy paths** now appears in the left status area beside **YOLO
  agent** when present, while progress and counts remain on the right. Successful
  paths remain copyable after a partially failed batch.

The v0.15.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.14.0 — 2026-10-18

This release adds deeper read-only Git exploration and makes project history,
previews, and launch flows easier to navigate:

- The new Aperture timeline explores local and remote branches from their exact tips
  in a searchable horizontal commit graph. Commit nodes show a compact authored age
  with the full local time on hover; history loading stays bounded, and copying a
  full SHA remains an explicit action. The timeline is read-only for local and SSH
  projects.
- LLM Chats now groups recorded sub-agent conversations beneath their parents,
  preserves searchable agent paths, shares transcript trimming across the current
  app session, and adds previous/next user-message navigation. A contextual
  **Sub-agents** action appears for the visible linked Codex thread when descendants
  exist.
- Files now opens bounded, sandboxed static HTML previews with project-relative
  assets. Launch dialogs focus their primary input and add numbered shortcuts, and
  stale Codex queued-input alerts clear when the live footer disappears. **Important:**
  new Codex, Claude Code, and LaTeX agent launchers now start with permission bypass
  selected; uncheck **YOLO mode** or **Disable permission checks** before starting if
  you want normal approval and sandbox prompts. Login shells are unaffected.

The v0.14.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.13.0 — 2026-10-16

This release improves attention accuracy and makes the compact toolbar easier to
personalize:

- Codex terminals now surface a queued follow-up question as **Needs input** even when
  the pane title still says Working. Attached terminals update from their live screen;
  detached local or SSH panes are checked through bounded, rotating read-only captures.
- Pinned top-toolbar actions can be reordered by dragging or with Option/Alt-Left/Right. Their
  client-local order persists across restarts without changing the overflow menu.
- The obsolete Terminal/LaTeX type switcher has been removed from the top bar; project
  type remains available when creating a project, and the dangerous-mode indicator is
  now labeled **YOLO agent**.

The v0.13.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.12.0 — 2026-10-11

This release streamlines the workspace and makes terminal recovery more deliberate:

- Project tools now sit in the centered status bar, secondary commands live in one
  compact overflow menu, and frequently used actions can be pinned back to the top
  toolbar on this PanePilot client.
- Local persistent terminals and chats recover on demand after a computer restart,
  packaged builds consistently load their bundled interface, and tmux discovery
  preserves and repairs Unicode terminal names.
- Project Q&A and the separate terminal archive have been retired. Upgrading stops
  and removes PanePilot's legacy Q&A session records and saved output while preserving
  provider-owned Codex archives; deleting an ordinary terminal still requires
  confirmation and preserves provider archives.

The v0.12.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.11.0 — 2026-10-09

This release makes parallel agent work easier to monitor and adds lightweight tools
that stay out of project workflows:

- Inspect descendant Codex sub-agents in a read-only terminal grid, preview exact
  terminal screens while browsing workspace history or status lists, and navigate
  directly from separate Working, Responses ready, Needs input, and Blocked counts.
- Keep app-wide Thoughts and Checklist items in local-only Quick Notes, drop files
  directly into local or SSH Files folders, and shorten the visible start of long LLM
  Chats without changing provider archives or search indexing.
- Refined sidebar, split, Git-pane, sorting, and disclosure motion; preserved collapsed
  project state across keyboard navigation; and forwarded Codex Option reasoning
  shortcuts. Read aloud and its Google Cloud Text-to-Speech integration were removed.

The v0.11.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.10.0 — 2026-10-01

This release makes common project actions searchable and adds guarded file drops for
local and SSH terminals:

- Command-K now exposes enabled actions for the focused terminal or LaTeX writing
  chat, project, and connection alongside project navigation and global tools. Each
  result identifies its target and reuses the existing confirmation flow.
- Drop up to 20 regular files or 1 GB onto a writable terminal to insert quoted paths
  without submitting. Local paths stay in place; SSH files stream into unique,
  permission-restricted project folders with byte and file progress plus copyable
  completed paths.
- Remote drops reject symlinks, traversal, overwrite attempts, excessive concurrency,
  and stale terminal targets. Handled failures clean partial uploads, and focus or tab
  changes prevent paths from being pasted into the wrong terminal.

The v0.10.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.9.0 — 2026-09-11

This release adds fast keyboard navigation across active PanePilot workspaces:

- Command/Control-Up or Down opens client-local recent-work history for projects,
  terminal tabs, and project capabilities. Keep the modifier held to move through
  destinations, then release it to open the selection in the focused pane.
- While the switcher is open, Left or Right moves between Recent work, Project tools,
  and Project terminals. Project and capability icons, exact terminal attention
  states, removable recent entries, animated transitions, and reduced-motion support
  make the destination clear without changing manual tab or sidebar order.
- Remote terminal launches now perform tmux discovery and name-collision checks
  asynchronously, and recovered SSH terminal transports resume accepting input.

The v0.9.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.8.3 — 2026-09-02

This patch release improves responsive project switching:

- LaTeX Manuscript, an opened PDF, and the writing-chat margin remain mounted while
  switching capabilities. Cached source models restore saved or unsaved drafts
  immediately, ordinary revisits no longer rescan the manuscript, and asynchronous
  local/SSH reads keep typing and scrolling responsive.
- Project and terminal switching now use targeted renderer updates instead of
  reloading the complete project collection. Each pane keeps up to four recently
  used terminal surfaces warm and loads saved replay output only when a surface
  first attaches.
- Proof comments are shared through the project’s versioned
  `.panepilot/latex-comments.json` file for local and SSH clients. Existing
  client-local comments migrate only when that shared file does not yet exist.

The v0.8.3 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.8.2 — 2026-08-26

This release improves LaTeX editing and proofing:

- Inline Codex revisions no longer block the Monaco editor or continuously rescan
  the manuscript. PanePilot tracks the requested range, preserves unrelated typing,
  and restores each project’s source, selection, scroll position, PDF page, and zoom
  during the current renderer lifetime.
- LaTeX source now auto-saves by default after a short typing pause, with a per-project
  client-local toggle. Durable proof comments attach to verified source selections,
  stay in PanePilot’s local project database, and never invoke an agent; the Document
  Map and proofing margin can be shown independently.
- Hovering a bounded project-relative path inside `\includegraphics{...}` previews
  the referenced local or SSH image and can open the exact file in Files. Supported
  image previews now allow up to 5 MB while text previews remain capped at 1 MB.

The v0.8.2 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.8.0 — 2026-08-26

This release adds:

- Guarded inline Codex edits for selected LaTeX source. PanePilot saves and verifies
  the selection, accepts only an exact-range change, and keeps persistent editorial
  history with safe rollback when the replacement can still be located.
- A clearer LaTeX workflow with simplified writing-chat controls, explicit scope
  hierarchy, correct escaped-percent highlighting, and one native macOS print job
  for the complete PDF snapshot currently displayed.
- A persisted, keyboard-accessible project-sidebar width and local discovery of
  tagged tmux sessions created by another PanePilot client, matching the existing
  cross-client SSH behavior.

Inline edits require the Codex CLI to be installed and authenticated on the local or
SSH project machine.

The v0.8.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.7.2 — 2026-08-24

This patch release improves long-running LaTeX and terminal workflows:

- Previously loaded LaTeX projects reopen from a renderer-lifetime cache while
  their manuscript maps refresh in the background. Manuscript and PDF Preview now
  share one persistent writing-chat margin whose visibility and width are saved per
  project.
- Project-scoped Auto compile is available in PDF Preview. It is off by default and,
  when enabled, detects bounded `.tex` metadata changes on the local or SSH project
  machine before running the existing `latexmk` compile path.
- Closed terminal sessions no longer leak macOS kqueue, slave PTY, or low-numbered
  file descriptors, preventing a long-running PanePilot process from eventually
  failing to launch new terminals.

The v0.7.2 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.7.1 — 2026-08-24

This patch release fixes the LaTeX workflow:

- LaTeX chats now preserve their project or section scope and Ask/Edit mode before
  tmux launch. Remote discovery also repairs stale generic metadata instead of
  replacing richer local attachment details.
- PDF preview now uses a continuous, lazily rendered page stack and remembers its
  tab, page, zoom, and scroll position while switching projects or capabilities and
  after reload or recompile.
- A bounded Recompile action runs the existing `latexmk` installation on the local
  or SSH project machine, then reloads the PDF without returning to page one.

The v0.7.1 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.7.0 — 2026-08-24

This release adds:

- Existing-folder and new-folder project creation for local and SSH connections. The
  unified SSH browser supports editable canonical paths, inline folder creation,
  fuzzy filtering, and keyboard completion/navigation without speculative remote
  requests. New LaTeX folders receive a minimal configured main file.
- Sanitized GitHub-style Preview/Source modes for project Notes, exact provider
  session-ID copying in LLM Chats, and a Local repository state for Git projects
  without an `origin` remote.
- Safer lifecycle and migration behavior: project archiving stops every exact live
  ordinary or capability-owned session before archiving, legacy project deletion
  cascades are repaired, shortcut gestures target only the focused terminal, and
  terminal file links exclude trailing prose punctuation.

The v0.7.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It is
ad-hoc signed, not Apple-notarized, and has no automatic update channel. PanePilot
Remote remains source-only in this release.

## 0.6.0 — 2026-08-14

This release adds:

- Sanitized GitHub-style Markdown previews with Preview/Source modes, rendered
  unsaved drafts, project-bounded relative links and images, and syntax highlighting.
- File and folder creation, rename, download, and copy-path actions for local and SSH
  projects, with collision, traversal, overwrite, and symlink safeguards.
- Project-scoped Quick Codex chats that use persistent tmux sessions while staying
  separate from ordinary terminal tabs.
- Same-connection terminal transfer between active projects, including live tmux
  metadata retagging before durable project ownership changes.
- Client-local whole-interface scaling at 90%, 100%, 110%, and 125%, with toolbar and
  keyboard controls and a first-run 110% default.
- Read-only Public, Private, Internal, or Unknown GitHub visibility in the Repository
  action using the authenticated GitHub CLI with a public API fallback.
- Continuous Git-pane scrolling with bounded automatic history pagination and a
  manual fallback.

The v0.6.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It remains
unsigned and unnotarized. PanePilot Remote remains source-only in this release.

## 0.5.0 — 2026-08-11

This release adds:

- A read-only Git status and history pane for local and SSH projects, with grouped
  working-tree changes, conflicts, staging state, upstream ahead/behind counts,
  stashes, and a bounded all-branch commit graph.
- A toolbar Git indicator that summarizes repository state without taking Git locks
  or modifying the project repository.
- A privacy-oriented output policy for Codex terminals: raw terminal output stays in
  a bounded application-lifetime replay buffer instead of being continuously saved
  to SQLite. Exact provider thread IDs and Codex's own archive remain the durable
  recovery source; other terminal profiles retain saved-output behavior.

The v0.5.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It remains
unsigned and unnotarized. PanePilot Remote remains source-only in this release.

## 0.4.0 — 2026-08-10

This release adds:

- Project-scoped rclone Google Drive destinations, authoritative local/SSH file
  uploads, and explicit creation, copying, and revocation of public file links.
- Google Neural2 read-aloud controls with concise and verbatim modes, local monthly
  usage limits, and Application Default Credentials support.
- Built-in LaTeX PDF preview, printing, and Finder reveal actions.
- Focused project keyboard navigation, KeyTips, split-pane swapping, client-local
  project sorting, custom project icons, and drag-ordered terminal tabs.
- Force reload for Codex and Claude tabs, exact-session recovery improvements, local
  tmux restoration after reboot, safer clipboard handling, and login-shell PATH
  resolution for agent launches.
- PanePilot Remote 0.1.1 source with optional Android Keystore-backed password
  storage and broader tmux delimiter compatibility.

The v0.4.0 desktop build supports Apple silicon Macs on macOS 12 or newer. It remains
unsigned and unnotarized. PanePilot Remote remains source-only in this release.

## 0.2.0-rc.1 — 2026-07-24

This release candidate adds:

- Cross-laptop discovery of PanePilot-owned remote tmux sessions without a remote
  daemon.
- Automatic remote tmux reattachment after SSH loss or laptop wake, with retry and
  offline states in the terminal workspace.
- Codex lifecycle snapshots sourced from `run-state` and `task-progress`.
- Editable project Actions that run shell commands in fresh ephemeral tmux sessions
  and retain the latest output.
- One persistent, tmux-backed Codex Q&A workspace per project.
- Distinct icons for Codex, Claude Code, login-shell, and custom terminal profiles.
- Files workspace state that survives switching between project tabs for the lifetime
  of the renderer.
- Restored file-browser scrolling.

The v0.2.0-rc.1 build supports Apple silicon Macs on macOS 12 or newer. It remains
unsigned and unnotarized.

## 0.1.0 — 2026-07-24

PanePilot's first preview release introduces:

- Local and SSH-backed terminal projects with persistent tmux sessions.
- Codex, Claude Code, login-shell, and custom-command launch profiles.
- Agent lifecycle and attention states with terminal response input.
- Read-only, searchable Codex and Claude conversation history.
- Bounded local and remote file browsing, previewing, and editing.
- Reversible project and terminal archives, terminal pinning, and saved output.
- Explicit loopback-only SSH port forwards.
- Section-aware LaTeX projects with scoped Ask/Edit chats and source-change review.

The v0.1.0 downloadable build supports Apple silicon Macs on macOS 12 or newer. It is
an unsigned, unnotarized preview.
