import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { MarkrootError, workspacePath, type WorkspacePath } from '@markroot/core';
import type { GuardedWorkspace } from '@markroot/workspace';

export const AGENTS_PATH = workspacePath('AGENTS.md');
export const SKILL_PATH = workspacePath('.agents/skills/markroot/SKILL.md');
const CLAUDE_PATH = workspacePath('CLAUDE.md');
const CLAUDE_IMPORT = '@AGENTS.md\n';

interface InstructionsPlan {
  readonly agents?: {
    readonly action: 'create' | 'append' | 'replace';
    readonly version: string | undefined;
    readonly content: string;
    readonly section: string;
  };
  readonly skill?: {
    readonly action: 'create' | 'update';
    readonly version: string | undefined;
    readonly content: string;
  };
  readonly createClaude: boolean;
}

export async function planAgentInstructions(workspace: GuardedWorkspace, guideUrl: string): Promise<InstructionsPlan> {
  const stat = await statIfPresent(workspace, AGENTS_PATH);
  if (stat?.kind === 'directory') throw new Error('AGENTS.md is a directory.');
  const existing = stat ? await workspace.readFile(AGENTS_PATH) : '';
  const ending = existing.includes('\r\n') ? '\r\n' : '\n';
  const section = markrootAgentsSection(guideUrl, ending);
  const { content, replaced } = withMarkrootSection(existing, section, ending);

  const skillStat = await statIfPresent(workspace, SKILL_PATH);
  if (skillStat?.kind === 'directory') throw new Error(`${SKILL_PATH} is a directory.`);
  const existingSkill = skillStat ? await workspace.readFile(SKILL_PATH) : '';
  const skillEnding = existingSkill.includes('\r\n') ? '\r\n' : '\n';
  const skillContent = markrootSkill(guideUrl, skillEnding);

  return {
    ...(content !== existing
      ? {
          agents: {
            action: stat ? (replaced ? 'replace' : 'append') : 'create',
            version: stat?.version,
            content,
            section,
          },
        }
      : {}),
    ...(skillContent !== existingSkill
      ? {
          skill: {
            action: skillStat ? 'update' : 'create',
            version: skillStat?.version,
            content: skillContent,
          },
        }
      : {}),
    createClaude: !(await statIfPresent(workspace, CLAUDE_PATH)),
  };
}

export function confirmAgentInstructions(plan: InstructionsPlan, folder: string): boolean {
  const changes: string[] = [];
  if (plan.agents) {
    const actions = {
      create: 'Create AGENTS.md with',
      append: 'Append to AGENTS.md',
      replace: 'Replace the Markroot section in AGENTS.md with',
    };
    changes.push(`${actions[plan.agents.action]}:\n\n${plan.agents.section}`);
  }
  if (plan.skill) {
    const verb = plan.skill.action === 'create' ? 'Create' : 'Update';
    changes.push(`${verb} ${SKILL_PATH} (Markroot agent channel and review comment skill).\n`);
  }
  if (plan.createClaude) changes.push(`Create CLAUDE.md with:\n\n${CLAUDE_IMPORT}`);
  return window.confirm(`Add agent instructions to ${folder}?\n\n${changes.join('\n')}`);
}

