# PanePilot Agent Guide

This document is the durable product and engineering handoff for PanePilot (the package is still named `project-console`). Read it before changing the application. It records the core product decisions made with the owner, the current implementation, important invariants, and the intended path for adding project types beyond terminals.

## Product purpose

PanePilot is a desktop control center for projects that are worked on by people and LLM agents. It should answer, at a glance:

- What projects exist locally and on each SSH host?
- Which agents are working, waiting, finished with a response, or blocked?
- Which terminal or conversation needs the user's attention?
- What did Codex or Claude previously say and what did the user answer?
- Which files and GitHub repository belong to a project?

The application is intentionally a single desktop UI:

- A compact top bar for project identity and global actions; secondary actions live in its overflow menu, and selected actions can be pinned and reordered on the bar.
- A toggleable left sidebar for connections, projects, terminals, and attention state.
- A type-specific main workspace.
- A fixed-height bottom status bar for focused-project tool navigation and cross-project agent counts.

The current implementation supports terminal projects and section-aware LaTeX projects. General writing projects were part of the original vision but are deliberately not implemented yet.

## Confirmed product decisions

These are owner-approved decisions and should be treated as product invariants unless explicitly changed:

1. A project has a stable identity independent of its display name.
2. A terminal project is tied to one folder and one connection.
3. A connection is either the local machine or an SSH alias imported from `~/.ssh/config`.
4. Projects are grouped by connection in the sidebar.
5. Subprojects are not part of the product. Legacy `parent_id` values are flattened during database migration.
6. A project may have multiple terminal sessions.
7. Terminals appear both as tabs in the main workspace and as direct-jump items under their project in the sidebar.
8. Persistent terminals use tmux when available. A plain PTY is the fallback.
9. User-created terminal launch profiles are login shell, Codex, and Claude Code. Reusable custom commands are project Actions, not ordinary terminal tabs.
10. Dangerous permission bypass is per agent terminal and visibly marked. New Codex, Claude, and LaTeX chat launchers show its checkbox checked by default, but it can be unchecked for each launch; login shells never receive it. Enabling or resuming it does not show an additional confirmation prompt, and it must never become a hidden global preference.
11. Terminal rename is non-destructive. Detaching an ordinary terminal leaves its tmux session running. Confirmed terminal archiving stops its exact backend and keeps a project-scoped, restorable tab; deletion instead removes PanePilot's saved output after closing the exact backend when necessary.
12. Deleting a terminal does not delete the provider's Codex or Claude conversation archive.
13. Local Codex and Claude archives are indexed read-only and are searchable across full message text.
14. File-looking terminal output should be clickable. Files can also be browsed and previewed in the UI.
15. A GitHub repository action is available when a Git remote can be discovered.
16. Remote Codex lifecycle recovery uses the tmux pane title configured with `activity`, `run-state`, and `task-progress`. Tmux is the shared current-state snapshot across laptops; PanePilot does not maintain a remote lifecycle spool.
17. A persistent terminal's PanePilot name and tmux session name are identical. Names must be tmux-safe and unique on that connection. Local and SSH discovery must invoke tmux with `-u` so emoji and other Unicode names survive launches without a UTF-8 locale; discovery repairs previously substituted names from the live session matched by stable terminal UUID.
18. Terminal pinning is persisted. In the main terminal strip, pinned tabs always form the leftmost group; within the pinned and unpinned groups, tab order is renderer-local, persisted per project, and changed by direct drag-and-drop rather than a sort menu.
19. Confirmed project archiving stops every exact live terminal and capability-chat backend first, including detached or hidden tmux sessions, while preserving terminal records, saved output, and provider archives. The project is archived only after every stop succeeds. Archived projects have a separate library view and do not contribute to live status counts.
20. SSH port forwards are explicit, bind to `127.0.0.1`, use `ExitOnForwardFailure`, and stop when PanePilot exits.
21. A new Codex terminal exposes Codex's `thread-id` in its tmux pane title. PanePilot resolves that collision-resistant title reference against the project-scoped Codex archive, stores the full provider thread ID in SQLite, and mirrors it into live tmux metadata. PanePilot never uses `/rename` for identity and resumes only with the exact provider thread ID.
22. PanePilot-owned tmux sessions carry versioned session-scoped `@panepilot_*` metadata. Live tagged sessions are discovered with one-shot tmux commands and reconciled into the local database by stable terminal UUID and canonical project folder. This applies both over SSH and on the current host, because a session created by another PanePilot client over SSH must also appear in PanePilot running locally on that host. Tmux is authoritative for live-session presence; SQLite remains authoritative for durable local workspace state.
23. A project Action is an editable name and shell command. Each invocation replaces the prior saved run with a fresh ephemeral tmux session; the latest output remains visible, and xterm input remains available while the command is running. Action cards can be dragged into a manually chosen order with smooth neighbor motion and edge scrolling; Option/Alt + Up/Down provides keyboard reordering. Order is client-local, persisted per project, and synchronized between split panes without changing shared definitions, selection, or running backends. Escape, an outside drop, blur, or a changed action collection cancels an unfinished drag. The last selected Action is independently persisted per project on the client and restored across capability/project switches and restarts without running it; a missing action falls back to an available action, and an empty hydration does not erase the saved choice. An explicit exact-session navigation request overrides that choice once and is acknowledged by both terminal and LaTeX workspaces so returning to Actions cannot replay it.
24. Project Q&A is retired. Its former tmux backends are stopped and its PanePilot session records/output removed on upgrade; Codex provider archives are not deleted. If SSH is unavailable, cleanup retains the exact legacy record for retry on a later launch.
25. SSH transport state is separate from terminal and agent lifecycle state. A dropped SSH client becomes reconnecting/offline; only a successful remote scan proving the exact tmux session is gone may complete the terminal.
26. Files workspace navigation, preview, editor, and unsaved draft state survive switching project tabs in the current renderer lifetime. They are not persisted across application restarts. Explorer, search, and linked-file opens reuse one temporary tab per Files workspace, marked with an italic name and a keep-open tooltip. Clicking its tab or double-clicking the file makes it permanent; entering Edit or acquiring an unsaved draft also promotes it before another preview can replace it. Existing permanent tabs are reused without duplication or overwriting drafts. Double-clicks during a slow read promote the pending open without duplicate IPC, and superseded file reads cannot steal a later file/tab selection. File-tab selection/close cancels pending file opens without canceling independent folder navigation. Temporary status survives renderer-lifetime workspace caching and path remapping; it is never a disk/provider mutation.
27. Every folder-backed project has multiple Markdown notes stored under `.panepilot/notes/*.md`. The files are authoritative on the local or SSH host and are never mirrored into SQLite. Notes default to the same sanitized GitHub-style Preview used by Files, retain a per-note Monaco Source mode, and render the current unsaved draft. A legacy `.notes-panepilot` file migrates into the notes folder.
28. The SSH connection list can be refreshed explicitly from `~/.ssh/config` without restarting PanePilot.
29. A new Codex or Claude terminal may optionally receive its exact provider UUID through the profile-specific Codex thread ID or Claude session ID field. PanePilot validates and links that ID before creating tmux metadata and launches `codex resume <id>` or `claude --resume <id>` instead of creating a new conversation, locally or over SSH. Blank IDs start fresh chats; IDs from another profile, malformed/partial IDs, and IDs already linked on the same connection are rejected before a terminal record is created. The two fields retain independent dialog drafts, both occupy shortcut 5, and YOLO remains shortcut 6 for either agent.

Fresh Claude chats discover their exact full UUID from a recognizable model/usage or labelled-session footer within the last twelve visible screen rows. Never infer identity from an arbitrary UUID in prompts/scrollback, a session name, or the nearest archive timestamp. Attached chats reuse their parsed screen; detached tmux captures verify terminal UUID, profile, project path and unchanged pane/PID before and after the bounded read. Local/SSH archive lookup accepts only that exact UUID, excludes subagents/other projects/claimed IDs, and waits rather than guessing when no matching transcript exists. A new output event may restart the bounded discovery window after a long idle first prompt. Discovery samples at most two detached unlinked Claude sessions per connection pass, discards superseded results and never silently replaces an existing link. Prior erroneous links require separately authorized, live-and-archive-verified repair.

