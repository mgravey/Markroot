import type { RecentProject } from '@markroot/settings';

/** Handles expose no absolute parent path; use a known ancestor when possible, otherwise stable identity or original folder name. */
export function projectLabels<
  T extends Pick<RecentProject, 'id' | 'name'> & { readonly handle?: Pick<FileSystemDirectoryHandle, 'name'> },
>(projects: readonly T[], parents: ReadonlyMap<string, string> = new Map()) {
  const counts = new Map<string, number>();
  for (const project of projects) counts.set(project.name, (counts.get(project.name) ?? 0) + 1);
  return projects.map((project) => {
    const duplicate = (counts.get(project.name) ?? 0) > 1;
    const folderName = project.handle?.name;
    const renamed = Boolean(folderName && folderName !== project.name);
    return {
      project,
      hint: duplicate
        ? (parents.get(project.id) ?? `Local folder · ${project.id.slice(0, 8)}`)
        : renamed
          ? `Folder: ${folderName}`
          : undefined,
    };
  });
}

export async function projectParentHints(projects: readonly RecentProject[]): Promise<ReadonlyMap<string, string>> {
  const counts = new Map<string, number>();
  for (const project of projects) counts.set(project.name, (counts.get(project.name) ?? 0) + 1);
  const hints = new Map<string, string>();
  for (const project of projects) {
    if ((counts.get(project.name) ?? 0) <= 1) continue;
    for (const ancestor of projects) {
      if (ancestor.id === project.id) continue;
      const path = await ancestor.handle.resolve(project.handle).catch(() => null);
      if (path?.length) {
        hints.set(project.id, [ancestor.handle.name, ...path.slice(0, -1)].join('/'));
        break;
      }
    }
  }
  return hints;
}
