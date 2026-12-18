# Changes

## Agent guide

- Copy the guide link directly from the bottom status bar while a file is open. The welcome screen and Settings also show a labeled **Copy link** button.

## Recent projects

- Reopen the last file selected in each recent project and expand its parent folders in the file tree. The browser keeps the path with the folder bookmark.

## Comments

- Keep the new comment box at the bottom while the discussion scrolls. Posting or clicking a margin card brings its thread into view.
- Place a comment at the cursor between sentences or on a selected passage. The panel previews the location and Rendered marks a single point with a pin.
- Edit your own comments and replies in place. Each revision preserves the original message, position in the discussion and resolution status.

## Interactive example project

- Open **Try an example** or `?example` to edit a sample paper, reply to a comment, review two changes and export without granting folder access.
- Animate the three cooling curves together in the preview and HTML. Show the complete chart for reduced motion, print, PDF and Word.
- Download the current project as a ZIP or reset the temporary workspace to the bundled paper.
- Open the example offline after the app shell is cached, including on hosts serving modules with `Vary: Origin`.

## Export file names and placed bibliography

- Name downloaded and Save As exports after the document title (else the file name) plus a compact local timestamp, for example `My Paper 20261129-1549.pdf`. Exports written beside the source keep their stable name.
- Put the automatic references list under a final `# References` or `# Bibliography` heading instead of adding a second heading.

## DOI and arXiv citations

- Resolve `[@doi:…]` and `[@arxiv:…]` citations (pandoc-smart-cite syntax) that are missing from the project bibliography through doi.org, in the preview and in HTML/DOCX/PDF exports.
- Cache fetched BibTeX in the browser only (IndexedDB, 1,000 most recently used entries); nothing is written to the project folder. Only the identifier is sent; a setting turns lookups off.

## Follow changes made by other apps

- Refresh local figures in place when another program replaces them, including Quarto chunk images. The manuscript can stay open with unsaved edits.
- Watch the open file and apply changes made outside Markroot (for example by AI writing tools) in place, keeping the cursor and scroll position; Undo returns to the previous text.
- Never overwrite unsaved edits: a banner offers to load the disk version or keep the editor text. A setting turns automatic reload off.

## Title block from front matter

- Render YAML front matter as a title block in the preview, laid out like the PDF: title, subtitle, `thanks`, authors with affiliations, email and ORCID, date, abstract and keywords. Supports plain Pandoc authors and the Quarto `affiliations`/`ref` schema; `date: today` resolves to the current date.
- Fix exports with Quarto-style authors: PDF dropped every affiliation and HTML printed authors as `true`. Title metadata is now normalized for Pandoc's default templates (custom templates keep the original metadata).
- Add the `@markroot/metadata` package shared by rendering and export.

## Offline use and maintenance

- Open offline: a service worker precaches the app shell and serves it cache-first. Export engines are stored on first use or from Settings → Offline, and new versions wait for an explicit "Update ready · Reload".
- Contain render failures in the source editor, viewer, inspector and app root with per-pane error boundaries, including a reload prompt for stale lazy chunks after a deploy.
- Explain unsupported browsers more precisely (insecure page versus missing folder API) and name the browsers that work.
- Resolve all `pnpm audit` advisories (katex, markdown-it, dompurify, vitest) and refresh dependencies; match abort and file-system errors by name across realms.
- Add Prettier, `.editorconfig`, scoped coverage with thresholds, and many more UI tests; document agent rules and the browser-support watch item in `AGENTS.md`.

## Build identity and document statistics

- Stamp production artifacts with the UTC build date/timestamp and available Git revision; show `dev` in Vite development and publish the artifact identity in an HTML meta tag.
- Add a compact status bar with clickable text-only word counts and build identity, plus build details in Settings and the welcome footer.
- Add the Statistics inspector with explicit text-only and citation-label word/character variants, source selections, caption inclusion, structural counts, and H1 word bars using existing outline navigation.
- Use Markdown tokenization, Unicode segmentation, shared preview citation labels, a 300 ms debounce and bounded per-block caches; exclude metadata, code blocks, comments, raw blocks, math tokens and bibliography prose from word counts.
- Cover synthetic prose/Quarto cases, UTC build stamps, cache reuse, debounce/cancellation and the inspector workflow with Vitest.

## Local modification tree

- Added `@markroot/history`: grouped edits/inverses, branching navigation, last-visited redo, checkpoints, exact external-text matching, schema validation, pruning and JSON persistence.
- Connected DocumentSession edit events to per-project/file IndexedDB history; typing stays available during loading and history failures never block document opening. Saving does not add versions.
- Replaced CodeMirror's linear history with shared document undo/redo and branch shortcuts; active visual blocks retain their own editing behavior.
- Added the History inspector with keyboard tree navigation, stars, branch position, reversible version switching, and read-only comparisons using existing tracked changes in Source and Rendered.
- Added pure tree/storage and jsdom session-hook coverage, including CRLF/Unicode, delayed restores, reloads and corrupt storage.

## Multiple local projects