The footer/lookup regressions are in `tests/claude-session-status.test.ts`, `tests/claude-session-discovery.test.ts`, `tests/terminal-claude-identity.test.ts` and the real private-socket `tests/claude-tmux-discovery.test.ts`. Startup also caps detached Claude reads to two per connection; ordinary live discovery rotates through the rest. The owner uses `CLAUDE_CODE_DISABLE_AGENT_VIEW=1` to retain ordinary terminal-bound Claude behavior. Do not silently change that flag, alter provider settings, or introduce background-agent attach/stop commands as part of session-ID discovery; existing exact-ID Resume and Force reload commands remain unchanged.
30. The former Project Q&A shortcut, workspace, IPC bridge, and launcher are not exposed. Legacy tmux metadata is recognized only to prevent retired sessions from being rediscovered.
31. Project Action definitions are shared through `.panepilot/actions.json`. SQLite mirrors those definitions locally and remains authoritative only for each client’s latest Action run, saved output, and lifecycle state.
32. Archived projects can be permanently removed from PanePilot after confirmation. This deletes their local SQLite workspace records but never deletes the project folder, `.panepilot` metadata, or provider conversation archives.
33. Terminal context menus expose copyable exact-session tmux commands. `tmux show-options -t '=session-name'` is the supported command for inspecting every session-scoped `@panepilot_*` option.
34. An SSH project folder may be browsed or typed directly. Creation verifies the path on the remote host and stores its canonical path.
35. Google Drive upload destinations are project-scoped and use locally configured rclone remotes. Each project selects one named remote (allowing a different Google account) and one existing folder path. rclone owns OAuth credentials; PanePilot stores no Google tokens and never automatically creates a public `rclone link`. After an upload, the user may explicitly create, copy, and revoke an anyone-with-the-link URL from the Files workspace. Removing a PanePilot destination or project never deletes uploaded Drive files.
36. Project keyboard navigation is renderer-local and applies only to the focused workspace pane. Command + `/` directly toggles discoverable KeyTips on macOS. Holding Control and tapping `?` three times within the gesture window remains the terminal-safe alternative: the first tap passes through to the focused editor; for a focused xterm, PanePilot explicitly writes the standard terminal control byte because xterm does not natively translate Control + Shift + `/`. The second and third taps are consumed so a completed gesture reaches the terminal only once. The exact targeted terminal session comes from the focused ManagedTerminal DOM owner; shortcut routing must never write to a background session. Single letters route to project capabilities, Command/Control + `1`–`9` selects active terminal/chat tabs, and Command/Control + Shift + `[` or `]` cycles those tabs.
37. Sidebar project sorting is client-local and independently persisted per connection; sorting never moves a project outside its local/SSH machine group. A project glyph uses distinct left and right halves to show pane membership. Command/Control + Shift + `\` swaps the left and right pane contents while preserving focus on the same project; KeyTips exposes the same operation as `S`.
38. A project may persist one Unicode grapheme as its custom sidebar icon. The glyph itself opens the picker, while its violet left half and teal right half remain pane-membership signals. The focused project name and copyable, dotted-underlined path share one line in the compact top bar.
39. Escape dismisses only the topmost active modal. A modal must register its own state-aware dismiss callback; critical save, launch, or connection work consumes Escape without closing until the operation settles. Fixed modal backdrops must not be trapped inside per-pane stacking contexts.
40. Renderer requests that open a terminal/LaTeX launcher or reveal a selected session are one-shot events targeted to one project and one split pane. The receiving workspace acknowledges the request immediately, and ordinary project switching clears any locally open launcher so canceled dialogs cannot replay or migrate to another project.
41. Project “Newest first” and recency-ordered sidebar terminal entries use client-local selection history: the item most recently selected by the user comes first. Main-workspace terminal tabs are exempt because their order is manual. Items without recorded selection history use their existing timestamp fallback, and “Newest added” remains the explicit project-creation ordering.
42. Project “Needs attention” sorting is a sticky, client-local promotion order. A project moves upward only when it enters `needs-input` or `needs-attention`; clicks and ordinary activity do not affect this order, and clearing attention never demotes it. A later attention transition may promote another project above it.
43. Any Codex or Claude chat tab can be force reloaded in place, including one that never connected or linked a provider ID. PanePilot closes only that tab’s exact backend session and recreates tmux with the same name and unsafe-mode setting. It resumes the exact stored or newly discovered provider session ID when available; otherwise it starts a fresh provider chat in the same tab.
44. Git is a read-only, folder-backed capability for local and SSH projects. The focused project’s toolbar indicator summarizes conflicts, staged changes, untracked/working changes, and ahead/behind state. Its toggleable right pane uses one continuous scroll surface for working-tree groups and the all-branch commit graph; approaching the bottom loads another bounded history page, with a manual fallback. Open timeline (also in Command-K) opens an Aperture glass modal dominated by a horizontal graph. Local and remote branch refs, loaded/total counts, refresh, the validated GitHub origin link, and Close share one compact branch row. All remains fixed beside a horizontally scrollable strip with bounded-width branch chips, overflow arrows, wheel scrolling, and automatic reveal of the selected ref. A searchable keyboard-accessible picker reaches every local/remote branch without enlarging the row; its results are bounded to 200 until narrowed. Narrow layouts retain the picker and primary controls rather than overflowing. Escape dismisses the picker before the timeline. Selecting a branch loads history reachable from its exact tip, including tips outside the current page; superseded requests cannot replace the new filter. Topological history excludes stash-only commits. Named first-parent chains stay horizontal, ended branches release their lanes, and short curves mark forks and merges. Each visible slice fits all of its active branches within the viewport height, with branch names pinned at the left just above their rails; dense slices place readable hashes beside nodes. Clicking or keyboard-activating a commit only selects it; copying its exact full SHA requires the explicit top-right SHA button. Selection changes clear copy feedback and discard late copy-status updates. Horizontal dragging, scrolling, the bottom overview, and bounded older-history pages preserve the current view while loading. The modal uses Motion, respects reduced motion, and closes with Escape. It never mutates the repository.
45. Codex raw terminal output is application-lifetime state, not durable workspace data. PanePilot keeps a bounded in-memory replay buffer for live usability but does not continuously save Codex output in SQLite. Restart and reboot recovery rely on the exact provider thread ID and Codex’s own archive. Other terminal profiles retain their existing saved-output behavior.
46. Markdown files in Files default to sanitized GitHub-style Preview with per-tab Monaco Source mode. HTML (`.html`, `.htm`, `.xhtml`) defaults to Static Preview, preserving authored HTML/CSS in a sanitized iframe; scripts must never run in that same-origin static frame. Its project-relative images/stylesheets retain the 16-file/16 MB budget and three-read concurrency. The owner-approved Interactive opt-in runs trusted project JavaScript in a different, opaque-origin iframe using a temporary `panepilot-preview` capability URL, without `allow-same-origin`, Node, a preload bridge, or app APIs. Response CSP independently enforces `sandbox allow-scripts`, project-only scripts/styles/images/fetches, and no workers, subframes, forms, popups, or top navigation; permissions and navigation guards add defense in depth. This is browser isolation, not an OS network jail: use trusted HTML only, and never claim every browser networking API is air-gapped. Read-only project assets use canonical local/SSH file guards, reject hidden/unsupported paths, and are bounded to 64 cached files, 32 MB, three concurrent reads, and 512 requests per preview; at most eight previews exist. Fonts, media, remote assets, and eval-based code are not supported. Static/Interactive changes, Reload, draft/path changes, unmount, and owner-window destruction revoke obsolete capabilities, including late opens. Nothing is written to the project or persisted as a global script permission. Edit enters Source; both previews render the unsaved draft; line-target links enter Source. Static links and Markdown retain existing validated external-browser routing and Markdown secure external-image behavior.
47. A Git repository with no `origin` remote shows Local in the top Repository action, and that action opens the read-only Git pane. A configured GitHub origin shows Public, Private, or Internal instead. PanePilot asks the locally authenticated GitHub CLI first so private repositories can be identified, falls back to GitHub's public repository API, caches the read briefly, and shows Unknown rather than guessing when neither source can see the repository. This indicator never changes repository visibility or remotes.
48. Application readability is client-local and controls Electron's renderer zoom as one bounded scale, so interface text, xterm, Monaco, and rendered documents grow together without separate drifting preferences. Comfortable 110% remains the first-run default and existing saved scales are preserved. The readability toolbar menu is removed; Sub-agents is available in the top overflow. Interface zoom has no keyboard shortcut: Command/Control + plus, minus, and zero are suppressed, while workspace history uses the primary-modifier arrow gestures.
49. Quick Codex chats are project-scoped, tmux-backed `temporary-chat` sessions. They are opened from Command-K or the top toolbar, never appear as ordinary terminal tabs/sidebar sessions, survive project switching and app restarts, and remain until the user explicitly clears them. Clearing stops the exact backend session and removes PanePilot's saved output but never deletes Codex's provider archive.
50. An ordinary terminal session may be transferred only to another active project on the same connection. A live tmux session must be retagged with the destination project identity/path before SQLite ownership changes; capability-owned Action, quick-chat, and LaTeX-chat sessions are never transferable. A running process keeps its current working directory until force reload/resume, while later launches use the destination folder.
51. The Files capability may create empty files/folders and rename existing entries on local or SSH projects. Mutations are bounded to the canonical project root, accept one validated basename rather than an arbitrary destination path, never overwrite an existing entry, and reject final-component symlinks for rename. Monaco and the explorer expose copy-path, rename, and file-download actions; open drafts are path-remapped after a rename without silently saving their unsaved content.
52. The selected conversation in LLM Chats exposes a visible copy action for its exact provider session ID. The shortened identifier remains supporting metadata only; successful copying gives brief inline feedback and never changes the provider archive.
53. New Project supports either an existing folder or one newly created beneath a chosen local/SSH parent. The new folder accepts one validated name, never overwrites an existing entry, becomes the default editable project name, and is created before the project record. A new LaTeX folder also receives its normalized main file with a minimal document so the existing LaTeX validation remains true. The SSH folder picker is one continuous browser containing its editable canonical path, inline new-folder action, and folder/file listing. Typing after the current path fuzzy-filters and ranks the visible entries without another remote request; only folders navigate. The best folder match is selection one after each query or navigation, arrows change selection, Tab completes it, and slash or Enter enters it. Slash-separated input therefore navigates one verified remote directory at a time.
54. A LaTeX writing chat persists its project/section scope and Ask/Edit mode before its tmux session launches, so the first remote metadata snapshot is portable to another PanePilot client. A stale ordinary-terminal snapshot must never downgrade a richer local LaTeX attachment; the client repairs that tmux metadata when it can identify the existing chat.
55. The LaTeX PDF preview is a continuous, lazily rendered page stack. Once opened, it remains mounted while the user visits other project capabilities, and its tab, page, zoom, and scroll position survive project switching during the current renderer lifetime. Recompiling preserves the reading position. Recompile runs bounded `latexmk -cd` on the project machine and then reloads the resulting PDF. Auto compiler selection respects latexmk's system/user/project rc configuration, adding a PDF default only when no PDF engine was selected. Project settings may explicitly choose pdfLaTeX, LuaLaTeX, or XeLaTeX; schema v26 retains that client-local override per LaTeX project. Manual and automatic compiles share this exact path locally and over SSH. Never hardcode `-pdf` for Auto or parse a Perl rc file to guess its engine; latexmk owns configuration and Biber/BibTeX dependency handling.
56. A successfully loaded LaTeX workspace map is cached per project for the current renderer lifetime. Only the first uncached visit uses the manuscript-mapping screen; later visits render the cached sections immediately without automatically rescanning the project. Explicit Rescan and structural source saves refresh the map in the background. Late SSH responses must never replace the newly selected project, and a background refresh failure must leave the cached editor usable.
57. Manuscript and PDF Preview share one persistent right-side writing-chat margin. The margin may be hidden or resized by pointer or keyboard without creating a second chat instance; visibility and bounded width are client-local preferences stored independently per LaTeX project.
58. LaTeX Auto compile is a project-scoped, client-local preference and is off by default. When enabled, the active client polls a bounded metadata-only revision of visible `.tex` files and runs `latexmk` only after that revision changes. After its initial snapshot, the PDF preview may replace its document only through manual Recompile or an enabled auto-compile run; it never silently adopts an externally replaced PDF from disk.
59. The LaTeX writing-chat margin keeps only two persistent control rows: a compact pane heading and one active-chat identity/mode row. A single chat is not rendered as a redundant switcher; multiple chats use an on-demand menu. Reload and pane hiding live in one overflow menu, while the pane owns the sole visible new-chat action. The project tools expose Chat when the margin is hidden.
60. The LaTeX Document Map is independently hideable through a client-local, per-project layout preference. Source comments are durable project-scoped annotations stored in the authoritative `.panepilot/latex-comments.json` file beside other shared project metadata; the file omits PanePilot's client-local project ID so another local or SSH client can read the same comments. Existing SQLite comments migrate into that file only when it does not exist. Each comment attaches to an exact saved `.tex` selection plus bounded surrounding anchors. CodeMirror highlights resolvable selections and renders visible-file comments in a proofing margin aligned to editor line positions; the cards follow editor scrolling, and a genuinely missing or ambiguous selection is marked as moved rather than silently reattached. Comment creation saves an unsaved draft first, validates the exact selection in the main process, and never invokes an agent.
61. Hovering an image path inside a single-line LaTeX `\includegraphics{...}` command resolves bounded project-relative image candidates and shows the file through the existing preview IPC. The hover image and its explicit link open that exact path in Files. Text previews and edits remain capped at 1 MB, while supported image previews may transfer up to 5 MB locally or over SSH.
62. LaTeX source auto-save is always on with no toggle; legacy saved-off preferences are ignored. A 700 ms typing pause saves the exact draft that triggered the run; later typing remains dirty and schedules another save. Source navigation flushes that draft, and project unmount finishes pending saves without discarding cached failures. The visible Manuscript checks only its open source every two seconds after the previous read settles, sleeping while inactive/hidden and refreshing on foreground return. Unchanged local/SSH reads return metadata only; clean changes refresh CodeMirror in place with cursor/scroll retained. Dirty overlaps preserve both versions and expose explicit Load disk version / Keep my version choices. Dedicated asynchronous, project-bounded, 1 MB UTF-8 source saves serialize same-file operations in this process, compare the expected saved content, recheck revision, and atomically replace through a temporary sibling. This detects conflicts but is not a cross-process filesystem transaction against independent writers. Ordinary saves do not rescan the document map, while changes to section/include commands request a background map refresh. A failed automatic save is shown non-destructively and is not retried in a loop until the draft changes or the user saves manually. PDF compilation/reload remains governed independently by Auto compile and Recompile.
60. The new LaTeX chat launcher presents the parsed manuscript outline in document order with explicit Part, Chapter, Section, Subsection, Sub-subsection, Paragraph, and Subparagraph labels. Nested options use non-collapsing indentation, and the selected scope summary repeats its structural type, title, source file, and line range so hierarchy remains visible after the native dropdown closes.
61. LaTeX source highlighting treats `\%` as a literal percent sign without changing its ordinary text styling or the established styling of other commands, operators, and delimiters. An unescaped `%` still comments out the remainder of its line, and consecutive backslashes retain their odd/even escaping semantics.
62. On macOS, printing from PDF Preview sends the exact PDF snapshot currently displayed to one native PDFKit `NSPrintOperation`, which opens the system print panel for the complete document. PanePilot does not route printing through Chromium, rasterize pages into HTML canvases, or submit one job per page, and it removes its permission-restricted temporary PDF after the panel closes or fails.
63. The left project sidebar has one client-local persisted width and a boundary resizer that survives collapse/reopen. Pointer drag, keyboard arrows, Home/End, and double-click reset keep the width within bounded useful limits; resizing never changes project ordering or pane membership. Its collapse button sits at the right end of the PanePilot sidebar header; when collapsed, an expand button appears in the top bar so the sidebar remains reachable. Sidebar collapse/reopen, the right Git pane, and workspace split reveal use short layout motion, while direct resizing remains immediate and reduced-motion settings disable the animation.
64. Selecting saved or unsaved LaTeX source in the Manuscript editor exposes one anchored inline-edit prompt. PanePilot saves the draft before dispatch, verifies the exact saved file text and CodeMirror line/column range in the main process, and includes the selected paragraph plus one neighboring paragraph on each side as context. Each LaTeX project has at most one hidden, project-scoped, tmux-backed Codex inline-edit runner identity; it is excluded from the sidebar and Writing chats pane. Every ask launches a fresh one-shot `codex exec` turn in that exact project rather than driving the interactive TUI or sending `/clear`. Inline completion uses asynchronous, low-frequency tmux checks and does not continuously rescan the manuscript. CodeMirror stays writable, tracks the requested range while Codex works, and merges the accepted replacement into the live draft before supplemental workspace/history refreshes finish, without discarding unrelated typing or resetting the current view. Saving LaTeX source in that same project remains disabled only until the pending revision settles so disk validation cannot overwrite concurrent work. PanePilot accepts the result only when Codex changed the exact selected range and no other LaTeX source. The Save-adjacent Edits control exposes an accumulated editorial trail containing the instruction, original selection, replacement, final model note, and status. A completed revision may be safely rolled back only while its replacement can still be located exactly; deleting an entry removes history only. Edit snapshots and highlights remain independent and persist until the user explicitly clears them.
65. During the current renderer lifetime, every LaTeX project remembers its last open manuscript source, exact CodeMirror cursor/selection, horizontal scroll, and vertical scroll. Manuscript and an opened PDF remain mounted while switching between LaTeX capabilities, so tab changes do not reconstruct CodeMirror or PDF.js. A bounded source/model cache restores saved and unsaved source immediately after a project workspace remount. PDF Preview independently remembers the project’s page, continuous-scroll offset, and zoom and flushes the latest reading position when its viewer unmounts.
66. Renderer-requested local LaTeX source scans, local PDF reads, SSH source scans, SSH context checks, and SSH comment reads/writes use asynchronous filesystem or child-process paths. Inline-edit verification still checks every bounded `.tex` source before accepting a result, but that work must yield Electron's main event loop so other projects, tabs, scrolling, and typing remain responsive.
67. Project and terminal switching must use targeted renderer updates rather than reloading the complete project collection. Renderer project hydration omits saved terminal output; the renderer requests the exact session replay only when its terminal surface first attaches. Each physical pane retains at most four recently used ordinary xterm surfaces across terminal and LaTeX project switches, with hidden surfaces barred from input and resize IPC and least-recently-used surfaces disposed without stopping their backend session. Terminal lifecycle events patch local state directly, metadata events coalesce one project-scoped refresh, and tmux discovery runs once per visible connection without a zero-change refresh. Focused-project Git reads keep their last bounded cached result while refreshing in the background. Development builds log project-selection paint time, terminal readiness/focus, project-list payload size, and discovery duration.
68. Workspace navigation history is client-local and persists the last twenty unique destinations in most-recent access order across projects, ordinary terminal tabs, and type-specific capabilities. Command/Control + Up or Down opens a translucent switcher bounded to the left sidebar. Its differently marked current destination is pinned first, followed by at most seven valid prior destinations; the first press selects the most recent prior destination, repeated Up/Down presses move the sliding highlight through every rendered row including Current, and a confirmed primary-modifier release opens the selected destination in the focused pane. Release confirmation requires a trusted, non-repeated key-up with that modifier no longer held, followed by 120 ms without renewed held-key evidence; there is no timeout while the key is held. Closing, window blur, hidden-document transitions, and unmount cancel pending navigation. Only while that switcher is already open, primary-modifier Right cycles Recent history → Project tools → Project terminals → Recent history; Left reverses this cycle. All three views share a large title above a vertically centered, evenly spaced pill list; Tools and terminals show the highlighted project's icon and name, retaining that project through an empty terminal list. Tools show only non-terminal capability names and initially select Actions (Manuscript for LaTeX); project terminals use most-recent access order, with client-local session selection recency and then creation time as fallbacks, without changing manual workspace tab order. When the switcher is closed, primary-modifier Left/Right pass untouched to the focused editor or terminal. All three views retain keyboard selection and scroll when necessary. On view changes, the selected project's icon and name travel into that heading as unrelated rows fade away. Exact matching terminal rows move independently to their new sorted positions, including multiple history entries belonging to the same project; newly revealed options fan out from the project. Rapid keyboard navigation cancels superseded motion and reduced-motion preferences skip it. Pointer hover and clicks never move the selection or open a destination. Pressing `D` while the primary modifier remains held removes the hovered recent destination, falling back to the keyboard-selected row when there is no hover target. The row swipes left before the next older history item fills its place, with immediate removal for reduced-motion preferences. Removal persists immediately; releasing the modifier during the animation closes the switcher without opening the deleted destination. Current and the project drill-down lists are not removable. Electron application-menu accelerators are ignored only while the switcher is open and restored on close, blur, or navigation. Recent and terminal rows lead with the project's current custom or fallback glyph and overlay a color-coded capability sub-icon. Only an ordinary terminal destination may show its exact terminal's Working, Needs attention, or Flagged indicator; Files, Notes, Actions, other capabilities, and LaTeX destinations never borrow aggregate project status. Archived or deleted projects and missing sessions are skipped. Escape or window blur cancels without navigating. Selecting a terminal expands its project when necessary and minimally scrolls that exact row into the visible area of the sidebar; manually collapsing the currently selected project remains allowed until another terminal selection occurs.

69. Command-K is a searchable command palette as well as a project/session navigator. It exposes enabled context-menu actions for the focused project's visible ordinary terminal or writing chat, the project, and its connection, plus project capability navigation and global tools. Session commands must not target a remembered terminal behind Files, Notes, or another capability. Results show their project/session target; menu handlers and existing confirmations are reused, disabled operations are omitted, and asynchronous failures are reported. Hidden capability runners are excluded. While split view is open, Command-K offers Close right split pane; it returns focus to the left workspace and hides the right pane without stopping its project or terminal sessions.

70. Dropping disk-backed files onto a writable ManagedTerminal inserts quoted paths without submitting the prompt. Local terminals use the existing local paths. SSH terminals stream files into unique, permission-restricted `.panepilot/dropped-assets/<uuid>/<filename>` directories on their project host; metadata symlinks are rejected and existing assets are never overwritten. The main process validates regular files, limits each drop to 20 files/1 GB and two concurrent batches, and bounds transfers to 15 minutes. The status bar reports remote-received bytes, file counts, completion/errors, and copyable successful paths. Focus loss, tab changes, terminal replacement, or unavailable input suppress automatic paste; uploads may finish in the background. Progress is application-lifetime state; completed assets remain project files until explicitly deleted. Partial uploads are cleaned up on handled failures, although abrupt host/power loss can leave incomplete upload directories. The preload resolves native File objects with Electron webUtils; renderer code never receives Node filesystem access.

71. The LLM Chats archive viewer has one centered, bounded hide-first number shared across every project, conversation, subagent, and split-pane viewer for the current PanePilot window session. It survives workspace unmount/remount and renderer reload through sessionStorage, but is not a durable application preference. Each chat omits its first X rendered cards regardless of role; shorter chats do not reduce the shared request. Sidebar titles/snippets derive from the same retained messages, while provider/subagent identity and the total archived message count remain unchanged. The default preview is the first retained message, not the final reply, including named subagents; search may show a matching retained message instead. The chat's full total appears directly below the number. Previous/Next arrows jump only among retained user messages, follow manual scrolling, and respect reduced motion; they never adjust the hide-first number. There is no Show all button; zero restores all messages. Archives, full-text search, and message contents are never modified.

LLM Chats groups subagent archives beneath their parent conversation with a compact, initially collapsed count control and reduced-motion-aware disclosure. Explicit Codex parent-thread metadata supports nested agents, including descendants working in another folder/worktree; shared cwd or fork metadata never establishes parentage. Claude's `<session>/subagents/agent-<id>.jsonl` layout gives each child a separate archive identity instead of colliding with its parent's session ID. Selecting a child opens its own read-only transcript, exact ID copy action, and parent-navigation link. Search includes agent names and retains/expands matching ancestor paths without adding unrelated siblings; missing-parent agents remain accessible, and malformed cycles cannot hide chats. Local and SSH indexing follow the same rules, exclude inherited pre-spawn Codex messages and analysis blocks, and never select subagents as ordinary Claude resume targets. No provider archives, terminal sessions, or database records are changed by this viewer.

When the provider records an explicit agent hierarchy path (for example `/root/collage_resources`), LLM Chats preserves it in `agentPath`, shows it as quiet Agent path metadata beside the selected subagent's identity, and includes it in search. The sidebar Subagent badge exposes it on hover. This is an agent hierarchy address, not the project working directory or a clickable filesystem path; absent metadata stays absent rather than being inferred from archive filenames, names, or cwd. Local and SSH archives follow the same rule.

72. Dropping disk-backed files anywhere in Files copies them into the currently browsed project folder, locally or over SSH, without requiring a terminal. The destination is captured at drop time; originals remain untouched, existing destination entries are never overwritten, and folder drops are not supported. Imports reuse the terminal-drop batch limits and status-bar progress, reject traversal and symlink destination directories, and publish completed files from temporary siblings with an exclusive hard link. Handled failures clean partial temporary files; abrupt power loss or destination changes may leave temporary `.panepilot-upload-*.part` files. The folder listing refreshes after successful or partially successful imports without changing the current folder, open previews, or unsaved drafts; unmounted Files caches are invalidated. File drops are captured ahead of Monaco so they never insert file contents into the editor or paste terminal input.

73. Sidebar project reordering uses a short, eased vertical layout animation within each connection, including automatic Newest first and sticky Needs attention promotions. Each real project subtree travels with its expanded terminal rows; labels remain visible and existing DOM/focus are preserved. Interrupted sorts continue from their current visual positions, including expansion during a sort. Initial loading, scrolling, ordinary status updates, and standalone expand/collapse changes do not initiate sorting motion. Reduced-motion preference, hidden documents, sidebar collapse, and unmount clear animation state. Active-terminal visibility uses the final project position rather than an in-flight transform. Animation does not change any sorting, recency, attention, or machine-group semantics.

74. Clicking a project or opening it in either pane preserves its saved sidebar collapse state, even when the workspace restores a default or remembered terminal. Restoring selection, switching pane focus, and reopening the sidebar must not implicitly expand terminal lists. Command/Control-arrow workspace switching also preserves collapse for every destination, including terminal history and project-terminal drill-down entries; it activates the selected session without expanding its sidebar project. Number shortcuts, keyboard tab cycling, and KeyTip session selection likewise preserve collapse in both terminal and LaTeX workspaces and either split pane, while still recording selection recency. Expansion is explicit through the chevron or other direct terminal/chat selection actions (including clicking workspace terminal tabs and creating sessions).

75. A destination enters or moves to the front of Command/Control-arrow recent history only after five continuous seconds in the focused workspace pane while the application is focused and visible. Brief visits neither add new entries nor promote/remove existing ones; metadata refreshes do not restart the timer, and each uninterrupted visit is recorded once. Switching destinations, losing focus, hiding the document, opening the archive library, or unmounting cancels pending dwell without flushing it. The Current row is independent and remains immediately available. Previously saved history is retained, and sidebar project/terminal selection recency keeps its existing immediate semantics.

76. The Sub-agents action targets only the exact visible Codex terminal or LaTeX writing chat in the focused pane, never a remembered terminal behind another capability. It automatically appears on the top toolbar when that linked thread has explicit descendants; otherwise it remains in the overflow. An explicit pin stays visible regardless of presence or workspace and never produces a duplicate automatic button. One asynchronous presence/activity check runs for the visible linked thread every ten seconds after settlement, whether pinned or automatic. It returns only count, running, and scan-limit metadata, never transcripts; lifecycle checks read bounded 256 KB tails of at most 128 recent exact descendants on their own host and stop early when work is confirmed. Local unchanged-file activity is cached by file identity, size, and modification time, and unchanged summaries do not rerender the app. A small blue dot appears only while an explicit latest lifecycle event confirms running work; completion/stopping removes it without a completion badge, notification, or attention state. Hidden documents, changed thread identities, and unmount stop further checks and discard late results; transient failures preserve known presence but clear an unverified running dot. It opens a read-only glass overlay with one independently scrollable output card per descendant Codex thread. Ownership follows explicit parent-thread metadata, including nested agents, not shared cwd, timestamps, or fork IDs. Local archives are read asynchronously; SSH archives are read on their own host using bounded Python scans. Only public assistant messages and tool I/O are displayed, not reasoning, encrypted content, or inherited context. Full-output polling runs only while the overlay is mounted and the document visible, every three seconds after the previous request settles, with coalesced requests and short caching. Closing or changing the active terminal/pane discards late responses and stops further output polling without stopping any agents. Recent completed output remains inspectable; truncated output, scan limits, missing archives, and connection failures are explicit. Current output limits are 24 cards, 256 KB archive tails, and 60 bounded entries per card. The UI neither launches agents nor writes terminal input or provider archives.

77. Sub-agent output uses read-only xterm surfaces with the same palette and font family as ordinary terminals, but compact 10 px text. The glass overlay fits eight panes per page (four columns by two rows on wide windows; two by four on smaller desktop windows), with paging for additional agents and a single-column scroll fallback on very narrow windows. Before paging, working agents sort first, status-unavailable agents next, and finished/stopped agents last; natural path/name order and exact ID keep each group stable across output-only refreshes. Status transitions reorder keyed cards without recreating a terminal that remains on the current page. Only the visible page mounts terminal renderers, and closing/paging disposes them without touching backend sessions. Saved output is presented as a terminal-style transcript, not claimed to be a separate live tmux screen. Existing ANSI SGR colors/styles survive; other terminal controls, OSC clipboard/links, device queries, and cursor/screen controls are stripped. Appended output does not reset scrollback; scrolling up pauses follow until the user jumps to latest. The viewer never sends input or attaches another PTY.

78. While the Command/Control-arrow workspace switcher is open, a keyboard-highlighted terminal (including a visible LaTeX chat destination) shows a read-only screen preview anchored right and centered vertically, up to 64% of window width and 70% of window height. Its terminal title and project name are centered together in the preview header. Non-terminal tools, empty lists, and removal transitions hide it; pointer hover never selects a preview. Captures read only the exact local/SSH tmux pane’s visible screen and dimensions with ANSI colors, without attaching a client, resizing, starting, acknowledging, or sending input to the backend. Attached plain-PTY sessions use their existing headless screen as a text-only fallback; unavailable initial screens show a non-blocking placeholder. A short selection debounce, bounded concurrent/cached reads, and low-frequency refresh limit work while browsing. Late responses are discarded after selection changes/close; the preview never takes focus or changes sidebar collapse, history, or modifier-release navigation. The card and two xterm surfaces stay mounted across terminal selections and refreshes: the previous screen remains visible until its replacement finishes rendering offscreen, then swaps atomically with its title. Slow or failed reads explicitly identify the previous screen still shown. Each xterm keeps the source dimensions and fits using native integer font sizes rather than CSS downscaling or reflowing the real terminal.

79. Read aloud has been removed. PanePilot has no speech controls or Google Cloud Text-to-Speech integration, and startup migration removes the obsolete local speech settings and usage counters.

80. Command-K and the project context menu expose the focused/target project's state-aware Expand/Collapse project in sidebar action, using the same persisted disclosure state as its chevron without selecting or reordering the project. Disclosure animates actual terminal-list height over 380 ms so following projects move naturally. Collapse never triggers active-terminal scrolling; minimal trailing space prevents bottom-edge scroll clamping and is reclaimed as the user scrolls up or expands content. Expansion scrolls simultaneously only enough to reveal the full group when it fits; oversized groups retain their heading and remain scrollable. Rapid reversals continue from the current height, direct scrolling takes priority, and reduced-motion preferences finish immediately. Collapsing makes rows inert immediately and removes their DOM after the transition. Explicit terminal selection waits for expansion before revealing its exact row.

81. The bottom status bar separates Working (`running`), Responses ready (`response-ready`), Needs input (`needs-input`), and Blocked (`needs-attention`). Only Working remains visible at zero; the other counts appear only while at least one non-archived session in a non-archived project matches, without double-counting or changing backend lifecycle semantics. Responses ready, Needs input, and Blocked use yellow attention dots and counts; their session names, terminal profile icons, and pinned icons are yellow in the sidebar and terminal tabs, including selected and closed-tab rows. There is no separate exclamation badge on sidebar sessions. Each count opens an anchored compact popover with live project, machine, session, and state labels. Hovering a row, or moving its keyboard selection, opens a read-only terminal screen preview directly above the list. The preview shares the switcher's bounded, color-preserving tmux capture and persistent double-buffered renderer; it never attaches, resizes, acknowledges, or sends input to a backend. It closes when the row is no longer hovered, the session leaves the selected state, or the popover closes. Clicking a row dismisses the popover and navigates in the focused pane: ordinary terminals and writing chats use exact-session selection; Actions, quick chats, and inline-edit runners open their owning capability (with the exact Action/quick-chat target and inline history). Merely opening the list never acknowledges sessions or starts/stops backends. Only Responses ready and Blocked offer a per-row checkmark and, for multiple entries, Clear all. These acknowledge the displayed sessions in that category without navigating, sending input, or starting/stopping backends; failed acknowledgments remain available for retry, and future alerts are not muted. An open list may show its empty state when the last matching session changes state; Escape restores focus to Working if its original count disappeared. Escape, outside interaction, and window blur dismiss it; keyboard arrows navigate its list.

82. In a focused writable macOS Codex terminal, Option-comma and Option-period are forwarded as the terminal Meta-comma/Meta-period sequences (`ESC ,` and `ESC .`) so Codex can handle its own reasoning shortcuts. Match physical punctuation codes even when macOS supplies ≤/≥. Consume the corresponding browser events and write once per keydown, never keyup/keypress, paste, or an unfocused/hidden/read-only terminal. Other profiles, Option combinations, Command/Control/Shift combinations, composition, and non-macOS keyboard handling remain unchanged.

83. Quick Notes is app-wide and opens from the top-bar overflow menu or its pinned toolbar button. Its compact modal contains only Thoughts (plain text) and Checklist (editable, checkable, removable items). A singleton `quick_notes` record in the local PanePilot SQLite database is independent of projects, SSH hosts, and project `.panepilot/notes`; there is no upload or cross-device synchronization. Notes autosave after a short pause and pending edits are flushed before modal dismissal. Writes are serialized without replacing newer typing, revision checks reject stale overwrites, and failed saves retain the draft with a Retry action rather than closing silently. The modal traps keyboard focus, restores the opener on close, and uses the shared topmost-modal Escape handling. Storage validates a 100,000-character thoughts limit, 200 checklist items, and 1,000 characters per item; project deletion never removes these notes.

84. The focused project's tool navigation lives centered in the existing 26 px status bar, not a separate row above the workspace. It remains icon-plus-label, horizontally scrollable at narrow widths, and switches with the focused split pane. The dangerous-mode indicator stays left, with the transfer Copy paths action immediately beside its YOLO agent pill (also available when the pill is absent); transfer progress and cross-project counts stay right. Both transfer controls share the same batch state and dismissal. The compact top bar keeps project name and copyable path on one line. GitHub visibility overlays a green globe for Public or yellow lock for Private on the GitHub icon; Internal and Unknown remain distinct. Disconnected Google Drive setup, Quick Notes, quick chats, Sub-agents, and project settings are in the top overflow; an already-connected Drive may retain its direct control. The standalone bottom-left Ready label is gone; dangerous mode shows only a shield and YOLO agent pill, while response-ready/working/input/blocked counts remain. Terminal archives are independent of the archived-project library and provider conversation archives.

85. Each top-overflow command has a pin toggle. Pinned commands appear as compact icon buttons beside the overflow trigger and can be reordered by dragging them on the top bar; the overflow menu never reorders. Their chosen order is a client-local preference across restarts. Project-specific pinned commands remain visible but disabled when the focused project lacks their required context; pinning and dragging never open a project, create a session, or change the command's underlying behavior. The old top-left Terminal/LaTeX project-type switcher is removed; New project remains in the sidebar and top overflow, with type selection in its creation dialog.

86. Opening New project puts keyboard focus in its local or SSH folder-path text field and keeps background terminal attachment from stealing focus while the dialog is open. A newly created terminal becomes the selected, focused terminal after its project refresh contains the new session and the launcher closes; the old tab must not reclaim selection during that refresh. On startup, PanePilot selects the newest valid terminal destination in the saved twenty-item workspace history, even if a non-terminal tool was visited later. Deleted or archived sessions/projects are skipped; the normal initial project remains the fallback when there is no valid terminal history. The existing five-second visit rule determines which destinations enter that history.
87. Opening New terminal puts keyboard focus in the Terminal / tmux name field and keeps a background terminal attachment from stealing focus while that dialog is open. Other controls inside the launcher remain normally focusable, and another topmost modal is not interrupted.
88. The New terminal launcher opts into reusable modal keyboard shortcuts: Command/Control + 1–9 activates its visible, enabled, marked controls in DOM order, beginning with the terminal name and then Login shell, Codex, and Claude. Conditional fields take the next available number. Number hints form a left-side focus path beside the vertically stacked controls; the path ends at the last visible control for the selected profile. Escape uses the existing topmost-modal dismissal, and Command/Control + Enter submits the same form as Start terminal, once, unless launch is already in progress. The Start button spells the chord as separate, legible modifier and Enter keys, using Cmd on macOS and Ctrl elsewhere. Modal shortcuts must not switch background terminal tabs or act on a dialog beneath another modal.

89. Packaged macOS builds use the checksum-pinned, official Sparkle framework and a pinned Node-API bridge, not the bridge package's delta-chain fork. The public key and fixed HTTPS appcast URL are packaged and embedded in Info.plist before normal inside-out ad-hoc signing; the private key belongs only to the maintainer's dedicated Keychain account. Signed feeds and pre-extraction archive verification are required. PanePilot schedules checks 30 seconds after launch and every six hours, while Sparkle's own automatic check/install modes stay disabled. Manual checks reset the interval, checks never overlap, and ready updates are not downloaded again. Background checks/errors stay quiet until an update is found, then a compact availability button appears beside the top-right overflow; a pinned update command owns that button instead and shows the same availability dot. Command-K and the three-dot menu always retain update controls; status-bar download progress remains right. No install-on-quit, unattended restart, or renderer-supplied feed/key/archive is allowed. Only the main application frame can call update IPC. Explicit Restart to update is blocked by unsaved/cached drafts, active file transfers, inline edits, and non-tmux terminals. Native errors never crash workspace startup. This does not establish Apple notarization or eliminate first-launch Gatekeeper friction. Preparation and isolated tests may not replace the user's installed app or publish releases without an explicit request. See `docs/content/docs/development/sparkle-updates.mdx` for key ownership, feed publication, and native test requirements.

90. Project terminal and Files tabs use their natural title widths while space permits, without per-tab maximum-width caps. When crowded, only inactive titles may ellipsize; the selected tab retains its complete title and controls. A title wider than its whole pane wraps rather than truncating, while ordinary titles retain the compact bar height. The active tab is minimally revealed within its own horizontally scrollable strip after selection, reordering, rename, or resize; this must never scroll the workspace/sidebar or change pin order, focus, session state, or file drafts.

91. Hovering or keyboard-focusing the bottom Actions tool opens a portaled quick-run popup using the same header, row, border, glass background, and reduced-motion behavior as the status-bar terminal lists. It targets the project's last actually executed action by its exact action-session creation time, not selection, edits, or output updates; without a valid prior run it offers the first action in the saved client-local grid order. Foreign, archived, missing, and invalid session references cannot borrow another project's terminal. Run invokes the existing action backend without changing capability or terminal focus. Starting, Running, Finished, and Failed status follows that exact run; running/pending actions cannot be launched twice, and concurrent entry points share the in-flight request. Hover and focus never execute commands or fetch remote files. Empty projects offer Open Actions instead of a Run button. Preserve the pointer bridge, keyboard arrows, topmost Escape with focus restoration, outside dismissal, and project-switch cleanup; late results refresh only their original project, and errors never retry automatically. Sidebar selected terminal rows use a stronger neutral-grey background/border, including on hover, without changing yellow attention text, icons, or dots.

92. Ordinary terminal tabs can be archived individually after explicit confirmation. PanePilot stops and verifies the exact backend before setting the durable archive flag; a local/SSH failure leaves the tab unarchived. Name, UUID, provider ID, permission mode, pin/flag, and existing saved output are retained, with Codex raw output still application-lifetime only. Archived terminals do not appear in normal tabs, sidebar rows, recency navigation, or agent counts, and late lifecycle/discovery snapshots cannot reactivate them. Restore returns the stopped tab without launching a process; linked Codex/Claude chats keep explicit Resume/Force reload. Actions, quick chats and LaTeX capability runners cannot be individually archived. The project's right-click menu always opens its own searchable archive with Restore and confirmed Delete. When there are archives and spare tab-bar space, a compact icon/count appears at the far right; it must hide completely rather than squeeze, wrap or truncate terminal titles. The dialog is portaled, traps focus, restores its opener and blocks dismissal during mutations. Archive state is client-local SQLite, not a new remote daemon or provider mutation. Schema v22 preserves existing old/new archives and output across upgrades/restarts; previously deleted records cannot be reconstructed.

93. Markdown viewer is app-wide, available from its top toolbar icon, pinnable overflow command, and Command-K. Open Markdown from clipboard reads plain text only on that explicit request, never in the background and never changes the clipboard. Open file uses a native local picker for UTF-8 `.md`, `.markdown`, or `.mdown` files. Previews are read-only snapshots, bounded to 1 MB each, stored in the independent `markdown_previews` SQLite table (schema v24). Only the newest fifty unique source/content snapshots remain; reopening the same snapshot promotes it without duplication. Lists transfer summaries, and selection reads one document. History survives restarts and project deletion, stays local to this PanePilot client, and supports search and individual removal without changing original files. The modal reuses the sanitized GitHub-style Markdown renderer; scripts never run, project-relative images/links are unavailable without a project context, and HTTPS images may contact their hosts. Escape closes only this topmost modal, mutations consume dismissal, focus is trapped/restored, and stale reads cannot replace newer selections. The desktop workflow fixture exercises actual main/preload/renderer clipboard import, file selection, sanitization and retained history using synthetic data only.

The Markdown viewer's bottom-right grip resizes its reading area in both dimensions, retaining the chosen size locally across reopen/restart and fitting it inside the current app window. Arrow keys resize from the focused grip; double-click, Enter, or Home resets the default. Resizing keeps the selected snapshot and mounted preview intact; the history layout adapts to the viewer's own width.

The main workspace split has a draggable, keyboard-accessible divider. Its app-wide left/right proportion is client-local and retained across closing/reopening the split and app restarts. Each pane stays at least 280 px wide when space allows (otherwise the split balances), within 20–80% bounds. Narrowing the window temporarily clamps the displayed proportion without discarding the saved preference. Arrow keys adjust, Home/End reach the bounds, and double-click or Enter restores equal widths. Direct dragging is immediate; split opening/closing keeps its existing reduced-motion-aware reveal. Resizing must preserve pane identity, selection, mounted terminals/editors and focused-project ownership, and must not restart or send input to sessions.

94. Power saving is an opt-in, client-local policy for this Mac's managed Codex/Claude tmux chats (ordinary, quick, and writing chats; no shell, Action, inline runner, or SSH cleanup). The bottom-right leaf is outlined off and filled on; click toggles, while a 500 ms hold, right-click, or keyboard context-menu/Up opens the compact settings popup. Persist the idle timeout (1–10,080 minutes, default 30) and minimum live-chat floor (0–1,000, default 3) in schema v25. A settlement-scheduled 30-second scan runs only while enabled, starts a fresh idle grace period on launch/settings changes, and pauses at most four oldest eligible chats per sweep without reducing the live managed-chat count below the floor. Visible views, recently used chats, unread responses, working/input/blocked state, unknown provider IDs, foreign ownership, extra attached tmux clients, and live Codex sub-agents are protected. Cleanup rechecks exact UUID/project ownership, live screen, state, input/visibility, current settings and count, and kills only the verified server tmux ID. Tabs, provider IDs, permissions and archives survive; existing durable lazy recovery resumes only when opened. Electron process working-set estimates and a per-process breakdown are sampled only while the settings popup is visible, every five seconds; they exclude tmux/provider processes and may double-count shared pages. No claims of measured battery savings or OS-wide power throttling are made. Changing this feature never restarts the running app or applies cleanup to real user sessions during tests.

The power-saving popup also exposes separate local tmux and agent memory totals with expandable process/chat breakdowns, alongside Electron. Shared tmux server and attached-client PIDs come from read-only tmux formats; agent roots require matching managed terminal UUID, local project path, name and profile. Same-user `ps` reads request only PID, parent PID and RSS, never arguments, prompts or environment. Agent trees include pane shells and descendant tools, exclude Electron/tmux PIDs, and deduplicate PIDs in totals. These are resident-memory estimates, not unique physical footprint; shared pages may be double-counted, remote hosts and unrelated agent sessions are excluded, and detached/reparented tools cannot be attributed reliably. Reads coalesce, time out, remain byte-bounded and run only while the popup is open/visible. Missing data is shown as unavailable or a partial subtotal, never a fabricated zero. Details show at most the 100 largest entries while retaining measured totals. This extends statistics only; it never changes cleanup eligibility or starts/stops a backend.

95. A terminal project may keep sidebar shortcuts to LaTeX projects. A project link is navigation only and is not a subproject: the LaTeX project keeps its own folder, connection, sessions, settings, archive state, and top-level sidebar row, and decision 5 is unchanged. Links are created and removed in the Linked LaTeX projects dialog, opened from the project context menu or Command-K; the target may be on any connection. Each shortcut is a row at the top of the linking project's sidebar list, above its terminals, showing the LaTeX project's icon, name, aggregate status dot, and a link mark. Clicking it selects the LaTeX project in the focused pane exactly as its own row would, preserving sidebar collapse; its context menu also opens it in either pane or removes the link. Command-K offers Open linked LaTeX for the focused project. A project with shortcuts but no terminals is still expandable. Links live in the client-local `project_links` table (schema v27), are never written to `.panepilot` or tmux metadata, and cascade when either project is permanently removed. A shortcut to an archived LaTeX project is hidden and returns when that project is restored. Linking never starts, stops, moves, or retags a session, and removing a link deletes nothing else.

## Agent lifecycle semantics

Agent state describes the current turn, not merely whether the terminal process exists.

| State | Meaning | Expected UI |
| --- | --- | --- |
| `idle` | Codex or Claude is open and ready, but no turn is running. | Neutral dot; no attention badge. |
| `running` | The user submitted a prompt and the agent is generating or using tools. | Animated working indicator. |
| `needs-input` | The agent asked a direct question, requested confirmation, or opened a permission prompt. | Yellow dot, session name, and profile icon; response input in the terminal workspace. |
| `response-ready` | The latest response finished without requiring an answer. | Yellow dot and session name. |
| `needs-attention` | The run hit a condition that needs intervention. | Yellow dot and session name; Blocked remains a distinct label. |
| `completed` | The terminal process/session was intentionally ended. | Completed state; terminal can be deleted. |
| `error` | The terminal or agent ended with an error. | Error state; terminal can be deleted. |

Important lifecycle rules:

- A new Codex or Claude terminal starts as `idle`, not `running`.
- Startup rendering must not mark an agent as working.
- `UserPromptSubmit` changes the state to `running`.
- Provider `Stop` examines `last_assistant_message`:
  - A direct trailing question or explicit confirmation request becomes `needs-input`.
  - Otherwise it becomes `response-ready`.
- Claude permission prompts (`Notification` `permission_prompt`/`elicitation_dialog`) and its `AskUserQuestion`/`ExitPlanMode` dialogs become `needs-input`.
- Claude `idle_prompt` fires about a minute after any finished turn, so it never means input is needed. It only clears a stale `running` left by an interrupt on releases without the `Interrupt` event.
- `needs-input` is sticky. It must not be replaced by an unrelated `Stop` or screen update. It clears only when terminal input is submitted or a later structured event proves execution continued. Codex's queued-footer alert is the visibility-based exception described below.
- An open shell terminal must never cause an LLM-specific working indicator.
- `completed` means the terminal ended. It does not mean merely that one answer finished.

State priority when several visible sessions exist is:

`needs-input` → `needs-attention` → `running` → `response-ready` → `idle` → `error` → `completed`.

## Current architecture

PanePilot is an Electron application using React, TypeScript, SQLite, xterm, node-pty, and tmux.

### Process boundaries

- `src/main/`: trusted Electron main process, SQLite, PTYs, tmux, SSH, archive indexing, filesystem access, and lifecycle events.
- `src/preload/index.ts`: narrow IPC bridge exposed as `window.projectConsole`.
- `src/renderer/`: React UI. It must not access Node APIs directly.
- `src/shared/types.ts`: contracts shared across the three layers.

Every new capability that crosses the Electron boundary must be updated in all of these places:

1. Shared input/output types.
2. Main-process IPC handler.
3. Preload bridge.
4. `src/renderer/env.d.ts`.
5. Renderer consumer.

The main window is locked to PanePilot's own document: the bundled renderer file, or the dev-server origin in development. `will-navigate` and `will-redirect` cancel every other main-frame navigation, so a link, form, image map, script, or dropped file cannot replace the UI with a page that would inherit the preload bridge. Links meant for a browser go through the validated external-URL path; Markdown routes image-map `<area>` links the same way as `<a>`. Every application IPC channel is registered through the guarded `ipcMain` wrapper in `src/main/index.ts`. General application channels require the main window's main frame. Remote file browser channels use the explicit `REMOTE_BROWSER_CHANNELS` allowlist and require the exact browser window's own main frame/document; they never authorize project/terminal mutations, and the main window cannot borrow a child's browser capabilities. Never register a handler on Electron's `ipcMain` directly. `did-start-navigation` also fires for a navigation the lock then cancels, so renderer-resource cleanup (terminal output consumers, PDF snapshot owners, interactive HTML previews) runs only for navigations that proceed; a cancelled attempt must leave the live window fully working. `src/main/window-security.ts` holds the document and sender rules. `tests/window-security.test.ts`, the image-map case in `scripts/test-markdown-preview-ui.mjs`, and the navigation step of the desktop workflow cover them.

The Command-K remote file browser opens a separate sandboxed BrowserWindow, with a bundled CJS preload exposing only `window.remoteBrowser`. The main process fixes its SSH connection from an active project or known connection ID; renderers cannot supply arbitrary SSH aliases. It starts at the focused remote project, or the selected host's home folder, and explicitly has file transfer scope beyond the project root. Existing Files remains project-bounded. The FileZilla-inspired list/preview split is resizable; sanitized Markdown, images, text and the shared PDF viewer support API injection without exposing the main bridge. All writes require the latest successfully listed non-sudo folder. Right-click Rename, Duplicate and Delete are restricted to a listed regular non-symlink file, checked against its listing revision on the host. Only sibling names are accepted and existing destinations must never be replaced. Duplicate copies on the host. Delete requires a native, owner-window confirmation with the host and full path, defaulting to Cancel; no recursive deletion. Upload accepts an explicit drop or picker selection of local disk files. Resolve native File objects in the preload; stream up to 20 regular files/1 GB per batch via the shared no-overwrite receiver, traversing from / without following symlinks. Never elevate writes. Refresh the folder without disturbing the user's preview or subsequent navigation. HTML previews never execute. Limits: four windows, three concurrent reads/32 queued reads per window, 5,000 listed entries/20,000 scanned, 1 MB text/5 MB images/32 MB PDFs, two simultaneous transfers and 20 transfer records per window. Keep active transfers reachable when trimming history. Download save dialogs authorize exact local destinations; streamed writes use a private temporary sibling, rename only on success and remove partials on cancellation/failure. Close, reload, renderer crash and shutdown abort reads/transfers and dispose transient PDF owners. Normal PDF caches remain unchanged. The real desktop workflow covers the production window, preload, renderer, Command-K, previews, restricted IPC, navigation, virtualized lists, resizing and download cleanup; `tests/remote-browser-files.test.ts` executes the actual Python/streaming code through a disposable fake SSH executable.

The remote browser's shield optionally unlocks one absolute, non-root folder for read-only listing, previews and downloads. The existing trusted-window IPC check and selected host still apply; normal Files and terminal permissions do not change. A private SSH process runs only the fixed sudo helper with system `/usr/bin/sudo` and `/usr/bin/python3`. The password is sent once on stdin in response to a random prompt marker, not stored or exposed in logs, argv, environment, or returned errors. Do not use passwordless sudo configuration as a prerequisite. The helper binds its root before accepting reads, traverses by directory descriptor without following symlinks, and allows only regular files. Lock, leaving the subtree, remote disconnect, window/document loss and five minutes without elevated requests revoke the helper, pending operations, and separately owned elevated PDF snapshots. Do not turn this into a generic privileged command runner or elevate downloads after a stale save dialog. Downloads already completed are ordinary local files. Test sudo with the isolated fake SSH/auth boundary only.

### Important files

- `src/renderer/components/App.tsx`: application shell, connection/project sidebar, project header, History UI, and Files UI.
- `src/renderer/components/ManagedTerminal.tsx`: xterm lifecycle, terminal tabs, launcher, rename/delete UI, dangerous mode, and response input.
- `src/renderer/src/components/ActionsPanel.tsx`: editable project Actions, latest-run output, rerun, stop, and deletion UI.
- `src/main/terminal-manager.ts`: PTY/tmux lifecycle, persistence, SSH attachment, state transitions, and terminal operations.
- `src/main/codex-pane-status.ts`: maps Codex terminal-title snapshots into PanePilot lifecycle states.
- `src/main/store.ts`: SQLite schema, migrations, project/session/activity persistence, and aggregate state.
- `src/main/conversation-indexer.ts`: read-only Codex/Claude JSONL discovery, parsing, caching, and full-text search.
- `src/main/remote-conversation-indexer.ts`: read-only, server-side normalization of Codex/Claude archives over SSH plus remote Codex session discovery.
- `src/main/file-service.ts`: bounded local file listing and previews.
- `src/main/remote-file-service.ts`: SSH-backed file listing and previews.
- `src/main/project-metadata-service.ts`: local/SSH `.panepilot` Notes and shared Action-definition persistence.
- `src/renderer/src/components/NotesPanel.tsx`: multi-note Markdown manager for local and SSH projects.
- `src/main/ssh-config.ts`: SSH alias discovery.
- `src/main/git.ts`: repository URL discovery.
- `src/main/google-drive-service.ts`: desktop OAuth with PKCE, secure project-scoped token access, and streamed local/SSH file uploads.
- `src/main/latex-project-service.ts`: LaTeX outline parsing, project settings, scoped chat launch, edit snapshots, and source diffs.
- `src/main/latex-paths.ts`: bounded relative LaTeX path and external URL validation.
- `src/main/latex-reference-index.ts`: bounded asynchronous local/SSH bibliography and label indexes.
- `src/main/latex-synctex.ts`: read-only, snapshot-bound forward source navigation using private SyncTeX artifact copies.
- `src/shared/latexIntelligence.ts`: reference metadata contracts and tolerant text-only bibliography parsing.
- `src/renderer/src/components/LatexProjectWorkspace.tsx`: LaTeX capability tabs and workspace orchestration.
- `src/renderer/src/components/LatexManuscript.tsx`: section outline, CodeMirror source editor, and agent-change decorations.
- `src/renderer/src/components/CodeMirrorLatexEditor.tsx`: the only Manuscript view over the shared, bounded Monaco text-model owner.
- `src/renderer/src/lib/latexCodeMirrorLanguage.ts`: MIT TeX mode plus PanePilot-authored completions and environment folding; no Overleaf code or grammar is vendored.
- `src/renderer/src/components/LatexAgentPane.tsx`: project/section chat selection, Ask/Edit modes, prompt composer, and tmux transcript.
- `src/renderer/src/projectTypeRegistry.ts`: renderer project-type definitions and workspace dispatch.
- `src/main/claude-hook-status.ts`: per-launch Claude hook settings, the POSIX hook script that writes `@panepilot_agent_state`, and the event-to-state rules.

### Storage

The database is:

`~/Library/Application Support/project-console/project-console.sqlite`

Core tables:

- `quick_notes`: one local, revisioned app-wide Thoughts and Checklist document, independent of project ownership.
- `markdown_previews`: at most fifty app-wide local Markdown snapshots, independent of project ownership; source files are never edited or deleted by the viewer.

- `connections`: local or SSH connection identities.
- `projects`: base project identity, type, connection, folder, repository URL, aggregate state, and timestamps.
- `terminal_sessions`: terminal profile, command, backend, tmux identity, provider session ID, legacy provider session name, lifecycle state, dangerous-mode flag, project-scoped archive flag, and saved output.
- `project_actions`: local mirror of shared command definitions and the terminal session containing only that client’s latest run.
- `activities`: project timeline entries.
- `agent_events`: idempotently ingested provider lifecycle payloads.
- `port_forwards`: saved loopback-only SSH forwarding configurations. Running processes are intentionally not persisted across app exits.
- `project_links`: client-local sidebar shortcuts from a terminal project to LaTeX projects. Navigation only; rows cascade with either project.
- `latex_projects`: type-owned main file, Overleaf URL, context-folder, and compiler settings.
- `latex_sections`: stable section identities reconciled from the main file and included sources.
- `latex_chat_sessions`: project/section scope and Ask/Edit mode for a terminal session.
- `latex_edit_snapshots`: bounded `.tex` baselines used to highlight agent changes until the user clears them.
- `latex_inline_edits`: accumulated inline editorial history containing each instruction, original selection, replacement, final Codex note, status, and rollback metadata.
- `latex_comments`: legacy client-local manuscript comments retained only as a one-time migration source when a project does not yet have `.panepilot/latex-comments.json`; new comment reads and writes use the shared project file.
- `google_drive_connections`: project-scoped Google OAuth client identity, encrypted refresh token, connected account label, and app-owned Drive folder.
- `google_drive_files`: project-relative paths mapped to app-created Drive files so later uploads update rather than duplicate them.

The old `projects.parent_id` column remains for migration compatibility but is unused and cleared on startup.

Do not put type-specific data into many nullable columns on `projects`. New project types should use their own table keyed by `project_id`.

## Terminal persistence and output

- Local and remote sessions use tmux when it is available.
- Each PanePilot terminal has its own tmux session name.
- The tmux session name must exactly match the PanePilot terminal name. Rename both as one operation.
- Rename takes a fresh host snapshot, resolves the saved terminal UUID and canonical project path, and targets its immutable server-local tmux ID rather than a cached name. A rename already applied by another client is idempotent; an unrelated session reusing the old name is never changed. An SSH response lost after rename is accepted only when a fresh snapshot proves the exact owned backend has the requested name. Genuine destination collisions, ambiguous ownership, and unavailable hosts leave SQLite unchanged. Discovery snapshots overlapping a rename cannot restore its old name. Rename refreshes the renderer through the existing metadata event without restarting or replacing the attached terminal or provider chat. `tests/terminal-rename.test.ts` covers local/SSH identity, stale names, collisions, response loss, and discovery races; the isolated desktop workflow checks real tmux rename and continued PTY input.
- New tmux sessions are tagged before the launch profile starts with the stable terminal ID, originating project ID, canonical project folder, profile, creation time, dangerous-mode indicator, and any known provider/LaTeX attachment identity.
- Creation chooses a name from one bounded, fresh `tmux -u list-sessions` name snapshot, plus saved names on that connection (including stopped/pending tabs). Never probe SSH repeatedly for each numeric suffix. Remote tmux resolution and name reads have an 8-second connection / 12-second total-command timeout; SSH/DNS/authentication failures must reject the launcher before creating a record, not silently choose a PTY fallback. Only an explicit successful missing-tmux result permits that fallback. Session creation/attachment also uses `-u` for Unicode names. `tests/terminal-start-names.test.ts` covers bounded collision handling, rapid starts, connection isolation, transport errors and retry.
- Session metadata also distinguishes ordinary terminals, Action runs, quick chats, and LaTeX chats. A live Action includes its bounded definition so another PanePilot client can reconcile it without exposing the run as a normal terminal. Legacy Project Q&A metadata is ignored by discovery.
- Discovery lists only the selected user's default tmux server, locally or over SSH. Tagged sessions whose canonical project folder matches exactly are imported or refreshed in local SQLite; untagged sessions are ignored unless they match a legacy local terminal record, in which case PanePilot adopts them by adding metadata.
- Another local PanePilot installation may attach to the same discovered session. Normal attachment does not detach an existing tmux client.
- Detaching an ordinary terminal closes only PanePilot's current tmux client. The tmux session and its process remain live and can be reattached from the same or another PanePilot client.
- Discovery uses bounded `BatchMode` SSH calls and no remote daemon, registry, or background service. Offline hosts leave the locally cached workspace untouched.
- Remote terminal SSH clients use server keepalives. Electron resume forces attached remote clients through exact-ID tmux verification and bounded reconnect backoff.
- PanePilot-managed Codex launches mirror `activity`, `run-state`, and `task-progress` into the tmux pane title. Discovery reads that shared snapshot so another laptop can recover current Codex state without consuming events.
- A provider session ID discovered after launch is mirrored into the live tmux metadata. The PanePilot terminal UUID remains the primary identity because provider IDs are not available at tmux creation time.
- Closing/detaching the renderer does not kill a persistent tmux session.
- After a local computer reboot, missing interactive tmux sessions wait durably in SQLite and resume only when their terminal surface is opened. SSH tabs use the same on-demand recovery after a successful host snapshot proves their backend missing: discovery/reconnect only marks them pending, while opening the tab or explicit Retry recreates tmux on that SSH host and resumes the exact saved provider ID. Unknown provider IDs never silently start a replacement chat. A cached surface retries only when selected again. Startup must never launch every saved agent. Recovery preserves the exact provider ID and per-terminal unsafe setting, survives app restarts and discovery, and rechecks tmux UUID and canonical project ownership before creating or attaching. Actions, custom commands, one-shot inline edits, explicitly stopped/restored tabs and archives remain stopped. Schema v23 recovers only older SSH endings explicitly recorded as missing tmux, retaining identities and output; this is client-cached recovery, not a host-database catalog or new remote daemon.
- Action tmux sessions are intentionally ephemeral: they end when the command exits. PanePilot deletes the prior run row before rerunning so only the latest output is retained.
- Action names, commands, and stable IDs are read from and written to `.panepilot/actions.json`. A client with legacy SQLite-only definitions exports them when the shared file does not yet exist.
- A PTY fallback is used when tmux cannot be found or created.
- Tmux preserves a still-running Codex process. A new Codex terminal includes `thread-id` in its session-local terminal title; PanePilot resolves the displayed reference against the project-scoped Codex archive and mirrors the full ID into `@panepilot_provider_session_id`.
- A stopped Codex terminal restarts only with `codex resume <exact-id>`. Provider session names are retained only for migration compatibility and are never used as a resume target.
- When the user supplies an exact Codex thread ID or Claude session ID at creation, PanePilot validates and links it before launch, mirrors it into tmux metadata, and starts with `codex resume <exact-id>` or `claude --resume <exact-id>`. Existing provider archives must be available on the selected local/SSH host; the field does not transfer conversations across machines. `tests/claude-session-id.test.ts`, `tests/terminal-start-names.test.ts`, and `scripts/test-terminal-launcher-ui.mjs` cover validation, local/SSH resume, identity-before-launch metadata, duplicate prevention, independent field drafts and modal shortcut order without launching real providers.
- Provider session discovery reads Codex `session_meta` archive records and does not depend on lifecycle hooks. Existing unlinked Codex terminals are reconciled on startup when their archives are available.
- Stopping an Action or agent capability, and deleting any live tmux-backed terminal, must directly kill the exact tmux session and verify that it is gone before marking it `completed` or removing it. Do not simulate tmux prefix keystrokes through the terminal UI.
- Local tmux resolution checks PATH plus common Homebrew/system locations.
- Custom hook environment variables must be passed through the pane's initial `env` command. A pre-existing tmux server does not automatically import arbitrary client variables.
- Saved non-Codex terminal output is capped in SQLite. Codex raw output is capped in main-process memory and is discarded when PanePilot exits.
- xterm replay must suppress `onData`; otherwise xterm protocol replies can be echoed into the PTY as numeric garbage.
- Raw PTY output must remain byte-for-byte intact. Codex remote-state recovery reads the tmux pane title separately and must never inject metadata into terminal output.

Archive and deletion rules:

- Terminal archiving stops its exact backend after confirmation and retains the tab and existing saved output for restoration; it is not deletion or detach-only.
- Archived terminals are hidden from normal tabs/sidebar lists but can be restored.
- Permanent deletion first closes an active terminal's exact backend session, then removes saved terminal output and associated ingested hook events.
- Provider-owned conversation JSONL is never removed by terminal deletion.
- Projects can be archived only when every terminal is `completed` or `error`.
- The confirmed project-archive action stops each exact active backend before applying that guard; a failed local or remote stop leaves the project active and reports the underlying failure.
- Project archiving is reversible and does not delete terminals, activity, files, or provider archives.
- An archived project can be permanently removed from the local PanePilot database. Cascading deletion removes its sessions, saved output, activity, and type-owned records while leaving the folder, `.panepilot`, and provider archives untouched.

## Remote Codex lifecycle snapshot

PanePilot does not install a remote agent daemon or maintain a per-client event spool.
Managed Codex launches receive a session-local terminal-title override for:

- `activity`
- `run-state`
- `task-progress`
- `thread-id`

Codex keeps these values current in the tmux pane. Remote discovery reads the pane
title beside the versioned PanePilot tmux options. `Working` or `Thinking` maps to
`running`, an action-required title maps to `needs-input`, and `Ready` after a
previously running state maps to `response-ready`.

Codex's `Queued follow-up inputs` footer can show a pending question while
the pane title still says `Working`. An attached Codex screen recognizes the
full footer (heading, positive question count with an optional elapsed-time suffix,
and either `shift+←` or `⇧←` answer shortcut) only within
the last eight rendered screen rows and marks the session `needs-input`.
Each visible-connection discovery pass also checks a bounded, rotating set of
detached working Codex panes and existing input alerts, including Ready panes,
through read-only captures that preserve physical rows. A valid screen without
the footer clears the queued-question alert to the title's running/ready state,
or idle when no title state is available; local Enter input is not required.
A failed or skipped capture cannot clear it, and an explicit approval-required
title retains its independent alert. Do not treat ordinary scrollback text or
non-Codex terminals as queued questions.

`task-progress` is the latest progress emitted by Codex `update_plan`; it is useful
context but is not by itself proof that a turn is running. Local and legacy sessions
continue to use the narrow rendered-screen fallback.

Remote provider session IDs and conversation archives remain on their SSH host. PanePilot queries them read-only with Python 3, filters by the remote project working directory on that host, and transfers only normalized conversation data. Remote archives must never be mistaken for local `~/.codex` or `~/.claude` data.

## Claude lifecycle hooks

Claude has no pane-title state like Codex, so PanePilot starts every tmux-backed Claude chat (ordinary terminals and LaTeX writing chats, including resumes through Force reload and recovery) with `claude --settings '<json>'`. Those hooks exist only in that Claude process. PanePilot never reads or edits the user's Claude settings files, and Claude merges these hooks with the user's own. PTY-fallback chats get no hooks.

Each hook runs one quiet POSIX `sh` script that writes the session-scoped tmux option `@panepilot_agent_state` as `<state> <unix-seconds> <hook-pid>`. It always consumes its payload, prints nothing (SessionStart and UserPromptSubmit output would otherwise reach the model), exits 0, and needs only `sh`, `awk`, `date` and the absolute tmux path resolved at launch. That works the same over SSH.

Only the Stop callback embeds the message classifier; other callbacks consume their payload directly. Keep the complete launch command, including initial tmux metadata and the SSH interactive-login wrapper, below tmux's command-message limit. Repeating the classifier in every callback previously made SSH Claude creation fail with `command too long` while Codex continued to work. The private-socket regressions in `tests/claude-hook-status.test.ts` exercise full local/SSH launches, fresh/resumed chats and LaTeX metadata with a fake provider, and retain a 12 KiB command budget for headroom. Never drop lifecycle hooks or change provider settings to work around launch size.

| Claude event | Recorded state |
| --- | --- |
| `SessionStart` (startup, resume, clear) | `idle` |
| `UserPromptSubmit`, `PostToolUse` | `running` |
| `PreToolUse` for `AskUserQuestion`/`ExitPlanMode`; `Notification` `permission_prompt`/`elicitation_dialog` | `needs-input` |
| `Stop` | `needs-input` when the final non-empty line of `last_assistant_message`, skipping at most eight trailing list items and markdown closers, ends with `?`; otherwise `response-ready` |
| `StopFailure` | `needs-attention` |
| `Interrupt` (Esc, denial, rewind) | `idle` |
| `Notification` `idle_prompt` | `idle`, only when the current value is `running` |

The option is read the same way PanePilot already reads tmux:
- **Discovery:** the session list format appends `#{@panepilot_agent_state}` as its last field, so every local and SSH discovery pass sees detached chats.
- **Attached tabs:** the existing "esc to interrupt" screen marker sets Working instantly. Each marker change triggers a short bounded series of exact-session reads (`display-message`, never a steady poll) for the turn's outcome.
- **Older chats:** tabs whose option is empty (chats started before this feature, or Claude releases that reject the settings) keep the screen-only Needs attention fallback.

