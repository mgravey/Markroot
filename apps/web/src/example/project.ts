import { workspacePath } from '@markroot/core';
import { applyPatch, structuredPatch } from 'diff';

export const examplePaper = workspacePath('paper.qmd');
export const suggestionBranch = 'suggestions';

/** Preserve first edits (e.g. a new title) when trying review. Never replace an edited passage on a guess. */
export function projectSuggestions(head: string, branch: string, current: string) {
  const patch = structuredPatch(examplePaper, examplePaper, head, branch, '', '', { context: 1 });
  const result = applyPatch(current, patch);
  if (result === false)
    throw new Error(
      'The suggested passages have already changed. Undo those edits or reset the example to review them again.',
    );
  return result;
}