- Added an accessible recent-project selector and welcome-screen shortcuts, with Ctrl/Cmd+Shift+O, current-folder checks, and per-project removal.
- Persisted up to twelve recent folder handles with stable workspace identities, atomic updates, and migration from the previous single-folder bookmark; removing a bookmark leaves files and recovery drafts intact.
- Guarded switching with unsaved-edit confirmation or autosave, direct click-time permission requests, stale-selection cancellation, and notices for denied or missing folders.
- Disambiguated shared names with known ancestor paths when available, otherwise a stable local identifier; Chromium does not expose absolute parent paths.

## Strict lint and compiler checks

- Added flat-config ESLint with type-aware promise/thenable/assertion checks and React hook rules, integrated immediately after dependency boundaries in `pnpm check`.
- Enabled switch fallthrough, override, and unused binding checks in every package/app through the shared TypeScript base; removed dead code and redundant assertions.
- Updated effect dependencies and delayed folder-restore/focus-error callbacks while preserving deliberate editor and review-rendering lifetimes with targeted explanations.
- Added the version-matched Vitest V8 coverage provider without thresholds.
- Parsed workspace imports and re-exports with TypeScript for boundary/cycle checks, rejected unused workspace dependency declarations, and added checker regression tests.

## YAML comment sidecars

- Replaced embedded comment writing with Git-tracked `.markroot/comments/<thread-id>/thread.yaml` and independent YAML reply files, keeping Markdown clean and concurrent replies mergeable.
- Added stable contextual anchors, explicit reattachment, revision-aware resolutions, and deletion tombstones.
- Migrated embedded comments on save with sidecars-first validation and retry-safe preservation of existing replies and state.
- Connected sidecars to checkout/refresh, the comment panel, and AI commit candidates; added real Git branch-merge, migration, malformed YAML, and stale-candidate coverage.

## 0.1.0 - unreleased