`claudeHookTransition` applies each distinct value once per PanePilot process. After a restart, it adopts a finished/failed outcome only when SQLite still shows the turn as active. Acknowledging a response is therefore never undone by the next poll. `needs-input` stays sticky until a later hook event (for example `PostToolUse` after an approval) proves work resumed.

Users may show the same value in a Claude status line by reading `#{@panepilot_agent_state}` for `$TMUX_PANE`.

## Dangerous agent mode

Dangerous mode uses:

- Codex: `--dangerously-bypass-approvals-and-sandbox`
- Claude: `--dangerously-skip-permissions`

Safety invariants:

- Checked by default in new Codex, Claude, and LaTeX chat launchers; the user can uncheck it before each launch.
- Per-agent-session choice, never a hidden global preference; login shells always launch without bypass.
- No additional confirmation on launch, resume, or reboot recovery after the user enables it for a terminal.
- Persistent `unsafe` badge on the terminal.
- Activity history records that permission checks were disabled.
- UI language must explain that this is intended only for isolated or disposable environments.

## Conversation history

Local archive sources:

- Codex: `~/.codex/sessions/**/*.jsonl`
- Claude: `~/.claude/projects/**/*.jsonl`

Remote projects use the same paths under the selected SSH user's home directory. Remote scanning runs server-side, is bounded by an SSH timeout/output cap, requires Python 3, and is cached separately from local indexing.

