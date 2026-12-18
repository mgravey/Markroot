# Markroot documentation

## Architecture

Markroot is a pnpm workspace. Every package exposes contracts from its public `src/index.ts`; implementations are composed only by the web application.

| Package | Responsibility |
| --- | --- |
| `@markroot/core` | Errors, revisions, operations, progress, paths, and shared types |
| `@markroot/workspace` | File System Access API and in-memory workspace adapters |
| `@markroot/history` | Branching undo tree, checkpoints, JSON validation and browser-local storage adapter |
| `@markroot/document` | Canonical source session, block mapping, edits, and search |
| `@markroot/metadata` | YAML front matter: title block, Quarto author/affiliation resolution, Pandoc normalization |
| `@markroot/rendering` | Stable mapped preview and pluggable Pandoc engine contract |
| `@markroot/citations` | BibTeX indexing, doi.org/arXiv lookup and the browser citation cache |
| `@markroot/git` | Local isomorphic-git operations over the selected folder |
| `@markroot/review` | Word/character changes and accept/reject review drafts |
| `@markroot/comments` | Git-tracked YAML sidecars, revision-aware anchors, replies, and legacy migration |
| `@markroot/export` | Pandoc HTML/DOCX and Pandoc-to-Typst PDF export |
| `@markroot/settings` | IndexedDB preferences, identities, and recent folder handles |
| `@markroot/web` | React composition root and user interface |

The selected folder is the only repository source of truth. Folder handles, preferences, author profiles, and transient recovery drafts are stored in IndexedDB. A dirty document is checkpointed after edits and offered for recovery when that same workspace path is reopened; the checkpoint is deleted after a successful save or explicit discard. No repository mirror is maintained. Guarded document writes and browser Git mutations use one Web Lock per selected folder; native Git is still outside that lock, so every browser Git mutation performs a last-moment repository fingerprint check.

## Reopening projects

Each of the twelve recent project bookmarks in IndexedDB can store a `lastFile` path relative to its folder. Selecting a file in the tree or following a document link updates the bookmark after the file opens successfully. The stable folder ID keeps identically named projects separate. Removing a bookmark or clearing it from the recent list also forgets the path.

Opening a folder through the picker, the project menu or startup restore checks the path against the current file tree. If it still names an editable file, Markroot opens it with the usual recovery prompt, comments and undo history and expands its parent folders. A newer selection takes priority while the project loads. If the path is missing, the folder stays open for a new selection.

## Example project

The welcome screen and `?example` start an isolated session. The files under `apps/web/src/example/project/` are bundled as text in a lazy chunk that the service worker precaches. `createExample` seeds a new `MemoryWorkspace`, creates a comment with the normal YAML sidecar store and commits the files on `main`. A second commit on `suggestions` supplies two edits for branch review. Keep the comment quote and proposed changes in sync with `paper.qmd` when revising the paper.

The example skips folder restore, bookmarks, recovery drafts, persistent undo history and the agent channel. It still uses browser preferences. Review saves edits to memory and applies the proposed differences to that working text if the passages still match. Reset remounts the workspace with a fresh copy. Exit returns to the normal startup flow, including any previously authorized folder. The ZIP includes the working files, saved comments and the active editor text. It omits Git history, unapplied suggestions and unsent drafts.

## Document model

`DocumentSession` owns one source string and revision. Source and visual editors submit revision-guarded range edits. Untouched source is retained byte-for-byte. The visual pane edits recognized prose blocks and treats raw or unsupported blocks as atomic source-backed nodes.

QMD code fences are never executed; preview source visibility follows static Quarto/knitr display options. The compatibility layer recognizes Pandoc Markdown, YAML front matter, citations, math, figures, fenced callouts, and common cross-reference labels. Full Quarto CLI execution is intentionally out of scope.

### Static Quarto preview

The mapped preview reads YAML `execute` defaults and `knitr.opts_chunk` defaults, then applies knitr header arguments and leading `#|`/`//|` (also `--|`, `;|`, `%|`) options. `include: false` hides the entire chunk, `echo: false` hides its source, and `echo: fenced` displays the literal fence. Hidden chunks retain zero-height source anchors for navigation. Hidden sources with an output label or `results: asis` receive a muted unavailable-output message; conventional setup/configuration chunks stay invisible. `eval: false`, `output: false`, and `results: hide` suppress output placeholders. Inline R expressions display their expression with a not-executed tooltip.

Chunks labeled `fig-*` share numbering and cross-references with Markdown figures and labeled fenced div figures. A fenced figure div uses its final paragraph as its caption, without numbering its unlabeled image a second time. The renderer and preview resource collector use the same `documentResourceReferences(snapshot, workspacePaths)` resolver. Literal image paths try the document directory, `knitr.opts_knit.root.dir` relative to that directory, and the project root, in that order. Extensionless references try PNG, SVG, JPG, JPEG, GIF, WebP, and PDF; a unique nearest matching stem can also resolve under a figures/fig/images directory. Ambiguous matches remain placeholders. PDF files use the existing first-page rasterization cache. Simple percentage `out-width` values are honored.

Figure captions accept Markdown, citations, math and cross-references. Static `!expr` captions can use quoted strings or literal R assignments from other R chunks (including multiline strings and escapes). For `sprintf` assignments only the format template is shown, with substitutions replaced by ellipses. Arbitrary computed captions and missing figures have muted placeholders. Metadata files and arbitrary R expressions are not evaluated or imported by the preview. Export remains a separate Pandoc pipeline.

### Modification tree

Open **History** (fork icon in the inspector toolbar) to browse versions for the open project/file. Undo and type to create another child branch; the previous future stays available. Redo follows the most recently visited child. The panel shows the branch position at the closest fork. Select a node to preview that version read-only in Source and Rendered, with tracked changes against the current text. **Compare with…** chooses a second node as the comparison base; **Close preview** returns to editing. **Switch to this version** navigates without adding a node, and the next Undo returns to the version you left. Star versions to preserve them during pruning.

- **Ctrl/Cmd+Z**: undo; **Ctrl/Cmd+Shift+Z** or **Ctrl/Cmd+Y**: redo.
- **Alt+[ / Alt+]**: previous/next branch at the nearest fork, following that branch's last visited descendant. These physical bracket keys do not conflict with the source editor's default keymaps; on layouts where Alt produces a symbol, the physical bracket key still works.
- Within the History tree: **↑/↓** move between nodes, **←/→** move to parent/active child, **Home/End** move to first/last node, **Enter/Space** preview (or choose the second comparison node).

