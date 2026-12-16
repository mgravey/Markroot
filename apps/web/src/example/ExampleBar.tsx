import { useState } from 'react';
import { Download, GitCompare, RotateCcw, X } from 'lucide-react';
import type { DocumentSnapshot } from '@markroot/document';
import type { GuardedWorkspace } from '@markroot/workspace';
import { download } from '../hooks/useExport.js';
import { examplePaper } from './project.js';

interface Props {
  workspace: GuardedWorkspace | undefined;
  snapshot: DocumentSnapshot | undefined;
  busy: boolean;
  onReview(): void;
  onReset(): void;
  onExit(): void;
  reportError(error: unknown): void;
}

export function ExampleBar({ workspace, snapshot, busy, onReview, onReset, onExit, reportError }: Props) {
  const [downloading, setDownloading] = useState(false);
  async function downloadProject() {
    if (!workspace || !snapshot) return;
    setDownloading(true);
    try {
      const { exampleArchive } = await import('./archive.js');
      download(await exampleArchive(workspace, snapshot), 'markroot-example.zip');
    } catch (error) {
      reportError(error);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="example-bar" role="region" aria-label="Example project">
      <span>Edits last only in this tab. Download a copy to keep them.</span>
      {snapshot?.path === examplePaper && (
        <button disabled={busy} onClick={onReview}>
          <GitCompare size={15} />
          Review suggestions
        </button>
      )}
      <button disabled={busy || downloading || !snapshot} onClick={() => void downloadProject()}>
        <Download size={15} />
        Download project
      </button>
      <button disabled={busy || downloading} onClick={onReset}>
        <RotateCcw size={14} />
        Reset example
      </button>
      <button disabled={busy || downloading} onClick={onExit}>
        <X size={15} />
        Exit example
      </button>
    </div>
  );
}