Conversations are associated with a project by working directory. The indexer:

- Reads provider archives without modifying them.
- Caches parsed files by mtime and size.
- Produces normalized user/assistant messages.
- Preserves the provider's actual session ID so a stopped Codex terminal can resume the exact chat.
- Searches title, working directory, and complete message content.
- Returns snippets and match counts.
- Highlights query matches in the selected conversation.
- Groups explicitly related subagent transcripts in collapsible parent/child lists; search preserves the ancestors of matching children. Agent display names participate in search.

Run `node scripts/test-chat-history-subagents.mjs` for an isolated Electron interaction smoke test. It uses fixture conversations and a temporary profile, never the user's app data or running PanePilot session. Set `PANEPILOT_UI_SCREENSHOT` to save an optional screenshot.

Known scaling limitation: search currently scans the in-memory parsed conversations. If archives become large, introduce a SQLite FTS index with file mtime/version tracking rather than repeatedly parsing every archive.

## File and repository behavior

- While Files is the active capability, Command/Control + 1–9 opens the corresponding rendered explorer row, including `..` as row one when present and using search-result order during search. This overrides direct terminal-number selection only in Files, in both terminal and LaTeX projects; a missing/loading/empty row never falls through to a background terminal. The existing focused-pane, modal, repeat and composition guards remain authoritative. Opening uses the existing row action, preserving temporary tabs and drafts. `scripts/test-file-tabs-ui.mjs` covers local/SSH fixtures, parent/search order, modal guards and split-pane targeting; the real desktop workflow verifies both workspace types.
- Top terminal menu/close and Files close controls float over the right title edge with a short opacity reveal and a transparent leading gradient; they reserve no title width and never move neighboring tabs on hover. Selected tabs are also quiet at rest. Keyboard-visible focus exposes controls, and an open terminal menu retains its trigger. Hidden controls do not intercept pointer input; reconnect affordances, attention colors, dirty indicators, tab dragging, close semantics and full active titles at rest remain intact. Reduced motion removes the reveal transition. `scripts/test-tab-title-layout-ui.mjs` checks hover/focus, hit testing, unchanged geometry, fade and reduced motion alongside title overflow behavior.
- Every commit in the horizontal Git timeline shows its compact authored age (for example `5m ago`, `2h ago`, or `3d ago`) directly beneath its short hash, including dense branch slices. Hover exposes the full local date, time, and timezone. Relative ages update once a minute while the modal is open and visible, with an immediate refresh on return; this does not fetch Git data, move the graph, or copy a SHA.
- Local file operations are bounded to the project folder.
- Local Files listing, open, preview, and download requests use asynchronous filesystem calls (`listLocalFilesAsync`, `openLocalPathAsync`, `previewLocalFileAsync`, `downloadLocalFileAsync`) so a large folder or file cannot stall terminal output and other IPC. Listing resolves the project root once and checks entries with bounded concurrency; download copies off the main thread. Do not reintroduce synchronous filesystem work for these renderer requests.
- Remote file operations execute through SSH.
- Choosing a folder for a new SSH project browses that host's filesystem, starts at the remote home directory, and also permits direct path entry. Creation validates and stores the canonical remote path. It must never open the local native folder dialog.
- Ordinary text and generic binary previews are truncated at 1 MB. Supported image previews are capped at 5 MB.
- In project Files, CSV and TSV files default to Table with a per-tab Monaco Source view. Local and SSH previews read up to 25 MiB, while editing stays capped at 1 MiB. An incomplete trailing record in a truncated preview is not counted. Clean, read-only large tables release their payload on tab switch or unmount and reload upon selection; unsaved drafts remain pinned. A worker handles parsing, filtering, sorting and range copy; the grid virtualizes both axes. To bound unusually dense files the table stops at 1,000,000 records, 4,000,000 cells or 4,096 columns and displays a notice. Source uses matching, visible-range decorations. The table never rewrites the file: sorting/filtering is presentation only and edits go through the existing Source draft and save workflow.
- `.pdf` files in Files open in the shared continuous PDF.js reader on local and SSH projects, including terminal-link opens. Ordinary preview IPC returns metadata only, never PDF text or a large payload in the Files tab cache. The separate, asynchronous PDF snapshot read is bounded to 32 MB, validates the PDF header and canonical project root, rejects non-regular files and changed-during-read content, and uses the existing owner-scoped immutable snapshot store. Files has page navigation, zoom, explicit Reload, and native exact-snapshot Print, but no LaTeX compilation controls or watcher. Its snapshot keys and per-file reading position are independent of the LaTeX compiled preview; Files reload must never advance the LaTeX snapshot. PDF.js is lazy-loaded, parses without eval support, and renders canvases rather than running document scripts. Existing temporary/kept tabs and file actions remain unchanged. Invalid/oversized PDFs offer a non-destructive retry/download explanation; a failed reload retains the last good document. The shared PDF UI fixture covers file-path isolation, reading restoration, reload/retry and printing; the desktop workflow renders a real multi-page PDF through production IPC and the bundled worker.
- Project notes are separate UTF-8 Markdown files under `.panepilot/notes`, each capped at 1 MB. The metadata and notes directories and note files reject symlink targets; local and remote writes replace files atomically.
- The file preview toolbar can download the authoritative saved file through a native Save dialog. Local files are copied directly; remote files are streamed over SSH without applying the 1 MB Monaco preview limit.
- File previews use a locally bundled Monaco editor with language detection. Markdown adds a sanitized GitHub-style Preview/Source mode; relative project images use the same bounded preview IPC and secure external images may load without a referrer. Editing requires an explicit Edit action and saving is bounded to existing files no larger than 1 MB.
- HTML uses the same per-tab Preview/Source workflow and unsaved draft handling. Static stays the default; pages using JavaScript show a hint to choose the explicit Interactive mode. Interactive supports local/SSH sibling scripts, DOM/SVG/canvas rendering, and controls without an app/Node bridge, while keeping project access read-only and blocking remote web assets. It is for trusted HTML, not an OS-level network sandbox; fonts, media, and eval-based libraries remain unsupported. Run `node scripts/test-html-preview-ui.mjs` for the static regression and `node scripts/test-interactive-html-preview.mjs` for real Electron opaque-origin, capability, rendering, controls, and revocation checks. Set `PANEPILOT_HTML_DEMO` to a local HTML path to test an actual page with its sibling assets; `PANEPILOT_UI_SCREENSHOT` saves an optional screenshot. Tests use temporary profiles and never restart the real app. The sub-agent toolbar test remains `node scripts/test-subagent-toolbar-ui.mjs`.
- Explorer toolbar/context actions create empty files and folders or rename existing entries on local and SSH projects. Creation and rename accept a single basename, remain inside the canonical project root, reject collisions, and never overwrite. Monaco's context menu and the preview header can copy the full local or `ssh-alias:/path` reference, rename the saved file, and download it through the native Save dialog.
- Terminal links recognize project-contained path-like text and optional line/column suffixes. Unencoded trailing prose periods are excluded from the path and clickable range without changing internal extension dots or dotfiles. Clicking a link switches to Files, opens the authoritative file in Monaco, and reveals the requested line and column when present.
- Relative terminal links resolve against the project folder.
- Repository URLs are currently auto-discovered only for local projects.
- The project context menu opens the repository when one is available.
- The top toolbar manages the focused project's independent rclone Google Drive remote and attached folder. The Files preview uploads the authoritative saved file currently open in Monaco, not an unsaved draft; local files are copied directly and SSH files use a cleaned-up temporary local copy. The project-relative path is retained below the attached folder. Re-uploading that path updates the destination, and the private Drive item link is returned and recorded in project activity. A separate explicit action calls `rclone link` for the uploaded path, copies the public URL, records it in activity, and exposes an unlink action; upload never enables public access on its own.