Shortcuts work in Source, the visual pane outside an active editing block, Rendered, and the detached viewer. Text inputs and active ProseMirror blocks retain their own editing behavior. Document navigation places the source cursor at the end of the changed range and reveals it. CodeMirror has no second linear undo stack.

`DocumentSession` publishes source, visual, review, comment and system edits. `useDocumentHistory` records these, including opening-time recovery/comment migration; navigation uses origin `history` and never records a new node. Adjacent source/visual edits within 800 ms form one step; navigation, origin changes, stars, delays and forks separate groups. Saves/autosaves/commits only persist text. The pure TypeScript tree stores compact UTF-16 changes and inverses, content hashes verified against exact text, and full checkpoints every 40 steps or about 64 KiB of edits. Opening a file reattaches its disk text to a matching known version or creates an external-change checkpoint.

History is stored only in the current browser profile/origin's **IndexedDB → `markroot-history` → `trees`**, keyed by `workspaceIdFor`'s project ID plus the document path. It is never uploaded or written into the selected folder, `.markroot`, or Git. If stable project identity cannot be obtained, history remains in memory for that session. Writes are debounced by one second, flushed on file/session changes and attempted on page hide/hidden visibility; abrupt browser termination can lose the newest second of history. Clearing site data removes it; renaming/moving a file starts a separate key. Concurrent tabs have independent trees (last writer wins).

Pruning targets **2,000 nodes / approximately 5 MiB** per document, removing oldest leaves outside the current/starred ancestry first, then collapsing long linear runs into checkpoints while retaining exact current/starred versions and forks. Older intermediate undo steps can disappear. Protected stars/forks or large documents may exceed the soft cap; payloads above approximately 10 MiB are not persisted. Corrupt, incompatible, oversized or inaccessible history starts a fresh in-memory tree and reports a quiet notice; opening/editing stays available. Browser quota/eviction and page-lifecycle persistence are best effort. Project/file switching explicitly flushes the departing history, then loads the tree for the next stable workspace ID and path. Ctrl/Cmd+Shift+O opens the project menu alongside the history shortcuts. History previews affect presentation only; saving/exporting still uses the live document until a version is switched.

### Compatibility profile

| Construct | Render | Source edit | Visual edit | Round trip |
| --- | --- | --- | --- | --- |
| Prose, headings, lists, quotes, links | yes | yes | yes | lossless outside edited block |
| Code fences and QMD cells | inert | yes | source-backed atomic block | lossless |
| YAML front matter and raw blocks | source-backed | yes | atomic block | lossless |
| Tables, fenced divs, callouts | yes | yes | source-backed block | lossless |
| Math, citations, figures, crossrefs | semantic live view and full export engine | yes | source-backed prose/block | lossless |
| Quarto execution engines | warning only | yes | inert | lossless |

The live view intentionally uses the deterministic mapped renderer while the full Pandoc mapping spike remains a release gate. `PandocDocumentEngine` is available behind the rendering interface, and exports always use Pandoc WASM.

### Viewer and paired navigation

The rendered view uses local KaTeX conversion to semantic MathML for inline and numbered display equations. Sections are numbered hierarchically by default; `number-sections: false` in YAML disables numbering for the document, while a heading such as `# Abstract {.unnumbered}` opts out individually without advancing the counter. Ordinary Markdown HTML comments (`<!-- … -->`) remain editable in source but are hidden from rendered and visual prose; identical syntax inside inline or fenced code remains visible as literal code. The length-preserving masking keeps navigation offsets stable. Pipe tables, captioned Markdown images, and figure panels receive stable table/figure numbering and navigation targets.

Document-relative image paths (including safe `..` segments and URL-encoded filenames) resolve inside the selected folder, and local image bytes are exposed only through typed, revocable blob URLs. Exact Markroot-created blob URLs are temporarily replaced by inert markers during HTML sanitization and restored only onto image elements afterward, so the sanitizer cannot remove valid figures and document-authored blob URLs are not broadly trusted. PDF image references are rendered locally through the bundled PDF.js worker: page one is converted to a bounded high-resolution PNG and then follows the same caption, numbering, sizing, alignment, and navigation path as PNG or SVG figures. The preview is cached by the PDF file version and invalidated after an external change. Figure attributes support `width`, `height`, `fig-align`, `fig-alt`, and top/bottom `fig-cap-location`. Missing, encrypted, or unreadable images become a non-fetching diagnostic placeholder instead of a broken image or an accidental request to the app origin. Local BibTeX records format citations and an on-page references list; year extraction supports braced, quoted, and bare `year` fields plus date-style fields. An empty fenced div written as `::: {#refs}` followed by `:::` is treated as the bibliography insertion point: generated entries replace that block after all citations have been collected, with no extra References heading or end-of-document duplicate. Documents without this placeholder retain the automatic References section at the end. A normal citation click navigates to its bibliography entry. When the BibTeX record has a valid DOI, Ctrl-click or Cmd-click on that citation opens the canonical `https://doi.org/…` address in a new tab; DOI targets are validated before opening without appending a separate icon to citation text. Internal heading, figure, table, equation, and bibliography links scroll within the rendered document and synchronize the source pane. Common `layout-ncol` figure panels and callouts have dedicated presentation.

The source and right panes share one active block. Moving the source cursor or clicking rendered/visual content highlights that block in both panes. Rendered citations, equations, and figures carry exact source offsets; ordinary prose uses the clicked word and surrounding position to select the nearest source character. Direct clicks leave a paired pane still when the target is already visible and center it only when revealing is necessary.

The source editor applies a dedicated high-contrast color to Markdown link and image destinations. In dark mode, local paths and URLs use a light cyan underline instead of CodeMirror's low-contrast default blue.

Source and viewer font family and size are independent browser preferences. The viewer can additionally justify prose and apply browser hyphenation; the quick justification toggle is also available in the viewer header.

The **A4** toggle in the Rendered header switches between continuous text (the default) and a stack of portrait sheets. The browser stores this preference as `viewerA4`. Each sheet has a fixed 210 × 297 mm layout with 20 mm margins. Settings → A4 font size (pt) sets the size on that sheet from 8 to 24 pt in half-point steps. It defaults to 12 pt independently of the continuous and Visual viewer size. Smaller type fits more text per page. At 100%, the sheet fits the pane up to its full width. The toolbar adjusts the independent `viewerA4Zoom` preference from 50% to 200% in 10% steps. Clicking the percentage resets only the zoom. Zoom and pane resizing scale the whole sheet together, preserving wrapping and pagination. Wider sheets scroll horizontally. The rendered width setting applies in continuous view.

