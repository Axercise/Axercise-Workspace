type EntryLike = { isDirectory?: boolean };

export type DataTransferItemLike = {
  kind?: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => EntryLike | null;
};

export type DataTransferLike = {
  types?: ArrayLike<string> | Iterable<string>;
  items?: ArrayLike<DataTransferItemLike>;
  files?: ArrayLike<File>;
} | null | undefined;

export function hasDraggedFiles(dataTransfer: DataTransferLike): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.types) {
    for (const type of Array.from(dataTransfer.types)) {
      if (type === "Files") return true;
    }
  }
  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === "file") return true;
    }
  }
  return !!dataTransfer.files && dataTransfer.files.length > 0;
}

export function extractDroppedFiles(dataTransfer: DataTransferLike): { files: File[]; skippedDirectories: number } {
  if (!dataTransfer) return { files: [], skippedDirectories: 0 };

  const files: File[] = [];
  let skippedDirectories = 0;

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind !== "file") continue;
      let entry: EntryLike | null = null;
      try {
        entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
      } catch {
        entry = null;
      }
      if (entry?.isDirectory) {
        skippedDirectories++;
        continue;
      }
      const file = typeof item.getAsFile === "function" ? item.getAsFile() : null;
      if (file) files.push(file);
    }
    if (files.length > 0 || skippedDirectories > 0) {
      return { files, skippedDirectories };
    }
  }

  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return { files: Array.from(dataTransfer.files), skippedDirectories: 0 };
  }

  return { files: [], skippedDirectories: 0 };
}