export async function writeAgentInstructions(workspace: GuardedWorkspace, plan: InstructionsPlan): Promise<string> {
  const completed: string[] = [];
  const failures: string[] = [];
  if (plan.agents) {
    if (plan.agents.action === 'create' && (await statIfPresent(workspace, AGENTS_PATH)))
      throw new Error('AGENTS.md appeared after the preview. Try again to review the update.');
    await workspace.writeFileGuarded(AGENTS_PATH, plan.agents.content, plan.agents.version);
    completed.push(plan.agents.action === 'create' ? 'created AGENTS.md' : 'updated AGENTS.md');
  }
  if (plan.skill) {
    try {
      if (plan.skill.action === 'create' && (await statIfPresent(workspace, SKILL_PATH)))
        throw new Error(`${SKILL_PATH} appeared after the preview. Try again to review the update.`);
      await workspace.writeFileGuarded(SKILL_PATH, plan.skill.content, plan.skill.version);
      completed.push(plan.skill.action === 'create' ? `created ${SKILL_PATH}` : `updated ${SKILL_PATH}`);
    } catch (error) {
      if (!completed.length) throw error;
      failures.push(
        `Could not ${plan.skill.action === 'create' ? 'create' : 'update'} ${SKILL_PATH}. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (plan.createClaude) {
    try {
      if (!(await statIfPresent(workspace, CLAUDE_PATH))) {
        await workspace.writeFile(CLAUDE_PATH, CLAUDE_IMPORT);
        completed.push('created CLAUDE.md');
      }
    } catch (error) {
      if (!completed.length) throw error;
      failures.push(`Could not create CLAUDE.md. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!completed.length) return 'Agent instructions are already up to date.';
  const summary = capitalize(joinClauses(completed));
  return failures.length ? `${summary}. ${failures.join(' ')}` : `${summary}.`;
}

function markrootAgentsSection(guideUrl: string, ending: string): string {
  return [
    '## Markroot',
    '',
    'This folder is a Markroot project for editing Markdown and Quarto (`.md`/`.qmd`) manuscripts.',
    `Read \`${SKILL_PATH}\` for full live-tab, branch-review and comment workflows, and the [Markroot guide for AI agents](${guideUrl}) for document, citation and figure syntax.`,
    '',
    '### Talking to the open Markroot tab',
    '',
    '- Check whether Markroot is listening: `node .markroot/agent/markroot-agent.mjs state` (live when `.markroot/agent/state.json` exists with a `heartbeat` within 30 seconds).',
    '- If the channel is off, ask the open tab to activate it with `node .markroot/agent/markroot-agent.mjs connect --message "…"` or pass `--wait` to `call`.',
    '- Read requests sent by the person from Markroot with `node .markroot/agent/markroot-agent.mjs inbox` (or `inbox --wait`), handle them oldest first, and acknowledge each with `inbox done <id>`.',
    '- Before editing a file on disk, check `document.dirty` in `state`: if `true`, call `save` or ask the person to save first. After editing, call `check` to wait for reload and preview diagnostics.',
    '- For substantive edits, prefer committing on a branch in a linked `git worktree` and calling `review` (`{"branch":"…","path":"…"}`) so the person can accept or reject tracked changes inline.',
    '- Use `call export \'{"format":"pdf"}\'` (or `html`/`docx`) for Markroot exports instead of installing Pandoc or Quarto. Never edit `state.json` or `responses/`, and never commit `.markroot/agent/`.',
    '',
    '### Review comments',
    '',
    '- Review comments live in `.markroot/comments/<thread-id>/` as immutable Git-tracked YAML sidecars; never insert comment markers or IDs into document text.',
    '- When Markroot is listening, prefer `call threads`, `call comment` and `call reply` so Markroot computes exact anchors and refreshes the Comments panel immediately.',
    `- When offline, follow the YAML templates in \`${SKILL_PATH}\`: never modify or delete existing files, never create \`events/\` files (resolving and deleting are the person's decision), and write \`messages/<uuid>.yaml\` before \`thread.yaml\`.`,
    '- Comments stay attached while `selector.exact` still appears in the document; if your edit rewrites a commented passage and detaches a thread, reply to explain what changed.',
    '',
    '### Figures (SVG)',
    '',
    '- Prefer self-contained `.svg` files with transparent canvas/legend backgrounds, selectable `<text>`/`<tspan>` labels, vector curves, and embedded raster maps (`data:` URIs).',
    '- Embed a `<style>` block with `text, tspan { fill: #202124; stroke: #ffffff; stroke-width: 0.65px; paint-order: stroke fill; }` as the light/print default, and switch labels to `#f5f5f5` with `#202124` outline and neutral black ticks/axes/reference lines to `#dedede` inside `@media screen and (prefers-color-scheme: dark)` while preserving data colours.',
    '- For animated figures, use pure CSS `@keyframes` in external `.svg` files (avoid SMIL, `<script>`, and inline `<svg>` in Markdown). Both one-shot (`1 both`) and looping (`infinite`) animations get a Pause / Play / Reload button in Markroot; PDF/DOCX exports default to the finished frame in light/print mode and honor `@media print` or `data-export-time="1.2s"` on `<svg>`.',
    '',
  ].join(ending);
}

function markrootSkill(guideUrl: string, ending: string): string {
  return [
    '---',
    'name: markroot',
    'description: Collaborate with a person editing Markdown or Quarto (.md/.qmd) manuscripts in Markroot. Use when communicating with an open Markroot tab through .markroot/agent/ (state, inbox, connect, check, open, search, save, export, notify, branch review) or when reading, creating, or replying to review comment threads via live tools or .markroot/comments/ sidecars.',
    '---',
    '',
    '# Markroot collaboration skill',
    '',
    'Use this skill when working in a folder opened in Markroot.',
    `For complete Markdown/Quarto syntax, YAML front matter, citations and figure rules, read the [Markroot guide for AI agents](${guideUrl}).`,
    '',
    '## 1. Communicating with the open Markroot tab',
    '',
    'When the person enables **Settings → Let AI agents talk to this tab**, Markroot serves a live channel in `.markroot/agent/` (ignored by Git via its own `.gitignore`) and copies `markroot-agent.mjs` there.',
    '',
    '### Check connection and wake the tab',
    '',
    'Run these from the project root with Node.js 18+ (pass `--dir <path>` if running from elsewhere):',
    '',
    '```sh',
    'node .markroot/agent/markroot-agent.mjs state',
    'node .markroot/agent/markroot-agent.mjs tools',
    'node .markroot/agent/markroot-agent.mjs connect --message "Review edits in paper.qmd"',
    '```',
    '',
    '- Markroot is listening when `.markroot/agent/state.json` exists and `heartbeat` is at most 30 seconds old.',
    '- If `state` reports `not-listening`, either carry on with plain file edits or run `connect --message "…"` (or add `--wait` to any `call`) to prompt the open tab to activate the channel.',
    '- Key fields in `state`:',
    '  - `document`: `{ path, dirty, version, externalChange, rendered, selection, comments: { open } }` (or `null`).',
    '  - `document.selection`: `{ from, to, line, column, text }` (UTF-16 offsets, 1-based line/column, text capped at 2,000 chars). When the person says "this paragraph" or "here", check `selection`.',
    '  - `document.dirty`: `true` means unsaved edits in the browser tab. Never overwrite that file on disk first—call `save` or ask the person to save.',
    '  - `document.externalChange`: `"conflict"` when a disk change needs the person to resolve a conflict.',
    '  - `diagnostics`: `{ unresolvedCitations, warnings }` for the rendered editor source when `document.rendered` is `true`.',
    '  - `review` / `lastReview`: active inline branch review counts (`id`, `branch`, `path`, `pending`, `accepted`, `rejected`) and most recently closed review (`status`: `"applied"` or `"cancelled"`).',
    '  - `inbox`: count of pending requests from the person.',
    '',
    '### Calling tools and connecting over MCP',
    '',
    '```sh',
    'node .markroot/agent/markroot-agent.mjs call check',
    'node .markroot/agent/markroot-agent.mjs call open \'{"path":"paper.qmd","exact":"Recharge declined"}\'',
    'node .markroot/agent/markroot-agent.mjs call search \'{"query":"Recharge declined"}\'',
    'node .markroot/agent/markroot-agent.mjs call export \'{"format":"pdf"}\'',
    'node .markroot/agent/markroot-agent.mjs call notify \'{"message":"Draft of section 3 is ready for review."}\'',
    '```',
    '',
    '- `call` prints JSON and waits 120 seconds by default (`--timeout <seconds>` changes it; `--wait` prompts activation first).',
    '- For MCP clients, run `node .markroot/agent/markroot-agent.mjs mcp` (for Claude Code: `claude mcp add markroot -- node .markroot/agent/markroot-agent.mjs mcp`). MCP exposes all published tools plus `markroot_connect`, `inbox_wait` and `inbox_done`.',
    '',
    '| Tool | Arguments | What it does |',
    '| --- | --- | --- |',
    '| `state` | none | Fresh tab state (same shape as `state.json`). |',
    '| `open` | `path`; optional `line`, `exact` | Opens a `.md`/`.qmd` file and moves to `line` or selects literal `exact`. Refused with `unsaved-changes` if another file is dirty. |',
    '| `save` | none | Saves the open document (`result.saved` is `false` if already clean). |',
    '| `export` | `format` (`"pdf"`, `"html"`, `"docx"`); optional `path` | Exports beside the source using Markroot\'s Pandoc/Typst engine. |',
    '| `notify` | `message` (1–500 chars) | Shows a status-line notice in Markroot. |',
    '| `search` | `query` (1–200 chars) | Highlights a literal phrase in both panes and returns `matchCount`. |',
    '| `check` | optional `path`, `timeoutMs` (1–30000) | Polls disk immediately and waits for reload/conflict detection and preview diagnostics. |',
    '| `threads` | optional `path`, `status` (`"open"`, `"resolved"`, `"all"`) | Lists review threads, anchors, lines and recent messages. |',
    '| `comment` | `exact`, `body`; optional `path`, `prefix`, `suffix`, `author` | Starts a review thread on a literal match in saved source. |',
    '| `reply` | `threadId`, `body`; optional `author` | Appends a reply to an open or resolved thread. |',
    '| `review` | `branch`; optional `path` | Opens inline tracked-changes review of a local Git branch against `HEAD`. |',
    '| `inbox` | none | Lists pending requests from the person, oldest first. |',
    '| `inbox_done` | `id` | Removes an inbox request after you handle it. |',
    '',
    'Rules and recovery:',
    '',
    '- `open` and `notify` each have a 3-second cooldown per session (`rate-limited`).',
    '- Never write `state.json` or `responses/` yourself, and never commit `.markroot/agent/`.',
    '- On `stale-session`, re-read `state.json` and retry. On `unsaved-changes`, call `save` or ask the person before retrying. On `busy`, wait for the running export, comment write or review to finish.',
    '- Without Node.js, you can write atomic JSON requests `{ "session": "…", "tool": "…", "args": {} }` to `.markroot/agent/requests/<id>.json` (via a temp file + rename), wait for `.markroot/agent/responses/<id>.json`, read it, and delete the response file. To request activation when off, ensure `.markroot/agent/.gitignore` contains `*` and atomically write `.markroot/agent/connect.json`.',
    '',
    '### Handling inbox requests from the person',
    '',
    'When the person clicks **Ask AI agent** on a selection or **Send to AI agent** on a comment thread, Markroot writes `.markroot/agent/inbox/<id>.json`.',
    '',
    '```sh',
    'node .markroot/agent/markroot-agent.mjs inbox',
    'node .markroot/agent/markroot-agent.mjs inbox --wait --timeout 30',
    'node .markroot/agent/markroot-agent.mjs inbox done "<id>"',
    '```',
    '',
    '- Handle requests oldest first. Reading or waiting leaves items in the inbox until you acknowledge them.',
    '- Each item has `id`, `createdAt`, `kind` (`"selection"` or `"thread"`), `message`, `document` (relative path or `null`), `selection` (or `null`), and `threadId` (string for `"thread"`, `null` for `"selection"`).',
    '- For `kind: "thread"`, inspect the full thread with `call threads` (or `.markroot/comments/<threadId>/`) before acting, then respond with `call reply`.',
    '- For `kind: "selection"`, inspect the cited passage in `document`, apply/propose changes or comment, and send a short `notify` if helpful.',
    '- Call `inbox done "<id>"` (or delete the inbox JSON file) **only after** handling the request.',
    '',
    '### Safe editing and inline branch review',
    '',
    'For small direct edits:',
    '',
    '1. Check `state` so you do not overwrite an unsaved file (`document.dirty: true`).',
    '2. Edit the file on disk.',
    '3. Run `node .markroot/agent/markroot-agent.mjs call check` to confirm reload and inspect `conflict`, `unresolvedCitations` and `warnings`.',
    '4. Optionally guide the person with `open`, `search` or `notify`.',
    '',
    'For substantive revisions that the person should review chunk-by-chunk:',
    '',
    '1. Keep the original checkout open in Markroot. Create a linked worktree from `HEAD`: `git worktree add -b agent/edit ../paper-review HEAD`.',
    '2. Edit and commit inside `../paper-review`. Do not open the linked worktree itself in Markroot (its `.git` pointer disables Git features).',
    '3. From the original checkout, launch inline review: `node .markroot/agent/markroot-agent.mjs call review \'{"branch":"agent/edit","path":"paper.qmd"}\' --wait`.',
    '4. Poll `state` and match `result.id` to `review.id` / `lastReview.id`. `pending: 0` means all hunks are decided; `lastReview.status: "applied"` means accepted changes are in the editor (check `document.dirty` before reading disk); `"cancelled"` means closed without applying.',
    '',
    '## 2. How review comments work',
    '',
    'Review comments live in `.markroot/comments/<thread-id>/` as immutable Git-tracked YAML files. Markroot never stores comment markers or IDs inside `.md` or `.qmd` text—do not add any.',
    '',
    '```text',
    '.markroot/comments/<thread-id>/thread.yaml',
    '.markroot/comments/<thread-id>/messages/<message-id>.yaml',
    '.markroot/comments/<thread-id>/events/<event-id>.yaml   # resolve/reopen/reattach/delete; written by Markroot',
    '```',
    '',
    '### Preferred workflow when Markroot is listening',
    '',
    'Use the channel tools so Markroot calculates UTF-16 anchors, validates text matches and updates the Comments panel immediately:',
    '',
    '```sh',
    'node .markroot/agent/markroot-agent.mjs call threads \'{"status":"open"}\'',
    'node .markroot/agent/markroot-agent.mjs call comment \'{"exact":"recharge declined by 12 per cent","prefix":"Across all stations, annual ","suffix":" between 1990 and 2025.","body":"Verify whether this figure excludes 2020."}\'',
    'node .markroot/agent/markroot-agent.mjs call reply \'{"threadId":"<thread-id>","body":"Updated the sentence and cited the 2020 exclusion."}\'',
    '```',
    '',
    '- `threads` defaults to the open document and `status: "open"` (also accepts `"resolved"` or `"all"` and optional `path`). It returns up to 25 threads and 10 recent messages per thread (previews capped at 1,000 chars), plus `total`, `messageCount`, `detached` and 1-based `line` (`null` when detached).',
    '- `comment` requires `exact` copied verbatim from saved Markdown/QMD source and `body` (each up to 10,000 UTF-16 code units). If `exact` occurs more than once (`ambiguous-text`), add up to 32 characters of immediate `prefix` and/or `suffix` context. Fails with `unsaved-changes` if the target file is dirty; save documents with legacy embedded comments in Markroot first.',
    '- `reply` appends to an open or resolved sidecar thread (works even while the editor has unsaved changes). Optional `author` sets the display name (up to 100 chars, default `"AI agent"`, actor ID `"ai-agent"`).',
    '',
    '### Offline sidecar workflow (when no tab is listening)',
    '',
    '#### Reading threads',
    '',
    '- Read `.markroot/comments/<thread-id>/thread.yaml` for `document` (project-root relative path) and `selector` (`exact`, `prefix`, `suffix`, `from`, `to`).',
    '- Read `events/*.yaml` in `seq`, `at`, then `id` order. A `resolve` closes the thread. A `reopen` or `reattach` opens it. A `reattach` also replaces the selector. Any `delete` hides the thread.',
    '- Equal offsets and an empty `exact` mark an insertion point between `prefix` and `suffix`. Prefer the live `threads` result for the current UTF-16 `point` offset. Never guess between repeated contexts.',
    '- Sort original files in `messages/` by `createdAt`, then `id`. Apply files with `revises` to the original message with that ID and matching `author.actorId`, in `seq`, `createdAt`, then `id` order. The latest edit supplies the body. Never write revisions.',
    '',
    '#### Replying to a thread',
    '',
    'Add a new file `.markroot/comments/<thread-id>/messages/<message-id>.yaml` using a new UUID (`id` must match the filename and contain only letters, digits, `-` or `_`):',
    '',
    '```yaml',
    'id: "9b1f6c1e-4d1a-4c47-8f0e-2f5f3b7c9a10"',
    'author:',
    '  actorId: "ai-agent"',
    '  displayName: "AI agent"',
    'createdAt: "2026-11-29T10:15:00.000Z"',
    'body: |-',
    '  I rewrote this paragraph to state the assumption explicitly.',
    '  See the new second sentence.',
    '```',
    '',
    '- `body` must be non-empty; use `|-` for multi-line bodies. `createdAt` is an ISO 8601 UTC timestamp.',
    '',
    '#### Starting a new thread',
    '',
    'Pick a new UUID for `<thread-id>`. **Write the first message file in `messages/` first, then write `thread.yaml`:**',
    '',
    '```yaml',
    'version: 1',
    'id: "3c0d7e52-8a4b-4f0e-9d6a-1b2c3d4e5f60"',
    'document: "paper.qmd"',
    'createdAt: "2026-11-29T10:15:00.000Z"',
    'sourceRevision: null',
    'selector:',
    '  from: 512',
    '  to: 544',
    '  exact: "recharge declined by 12 per cent"',
    '  prefix: "Across all stations, annual "',
    '  suffix: " between 1990 and 2025."',
    '  blockLevel: false',
    'status: "open"',
    'resolution: null',
    'deleted: false',
    '```',
    '',
    '- Copy `exact` character-for-character from the document so it matches uniquely (with `prefix`/`suffix` of up to 32 immediately adjacent characters, or `""`).',
    '- Compute `from` and `to` in UTF-16 code units with `to - from` equal to `exact.length`.',
    '',
    '### Comment invariants',
    '',
    '- **Never edit or delete existing files** under `.markroot/comments/` (append-only files keep Git merges conflict-free).',
    "- **Never create `events/` files.** Resolving, reopening, reattaching and deleting threads are always the person's decision.",
    '- **Rewriting commented text detaches the thread.** Because Markroot anchors comments by `selector.exact`, whenever your edit alters an anchored passage, reply to the thread explaining what you changed so the person can review and reattach or resolve it.',
    '',
    '## 3. Figures and document reminders',
    '',
    '### Optimal SVG figures (light/dark themes and animation)',
    '',
    '- Export each figure as a single, self-contained `.svg` file readable on white and black backgrounds: keep canvas and legend backgrounds transparent, labels as selectable `<text>`/`<tspan>`, curves as vectors, and embed any raster maps as `data:` URIs.',
    '- Embed a `<style>` block giving `text` and `tspan` a dark fill (`#202124`) and a `0.65px` white outline with `paint-order: stroke fill` as the light-mode and print default.',
    "- Inside `@media screen and (prefers-color-scheme: dark)`, switch labels to `#f5f5f5` with a `#202124` outline and lighten black ticks, axis borders and neutral reference lines to `#dedede`, preserving the colours that encode data. Put this in the project's shared figure export code, regenerate figures, and check one in Markroot in both Light and Dark themes.",
    '- For animated figures, use pure CSS `@keyframes` in external `.svg` files referenced via `![caption](figures/anim.svg)` (avoid SMIL, `<script>`, and inline `<svg>` in Markdown/QMD). Markroot shows a single Pause / Play / Reload control only on animated SVGs (one-shot `1 both` animations settle cleanly and switch to Reload when finished).',
    '- HTML exports keep animated and theme-aware SVGs intact. PDF and DOCX exports always use light/print styling and default animated SVGs to their finished (`100%`) frame; override with `@media print { … }` in `<style>` or `data-export-time="1.2s"` (`500ms`, `start`, `end`) on `<svg>`.',
    '',
    '### Document reminders',
    '',
    '- Keep valid YAML front matter with a `title`; verify every image path exists relative to the document; place table captions (`: Caption. {#tbl-id}`) directly under the table with no blank line; ensure every `[@key]` exists in the bibliography or uses `doi:` / `arxiv:`.',
    `- Full document and Quarto reference: ${guideUrl}`,
    '',
  ].join(ending);
}

async function statIfPresent(workspace: GuardedWorkspace, path: WorkspacePath) {
  try {
    return await workspace.stat(path);
  } catch (error) {
    if (error instanceof MarkrootError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
}

function capitalize(value: string): string {
  return value ? `${value[0]!.toUpperCase()}${value.slice(1)}` : value;
}

function joinClauses(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function withMarkrootSection(source: string, section: string, ending: string) {
  // Top-level Markdown headings exclude examples in code blocks, comments and quotes.
  const tree = commonmarkLanguage.parser.parse(source);
  let start: number | undefined;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^(ATX|Setext)Heading[12]$/.test(node.name)) continue;
    const lineStart = node.from === 0 ? 0 : source.lastIndexOf('\n', node.from - 1) + 1;
    if (start !== undefined)
      return { content: `${source.slice(0, start)}${section}${ending}${source.slice(lineStart)}`, replaced: true };
    if (
      node.name === 'ATXHeading2' &&
      /^##[ \t]+Markroot(?:[ \t]+#+)?$/.test(source.slice(node.from, node.to).trimEnd())
    )
      start = lineStart;
  }
  if (start !== undefined) return { content: `${source.slice(0, start)}${section}`, replaced: true };
  const separator =
    !source || /\r?\n[ \t]*\r?\n$/.test(source) ? '' : source.endsWith('\n') ? ending : ending.repeat(2);
  return { content: `${source}${separator}${section}`, replaced: false };
}