Settings → Viewer line spacing adjusts body text in Visual and Rendered views from 1.00 to 2.50. Reset restores 1.72 in continuous and Visual views and 1.32 on paper. Changing spacing or font family can change page breaks. Optional A4 line numbers count wrapped prose and headings continuously across pages, skipping title blocks, figures, tables, display math and code blocks. The numbers are outside the selectable article and are independent of source lines. These display preferences do not change exports.

The built-in PDF layout defaults to A4, 20 mm margins, and 12 pt Source Serif 4. Set `papersize`, `margin` (a mapping such as `{x: 25mm, y: 25mm}`), `mainfont`, or `fontsize` in the document YAML to override individual defaults. Custom Typst templates receive the original layout settings. Word uses its own document styles. The A4 serif preview shares the PDF font file and uses 0.55 em paragraph margins. It does not interpret PDF templates or paper overrides. Headings, figures, hyphenation and different layout engines can still change page breaks.

The preview uses CSS `column-height` and `column-wrap` to flow one article through successive rows. A resize observer counts the rows for the decorative paper backgrounds and page numbers. This preserves the mapped elements for selection, comments and navigation. Browsers without wrapped columns show one continuous sheet. Tall code blocks and tables scroll within the sheet.

The viewer header can detach the complete visual/rendered surface into a separate browser window for use on another monitor. The detached surface remains part of the same live React document session: mode changes, edits, rendered updates, search marks, active-block highlighting, navigation, center-line scroll synchronization, theme, font, and justification settings continue to update without copying document content or opening a second workspace. While detached, the source pane uses the available main-window width and offers controls to focus the second window or reattach it. Closing the second window also reattaches the viewer state. The detach action must originate from its button so Chromium can apply the normal pop-up permission policy; if blocked, Markroot reports how to retry.

Scroll synchronization is interaction-owned. Wheel, touch, scrollbar, and scrolling-key input in one pane makes that pane the reference; the semantic point under its exact vertical midpoint is placed at the paired pane's midpoint on every animation frame. Alignment clamps naturally near either document boundary. The paired pane's automatic movement never takes ownership in return, and a one-pixel tolerance avoids needless writes when both centers are already aligned.

### Title block

YAML front matter is rendered as a title block laid out like Pandoc's default Typst (PDF) template: a centered title and subtitle, authors in up to three columns (name, affiliations, then email and ORCID), the date, and the abstract with an inline **Abstract** label. `@markroot/metadata` reads the metadata once for both the preview and export:

- `title`, `subtitle`, `thanks` (shown as a footnote marker), `date`, `abstract`, `abstract-title`, and `keywords` (list or comma-separated). Values are Markdown, so emphasis, math and citations work; citations in the abstract appear in the references.
- `author` (or `authors`) as a string, a list of strings, or objects with `name` (string or `given`/`family`/`literal`), `email`, `orcid`, `corresponding`, and `affiliation`/`affiliations`.
- Affiliations as plain strings, inline objects, or Quarto references: a top-level `affiliations` list with `id`s referenced through `ref: id` or the bare id. An affiliation prints as department, name, city, region/state and country.
- `date: today`, `now` and `last-modified` resolve to the current date (`YYYY-MM-DD`). Other dates are shown as written.
- Keywords are printed after the abstract (`**Keywords:** a, b`), or alone under a **Keywords** label when there is no abstract.

As in Pandoc's templates, nothing is shown without a `title`. Other front matter (formats, execution options, bibliography settings) stays hidden. Clicking the title block selects the YAML block in the source.

### Workspace tree and portable paths

The workspace sidebar mirrors the selected folder as an expandable tree while omitting implementation-heavy directories such as `.git`, `node_modules`, `.quarto`, and `_freeze`. Folders start collapsed. Markdown and QMD documents use bold accent text, folders containing either format retain normal emphasis, and unrelated files or branches are muted so writing documents remain easy to scan. Text documents open in the source editor; binary assets remain visible so their paths can be copied. When a copied workspace path is pasted into a document, the source editor rewrites it to the shortest path relative to that document. Paths containing spaces are wrapped in angle brackets when pasted inside a Markdown link or image destination.

The outline button in the workspace header opens a panel over the file tree, preserving horizontal writing space while offering direct document navigation. Selecting an entry keeps the outline open and marks the active block. The default view includes heading levels one and two plus tables. Separate image and table icons toggle figures and tables independently. The browser remembers both choices and the heading depth. Numbering occupies a content-sized column so long hierarchical values push labels instead of overlapping them. The right edge of the tree and the divider between source and viewer are draggable and keyboard-adjustable; their positions are stored with the other browser-local preferences.

### Changes made outside Markroot

While a document is open, Markroot checks its file once a second (and when the window regains focus or becomes visible) for changes made by other programs, such as AI writing tools, editors or `git checkout`. Only file metadata is read until the version (`mtime:size`) changes.

- With no unsaved edits, Markroot applies the new text in place as one minimal `external` edit. The editor keeps its cursor and scroll position, the rendered view updates, and the History tree records **Changed outside Markroot**, so Undo returns to the previous text. An orange notice disappears after five seconds in the visible tab. Each automatic reload restarts the timer.
- With unsaved edits, nothing is overwritten. A banner offers **Load disk version** (the unsaved text stays reachable through Undo and History) or **Keep mine**. Keeping the editor text marks it as unsaved even when the editor was previously clean. The next save, including autosave if enabled, checks the disk version before replacing it.
- Settings → **Reload the open file when another app changes it** (on by default). When it is off, every external change shows the banner.
- Checks pause during branch review, history previews and comment writes. A timestamp-only change is adopted silently. Files that still contain legacy embedded comments are not reloaded automatically; Markroot asks to reopen them.

The rendered preview checks its resolved local figure paths separately, including images from Quarto chunks. It checks file versions on manuscript reload, about once a second while visible, and when the window regains focus or the tab becomes visible. While typing, the preview can reuse a metadata check for up to one second. A changed version (`mtime:size`) triggers a new read. Unchanged figures keep their blobs and URLs. Missing paths are checked again so a replacement can appear without a source edit. Figure refreshes leave the text, unsaved edits and undo history alone.

### DOI and arXiv citations

