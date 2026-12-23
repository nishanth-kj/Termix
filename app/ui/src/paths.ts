// Remote paths are always POSIX, whatever this device uses.

export function joinRemote(folder: string, name: string): string {
  return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

export function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index <= 0 ? "/" : trimmed.slice(0, index);
}

export function baseName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}