## LaTeX projects

- A LaTeX project is folder- and connection-backed, like a terminal project, but its type-specific settings live in `latex_projects`.
- The default main file is `main.tex`; users can choose another project-relative `.tex` file during creation or in project settings.
- The default compiler is Auto, preserving latexmk's configured PDF engine and falling back to pdfLaTeX when none is selected. Project settings offers explicit pdfLaTeX, LuaLaTeX, and XeLaTeX overrides, retained in client-local SQLite. Existing projects migrate to Auto without changing files. The app passes only validated compiler choices, retains bounded/noninteractive compile flags and the source directory behavior, and leaves bibliography commands/configuration to latexmk. `tests/latex-compiler.test.ts` checks local/SSH routing and shell quoting, configuration precedence against real latexmk when installed, validation, and settings retention; the desktop workflow checks the actual settings dialog and IPC.
- The optional context folder defaults to `context`. Agents are told they may inspect it and other paper sections when relevant.
- Manuscript defaults to Quiet Desk. The numbered outline uses navigation ordinals only. Chat, Comments and Edits share one resizable inspector; keep the xterm and draft mounted but inactive when hidden. Proof Split fits the same PDF viewer alongside the editor without compiling or replacing the snapshot. Focus centers larger type with a section rail. Neither reading layout should permanently change the project sidebar preference or collapse the other project pane. Review pairs document-ordered comment/edit cards with display-only CodeMirror markers, never mutating the draft to show removed text. Ambiguous replacement anchors must stay unmarked; use the existing guarded rollback path.
- Manuscript uses lazy-loaded MIT CodeMirror 6 packages, not an Overleaf server, grammar, or application port. It includes command/environment snippets, project-wide reference completions, folding, bracket matching, search, and bounded locally rendered math hovers. PDF-to-source navigation and an Overleaf visual editor are not implemented.
- `latex-reference-index.ts` reads project-contained `.tex`/`.bib` files asynchronously, with local/SSH parity, 20,000 visited entries, depth 32, 256 files, 1 MB per file, and 8 MB total source bounds. Hidden paths, vendor dependencies and symlinks are skipped. Tolerant BibTeX/BibLaTeX parsing never interprets TeX, retains key/title/author/year/path, handles string concatenation and nested fields, and yields between files. The final index is bounded to 5,000 unique citation/label entries and 1 MB with explicit partial-scan warnings; a 24-location main-process cache coalesces reads and expires 15 seconds after settlement. Only the visible manuscript refreshes every 30 seconds; late responses are discarded and failures retain known suggestions. Live draft labels/bibitems supplement saved project data. Comma-separated citations never replace earlier keys.
- `latexMath.ts` extracts delimited math and common equation environments while masking comments/verbatim, preserving escaped delimiters, and limiting each expression to 8,000 characters. Hover, Command/Control+Shift+M, or the editor context action lazy-loads bundled KaTeX and fonts. Rendering uses fresh macro state, trust=false, 300-expansion/12-em bounds and sanitized HTML/MathML, never source mutation, external assets or a TeX process. Unsupported package/preamble syntax has a safe text fallback. Escape, document/selection changes and disposal invalidate pending keyboard previews.
- **Show in PDF** is an explicit cursor action in Manuscript. It flushes the guarded draft, reveals the existing persistent viewer in place or in PDF Preview, and issues one owner/key-validated SyncTeX query for its exact snapshot. Compiles add `-synctex=1` without changing engine selection. Immutable snapshots retain the captured PDF/sidecar hashes; source newer than the PDF, missing/mismatched data, and changes during a query require explicit Recompile rather than adopting another PDF. `latex-synctex.ts` validates project-contained `.tex` paths/positions, bounds PDF/sidecar/decompressed data to 32/8/32 MB and command output/time, disables SYNCTEX_VIEWER/SYNCTEX_EDITOR, and queries restricted temporary copies because the tool may remove competing sidecars. Success/failure removes copies; abrupt termination can leave OS temporary data. Local and SSH use the same guards. Only the selected result page is measured for the amber five-second marker, respecting viewport rotation, zoom and persistent chat/reader state. Hidden/superseded requests cannot steal navigation. No compile/reload, provider invocation or project write is triggered by a query.
- CodeMirror implements `LatexEditorHandle` over the existing `EditorModelPool` and Monaco text model, including guarded draft ownership, tracked selection decorations and undo. CodeMirror does not mount a second Monaco DOM editor. Incremental UTF-16 line/column edits preserve CRLF source conventions and synchronize split panes without letting a stale mount replace a live draft. Comment cards follow the visible editor's coordinates/scroll; image hovers reuse the bounded preview resolver. Manuscript ignores the legacy per-project editor preference. Files retains its independent Monaco editor, including TeX highlighting.
- `tests/latex-codemirror.test.ts` covers escaped-percent highlighting, completions and nested folding. `scripts/test-latex-editor-preview-ui.mjs` exercises real Manuscript/CodeMirror/shared-model UI with synthetic local/SSH file IPC and delayed AI replies: replacement, concurrent/overlapping typing, rollback, undo, autosave, proof notes, external refresh, view retention, and shared document ownership. It does not launch actual providers or connect to an SSH host. The desktop workflow additionally verifies the lazy editor chunk under production CSP, actual source save/refresh IPC, retained PDF switching and direct startup into CodeMirror.
- `tests/latex-intelligence.test.ts` exercises bounded BibTeX/source parsing, math extraction, index isolation, limits and local/SSH parity. `tests/latex-synctex.test.ts` checks protocol/path guards and, when installed, real pdfLaTeX/LuaLaTeX included-file navigation (including nested main paths), stale-build rejection and disabled viewer commands. The editor UI fixture checks safe MathML rendering, bundled fonts, project suggestions and source requests. The PDF fixture checks location markers, stale-query errors and latest-intent navigation without a reload. The desktop workflow uses production IPC for indexes, bundled math and snapshot ownership, with no real compiler/provider invocation.
- The outline reads sectioning commands from the main document and recursively included `.tex` files. A common `\section{...}` followed by `\input{...}` maps the section to the included source file.
- Section rows are reconciled rather than recreated so attached chat identities survive ordinary title and line-number changes.
- A LaTeX chat is a normal persistent Codex or Claude terminal session plus a type-owned attachment to the whole project or one section.
- The attachment is committed before tmux starts. New-session metadata therefore includes its LaTeX kind, scope, mode, and portable section identity in the first snapshot. Remote reconciliation repairs a stale generic snapshot from a known local attachment instead of demoting the chat.
- Ask mode tells the provider not to modify files. Edit mode scopes the requested edit and captures a baseline of bounded `.tex` files before the first submitted edit.
- The renderer polls source diffs while an edit runs. Added and modified source is decorated in CodeMirror; removed source is displayed in an inline view zone. Highlights remain until the user clears them.
- Chat prompts must go through the LaTeX composer so PanePilot can add the current mode, section, main-file, and context-folder instructions.
- Git repository URLs use the base project capability. Local repositories are auto-discovered, while any LaTeX project can store a manual web URL. The Overleaf URL is independent and type-owned.
- Both GitHub/repository and Overleaf actions use validated HTTP(S) external links.
- The PDF viewer keeps one continuous scroll surface, renders pages near the viewport, and stays mounted after first use so capability switching does not reset the reader. Its manual Recompile action invokes `latexmk` locally or over SSH with a three-minute/output bound and reloads the PDF without returning to page one.
- The renderer keeps the last successful workspace map per LaTeX project for its current lifetime. Reopening a known project renders that map immediately without an automatic source rescan; explicit Rescan and structural source saves refresh it in the background, and a failed background refresh does not replace the working editor.
- LaTeX source auto-save is always on. It debounces writes, keeps the manual Save action available, and refreshes the section map only when structural section/include commands change.
- Manuscript and PDF Preview stay mounted after first use and share the same mounted writing-chat margin. Their collapse control and accessible drag gutter update a project-scoped local layout preference, while switching between the two views preserves CodeMirror, PDF.js, and the active chat terminal.
- PDF Auto compile is off by default and persisted locally per project. While enabled for the active project, a bounded local/SSH source-revision check detects `.tex` changes and invokes the existing compile path; while disabled, no watcher or compiler runs, and only manual Recompile replaces the cached PDF snapshot.
- `.panepilot/latex-comments.json` is the authoritative, 1 MB-bounded project comment file for both local and SSH LaTeX projects. It rejects symlinks, is replaced atomically, and contains versioned comment records without a client-local project ID so the same folder can be opened by multiple PanePilot installations.
- Do not store document source in SQLite. Files remain authoritative locally or on the selected SSH host.