Citations written with the [pandoc-smart-cite](https://github.com/mgravey/pandoc-smart-cite) syntax, `[@doi:10.1126/science.abn6697]` and `[@arxiv:0706.0001v1]`, are looked up automatically when the key is not in a project `.bib` file. Python Pandoc filters cannot run in the browser, so Markroot implements the lookup itself:

- BibTeX is requested from `https://doi.org/<doi>` with `Accept: application/x-bibtex` (Crossref and DataCite content negotiation), without cookies or referrer. arXiv identifiers use their DataCite DOI, `10.48550/arXiv.<id>` without the version suffix. Only the identifier leaves the device. The CSP allows exactly `doi.org`, `api.crossref.org` and `data.crosscite.org`.
- The fetched entry is renamed to the cited key (keeping its entry type), as pandoc-smart-cite does, and joins the preview's citations, statistics and Citations panel.
- Results are cached in this browser's IndexedDB (`markroot-citations`), keeping the 1,000 most recently used entries. Nothing is written to the project folder. Unknown identifiers are not requested again for five minutes; network failures are retried on the next change.
- Export passes the looked-up entries to Pandoc as one extra in-memory bibliography appended to the document's `bibliography` list, so citeproc formats them in HTML, DOCX and PDF.
- Project `.bib` entries always win over looked-up ones. Settings → **Look up @doi: and @arxiv: citations** (on by default) turns lookups off.

### Agent guide

`apps/web/public/agent-guide.md` is a self-contained guide for AI agents that edit a Markroot project. Vite copies it unchanged to the site root (`https://mgravey.com/Markroot/agent-guide.md`), and `apps/web/public/llms.txt` points to it. The service worker precaches both, like every other non-WASM build file. The welcome screen, Settings and the status bar of an open document share `AgentGuideLink`. **Guide for AI agents** opens the guide in a new tab. **Copy link** copies its absolute address resolved against `document.baseURI`, even when the agent channel is off.

The guide documents behavior, not intentions: what the mapped preview renders, how chunk figures and images resolve, the comment sidecar schema, and the few places where Pandoc exports still differ from the preview. `apps/web/src/agent-guide.test.ts` renders the guide's complete example, its table-caption example and its comment templates through the real packages (`BasicDocumentEngine`, `parseBibTeX`, `CommentStore` over `MemoryWorkspace`), so a change that breaks a documented construct fails `pnpm check`. Update the guide whenever document syntax, metadata, citation, comment or export behavior changes. The guide is excluded from Prettier (`.prettierignore`), because Prettier rewrites its embedded examples: it turns a table caption line into a table row and requotes YAML.

### Agent channel

With **Settings → Let AI agents talk to this tab for _folder name_** on, the tab talks to AI agents working in that folder through files in `.markroot/agent/`. Consent is off by default and stored in IndexedDB under `agent-channel-folders`, as `{ id, name }` entries keyed by the stable ID from the recent-project registry. Folders without an ID stay off. Upgrading discards the old global `agentChannel` flag, and previously opted-in users choose their folders again. Settings can revoke any stored consent; the status bar's **Agent channel on** (with the number of pending inbox requests) opens Settings. Open tabs reload consent when it changes. While the channel is off for an open folder, `useAgentActivationPrompt` passively checks `.markroot/agent/connect.json` and `.markroot/agent/requests/` (read-only) and opens an activation confirmation dialog if an agent sends a recent connection knock or request.

**Add agent instructions to this folder** in Settings previews the generated text and asks before writing. `apps/web/src/agent-instructions.ts` creates a root `AGENTS.md` or appends or replaces its `## Markroot` section. The section points to the guide URL resolved from the running app and describes how to discover the file channel. Markroot also creates `CLAUDE.md` with `@AGENTS.md` when that path is absent. The instructions can be installed with the channel off.

Section 12 of `agent-guide.md` is the agent-facing protocol. `apps/web/src/agent-channel.ts` holds the framework-free `AgentChannel`: on start it writes a self-ignoring `.gitignore` (`*`), a short `README.md` and removes stale responses; `publish()` rewrites `state.json` when the tab state changes (at most once a second) and every 5 seconds as a heartbeat; `poll()` reads `requests/<id>.json`, removes each request before running it (so it never runs twice), and writes `responses/<id>.json`. Requests must quote the `session` UUID from `state.json`, which changes on every connection, so request files left in a folder (for example from a clone) never run. Unparseable requests are retried for three checks to tolerate partial writes, then answered with `invalid-json`. Long requests (exports) run concurrently with later checks and are listed in `state.running`.

`apps/web/src/agent-tools.ts` builds the published tab state and the tool registry. Each `AgentTool` has a name, title, description, JSON Schema for its arguments, an optional status-line notice and a `run` function. The same definitions serve the file channel (`agentHandlers`) and WebMCP (`hooks/useWebMcpTools.ts` registers them on `document.modelContext`, plus `agentStateTool`). Add a tool by adding a definition to the registry and a row to the guide's tool table. Requests that change what the person sees are announced in the status line, and the status bar shows **Agent channel on**.

`useAgentChannel` runs the channel. One tab per folder answers, elected with the Web Lock `markroot-agent:<workspace id>`; other tabs wait and take over when it closes. Checks are driven by `workers/agent-ticker.worker.ts`, because background tabs throttle page timers to about once a minute while dedicated worker timers keep running. Revoking consent stops the channel and removes `state.json` while the folder is open. Agents also check the heartbeat to detect a tab that stops responding. Keep the guide's section 12 in sync: `agent-guide.test.ts` checks its tool table, `state.json` example keys and error codes against the code.

`agent-tools-check.ts` implements the read-only `check` request. It triggers `useExternalChanges` immediately and waits for the observed disk version to match the loaded version or a pending conflict. The preview must have completed for the current editor source in both cases. `BasicDocumentEngine` supplies unresolved citations and warnings in the same render artifact. The published `document` records the loaded `version`, pending `externalChange`, and `rendered` freshness. Choosing **Keep my edits** advances the guarded save baseline while the loaded version still describes the editor's base.

`open` refuses to leave unsaved edits and can select a literal source passage. `useExport` takes an optional source path. It uses the open document's buffer for that path and otherwise reads the requested Markdown/QMD from disk, with resources and output relative to that document. Each channel session enforces a separate three-second cooldown for `open` and `notify`. The file channel checks responses at most every 30 seconds and prunes protocol responses whose `finishedAt` is more than ten minutes old.
`apps/web/src/agent-tools-comments.ts` extends the shared registry with `comment`, `reply` and read-only `threads`. The published state includes `document.comments.open`, which counts open threads including detached anchors. Both transports announce successful comment and reply writes in the status line.

The hook takes the current registry as `tools`, and `AgentChannel` takes a `tools()` getter so requests use the latest definitions. The channel publishes `.markroot/agent/tools.json` on start and when the registry metadata changes. The manifest includes the protocol number and the name, title, description, input schema and read-only flag for each tool. On start, the channel also copies `apps/web/public/markroot-agent.mjs` into the folder using a Vite raw import. Vite serves the same source alongside the guide, and the service worker precaches it with the app shell.

The helper runs on Node.js 18 or later and uses only Node built-ins. It finds the nearest channel folder above the working directory or uses `--dir`, checks the 30-second heartbeat, publishes requests with atomic renames and reads results. Its newline-delimited MCP stdio server uses the same file transport and rereads `tools.json` on every `tools/list` request. The helper also reads requests from the person in `inbox/` and deletes individual files when the agent marks them done.
The `review` tool uses `useReview`'s branch comparison and the same tracked changes, decisions, and Apply action as the Git panel. It reads the local branches on demand, optionally opens a clean document, and compares committed `HEAD` and `refs/heads/<branch>` for that path. The tool returns the initial `review` summary (`id`, `branch`, `path`, `pending`, `accepted`, and `rejected`). Published state updates the counts as decisions change. After Apply or cancellation, `review` is `null` and `lastReview` holds the final counts and `status` (`applied` or `cancelled`) until another review closes or the folder changes. Apply still checks the repository fingerprint and the working file against the comparison base, and puts the accepted result in the editor for saving.

With the channel active, **Ask AI agent** captures a source or rendered selection, and **Send to AI agent** includes the comment thread ID and its located source range when available. `AgentInbox` writes each request to `.markroot/agent/inbox/<uuid>.json`, using a temporary name and workspace move when available. Channel polls count valid items in `state.inbox` and update the status bar and Settings list. An item that disappears produces a brief pickup notice unless it was withdrawn in the tab. Pending files survive channel reconnects. The shared `inbox` and `inbox_done` tools list and acknowledge requests for file agents and for WebMCP in the active tab.

## Comments

Open **Comments** and place the cursor or select a passage in Source or Rendered. The composer stays below the scrollable thread list and previews the target. For a point, the vertical bar shows exactly where the insertion belongs. Use **Add comment** or Ctrl/Cmd+Enter. Moving the cursor does not submit a draft. Selecting another passage while a passage comment is pending posts the previous note. Click a margin card to reveal its thread, or click the excerpt in the panel to return to the document.

Use **Edit** on a comment or reply written by the current local profile (matching `actorId`). **Save edit** and Ctrl/Cmd+Enter save the revision. **Cancel** and Escape discard it. If the message changed while you were editing, Markroot keeps your draft and blocks a stale save. Hover over **edited** for the edit time.

Unsent comment, reply and edit drafts live in memory for the current tab, keyed by workspace ID and document path. Switching files cancels active dictation and clears the selection. Reopening the file restores the draft text for a new selection. If the browser cannot provide a stable workspace ID, leaving the folder discards that folder's drafts. Reloading the tab clears all unsent drafts.

With voice comments enabled, tap Alt+V (Option+V on Mac) to start or stop recording, or hold the shortcut while speaking. Releasing a hold before microphone access is granted cancels the recording. The browser may still show its permission prompt. Markroot stops any stream that arrives after cancellation.

Comments keep Markdown and QMD source free of application markers. A selection in either the source editor or rendered view creates a thread with an original anchor: document path, commit (when available), SHA-256 of the saved document, character offsets, selected text, and 32 characters of context on each side. The SHA-256 identifies uncommitted saved text too; the Git commit alone is not assumed to contain it.

Sidecars are ordinary **tracked Git files**, using this layout:

```text
paper.md
.markroot/comments/<thread-id>/thread.yaml
.markroot/comments/<thread-id>/messages/<message-id>.yaml
.markroot/comments/<thread-id>/events/<event-id>.yaml
```

`thread.yaml` is immutable after creation. Resolve, reopen, reattach and delete are each written as a separate event file (`version`, `id`, `at`, a causal `seq`, `type` and its payload); the current state replays events in `seq`, timestamp, then ID order.

`thread.yaml` contains `version: 1`, `id`, `document`, `createdAt`, `sourceRevision`, `selector`, `status`, `resolution`, and `deleted`. Each message file contains `id`, `author` (the local identity), `createdAt`, and a literal-block `body`. UUIDs identify threads and messages. Replies never rewrite thread metadata, a shared message list, a reply count, or an `updatedAt` field. The UI derives activity timestamps and sorts messages by creation time with ID as a deterministic tie-breaker. Fixed field order and unwrapped YAML keep diffs stable.

```yaml
id: "83b2-example"
author:
  actorId: "mathieu"
  displayName: "Mathieu"
createdAt: "2026-09-07T14:30:00Z"
body: |-
  Could we explain this assumption?
  It changes how I interpret the result.
```

Each edit adds a message file with a new UUID, the replacement body, `revises` pointing to the original message ID, and a positive `seq` one greater than the highest known revision sequence in the thread. Apply matching-author revisions in `seq`, `createdAt`, then `id` order. The last revision supplies the body and edit time. Both versions survive a concurrent Git merge. The original ID, author, creation time, position and reply count stay unchanged. Older clients may show these files as extra replies. Previous wording remains on disk even before a commit.

New threads and concurrent replies on different branches add distinct files, so Git can retain both. A resolution is branch-local until merged. Git carries a one-sided resolution into the merged branch. It records the reviewed source revision, passage/context, author, and time. The UI marks a resolved thread **needs review** if that passage or its immediate context no longer matches. Legacy resolutions without revision evidence also need review.

Point anchors have equal UTF-16 offsets, an empty `exact` string and `blockLevel: false`. Markroot looks for a unique match of the adjoining prefix and suffix. If text was inserted between them, two unique contexts in the same order keep the point immediately after the prefix. Ambiguous or missing context detaches the thread. Place the cursor and choose **Attach at cursor** to repair it.

The original anchor is not rewritten as prose changes. The app locates the selected text, using context to disambiguate repeated passages. Deleted, rewritten, or ambiguous passages become **detached** rather than being attached to an arbitrary old offset. Select the intended passage and use **Attach to selection** to set a new anchor; this reopens the thread. Small source insertions outside the anchor context do not write sidecars. File renames currently require updating `document` in affected thread files; there is no automatic cross-rename document identity mapping.

Deleting a thread writes a `delete` event and keeps its message files. This tombstone prevents a concurrent reply from resurrecting a deleted discussion after merging. The deleted history remains in Git and on disk. Comment metadata updates use guarded writes. Markroot reports malformed YAML and unresolved Git conflicts.

Comment actions save any pending document edits first, then write sidecars immediately. They do not create a Git commit. Stage sidecars in the Git panel, or use AI-assisted document commits, which include that document’s sidecars (including deletion tombstones) in the reviewed candidate. A changed sidecar invalidates that candidate before committing. Other documents’ unstaged comments are excluded. `.markroot` is hidden from the document tree but its changes remain visible in Git. Checkout/merge reloads sidecars, and focus or refresh reloads external comment edits. Comment mutations are disabled while viewing a branch comparison.

Legacy `markroot:anchor:v1` markers and the terminal `markroot:threads:v1` envelope are read on opening a document. The editor shows clean Markdown; on save, sidecars are persisted and validated **before** the cleaned document replaces the original. Migration retains IDs and replies and can retry after interruption without duplicating replies or resetting newer resolutions. If persistence or validation fails, the on-disk embedded source remains available. Invalid legacy data is reported rather than discarded. Rendering and export retain compatibility with legacy markup.

The rendered document continues to show compact cards in a non-reflowing lane beside their located passages, with active-range highlighting and access to the complete discussion in the Comments panel. Code, YAML, and raw-block selections use block-level ranges without inserting anything into the selected content.

Agent comment writes share the Comments panel's sidecar write, refresh and Git status path. The `comment` tool matches literal text against the saved document and computes the selector for a unique match. Markroot asks the agent to save a dirty target first. Agents can target another document in the folder without switching the editor. The `reply` tool finds a thread by ID and checks its deletion state before writing a message. The `threads` tool locates comments against the open editor source or the saved source of another document and caps the response size.

## Security and privacy

- Directory access requires an explicit browser gesture and permission.
- Preview HTML is sanitized and inserted into an isolated Shadow DOM.
- External images are not loaded unless the user enables them for the session.
- The service worker only caches Markroot's own build files. Documents, folders and Git data are never stored in it.
- A restrictive CSP blocks object/frame/form content and arbitrary script connections. The only outside hosts it allows are doi.org and its Crossref/DataCite redirects, used for DOI/arXiv citation lookup (identifier only, can be turned off in Settings).
- QMD code is never executed.
- Optional AI commit suggestions send only the candidate Git diff to Chrome's on-device language model. Repository contents are not sent to a Markroot service or cloud-model fallback.
- There is no analytics, authentication, upload, remote Git, or backend API.

## Git limitations

Version 0.1 targets standard non-bare SHA-1 repositories whose root contains a `.git/` directory. Linked worktrees, SHA-256 repositories, submodule mutation, and symlink checkout are rejected. Save open documents before staging, branch rename, checkout, or merge. Branch create/rename/delete and clean merges are supported; conflict resolution and recursive merge-base edge cases remain a release gate.

The File System Access adapter probes both file and directory handles when determining an entry type. Chromium's expected `TypeMismatchError` from probing `.git` as a file is treated as a signal to probe it as a directory, while genuine permission and I/O errors remain visible in the Git panel.

The Git package initializes the standard browser `Buffer` implementation before evaluating isomorphic-git. This satisfies isomorphic-git's index and packed-object readers without Node.js, a backend, or a repository copy.

Native Git branches in a standard SHA-1 repository with file-based refs are visible through isomorphic-git. Branch discovery reads loose refs under `.git/refs/heads` and entries in `.git/packed-refs`. When a native commit advances a packed branch, its new loose ref takes precedence. A branch created or committed in a linked worktree shares these refs and objects with the main checkout, so the main checkout can stay open in Markroot throughout the review. Opening the linked worktree itself exposes a `.git` pointer file and a separate `HEAD` and index that Markroot does not follow. Git's `reftable` backend is outside this compatibility path.

### AI-assisted explicit-save commits

The browser-local setting `aiCommitSuggestions` is disabled by default. Selecting it immediately calls `LanguageModel.create()` from the checkbox's user activation so Chrome starts downloading Gemini Nano when necessary. Settings shows checking, indeterminate download startup, measured progress, ready, and unavailable states. Only an API availability result or session-creation rejection produces the red error state; elapsed time without a progress event does not abort Chrome's download. Chrome owns this component download outside the page's normal request pipeline, so `chrome://on-device-internals`—rather than the tab's DevTools Network panel—is the diagnostic source of truth.

When enabled, Ctrl/Cmd+S and the toolbar Save action first write the open document and then prepare a commit candidate. Background autosave never starts AI. A candidate contains the current saved version of the open file plus every change that was already staged; unrelated unstaged files are excluded. If the open file has no change relative to `HEAD`, no proposal is shown.

Markroot uses Chrome's `LanguageModel` Prompt API with English structured output to produce an editable Conventional Commit subject and optional body. The dialog reports first-use model-download and generation progress and supports cancellation and regeneration. Oversized diffs are divided by file and hunk, summarized locally in context-sized batches, and hierarchically reduced with bounded work. Model or output failure leaves the successful file save intact, creates no commit, and opens the manual Git panel.

Accepting a proposal rechecks the repository fingerprint and open-file content under the workspace Web Lock, stages the open file, verifies that the resulting staged diff is exactly the candidate summarized by the model, and then commits it. The previous index bytes are restored if validation or staging fails before the commit. Native Git processes do not participate in the browser Web Lock, so the existing last-moment fingerprint limitation still applies.

## Export

HTML and DOCX use the self-hosted Pandoc WASM engine. PDF uses Pandoc-to-Typst followed by the pinned self-hosted Typst compiler WASM and bundled Source Serif 4 TrueType bytes. The font is registered before compiler initialization; Typst webfont containers are not used because the compiler does not recognize them as document fonts. Export runs in a cancellable worker that restarts after a crash. Online Typst package fetching is not used. Local images, bibliographies, and CSL files referenced by the document are passed explicitly to the worker. Because Pandoc WASM exposes a flat temporary filesystem, Markroot assigns collision-free temporary filenames and rewrites only the in-memory export source; nested workspace paths and the saved source remain untouched. PDF figures are rasterized for HTML/DOCX and remain native PDF assets for Typst. SVG figures stay native vector assets in HTML and in Typst PDF when they contain pure vector graphics, and are rasterized in the browser to high-resolution DPI-tagged PNGs for DOCX (where Pandoc WASM cannot invoke `rsvg-convert`) and for PDF when an SVG uses `<text>`, `<foreignObject>`, or browser-only CSS features that offline Typst would drop. Empty Pandoc results are rejected with stderr details rather than downloaded as blank documents. Results may be downloaded, saved through the native Save As picker, or written beside the source. Downloads and Save As suggestions are named after the front matter `title` (else the source file name) followed by a local `YYYYMMDD-HHMM` timestamp, for example `My Paper 20261129-1549.pdf`; files written beside the source keep the source name, so a new export replaces the previous one.

### Numbering and cross-references in exports

Pandoc has no Quarto cross-reference support, so on its own it prints `@fig-map` as the missing citation `(fig-map?)` and leaves `{#eq-…}` labels as text. Markroot fixes this in two steps, both mirroring the live preview's rules:

1. `quartoExportSource` (`@markroot/rendering`) rewrites QMD chunks before export without evaluating them: `include: false` chunks and `echo: false` code disappear, shown code becomes an ordinary fence (`echo: fenced` shows the literal chunk), and a `fig-` chunk whose output is shown becomes a Markdown figure from its resolved image (`out-width` percentages and `fig-align` are kept), or a labeled `#fig-` div with a "Figure not available" note when no saved image matches. The app collects export resources from this rewritten source, so chunk images are included. Without it, Pandoc would read ```` ```{r} ```` as one line of inline code.
2. The Pandoc Lua filter `CROSSREF_FILTER` (`packages/export/src/crossref-filter.ts`) runs before citeproc (`filters: [filter, 'citeproc']`; running citeproc first would report every cross-reference as a missing citation). In one in-order walk it numbers sections hierarchically (unless `number-sections: false` at the top level or under `format`; `.unnumbered` headings are skipped), every figure (Markdown figures, labeled images, `#fig-` divs before their sub-figures, with `fig-cap` or the final paragraph as caption), every table and every display equation, writing "Figure 1." into captions and the section number into the heading text. It then replaces citations whose keys all start with `fig-`, `tbl-`, `eq-` or `sec-` with internal links ("Figure 1"), or with the literal `@key` when the label is unknown, as the preview does.

Numbers are written as text, so HTML, DOCX and PDF agree with the preview. Display equations get ` \qquad (n)` in HTML and DOCX and a span carrying the label. For Typst, the filter turns off Typst's own figure numbering (captions already carry the number) and wraps each equation in a scoped `math.equation` numbering that returns its fixed number, so equations stay right-aligned and keep their `<label>` for links. `crossref-filter.test.ts` runs the filter through the real Pandoc WASM Node build, and `agent-guide.test.ts` exports the guide's complete example to HTML end to end.

Pandoc's default templates do not understand Quarto's author/affiliation schema (affiliations are dropped and HTML prints authors as `true`), resolve `date: today`, or print keywords. Before conversion, Markroot therefore rewrites the title metadata with `normalizeFrontmatterForPandoc`, so exports match the title block in the preview: Typst/PDF receives `author` entries with `name`, a resolved `affiliation`, and an `email` line that also carries the ORCID; HTML and DOCX receive one line per author (`Name — Affiliations — contact`). Other keys and YAML comments are preserved, and the saved source is never changed. A document-selected HTML or Typst template receives the original metadata, because it may expect the original schema; a DOCX reference document only changes styles, so DOCX is always normalized.

Export customization follows document YAML when a local file is explicitly selected: `format.docx.reference-doc` for Word styles, `format.html.template` and `format.html.css` for HTML, and `format.typst.template` for the Typst-backed PDF. Explicit template styling is authoritative. Without it, the viewer's paragraph-justification preference is applied to the export: a bundled justified Word reference is selected for DOCX, a scoped paragraph rule is inserted for HTML, and a Typst paragraph rule is inserted for PDF. `format.typst.template-partials` files are collected in preparation for fuller Quarto-compatible composition, but partial replacement remains planned because Markroot runs Pandoc and Typst directly rather than the Quarto CLI. LaTeX `format.pdf.template` files are intentionally not treated as Typst templates.

## Testing

`pnpm check` runs dependency boundaries, Prettier (`pnpm format:check`), ESLint, strict type checking, unit tests with coverage thresholds, and the production build, in that order. Prettier (`.prettierrc.json`, 120 columns) owns formatting; run `pnpm format` before committing. The bulk reformat commit is listed in `.git-blame-ignore-revs`. All package/app tsconfigs extend `tsconfig.base.json`, which rejects switch fallthrough, implicit overrides, and unused locals/parameters; prefix intentionally unused parameters with `_`. `pnpm lint` uses `eslint.config.js` with the TypeScript recommended baseline, type-aware promise/thenable/assertion checks, and React hook rules as errors. Intentional hook dependency omissions need a targeted disable comment with a reason.

`pnpm boundaries` first runs its checker regression tests, then parses workspace `src/` files with TypeScript. Side-effect imports, type imports, dynamic imports, import types, and re-exports all count toward dependency usage and cycles. Private workspace paths, undeclared imports, and unused `@markroot/*` declarations in dependencies, devDependencies, peerDependencies, or optionalDependencies fail the check. `pnpm test:coverage` (part of `pnpm check`) measures only source files and fails below per-area floors set in `vitest.config.ts`, kept slightly under current coverage; raise them as coverage grows. `pnpm vitest run --coverage` writes the full text and HTML report under `coverage/`.

The fixture suite includes a QMD compatibility corpus. While the Vite development server is running, `/export-smoke.html` performs a browser-level HTML/DOCX/PDF worker check and reports non-empty output sizes. Real-folder and native-Git interoperability must additionally be tested manually in Chromium on a disposable repository before release. AI commit testing requires a current desktop Chrome profile with the Prompt API and Gemini Nano available; test model download, cancellation, regeneration, edited acceptance, unavailable fallback, and stale-candidate rejection.

## Offline use

Production builds register a module service worker (`dist/sw.js`, scope `./`). The `markroot-service-worker` Vite plugin (`apps/web/vite-plugin-offline.ts`) bundles `apps/web/src/service-worker.ts` after the main build and inlines a manifest of every output file, so each deployment changes the worker's bytes and the browser installs it as an update. The same manifest is written to `offline-manifest.json` for the Settings panel.

- The app shell (HTML, all JavaScript chunks including lazy panels, CSS, fonts, icons, about 5 MB) is precached on install and served cache-first. Markroot therefore opens without a network connection, and an open tab keeps a consistent set of chunks.
- The Pandoc and Typst WASM engines (about 87 MB together) are not precached. They are stored in a separate cache the first time an export fetches them, or ahead of time from **Settings → Offline**, which shows their status and can remove them. Markroot asks for persistent storage before downloading them.
- A new version installs in the background and waits. The status bar then shows **Update ready · Reload**; reloading activates it (the usual unsaved-changes prompt still applies). Old shell caches and engines that are no longer referenced are deleted when the new version activates.
- The Vite development server does not register the worker. Test offline behavior with a production build and `vite preview`.

## GitHub Pages

The deployment target is `https://mgravey.com/Markroot/`. This arrangement depends on `mgravey.com` already being the custom domain of the GitHub Pages user site owned by the same GitHub account. GitHub then exposes a project repository named `Markroot` below that domain automatically.

Repository-side deployment is defined in `.github/workflows/deploy-pages.yml`. A push to `master`, or a manual workflow dispatch, installs the pinned pnpm version on Node.js 22, runs `pnpm check`, uploads only `apps/web/dist`, and deploys it through the `github-pages` environment. The Vite build uses relative asset URLs, and the web-app manifest uses a relative start URL, scope, and icon URLs so installation stays within `/Markroot/`.

Complete these steps on GitHub:

1. Create or use a repository named exactly `Markroot` under the account that owns the `mgravey.com` user site, and push this repository's `master` branch.
2. Open the Markroot repository's **Settings → Pages** page.
3. Under **Build and deployment**, set **Source** to **GitHub Actions**.
4. Leave **Custom domain** empty for the Markroot project repository. Do not add a `CNAME` file and do not change DNS for this project path.
5. Open **Actions → Deploy Markroot to GitHub Pages** and run the workflow if the initial push did not already start it.
6. After the deploy job succeeds, verify `https://mgravey.com/Markroot/` in a current Chromium desktop browser. Check that the app shell, icons, local-folder picker, Pandoc HTML/DOCX export, and Typst PDF export load successfully. Then go offline in DevTools, reload, and confirm the app still opens and Settings → Offline reports it as available offline.

If the repository uses a default branch other than `master`, either keep `master` as the deployment branch or update the workflow's `on.push.branches` value. If `mgravey.com` is hosted outside the same account's GitHub Pages user site, a separate project-site deployment cannot claim that URL path; the root site's host or reverse proxy must serve the Markroot build instead.

## Release gates still open

- Repeat the direct `.git` corruption/interruption matrix against native Git on Windows, macOS, and Linux.
- Prove semantic Pandoc source mapping for the complete golden fixture corpus before switching the live renderer from the mapped fallback.
- Extend click-to-source character mapping beyond exact scholarly anchors and word-level prose matching for syntax whose rendered text has no source-text equivalent.
- Expand the visual schema so every declared Pandoc/Quarto construct is structurally editable rather than source-backed.
- Add in-memory three-way conflict resolution and exact per-segment authorship for ambiguous/moved/merged history.
- Run DOCX archive validation and offline PDF text, font, metadata, and pixel-fidelity tests on every supported platform.
- Complete accessibility, storage-pressure, large-packfile, and multi-tab endurance testing.
- Exercise detached-viewer lifecycle, cross-window input, and multi-monitor placement on every supported desktop platform.


## Build identity

Vite injects `__MARKROOT_BUILD__` (typed in `apps/web/src/build.d.ts`) once when producing the application: a UTC ISO date (`YYYY-MM-DD`), full ISO timestamp and optional short Git commit. CI uses the first seven characters of `GITHUB_SHA`; local builds try `git rev-parse --short HEAD` and tolerate missing Git metadata. The date identifies the built artifact and does not change with the visitor's clock or a later redeployment of the same artifact. Run a fresh production build for a new deployment date. Vite development displays `dev`.

The bottom status bar shows `Build YYYY-MM-DD`; hover for the full timestamp and commit. Settings ends with `Markroot · build YYYY-MM-DD · revision`, and the welcome screen repeats it in its footer. The generated HTML also includes `<meta name="markroot-build">` for artifact inspection. There is no runtime Git/network request.

## Document statistics

Open **Statistics** (bar chart icon), or click the word count at the right of the status bar. Counts describe the document currently displayed in Source, including a read-only history preview. **Include captions** applies to document, selection and section word counts; it defaults to on for the browser session. A nonempty source selection (shared with comment selection tracking) adds a Selection subsection. H1 rows show text-only words including the heading and its nested subsections; click a row to use the existing document-outline navigation. Preamble text before the first H1 contributes to the document total.

`documentStatistics(sourceOrSnapshot, options)` in `@markroot/rendering` is a pure source-to-counts API. The UI reuses a `DocumentStatisticsCalculator` with bounded content-addressed block caches and waits 300 ms after source/selection changes. Scanning and summing remain linear, while unchanged blocks reuse their Markdown parsing and word segmentation, including when their offsets or block ordinals shift. Citation label, link-reference definition and caption-option changes invalidate affected calculation caches. Caches belong to the open file and are released when it changes.

- **Words (text only)** excludes citation and cross-reference tokens. **Words (incl. citations)** inserts the same author/year text used by the preview, such as `(Péron et al., 2020)`; unknown keys use their key as the label. Neither variant includes bibliography entries or cross-reference labels.
- Both variants report characters with and without spaces. Characters count Unicode code points in normalized visible prose, retaining punctuation, decoding Markdown entities, joining prose blocks/cells with one space, and collapsing whitespace. These are prose character counts, not source length or grapheme counts.
- Words use `Intl.Segmenter` word-like segments when available, with a Unicode letter/number regex fallback. Accents, combining marks and numbers are supported. Hyphens, double hyphens and en dashes join compound words (`day--night` counts once); em dashes separate words. Inline code is one word per span, with its visible characters retained.
- Markdown headings, emphasis, list/quote markers, link destinations, bare URLs, table pipes/separators, div fences and attribute blocks do not contribute words. Link labels, table cells and ordinary prose inside divs do. Image captions/alt text and Markdown table captions (`: Caption` or `Table: Caption`) follow **Include captions**.
- YAML front matter, fenced/indented code (including QMD code chunks and their options), HTML comments, raw HTML/LaTeX blocks, `::: {#refs}` contents, and a final References/Bibliography heading section are excluded. The abstract is included when it is body prose; metadata remains excluded. Figures count Markdown images, tables count Markdown tables, and no code or generated outputs are executed or inferred.
- Inline/display math and equation environments contribute equations, with TeX excluded from words. Paragraphs are nonempty Markdown prose paragraphs/list items; headings and table cells do not add paragraphs. Sentence boundaries are approximate punctuation-based estimates. Citations count occurrences plus unique keys; cross-references count `@fig-`, `@tbl-`, `@eq-`, `@sec-` and `@lst-` tokens. Footnotes count unique `[^id]` identities and include definition prose.

These source-based counts approximate the editor's scholarly preview, rather than Pandoc/citeproc output under arbitrary citation styles, execution results or export templates. Selections use source offsets and the same exclusions before parsing the selected fragment. Tests use synthetic documents only; `.markroot-statistics-debug/` is ignored for optional local diagnostics.
