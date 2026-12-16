# Notes for coding agents

Markroot is a static, browser-only Markdown/QMD workspace: a pnpm monorepo with `apps/web` (React 19 + Vite) and
domain packages in `packages/*`. Read `README.md` for features and `DOCUMENTATION.md` for architecture.

## Working rules

- Run `pnpm check` before committing. It runs dependency boundaries, Prettier, ESLint, TypeScript, Vitest with coverage
  thresholds, and the production build. Use `pnpm format` to fix formatting.
- Commit messages follow Conventional Commits. **Do not add `Co-Authored-By` trailers or any other AI attribution** to
  commits or pull request descriptions.
- Pushing to `master` deploys GitHub Pages. Work on a branch and ask before merging to `master`.
- Use the `gh` command for pushes to GitHub.
- Changes under `.github/workflows/` cannot be pushed with the usual token (it lacks the `workflow` scope). Keep them
  on their own branch and tell the maintainer.
- Tests run under jsdom with React DOM directly (no Testing Library); see `apps/web/src/hooks/hook-test-utils.ts`.
  Match errors by `name` (`errorName`/`isAbortError` from `@markroot/core`), not `instanceof DOMException`, because
  workers and jsdom use other realms.

## Agent guide

`apps/web/public/agent-guide.md` is served to users' AI agents and describes Markroot's real behavior. When you change
document syntax, front matter, citations, comment sidecars, image resolution or export, update the guide in the same
change. `apps/web/src/agent-guide.test.ts` renders its examples and must keep passing.

## Watch item: browser support (re-check periodically)

Markroot needs the File System Access API's directory picker (`window.showDirectoryPicker`, plus writable file handles
and handle permissions) for local folders. The in-memory example can run without the picker over HTTPS or localhost.
Checked 2026-12-16. Desktop Chromium browsers ship it (Chrome, Edge, Opera, Vivaldi, Arc;
Brave behind `brave://flags/#file-system-access-api`). Chrome on Android also exposes the picker starting in version 132.
Markroot's full workflow has yet to be verified on Android. Firefox and Safari only implement the Origin Private File
System, which cannot open a real user folder.

When you work in this repository and have web access, check whether this has changed:

- MDN: `Window.showDirectoryPicker()` browser compatibility table.
- caniuse: "File System Access API" (`native-filesystem-api`).
- Vendor positions: `github.com/mozilla/standards-positions` and `github.com/WebKit/standards-positions`
  (search "File System Access").

If another engine ships the picker, Markroot should mostly work there already, because detection is feature-based.
To adopt it:

1. Test the full flow in that browser: open folder, read/write, recent projects (handles stored in IndexedDB and
   `queryPermission`/`requestPermission`), Git in `.git`, export, and the service worker.
2. Update the copy in `apps/web/src/components/UnsupportedBrowser.tsx`, the README requirements, and this section.
3. Update this section's date even if nothing changed, so the next agent knows when it was last checked.

Relevant code: `apps/web/src/components/UnsupportedBrowser.tsx` (detection and message),
`apps/web/src/hooks/useWorkspaceDocuments.ts` (folder picking), `packages/workspace` (file access).

## Offline support

`apps/web/vite-plugin-offline.ts` bundles `apps/web/src/service-worker.ts` into `dist/sw.js` after each production
build and writes `offline-manifest.json`. The app shell is precached; the `.wasm` export engines are cached on first use
or from Settings → Offline. Shared constants and routing live in `apps/web/src/offline-protocol.ts`; page-side state
lives in `apps/web/src/offline.ts`. The service worker is not registered on the Vite dev server, so check offline
behavior with `pnpm build` and `pnpm --filter @markroot/web exec vite preview`.