## Adding another project type

This is the most important extension point. Do not add a large `if (project.type === ...)` chain throughout `App.tsx`. The current single-type implementation is compact but should be refactored into a project-type registry before implementing writing projects.

### Target model

Separate three concepts:

1. **Base project identity**
   - `id`
   - `type`
   - `name`
   - timestamps
   - optional connection/location identity

2. **Type-owned data and behavior**
   - Stored in a type-specific table.
   - Read and mutated through a type-specific service.
   - Rendered by a type-specific workspace component.

3. **Reusable capabilities**
   - Files
   - Repository
   - Terminals
   - Agent history
   - Search

A project type selects capabilities; a capability should not be hard-coded as belonging to only one type. For example, a future writing project might still optionally use Files or an agent terminal.

### Recommended registry

Introduce a renderer registry with a shape similar to:

```ts
interface ProjectTypeDefinition {
  id: ProjectType;
  label: string;
  description: string;
  capabilities: Array<'terminal' | 'files' | 'repository' | 'agent-history'>;
  Workspace: React.ComponentType<ProjectWorkspaceProps>;
  createFields: ProjectCreateFieldDefinition[];
}
```

Use the registry for:

- The New project form's type selection.
- New-project form fields.
- Project workspace dispatch.
- Available tabs and actions.
- Empty states and labels.

