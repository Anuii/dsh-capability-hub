/**
 * 按选中的非根目录归集文件。只匹配完整的路径段，保留输入顺序、重复条目和不安全的相对路径，
 * 由 filesUnderDirectory 继续逐条校验。父、子目录同时选中时，两份都要包含子目录文件。
 */
export function indexDirectoryFiles<T extends { path: string }>(
  directories: Iterable<string>,
  entries: Iterable<T>,
  isFile: (entry: T) => boolean,
): Map<string, T[]> {
  const files = new Map<string, T[]>();
  let longest = 0;
  for (const dir of directories) {
    if (dir === "") continue;
    files.set(dir, []);
    longest = Math.max(longest, dir.length);
  }
  if (files.size === 0) return files;
  for (const entry of entries) {
    if (!isFile(entry)) continue;
    const path = entry.path;
    for (let end = path.indexOf("/"); end >= 0 && end <= longest; end = path.indexOf("/", end + 1)) {
      files.get(path.slice(0, end))?.push(entry);
    }
  }
  return files;
}