- Changed branch comparison from one inspector card per diff fragment to a read-only, document-level tracked-changes view in both Source and Rendered panes, with a bold active revision, next/previous navigation, and per-change or bulk accept/reject decisions that update the displayed document immediately.
- Made per-change review decisions automatically advance to the next pending revision, removed repeated whole-document diffing and preview reconstruction from that interaction, and separated Preview utilities from the React component to preserve Vite Fast Refresh compatibility.
- Moved initial branch-review diffing to a dedicated worker, made history-based author attribution non-blocking and line-diff scoped, reused the original rendered comparison for every decision, indexed rendered diff decoration work, and reduced Source updates to the smallest changed range.
- Fixed rendered review decisions after the first change by resolving each accepted or rejected fragment from its source block and range instead of guessing IDs from rendered text.
- Fixed review navigation after decisions by mapping offsets between the compared branch and live presentation, selecting the following block at boundaries, making Source-side change marks directly clickable, preserving the rendered scroll anchor while a decision changes layout, and reapplying navigation after asynchronous preview HTML arrives.
- Added an automated GitHub Pages deployment for the `/markroot/` project path, including subpath-safe install metadata and platform setup documentation.
- Added rendered-document text selection for creating source-anchored comments without switching to the Source pane.
- Added a Word-style rendered comment gutter with scroll-anchored thread cards, active-range highlighting, reply counts, and direct access to the full thread panel.
- Changed rendered comment cards to a non-reflowing right-side lane that redistributes existing page margins, keeping cards off the prose without narrowing the document or altering paragraph wrapping.
- Fixed rendered selections being cleared by click-to-source navigation before they could be used for comments.
- Fixed rendered drag and double-click selections being lost when Chromium retargets their native range at the preview's shadow-DOM boundary; pointer endpoints now preserve the source range and a persistent highlight remains while composing the comment.
- Added synchronized toolbar actions that show word-level changes against `HEAD` in both the source editor and rendered document at once, with green additions and red struck-through deletions, plus live added, modified, and deleted-line gutter markers.
- Added opt-in, on-device Gemini Nano Conventional Commit proposals after explicit saves, including an immediate browser-managed model-download trigger, inline readiness status, and prominent red alert cards/toasts for actual Chrome API failures without timing out slow model downloads, editable review, bounded large-diff summaries, and guarded commits of the staged set plus the open file.
- Added the rooted-pilcrow identity across the application, detached viewer, browser favicon, touch/install metadata, documentation, motion previews, and a Lottie-friendly After Effects composition generator.
- Kept the deployed logo fully visible while animating only its orange cursor, with a static reduced-motion fallback.
- Changed source and viewer display sizing to scale their writing surfaces proportionally, including page width and padding, while keeping export typography independent.
- Added an animated, accessible step-by-step export progress bar covering resources, Pandoc conversion, Typst PDF compilation, and saving; cancellation now also interrupts pre-worker resource collection.
- Added YAML-selected DOCX reference documents, HTML templates/stylesheets, and Typst templates; explicit templates take precedence, while untemplated exports inherit the viewer paragraph-justification preference.
- Established the modular pnpm/TypeScript workspace.
- Added direct File System Access and in-memory workspace adapters.
- Added the canonical document session, block mapping, source search, and source-backed visual editing.
- Added safe Markdown preview, citation indexing, embedded comment threads, review drafts, and export contracts.
- Added local isomorphic-git repository operations, including guarded current-branch rename.
- Added the React workspace with dark/light themes, source and visual panes, navigation, search, comments, Git, and export panels.
- Added Web Locks and stale-state guards for direct-folder and Git mutations.
- Isolated sanitized preview HTML in Shadow DOM and consent-gated remote media under a restrictive CSP.
- Added bidirectional block-interpolated scrolling, regex/literal shared find, match stepping, and go-to-line.
- Added Git line-diff viewing, history-based change attribution, stale review rejection, branch deletion, and comment orphan repair.
- Added a cancellable, self-restarting export worker with pinned local Pandoc/Typst WASM, bundled fonts, local dependency collection, and three save destinations.
- Added a browser export smoke harness and fixed offline PDF font registration with bundled Source Serif 4 TrueType bytes.
- Added IndexedDB dirty-document checkpoints with recovery, discard, and save cleanup.
- Added a fixture-backed Markdown/QMD compatibility corpus and an explicit unsupported-browser screen.
- Added semantic MathML equations, numbered figure captions, local figure blob URLs, formatted BibTeX citations, references, cross-reference links, and multi-column figure layouts to the mapped viewer.
- Added independent source/viewer font family and size preferences plus a viewer justification mode.
- Added paired active-paragraph highlighting and click-to-source character placement with visibility-aware, vertically centered reveal.
- Fixed circular pane synchronization that could make the Markdown source jump while scrolling; only user-originated scroll interactions now drive the other pane.
- Replaced the flat document list with an expandable folder tree, added copy-path actions and document-relative path insertion, and fixed nested/local image resolution including `..`, encoded names, spaces, and image MIME types.
- Added Pandoc figure width/height, alignment, alternate text, caption-position handling, runtime image failure placeholders, and collapsible viewer diagnostics for missing local assets.
- Fixed local figures disappearing when preview sanitization removed Markroot-created blob URLs.
- Made the workspace tree compact by default, emphasized Markdown/QMD documents, and muted branches without writing documents.
- Added hierarchical section numbering with `.unnumbered` and `number-sections: false`, numbered tables, and an overlay outline for sections, figures, and tables.
- Fixed internal viewer links opening duplicate app pages; fragment links now navigate inside the rendered document and synchronize the source.
- Expanded BibTeX year extraction to bare year and date-style fields, avoiding incorrect `n.d.` labels.
- Added validated Ctrl/Cmd-click DOI navigation for citations while preserving normal bibliography navigation and citation typography.
- Added persistent drag and keyboard resizing for the file tree, source editor, and rendered viewer.
- Changed synchronized scrolling to continuously align the semantic points at both panes' vertical center, using the actively scrolled pane as the sole reference.
- Kept the document outline open during navigation, added persistent depth and figure controls, defaulted to two heading levels, and prevented long numbers from colliding with labels.
- Hid ordinary Markdown HTML comments from rendered and visual prose while preserving literal comment syntax in code and retaining source mappings.
- Replaced explicit `::: {#refs}` placeholders with the generated bibliography at that exact location, avoiding visible marker syntax and duplicate appended References sections.
- Added local PDF.js first-page rasterization so PDF-backed figures display like PNG/SVG figures in the browser viewer, with versioned caching and no network access.
- Improved dark-mode source readability with a dedicated high-contrast style for Markdown link and image paths.
- Fixed blank HTML/PDF and missing DOCX output for documents with nested paths by flattening Pandoc's temporary resource names, validating engine output, and rasterizing PDF figures for HTML/DOCX.
- Fixed real-folder Git detection by handling Chromium's file-versus-directory `TypeMismatchError` when probing `.git`, and exposed repository validation errors in the Git panel.
- Initialized the browser `Buffer` implementation required by isomorphic-git's ESM bundle, fixing the `Buffer is not defined` repository startup failure.
- Added a live detachable visual/rendered viewer for second-window and multi-monitor workflows, including reattach/focus controls and cross-window-safe navigation, scrolling, figures, search, typography, and visual editing.
- Added workspace dependency-boundary and cycle enforcement.

## Review fixes: app composition and lifetimes

- Extract workspace/document loading, serialized saves, and pane navigation from App.
- Guard queued saves and asynchronous completions against document/folder replacement; preserve dirty revisions and recovery drafts during saves.
- Lease cached image URLs across artifacts and release after DOM replacement; stop resource reads on cancellation.
- Cancel reviews on unmount/document loads, check stale review application, and clean up worker post failures.
- Clear repository state on folder replacement; close AI preparation sessions on early exits.

## Review fixes: regression tests

- Exercise serialized saves, edits during writes, and stale queued/completed saves using deferred workspace writes.
- Verify restored settings precede folder connection and resolved nested links reach the document loader.
- Check shared URL leases across image versions/folder cache clears and DOM replacement/unmount.
- Verify comparison supersession/unmount, too-large notices, attribution aborts, and worker post failures.
