import { BrandMark } from './BrandMark.js';

// Browser support for the File System Access directory picker is tracked in AGENTS.md ("Browser support").
// Re-check it when changing this screen: if Firefox or Safari ship `showDirectoryPicker`, they work without changes here.

export type UnsupportedReason = 'insecure-context' | 'no-directory-picker';

/** The picker's presence is what matters; when it is missing, an insecure context is the likelier explanation. */
export function unsupportedReason(environment: {
  readonly isSecureContext: boolean;
  readonly showDirectoryPicker?: unknown;
}): UnsupportedReason | undefined {
  if ('showDirectoryPicker' in environment) return undefined;
  return environment.isSecureContext ? 'no-directory-picker' : 'insecure-context';
}

export function UnsupportedBrowser({ reason }: { reason: UnsupportedReason }) {
  return (
    <main className="unsupported-browser">
      <BrandMark className="welcome-symbol" />
      {reason === 'insecure-context' ? (
        <>
          <h1>Markroot needs a secure connection</h1>
          <p>
            Browsers only allow folder access on pages served over HTTPS or from localhost. Open Markroot from its HTTPS
            address instead.
          </p>
        </>
      ) : (
        <>
          <h1>Please open Markroot in Chrome or Edge</h1>
          <p>
            Markroot edits the files in a real folder on your computer. That needs the browser’s folder access API,
            which today only desktop Chromium browsers provide: Google Chrome, Microsoft Edge, Opera, Vivaldi or Arc.
          </p>
          <p className="unsupported-detail">
            Firefox and Safari do not offer it yet, and neither do mobile browsers. In Brave it is turned off by
            default; enable <code>brave://flags/#file-system-access-api</code>. Markroot does not upload your files, so
            there is no upload-based fallback.
          </p>
        </>
      )}
    </main>
  );
}