Main-process behavior should use a corresponding service registry:

```ts
interface ProjectTypeService {
  type: ProjectType;
  create(base: Project, input: unknown): void;
  delete?(project: Project): void;
  summarize(project: Project): ProjectTypeSummary;
}
```

This prevents the renderer registry from becoming responsible for persistence.

### Concrete implementation sequence

The renderer and main-process project-type registries are now in place. Before adding another type:

1. Add the renderer definition and main-process type service instead of branching throughout `App.tsx`.
2. Reuse capability components such as Files, History, and agent conversation history.
3. Decide whether the new type requires a folder and connection.
   - If not, migrate `projects.folder` and `connection_id` into a generic optional location model.
   - Do not use fake folders or fake local connections for non-location projects.
4. Add a type-specific table and migration.
5. Extend `ProjectType` in `src/shared/types.ts`.
6. Add type-specific IPC methods and mirror them through preload and renderer declarations.
7. Add type-aware creation validation.
8. Add focused tests for creation, reload, switching, and deletion.

### Writing project example

A writing project should not be implemented as a terminal project with different labels. A reasonable first model is:

```text
writing_projects
  project_id       PRIMARY KEY -> projects.id
  document_root    nullable path or workspace identifier
  primary_document nullable document id
  workflow_state   idea | outlining | drafting | revising | complete
  settings_json
```

