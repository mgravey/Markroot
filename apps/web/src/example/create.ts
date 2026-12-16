import { CommentStore, commentRevision } from '@markroot/comments';
import { IsomorphicGitRepository } from '@markroot/git';
import { listTree, MemoryWorkspace } from '@markroot/workspace';
import { examplePaper, suggestionBranch } from './project.js';
import paper from './project/paper.qmd?raw';
import bibliography from './project/references.bib?raw';
import chart from './project/figures/tea-cooling.svg?raw';
import tips from './project/tips.md?raw';

const author = { actorId: 'ada', displayName: 'Ada Example', email: 'ada@example.org' };
const reviewer = { actorId: 'bo', displayName: 'Bo Sample', email: 'bo@example.org' };

/** Start from pristine bundled files each time. All Git objects and sidecars live in this tab. */
export async function createExample() {
  const workspace = new MemoryWorkspace({
    [examplePaper]: paper,
    'references.bib': bibliography,
    'figures/tea-cooling.svg': chart,
    'tips.md': tips,
  });
  const claim = 'a lid matters more than the material of the vessel';
  const from = paper.indexOf(claim);
  if (from < 0) throw new Error('The review passage is missing from the example paper.');
  await new CommentStore(workspace).create(
    examplePaper,
    paper,
    { from, to: from + claim.length },
    'We changed the lid and the material together. Can we tell which made the difference? I proposed a revision in the suggestions branch.',
    reviewer,
    await commentRevision(paper, null),
  );
  const files = await listTree(workspace);
  const git = await IsomorphicGitRepository.initializeInMemory(workspace, 'main');
  for (const file of files) if (file.kind === 'file') await git.stage(file.path);
  await git.commit('docs: compare cooling curves for three vessels', author);

  await git.createBranch(suggestionBranch);
  await git.checkout(suggestionBranch);
  const revision = paper
    .replace('ready first', 'drinkable first')
    .replace(`${claim}.`, `${claim}. Only the steel tumbler had a lid, so we cannot separate the two effects.`);
  await workspace.writeFile(examplePaper, revision);
  await git.stage(examplePaper);
  await git.commit('docs: distinguish the observed result from its possible causes', reviewer);
  await git.checkout('main');
  return { workspace, git };
}
