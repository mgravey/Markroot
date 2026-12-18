# Markroot guide for AI agents

You are working in a project folder that a person edits with **Markroot**, a browser-only editor for Markdown (`.md`)
and Quarto (`.qmd`) documents. This guide explains how to lay out the folder and write documents so that Markroot's
preview, citations, comments and exports (PDF, HTML, DOCX) work. Follow it exactly. When it does not cover something,
write standard Pandoc Markdown.

## 1. How Markroot works

- **Try an example** opens a temporary project in the browser. To work with its files on disk, use **Download project**,
  extract the ZIP and open that folder. The ZIP includes the current editor text and saved comment sidecars. Git
  history and pending review decisions stay in the example session.
- Markroot opens a real folder on the person's computer. The files in that folder are the only source of truth: there
  is no server, database or hidden copy. Edit the files directly.
- While a document is open, Markroot checks it about once a second. If you change it and the person has no unsaved
  edits, the new text appears immediately and they can undo your change. If they do have unsaved edits, they see a
  banner and choose which version to keep. Write each file in one complete save, not in partial pieces.
- Markroot **never runs code**. Code chunks in `.qmd` files are shown but not executed, so any figure, table or number
  they would compute does not exist unless it is saved as a file. See [section 7](#7-quarto-code-chunks).
- Exports use Pandoc (HTML, DOCX) and Pandoc plus Typst (PDF), running in the browser. There is no LaTeX and no
  Quarto CLI. Exports number and cross-reference like the preview; see [section 4](#preview-and-export-differences).
- If the person allows it, you can also see what they have open and ask Markroot to open, save or export a
  document. See [section 12](#12-talking-to-the-open-markroot-tab).
- Never add tool-specific markers, hidden IDs or comment anchors to document text. Markroot keeps documents clean and
  stores comments in separate files.

## 2. Folder layout

```text
my-paper/
├── paper.qmd              # or paper.md: one file per document
├── references.bib         # BibTeX; every .bib/.bibtex file in the folder is indexed
├── figures/
│   ├── study-area.png     # PNG, SVG, JPG, GIF, WebP, or PDF (first page is used)
│   └── results.pdf
├── style.csl              # optional citation style for export
├── templates/
│   └── reference.docx     # optional Word styles for DOCX export
└── .markroot/comments/    # review comments (section 8); commit to Git, never delete
```

- Use ordinary file and folder names. Spaces work, but simple lowercase names with hyphens are easiest.
- Markroot hides `.git`, `node_modules`, `.quarto` and `_freeze` from its file tree. Do not put documents there.
- Every `.bib` file anywhere in the folder is read for citation keys, so keys must be unique across all of them.
- The folder is often a Git repository. Use normal Git commands; never edit files inside `.git` by hand.

## 3. Front matter

Start each document with a YAML block. **Without `title`, no title block is shown** in the preview or exports.

```yaml
---
title: "Groundwater recharge under changing snow cover"
subtitle: "A regional study" # optional
thanks: "Funded by grant 1234." # optional, shown as a footnote on the title
author:
  - name: Ada Example
    email: ada@example.org
    orcid: 0000-0002-1825-0097
    corresponding: true
    affiliations:
      - ref: uni
  - name:
      given: Bo
      family: Sample
    affiliations:
      - ref: uni
      - ref: lab
affiliations:
  - id: uni
    name: Example University
    department: Department of Earth Sciences
    city: Vienna
    country: Austria
  - id: lab
    name: Alpine Research Lab
date: today # today, now, last-modified, or text such as 2026-11-29
abstract: |
  One or more paragraphs. Markdown, $math$ and citations [@doe2026] work here.
keywords: [hydrology, snow, recharge] # or "hydrology, snow, recharge"
bibliography: references.bib # one path or a list; relative to this document
csl: style.csl # optional
number-sections: true # default true; false turns off section numbers
---
```

Rules:

- `author` (or `authors`) may be a string, a list of strings, or a list of objects. An object's `name` is a string or
  `given`/`family`/`literal`.
- Affiliations may be plain strings, inline objects (`name`, `department`, `city`, `region` or `state`, `country`), or
  references: a top-level `affiliations` list with `id`s, referenced as `ref: id` or by the bare id.
- `abstract`, `title`, `subtitle` and `thanks` are Markdown. Use `abstract-title` to rename the "Abstract" label.
- Other keys (`format`, `execute`, `knitr`, `crossref`) are kept and passed to Pandoc but not shown.

### Export settings

PDF export defaults to A4 paper with 20 mm margins and 12 pt Source Serif 4. Override individual defaults with
top-level YAML keys such as `papersize: us-letter`, `margin: {x: 25mm, y: 25mm}`, `mainfont: Libertinus Serif` or
`fontsize: 11pt`. A custom Typst template controls its own layout. A4 preview size, spacing, zoom and line numbers
are display preferences and do not change the PDF or Word file.

Markroot reads these keys when the referenced local file exists:

```yaml
format:
  docx:
    reference-doc: templates/reference.docx # Word styles
  html:
    template: templates/page.html
    css: templates/page.css
  typst:
    template: templates/paper.typ # used for PDF
```

`format.pdf.template` (a LaTeX template) is ignored, because PDF export uses Typst. `format.typst.template-partials` is
not applied yet.

## 4. Writing the body

Use Pandoc Markdown. Markroot's preview understands the following constructs; exports use Pandoc and support the
full Pandoc syntax.

### Headings and sections

```markdown
# Introduction {#sec-intro}

## Study area

# Acknowledgements {.unnumbered}
```

Sections are numbered automatically (1, 1.1, …). Give a heading an `{#sec-…}` label to cross-reference it, and use
`{.unnumbered}` to exclude it from numbering.

### Figures

```markdown
![Snow cover in March 2025 [@doe2026].](figures/study-area.png){#fig-area width="70%" fig-alt="Map of the basin"}
```

- An image alone in its paragraph with a caption becomes a numbered figure. Label it `#fig-…` to cross-reference it.
- Image paths are relative to the document. Markroot tries the document's folder, then `knitr.opts_knit.root.dir`, then
  the project root. Without an extension it tries `.png`, `.svg`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.pdf`, in order.
  Prefer explicit relative paths with extensions.
- When regenerating a figure, save it at the same path. The preview checks the file's modification time and size
  and refreshes the figure automatically. You can leave the manuscript untouched.
- Supported attributes: `width` and `height` (percentages work best), `fig-align` (`left`, `center`, `right`),
  `fig-alt`, `fig-cap-location` (`top` or `bottom`).
- Captions can contain Markdown, math, citations and cross-references.
- Panels: put images in a div with `layout-ncol`.

  ```markdown
  ::: {#fig-panels layout-ncol=2}
  ![Before](figures/before.png){#fig-before}

  ![After](figures/after.png){#fig-after}

  Snow cover before and after the melt.
  :::
  ```

  The div's last paragraph is the caption of the whole panel.

- SVG figures work in the preview and in every export format: HTML keeps them as vector SVGs (including animations and
  dark-mode media queries), PDF keeps pure-vector SVGs as vector graphics and rasterizes animated SVGs or SVGs with
  `<text>`, `<foreignObject>`, or browser-only CSS to high-resolution PNGs, and DOCX rasterizes SVGs to high-resolution
  PNGs automatically.
- Remote images (`https://…`) are not loaded unless the person allows them. Save images into the folder.

#### Optimal SVG figures (light & dark themes)

When generating plots or diagrams as SVG, make each figure a single, self-contained `.svg` file readable on both light
and dark backgrounds:

- Make the canvas and legend backgrounds transparent. Keep labels as selectable `<text>`/`<tspan>` elements and curves
  as vectors. Embed any raster maps or imagery directly inside the SVG as `data:` URIs.
- Embed a `<style>` block in the SVG. Give `text` and `tspan` a dark fill (`#202124`) and a thin white outline
  (`0.65px`), with `paint-order: stroke fill`, as the light-mode and print default.
- Inside `@media screen and (prefers-color-scheme: dark)`, switch labels to `#f5f5f5` with a `#202124` outline, and
  lighten black ticks, axis borders, and neutral reference lines to `#dedede`. Preserve the colours that encode data.
- Put this styling in the paper's shared figure export code, regenerate the figures, and verify a figure in Markroot in
  both Light and Dark themes. Markroot adapts local SVG `@media (prefers-color-scheme: …)` rules to its viewer theme
  setting as well as the background, and always forces light/print styling on PDF and DOCX exports.

```css
text, tspan {
  fill: #202124;
  stroke: #ffffff;
  stroke-width: 0.65px;
  paint-order: stroke fill;
}
@media screen and (prefers-color-scheme: dark) {
  text, tspan {
    fill: #f5f5f5;
    stroke: #202124;
  }
  .axis-line, .tick-line, .neutral-ref {
    stroke: #dedede;
  }
}
```

#### Animated SVG figures

- Always save animated SVGs as standalone `.svg` files and reference them with `![caption](figures/anim.svg)`. Do not
  paste inline `<svg>` animations directly into Markdown/QMD: preview HTML sanitization strips `<style>` tags and
  animation attributes from inline HTML.
- Use pure CSS `@keyframes` inside the SVG's `<style>` block. Avoid SMIL (`<animate>`, `<animateTransform>`) and
  `<script>` (scripts and pointer events are stripped or disabled in preview and exports).
- Both **one-shot animations** (`animation: … 1 both` or `1 forwards`, which play once and settle on the final frame)
  and **looping animations** (`infinite`) work. Only animated SVGs show a single **Pause / Play / Reload** control in
  Markroot's preview (Pause while playing, Play while paused, Reload once a finite animation finishes).
- For a static fallback, draw the finished figure first and put the animation rules inside
  `@media screen and (prefers-reduced-motion: no-preference)`. The preview hides the playback button when reduced
  motion turns off all animations. See `figures/tea-cooling.svg` in the downloadable example.
- **Static export frame (PDF & DOCX):**
  - By default, PDF and DOCX exports automatically advance animated SVGs to their **finished (`100%`) frame** in
    light/print mode.
  - To define a custom static look (or disable specific animations for print), add `@media print { … }` rules in the
    SVG's `<style>`.
  - To capture a specific moment in a looping or staged animation, set `data-export-time="1.2s"` (accepts CSS times
    such as `500ms` or `1.2s`, plus `start` or `end`) on the root `<svg>` element.

### Tables

```markdown
| Station | Elevation (m) | Recharge (mm) |
|:--------|--------------:|--------------:|
| A       |           812 |           143 |
| B       |          1430 |            97 |
: Annual recharge by station. {#tbl-recharge}
```

Write pipe tables. Put the caption line **directly under the last row, with no blank line**, starting with `:` (or
`Table:`). Markroot's preview ignores a caption separated by a blank line or placed above the table. Label it `#tbl-…`
to cross-reference it.

### Equations

```markdown
Inline math $E = mc^2$, and a numbered display equation:

$$
R = P - ET - Q
$$ {#eq-balance}
$$
```

Use LaTeX math between `$…$` or `$$…$$`. Put a label `{#eq-…}` after the closing `$$` to number it.

### Cross-references

Write `@fig-area`, `@tbl-recharge`, `@eq-balance` or `@sec-intro` in the text. Markroot replaces them with
"Figure 1", "Table 1" and so on. Every label must be unique in the document, and it must use the right prefix.

### Callouts

```markdown
::: {.callout-note}

## Optional title

Text of the callout.
:::
```

Supported types: `callout-note`, `callout-tip`, `callout-important`, `callout-warning`, `callout-caution`.

### Other

- Emphasis, links, lists, block quotes, inline code and code blocks work as in Pandoc.
- HTML comments (`<!-- … -->`) stay in the source but are hidden in the preview. Use them for notes to yourself, not
  for review comments; reviews belong in sidecar files (section 8).
- Raw blocks (` ```{=html} `, ` ```{=latex} `, ` ```{=typst} `) are kept as is and only used by the matching export.
- Footnotes (`text[^1]` with `[^1]: note`) work in exports but are shown as plain text in the preview. Use them
  sparingly.

### Preview and export differences

Exports number sections, figures, tables and equations with the same rules as the preview, and turn `@fig-…`,
`@tbl-…`, `@eq-…` and `@sec-…` into "Figure 1" and so on, linked to their targets. Code chunks are exported as the
preview shows them: hidden chunks and code are left out, and a `fig-` chunk becomes its saved image. The remaining
differences:

- Callouts become plain blocks.
- Footnotes appear in exports only (see above).
- A cross-reference to a label that does not exist prints as `@fig-…`, in the preview and in exports. Check every label.

## 5. Citations

### From a BibTeX file

```markdown
Recharge declined [@doe2026; @roe2024, pp. 4-5]. @doe2026 argues the opposite.
```

```bibtex
@article{doe2026,
  author  = {Doe, Jane and Roe, Richard},
  title   = {A Local-First Scholarly Workflow},
  journal = {Journal of Examples},
  year    = {2026},
  doi     = {10.1234/markroot.2026}
}
```

- Keys must match a `.bib` entry exactly. Include `author`, `title`, `year` and, when there is one, `doi` (without the
  `https://doi.org/` prefix).
- Name the file in the front matter (`bibliography: references.bib`) so exports use it as well.

### By DOI or arXiv identifier

When you know an identifier but have no BibTeX entry, cite it directly:

```markdown
[@doi:10.1126/science.abn6697] and [@arxiv:2301.00001]
```

Markroot fetches the metadata from doi.org, caches it in the browser and uses it in the preview and exports. Only the
identifier is sent. Uncached identifiers are looked up one at a time so doi.org does not rate-limit bursts; pending
citations are highlighted in amber while being resolved and failed lookups are highlighted in red. The person can turn
lookups off, so for a citation that must work offline, add a regular `.bib` entry and cite its key instead.

### Placing the bibliography

The references list is added at the end of the document, under a final `# References` (or `# Bibliography`) heading
if the document ends with one, otherwise under its own "References" heading. To place it elsewhere, add an empty div:

```markdown
# References {.unnumbered}

::: {#refs}
:::
```

## 6. Multiple documents

Each `.md` or `.qmd` file is a separate document with its own front matter, numbering and references list. Markroot
does not join files into a book. If the person wants one output, keep the text in one file.

## 7. Quarto code chunks

Chunks are shown in the preview but never run. Their options, written as `#| key: value` lines at the top of the chunk
or as YAML `execute` defaults, decide what the preview shows:

| Option | Effect in Markroot |
| --- | --- |
| `include: false` | Chunk hidden entirely |
| `echo: false` | Code hidden; a `fig-` chunk shows its figure if found (see below), otherwise a placeholder |
| `echo: fenced` | The full fence is shown as code |
| `eval: false`, `output: false`, `results: hide` | No output placeholder |
| `label: fig-…` with `fig-cap` | A numbered figure that `@fig-…` can reference |

For a chunk figure (`label: fig-…`) to appear, the image must already exist in the folder **and** its path must be
written as a quoted string in the chunk's code, for example in `knitr::include_graphics("figures/trend.png")`,
`ggsave("figures/trend.pdf")`, `plt.savefig("figures/trend.png")` or `file.path("figures", "trend.png")`. Paths are
tried relative to the document, then `knitr.opts_knit.root.dir`, then the project root. A path without an extension, or
a file with the same name elsewhere (preferably under `figures/`, `fig/` or `images/`), also matches. If you produce
figures by running code yourself, save them at the path the chunk names. Exports use the same image, so a figure that
shows in the preview also appears in the PDF, HTML and DOCX files. A chunk whose image is missing exports as a
numbered "Figure not available" placeholder.

````qmd
```{r}
#| label: fig-trend
#| fig-cap: "Recharge trend, 1990–2025."
#| echo: false
knitr::include_graphics("figures/trend.png")
```
````

Inline R expressions such as `` `r mean(x)` `` are shown as code, not evaluated. Write important numbers as text.

## 8. Review comments

Unsent comments, edits and replies stay in the person's tab, separate for each workspace and file. They do not appear in
sidecars or the `threads` tool. If Markroot reports that the saved document changed while adding a comment, check
the current document state and confirm the intended passage before retrying.

The person's review comments live in `.markroot/comments/`, one folder per thread. They are ordinary files committed
with Git. When the tab is listening, prefer the `comment`, `reply` and `threads` tools in section 12 so Markroot can
calculate anchors and update the Comments panel. When the tab is offline, use the sidecar templates below. Malformed
files show up as errors in Markroot.

```text
.markroot/comments/<thread-id>/thread.yaml
.markroot/comments/<thread-id>/messages/<message-id>.yaml
.markroot/comments/<thread-id>/events/<event-id>.yaml   # resolve/reopen/reattach/delete; written by Markroot
```

### Reading a thread

`thread.yaml` names the document (`document`, a path from the project root) and the commented passage
(`selector.exact`, with up to 32 characters of `prefix` and `suffix` context). A point comment has `from` equal to
`to` and an empty `exact`. It marks a place between the prefix and suffix. Use the current `point` offset from
`threads` when available (UTF-16 units, `null` if detached). Never guess between repeated contexts.

Sort original files in `messages/` by `createdAt`, then `id`. A file with `revises` is an edit to the original
message with that ID. Apply edits by the same `author.actorId` in ascending `seq`, `createdAt`, then `id` order.
The last edit supplies the body. Keep the original author and position. The live `threads` tool already returns
the current text and includes `editedAt` on edited messages. Never create revisions on the person's behalf.

Read `events/` in `seq`, `at`, then `id` order. A `resolve` event resolves the thread. A `reopen` or `reattach`
event opens it again. A `reattach` replaces its selector. Any `delete` hides the thread.

### Replying

Add a new file in that thread's `messages/` folder. The filename must be `<id>.yaml`, and `id` must contain only
letters, digits, `-` and `_`. Use a new UUID. Never edit or delete existing files.

```yaml
id: "9b1f6c1e-4d1a-4c47-8f0e-2f5f3b7c9a10"
author:
  actorId: "ai-agent"
  displayName: "AI agent"
createdAt: "2026-11-29T10:15:00.000Z"
body: |-
  I rewrote this paragraph to state the assumption explicitly.
  See the new second sentence.
```

`body` must not be empty. Use a literal block (`|-`) for multi-line text. `createdAt` is an ISO 8601 UTC timestamp.

### Starting a thread

Create `thread.yaml` and one message in a new folder named after a new UUID:

```yaml
version: 1
id: "3c0d7e52-8a4b-4f0e-9d6a-1b2c3d4e5f60"
document: "paper.qmd"
createdAt: "2026-11-29T10:15:00.000Z"
sourceRevision: null
selector:
  from: 512
  to: 544
  exact: "recharge declined by 12 per cent"
  prefix: "Across all stations, annual "
  suffix: " between 1990 and 2025."
  blockLevel: false
status: "open"
resolution: null
deleted: false
```

- Markroot finds the passage by its text. `exact` must be copied character for character from the document and must
  occur only once, or once with the given `prefix` and `suffix`.
- `from` and `to` are the passage's start and end offsets in the file, counted in UTF-16 code units, with
  `to - from` equal to the length of `exact`. They are only hints, but keep them accurate.
- `prefix` and `suffix` are the text immediately before and after `exact` (up to 32 characters each), or `""`.
- Write the message file first, then `thread.yaml`.
- Do not create `events/` files. Resolving and deleting threads is the person's decision.

### Editing commented text

A comment stays attached while its `exact` text still occurs in the document. If you rewrite a commented passage, the
thread becomes "detached" and the person must reattach it. Reply to the thread to say what you changed.

## 9. Not supported

- Running code (R, Python, Julia, Observable) or Quarto filters and extensions.
- Quarto projects, books, websites, `_quarto.yml` and `{{< include >}}` shortcodes.
- LaTeX-specific output: `format.pdf` options, LaTeX packages and LaTeX templates.
- Remote images, unless the person enables them.

## 10. Checklist before you finish

- [ ] The front matter is valid YAML and has a `title`.
- [ ] Every image path exists relative to the document.
- [ ] Every `[@key]` has a `.bib` entry or is a `doi:`/`arxiv:` key.
- [ ] Every table caption sits directly under its table, with no blank line.
- [ ] Every cross-reference has a matching `{#fig-…}`, `{#tbl-…}`, `{#eq-…}` or `{#sec-…}` label, and labels are
      unique.
- [ ] Figures from code chunks are saved as image files.
- [ ] Self-contained SVG figures adapt to both Light and Dark themes, and any animated SVG uses CSS `@keyframes` in an
      external `.svg` file with a clean finished/`@media print`/`data-export-time` export frame.
- [ ] No markers or IDs were added to the document text.
- [ ] Comment files follow section 8 exactly, and no existing comment file was changed.

## 11. Complete example

`references.bib`:

```bibtex
@article{doe2026,
  author  = {Doe, Jane and Roe, Richard},
  title   = {A Local-First Scholarly Workflow},
  journal = {Journal of Examples},
  year    = {2026},
  doi     = {10.1234/markroot.2026}
}
```

`paper.qmd` (with `figures/study-area.png` saved next to it):

```qmd
---
title: "Groundwater recharge under changing snow cover"
author:
  - name: Ada Example
    email: ada@example.org
    affiliations:
      - ref: uni
affiliations:
  - id: uni
    name: Example University
    city: Vienna
    country: Austria
date: today
abstract: |
  We estimate recharge from snowmelt across two stations [@doe2026].
keywords: [hydrology, snow]
bibliography: references.bib
number-sections: true
---

# Introduction {#sec-intro}

Snowmelt drives recharge in alpine basins [@doe2026]. @fig-area shows the basin,
@tbl-recharge lists the stations, and @eq-balance in @sec-methods defines
the water balance.

![The study basin.](figures/study-area.png){#fig-area width="70%"}

# Methods {#sec-methods}

$$
R = P - ET - Q
$$ {#eq-balance}

| Station | Elevation (m) | Recharge (mm) |
|:--------|--------------:|--------------:|
| A       |           812 |           143 |
| B       |          1430 |            97 |
: Annual recharge by station. {#tbl-recharge}

::: {.callout-note}
## Data availability

All data are in the `data/` folder.
:::

# References {.unnumbered}

::: {#refs}
:::
```

## 12. Talking to the open Markroot tab

When the person turns on **Settings → Let AI agents talk to this tab for _folder name_**, the Markroot tab that has the
allowed folder open also talks to you through files in `.markroot/agent/`. Permission is off until granted for that
folder. Settings can also add a **Markroot** section to the folder's `AGENTS.md`, a `CLAUDE.md` import, and the
`.agents/skills/markroot/SKILL.md` skill so agents can use the channel and review comments without fetching this guide.
Markroot ignores the channel directory in Git by writing its own `.gitignore` there. Everything below is optional:
editing files as described above always works.

### Use the Node helper

Markroot puts `markroot-agent.mjs` in the channel folder when it starts listening. With Node.js 18 or later, run
these from the project root:

```sh
node .markroot/agent/markroot-agent.mjs call export '{"format":"pdf"}'
node .markroot/agent/markroot-agent.mjs call review '{"branch":"agent/edit"}' --wait
node .markroot/agent/markroot-agent.mjs connect --message "Review abstract edits in paper.qmd"
node .markroot/agent/markroot-agent.mjs state
node .markroot/agent/markroot-agent.mjs tools
node .markroot/agent/markroot-agent.mjs inbox
node .markroot/agent/markroot-agent.mjs inbox --wait --timeout 30
node .markroot/agent/markroot-agent.mjs inbox done "$id"
```

The helper searches upward from your working directory for `.markroot/agent/`. Use `--dir <directory>` to give it
the channel directory or the project root that contains it. A copy is also [available with the app](markroot-agent.mjs).
`call` prints the result as JSON and waits up to 120 seconds by default. Use `--timeout <seconds>` to change that.
If Markroot stops listening, the helper exits early with an error. A timeout can leave a tool running in the tab if
the tab already started it.

`inbox` lists requests from the person, oldest first. `inbox --wait` returns the oldest request, or `null` after
30 seconds by default. Use the item's `id` with `inbox done` after handling it. Reading or waiting leaves it in the
inbox until then.

### Connect over MCP

For Claude Code, run this from the project root:

```sh
claude mcp add markroot -- node .markroot/agent/markroot-agent.mjs mcp
```

For Codex, add this to `~/.codex/config.toml` using the absolute paths for your project:

```toml
[mcp_servers.markroot]
command = "node"
args = ["/absolute/project/.markroot/agent/markroot-agent.mjs", "--dir", "/absolute/project/.markroot/agent", "mcp"]
```

MCP exposes the published channel tools plus `markroot_connect` (asks the open tab to prompt for activation),
`inbox_wait` (optional `timeout` in seconds) and `inbox_done` (required `id`). Listing tools works even if the tab is
closed. Calls report when the tab is no longer listening.

### File protocol

```text
.markroot/agent/
├── state.json            # written by Markroot: what the person has open, plus a heartbeat
├── tools.json            # written by Markroot: tool names, titles, descriptions, input schemas and read-only flags
├── markroot-agent.mjs    # copied by Markroot on channel start
├── connect.json          # optional activation prompt written by you when the channel is off
├── inbox/<id>.json       # requests from the person, removed by the agent after handling them
├── requests/<id>.json    # written by you
└── responses/<id>.json   # written by Markroot
```

### Is Markroot listening?

Read `.markroot/agent/state.json`. If the file is missing, or its `heartbeat` is more than 30 seconds old, no tab is
listening: carry on with plain file edits, or ask the open tab to prompt the person to activate the channel (see
[Asking to activate the channel](#asking-to-activate-the-channel)). Example:

```json
{
  "protocol": 1,
  "app": "Markroot",
  "session": "3f0c9a52-…",
  "heartbeatEveryMs": 5000,
  "tools": ["state", "open", "save", "export", "notify", "search", "check", "comment", "reply", "threads", "review", "inbox", "inbox_done"],
  "running": [],
  "inbox": 1,
  "project": "my-paper",
  "visible": true,
  "document": {
    "path": "paper.qmd",
    "dirty": false,
    "version": "1764411300000:2486",
    "externalChange": null,
    "rendered": true,
    "selection": { "from": 812, "to": 845, "line": 31, "column": 1, "text": "Recharge declined by 12 %" },
    "comments": { "open": 2 }
  },
  "diagnostics": {
    "unresolvedCitations": ["smith2025"],
    "warnings": ["Local image not found: figures/map.png"]
  },
  "review": { "id": 1, "branch": "agent/edit", "path": "paper.qmd", "pending": 2, "accepted": 1, "rejected": 0 },
  "lastReview": null,
  "heartbeat": "2026-11-29T10:15:02.000Z"
}
```

- `document` is `null` when no document is open. `selection` offsets count UTF-16 characters in the source; `line`
  and `column` start at 1; `text` is cut to 2000 characters. "This paragraph" or "here" usually means the selection.
- `dirty: true` means the person has unsaved edits in that file. Do not overwrite the file then: send `save` first, or
  ask them to save.
- `version` is an opaque identifier for the loaded disk version, or `null` when unavailable.
  `externalChange` is `"conflict"` when a disk edit needs the person's decision, and `null` otherwise.
- `rendered: true` means `diagnostics` describes the current editor source. It lists unresolved citation keys and
  preview warnings such as missing images. After editing on disk, call `check` to wait for the new version and its
  diagnostics.
- `document.comments.open` counts open review threads on the document, including detached ones.
- `visible: false` means the person is in another tab or window. Requests still work.
- `review` counts pending, accepted and rejected changes in the active branch review, or is `null` when no review is
  open. `lastReview` holds the most recently closed review with the same fields and a `status` of `"applied"` or
  `"cancelled"`. It starts at `null` and clears when the tab switches folders.
- `inbox` is the number of pending requests from the person at the last poll.

### Sending a request

1. Pick an id of 1 to 64 letters, digits, `-` or `_`, unique for this session.
2. Write the request to a temporary name, then rename it to `requests/<id>.json`, so Markroot never reads a
   half-written file. Names that do not end in `.json` are ignored.
3. Wait for `responses/<id>.json`. Check about twice a second. Markroot usually answers within a second; exports
   take longer (PDF can take a minute the first time). Give up after 2 minutes, or sooner if the heartbeat stops.
4. Read the response, then delete it. Markroot also prunes responses older than ten minutes.

```json
{ "session": "3f0c9a52-…", "tool": "export", "args": { "format": "pdf" } }
```

`session` must be copied from `state.json`. It changes each time Markroot reconnects, so requests left over from an
earlier session are refused with `stale-session`; read `state.json` again and resend.

```sh
# Requires jq. The subshell keeps the cleanup trap local to this request.
(
  dir=.markroot/agent
  live_session() {
    jq -er 'select(.protocol == 1 and ((now - (.heartbeat | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601)) <= 30)) | .session // empty' "$dir/state.json" 2>/dev/null
  }
  session=$(live_session) || { echo 'Markroot is not listening.' >&2; exit 1; }
  mkdir -p "$dir/requests" || exit 1
  tmp=$(mktemp "$dir/requests/export-XXXXXXXX") || exit 1
  id=${tmp##*/}
  request="$dir/requests/$id.json"
  response="$dir/responses/$id.json"
  trap 'rm -f "$tmp" "$request"' EXIT
  jq -n --arg session "$session" --arg tool export --argjson args '{"format":"pdf"}' \
    '{session: $session, tool: $tool, args: $args}' > "$tmp" && mv "$tmp" "$request" || exit 1
  for i in $(seq 240); do
    if [ -f "$response" ]; then
      cat "$response" && rm "$response"
      exit $?
    fi
    [ "$(live_session)" = "$session" ] || { echo 'Markroot stopped listening or reconnected.' >&2; exit 1; }
    sleep 0.5
  done
  echo 'Markroot did not answer in time.' >&2
  exit 1
)
```

The response:

```json
{
  "protocol": 1,
  "id": "export-1764411302",
  "ok": true,
  "result": { "source": "paper.qmd", "format": "pdf", "output": "paper.pdf", "includesUnsavedEdits": false },
  "finishedAt": "2026-11-29T10:15:20.000Z"
}
```

On failure `ok` is `false` and `error` is `{ "code": "…", "message": "…" }`. Show the message to the person when
you cannot fix the cause yourself.

### Asking to activate the channel

If `.markroot/agent/state.json` is missing or stale, an open Markroot tab for the folder still watches for a recent
`.markroot/agent/connect.json` (or a recent `.json` file in `.markroot/agent/requests/`). Write
`.markroot/agent/.gitignore` containing `*` if it does not exist yet, then write `connect.json` atomically:

```json
{
  "protocol": 1,
  "id": "connect-1764411300",
  "requestedAt": "2026-11-29T10:15:00.000Z",
  "tool": "review",
  "path": "paper.qmd",
  "branch": "agent/edit",
  "message": "Review proposed abstract edits in paper.qmd."
}
```

Markroot opens a confirmation dialog asking the person whether to activate the agent channel for that folder. If they
activate it, Markroot removes `connect.json` and writes `state.json` immediately. With `markroot-agent.mjs`, run
`connect` or pass `--wait` to `call` to perform this handshake automatically.

### Tools

Read `tools.json` for the current registry. It is an object with `protocol: 1` and a `tools` array. Each tool has
`name`, `title`, `description`, `inputSchema` (a JSON Schema for `args`) and `readOnly` (a boolean).

| Tool | Arguments | What it does |
| --- | --- | --- |
| `state` | none | Returns the same content as `state.json`, freshly built. |
| `open` | `path` (`.md`/`.qmd`, relative to the folder), optional `line` and `exact` | Shows the document and moves the cursor to `line` or selects the first occurrence of `exact` (literal and case-sensitive). With both, it prefers the first match at or after `line` and falls back to the first match in the file. Refused with `unsaved-changes` while another document has unsaved edits. |
| `save` | none | Saves the open document. `result.saved` is `false` if there was nothing to save. |
| `export` | `format`: `"pdf"`, `"html"` or `"docx"`; optional `path` | Uses Markroot's Pandoc/Typst engine and writes the result beside the source (`result.output`). Defaults to the open document and includes its unsaved edits. Other documents export from disk without switching the editor; they use their on-disk bibliographies. |
| `notify` | `message` (1 to 500 characters) | Shows the message in Markroot's status line, for example "Draft of section 3 is ready for review". |
| `search` | `query` (1 to 200 characters) | Opens Markroot's search on that literal phrase, highlights it in both panes, and returns `matchCount`. Use it to point the person at a passage. |
| `check` | Optional `path` (defaults to the open document) and `timeoutMs` (1–30000, default 10000) | Checks disk immediately and waits for Markroot to load the disk version or detect a conflict, and for the current editor source to render. Returns `{ path, version, dirty, conflict, diagnostics }`. If `conflict` is true, the diagnostics describe the editor text pending the person's decision. |
| `comment` | `exact`, `body`; optional `path`, `prefix`, `suffix`, `author` | Starts a review thread on a literal match in saved source. Defaults to the open document. Returns `threadId`, `document`, `from` and `to` (UTF-16 offsets). |
| `reply` | `threadId`, `body`; optional `author` | Adds a reply to an open or resolved thread and returns `threadId` and `document`. |
| `threads` | Optional `path` and `status` (`"open"`, `"resolved"` or `"all"`) | Lists review threads for the open document and defaults to `"open"`. Returns `document`, `total` and `threads` with IDs, statuses, anchors and recent messages. |
| `review` | `branch` (local Git branch name), optional `path` | Starts inline branch review against the current `HEAD`. If needed, opens `path` first. Defaults to the open document. Returns the initial review counts and `id`. |
| `inbox` | none | Returns an array of pending requests from the person, oldest first. |
| `inbox_done` | `id` (inbox item UUID) | Removes the item after you handle it and returns `{ "removed": true }`. Returns `not-found` if the item is gone or the ID does not identify an item. |

Error codes: `invalid-json`, `invalid-request`, `stale-session`, `unknown-tool`, `invalid-args`, `not-found`,
`no-document`, `not-open` (`check` requires the open document), `unsaved-changes`, `not-saved`,
`text-not-found` (no literal match), `timeout` (the document or preview did not settle),
`rate-limited` (see message for when to retry), `busy` (another export, comment write or review is running, or
comments are read-only during a comparison), `export-failed`, `cancelled` (the person cancelled or the action was
interrupted), `failed` (anything else).

Branch review also reports `no-git` for a folder without a supported repository, `branch-not-found` for an unknown
local branch, `no-changes` for an identical document, and `review-too-large` if the inline diff exceeds its limits.

Comment tools also return `text-not-found` (no match for the passage and supplied context), `ambiguous-text` (more than
one match) and `thread-not-found` (missing or deleted thread). For `comment`, copy `exact` from the saved Markdown or QMD
source. If it repeats, supply up to 32 characters of immediate `prefix` and/or `suffix` context. A dirty target returns
`unsaved-changes`; save documents with legacy embedded comments in Markroot to migrate them before commenting or
replying to an embedded thread. Replies to sidecar threads work while the editor has unsaved changes.

For writes, `exact` and `body` can each contain up to 10,000 UTF-16 code units. The optional `author` is a display name
of up to 100 code units and defaults to `AI agent`. Markroot records the actor ID as `ai-agent`.

`threads` returns at most 25 threads and 10 recent messages per thread, with `total` and `messageCount` giving the full
counts. A thread has `id`, `status`, `detached`, `exact` and `line` (1-based, or `null` when detached). Messages have
`author` (display name), `createdAt` and `body`. The list cuts `exact` and `body` to 1,000 UTF-16 code units and
excludes deleted threads.
For the inbox, read `inbox/<id>.json` files in `createdAt` order, oldest first. Each item contains `protocol: 1`,
`id`, an ISO timestamp `createdAt`, `kind` (`"selection"` or `"thread"`), `message`, `document` (a relative path
or `null`), `selection` (the same shape as in `state.json`, or `null`), and `threadId` (a string or `null`). Delete the
file after handling it.

Rules:

- `open` and `notify` each have a separate three-second cooldown per channel session. Send them when they help the
  person, such as showing the result of your edit.
- Use `export` instead of installing Pandoc or Quarto when the person wants Markroot's output.
- Never write `state.json` or `responses/` yourself, and never commit `.markroot/agent/`.
- An agent running inside the browser page (WebMCP, `document.modelContext`) gets the same tools, with the same names
  and arguments, without the files. The inbox tools are available while the tab's agent channel is active.

### Requests from the person

When the person uses **Ask AI agent** on a selection or **Send to AI agent** on a comment thread, Markroot writes a
request to `.markroot/agent/inbox/<id>.json`. Check the inbox while working with the person, and handle outstanding
requests oldest first. Read the files directly or call `inbox`. Ignore temporary files and retry a JSON file if
you catch it partway through a write. Pending items remain across reconnects and can be withdrawn in Markroot.

```json
{
  "protocol": 1,
  "id": "17e796a2-b2f6-4925-8d9a-75369d0f2b95",
  "createdAt": "2026-11-29T10:15:02.000Z",
  "kind": "selection",
  "message": "Check this percentage against the results table.",
  "document": "paper.qmd",
  "selection": { "from": 812, "to": 837, "line": 31, "column": 1, "text": "Recharge declined by 12 %" },
  "threadId": null
}
```

`document` is a folder-relative path or `null`. `selection` uses the same offsets and 2000-character text limit as
`state.json`, and can be `null`. An item with `kind: "thread"` has a `threadId` so you can read its comment sidecar
and find the discussion and original anchor. A selection item has `threadId: null`.

Act on the request and reply via `notify` or a comment reply. Then delete that item's file or call `inbox_done` with
its `id`. Markroot shows a brief pickup notice when it sees the item disappear.

### Proposing edits for review

1. Keep the original checkout open in Markroot. Start from its `HEAD` and use a separate linked worktree so the
   person's open files stay in place. From the original checkout, run `git worktree add -b agent/edit ../paper-review HEAD`,
   then edit and commit in `../paper-review`. Markroot reads the shared local branch even when its commits were made
   with native Git or its refs were packed. Send requests from the original checkout. Opening the linked worktree itself
   in the tab disables Git features because its `.git` is a pointer file.
2. A clean checkout also supports `git switch -c agent/edit`, editing and committing, and `git switch -` back before
   requesting review. Use this workflow only when the person is ready for temporary changes to their working files.
   The document must exist in both commits, and applying the result requires the working file to match `HEAD`.
3. Send `{ "session": "…", "tool": "review", "args": { "branch": "agent/edit", "path": "paper.qmd" } }`.
   Markroot refuses with `unsaved-changes` if the open document has unsaved edits. Ask the person to save before retrying.
4. Match `result.id` to `review.id` and `lastReview.id`. `pending: 0` means the person has made every decision.
   `lastReview.status: "applied"` means they clicked **Apply reviewed result** and Markroot put the accepted changes
   in the editor. Check `document.dirty` or wait for the person to save before relying on the disk version. A
   `"cancelled"` outcome means the review was closed before it was applied.