Potential writing workspace capabilities:

- Outline
- Draft editor
- Research/source library
- Revision history
- Agent conversations
- Optional Files and Terminal tabs when the project is location-backed

Questions that require owner input before implementing writing projects:

- Is a writing project always backed by a local/remote folder, or can it live entirely in PanePilot?
- Is the primary unit one document, a collection, or both?
- Should drafts be plain Markdown files, database records, or user-selectable?
- Should writing-agent history use Codex/Claude terminal sessions, an API integration, or both?
- Which sidebar state replaces terminal-centric states for writing workflows?

Do not implement the writing type until these decisions are answered.

## Known gaps and future work

- Continue splitting the single CSS file into project-type/capability modules.
- Add formal unit and integration tests.
- Add SQLite FTS when conversation volume warrants it.
- Add project deletion and connection health diagnostics.
- Improve remote repository discovery.
- Decide and implement the writing project model.

## Desktop resource bounds

- Codex replay uses a byte-counted segmented buffer. Appending small chunks must not repeatedly encode or copy the whole retained replay. Preserve UTF-8 boundaries, terminal control sequences, and the existing 512 KiB bound; other profiles keep durable output.
- Action completion polls read lifecycle metadata only while the command runs. Final capture is bounded on the project host, including over SSH, and capture failure must not hide an observed exit status. Keep the already streamed output when final capture is unavailable.
- Reconnecting terminals use one retry clock per connection and share its fresh tmux snapshot. Discovery joins an already-running scan. Explicit Retry wakes the connection clock; a failed host read must never complete its terminals. Async launch/attach/stop/delete operations serialize by session or connection as appropriate, and shutdown cancels pending subprocess work before it can start another backend.
- Inactive terminal workspaces render only their retained surfaces. A fallback first tab must not create an extra surface outside the physical pane's four-entry cache. A hidden LaTeX writing margin keeps its chat/draft but sends no terminal input, resize, or composer submission.
- Markdown project images have bounded admission: at most 16 unique paths and 16 MiB of data-URL text per document, with three actual reads in flight across previews. Repeated DOM images also count toward displayed bytes. Cancel queued work on document changes/unmount and keep accessible limit explanations; HTTPS external images retain their existing browser-loading behavior.
- Notes, shared Action definitions, and comment migration/mutations serialize by canonical project location across service instances in one main process. Their local filesystem and SSH operations are asynchronous. This does not coordinate separate PanePilot processes or different SSH aliases for the same host; cross-client conflict handling remains separate work.
- SSH folder browsing, canonical project-folder verification, and connection checks use asynchronous child processes. Canonical verification must not enumerate an entire directory just to establish its path.
- Terminal output has one ordered session queue. PTY reads pause above the 256 KiB threshold and resume below 64 KiB; native delivery may overshoot by one chunk. Each renderer surface has its own consumer identity and sequence, acknowledges only after xterm parses replay/live output, and unsubscribes on disposal. Closing/reloading/crashing the renderer releases its credits. A hung live consumer intentionally backpressures the PTY until recovery; never discard arbitrary terminal control bytes. Non-agent tmux sessions do not need a duplicate headless screen; agent/plain-PTY screens keep visible rows without scrollback.
- Local provider archive IO, parsing, search, and provider-ID lookup run in one worker with explicit archive roots. The catalog holds summaries; parsed details have an 8-entry/16 MiB estimated retention budget. Oversized individual archives remain readable/searchable without being cached. Catalog metadata and transient parse memory still scale with input. Remote archive scans share in-flight work and a bounded expiring cache.
- Managed Monaco models count live editor owners across split panes. Retain at most 32 unowned clean models and 16 MiB of accounted clean text; dirty/live models are pinned. Refresh an unowned clean model from the current saved snapshot, but never overwrite another pane's live text with a stale mount. Notes and LaTeX dirty snapshots survive cache churn and continue blocking update restart. These text/count limits do not bound Monaco's total heap or undo storage.
- Inactive, clean Files image payloads have a separate 16 MiB accounting budget. Eviction retains tab/navigation identity and reloads the exact file on selection without replacing a draft. Active images, text snapshots, and drafts remain outside that budget.
- PDF snapshots are immutable and owner-scoped to one renderer document. PDF.js must accept a snapshot before it becomes the cached latest version. A 16 MiB hot Buffer budget spills cold snapshots into permission-restricted temporary files; a revisit reads that immutable file, never a newer project PDF. Split panes keep independent leases for exact printing. Normal renderer/app disposal removes files; abrupt termination may leave restricted temporary files for OS cleanup. Disk use grows with accepted project/path snapshots and active older leases. Page acquisition is near-viewport; lightweight geometry and page-relative anchors preserve variable-page reading position across zoom, recompilation and remounts.
- Optional Git and visible Manuscript diff refreshes settle before rescheduling and sleep while the document is hidden. Foreground return refreshes promptly; stale session/project replies cannot replace current results. Required tmux discovery remains active with settlement scheduling, and enabled auto-compile keeps its existing active-project policy. Git status reads coalesce; root/origin metadata has a bounded short-lived cache.
- Renderer-only libraries are build dependencies. The package ships their compiled renderer assets and license/notice files; main-process native/runtime dependencies and their required transitive dependencies remain production dependencies.

## Development and validation

Install and run:

```bash
npm install
npm run dev
```

Validation:

```bash
npm run typecheck
npm run build
git diff --check
```

Run `node scripts/test-terminal-drop-status-ui.mjs` for an isolated status-bar transfer smoke test covering the left Copy paths action, YOLO visibility, compact layout, clipboard feedback, and partial failures. It uses a temporary Electron profile and never restarts the running app.

Run `node scripts/test-actions-order-ui.mjs` for the hidden Actions fixture. It checks drag/drop, saved per-project order and selection, project isolation, exact-session requests without replay, empty hydration/deletion fallback, split-pane synchronization, click safety, unchanged output, cancellation, live refresh, keyboard ordering, edge scrolling, reduced motion, and unmount cleanup without opening the real workspace or starting backends.

Run `node scripts/test-last-action-ui.mjs` for a hidden synthetic-IPC footer fixture. It checks first-action fallback and saved order, last-run priority, direct Run and live status, duplicate guards, parity with the existing status popup skin, pointer/keyboard focus safety, unchanged footer height, original-project refresh, local/SSH/LaTeX behavior, and greyer sidebar selection with attention yellow retained. It also checks the floating completion pill's exactly-once delivery, upward fade, reduced motion, background/fast runs, bounded bursts, and absence of false success or replay. No project commands or real workspaces are opened.

Successful Action exits emit a live completion detail on the existing terminal-state event. One app-wide listener shows a compact Run complete pill, with the action and project names, rising from the bottom Actions tool and fading after 2.8 seconds. It never steals focus, intercepts pointer input, or expands the footer; reduced motion fades without travel. Split panes and project switching do not duplicate notifications. The latest three simultaneous completions may be visible, with bounded exact-session deduplication. Stopped/failed actions, provider chat completion, hydration, and reopening old results never report successful completion. Hidden-document notifications are discarded rather than replayed on return. The real desktop workflow also verifies delivery from an isolated tmux Action through production main/preload/renderer IPC.

Run `node scripts/test-file-tabs-ui.mjs` for a hidden local/SSH Files fixture. It checks temporary replacement, keeping by tab click/double-click, coalesced slow reads, edit/draft protection, latest-intent cancellation, line targets, workspace caching, and stable search-result double-clicks without accessing actual project files or restarting PanePilot.

Run `node scripts/test-tab-title-layout-ui.mjs` for isolated Electron layout checks of project terminal and Files tab strips using their real styles and active-tab reveal hook. It verifies full natural titles before crowding, selected-title priority, inactive ellipsis, long-title wrapping, overflow and resize recovery, compact ordinary height, and unchanged workspace scroll without any real sessions or files.

Run `node scripts/test-terminal-archives-ui.mjs` for an isolated archive dialog/tab-bar fixture. It checks spare-space and long-title behavior, project-scoped filtering, restore failures and duplicate guards, confirmed deletion, focus trapping/restoration and busy Escape without reading user workspaces or launching backends. The built desktop workflow smoke additionally exercises actual Archive/Restore IPC against its private tmux socket.

Run `node scripts/test-subagent-order-ui.mjs` for a hidden sub-agent fixture with actual read-only xterm surfaces. It verifies status-priority ordering, full-list pagination, stable output refreshes, retained terminal nodes during status moves, and polling cleanup without reading real archives or opening the user's workspace.

Run `node scripts/test-terminal-surface-cache-ui.mjs` for actual xterm surface counts across cached projects and hidden LaTeX writing-chat input/resize checks. Run `node scripts/test-markdown-preview-ui.mjs` for bounded image reads, repeated images, canceled/stale reads, and sanitized-link behavior. Both use synthetic IPC and temporary Electron profiles.

`tests/project-links.test.ts` covers link validation, ordering, idempotency, archive/removal cascades, the v27 migration, and the sidebar shortcut helpers. The desktop workflow below links, opens (sidebar and Command-K), and unlinks a LaTeX project through production IPC; set `PANEPILOT_LINK_SCREENSHOT` to save an optional screenshot.

Run `node scripts/test-desktop-workflows.mjs <report.json>` after building for a real-main/preload/renderer smoke using temporary SQLite/projects, a private tmux socket, fake SSH/rclone, synthetic archives, and test-only OS guards. It never launches the installed app or a provider agent. `node scripts/test-editor-model-ownership-ui.mjs`, `node scripts/test-latex-pdf-ui.mjs`, `node scripts/test-notes-draft-cache-ui.mjs`, `node scripts/test-files-image-cache-ui.mjs`, `node scripts/test-terminal-output-ui.mjs`, and `node scripts/test-optional-polling-ui.mjs` cover the corresponding lifetime/flow contracts.

Second-pass comparison launchers are `node scripts/benchmark-conversation-archives.mjs --output <report.json>`, `node scripts/benchmark-pdf-snapshots.mjs <report.json>`, `node scripts/benchmark-optional-polling.mjs <report.json>`, and `node scripts/benchmark-terminal-flow.mjs <report.json>`. Run serially after tests/builds. Preserve prior evidence and interpret each fixture's limits before attributing CPU, memory or latency changes to application behavior.

The reproducible desktop audit workloads are `node scripts/benchmark-desktop.mjs <output.json>`, `node scripts/benchmark-desktop-renderer.mjs --output <output.json>`, and `node scripts/benchmark-desktop-package.mjs [app-path] --output <output.json>`. Keep the original evidence under `audit/desktop-2026-10-29/` unchanged; write comparison results separately. Run timed workloads serially after builds and tests finish. CPU/IO measurements are not calibrated power or battery-life measurements.

`node-pty` requires its native macOS `spawn-helper` to be executable. npm can reinstall the prebuilt helper without its executable bit, which surfaces as the otherwise opaque `posix_spawnp failed` error before any shell starts. The pinned `node-pty` 1.1.0 release also leaks macOS kqueue, slave PTY, and low-numbered file descriptors as sessions exit; a long-running PanePilot process can therefore exhaust its descriptor limit and surface the same error. `scripts/prepare-node-pty.mjs` applies the idempotent source backport before rebuilding and fixes helper permissions. `postinstall`, `predev`, and `prestart` must keep running that preparation guard.

When main-process code changes, stop and restart `npm run dev`; Vite hot reload alone does not restart Electron's main process. Newly injected tmux environment variables only apply to newly created sessions.

Packaged builds must always load the bundled renderer, even when `ELECTRON_RENDERER_URL` is inherited from a development terminal. Use that URL only when `!app.isPackaged`. Verify an installed build's rendered window with the dev server stopped; a running process alone does not establish a successful launch.

## Change checklist

For any change:

1. Preserve local and remote connection behavior.
2. Check whether it is base-project behavior, type-specific behavior, or a reusable capability.
3. Keep provider lifecycle state separate from terminal-process existence.
4. Keep permission/input states sticky until a real response/continuation; Codex queued-footer alerts instead follow the last-eight-row visibility rule.
5. Avoid destructive actions without confirmation and stopped-session validation.
6. Update shared types, main IPC, preload, renderer declarations, and UI together.
7. Add a forward-compatible SQLite migration.
8. Run typecheck, build, and focused smoke tests.
9. Restart Electron for main/preload changes.
10. Commit and push validated scoped changes automatically.

The repository uses npm and tracks `package-lock.json`. Do not add the unrelated `pnpm-lock.yaml` unless the owner intentionally switches package managers.
