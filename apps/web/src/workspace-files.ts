/** Text files that can be opened from a link in the preview. */
export function isDocumentLink(path: string): boolean {
  return /\.(?:md|qmd|markdown|txt|bib|bibtex|ya?ml)$/i.test(path);
}

/** The file tree and project restore also allow editing supporting text files. */
export function isTextFile(path: string): boolean {
  return isDocumentLink(path) || /\.(?:csl|css|csv|html?|js|json|jsx|mjs|scss|toml|ts|tsx)$/i.test(path);
}
