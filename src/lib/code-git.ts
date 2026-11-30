export type GitFile = { path: string; oldPath?: string; index: string; worktree: string; conflict: boolean; allowed: boolean };
export type GitCommit = { id: string; parents: string[]; author: string; date: string; subject: string; refs: string };
export type GitBranch = { name: string; id: string; current: boolean; upstream: string };
export type GitBackup = { id: string; branch: string; originalBranch: string; head: string; stash: string; target: string; restoredBranch: string; at: number; applied?: boolean };
export type GitStatus = {
  repository: boolean; root: string; needsRoot: boolean; revision: string; head: string; branch: string;
  files: GitFile[]; branches: GitBranch[]; stashes: { id: string; label: string }[]; backups: GitBackup[];
  remotes: { name: string; url: string; github: string }[]; ahead: number; behind: number; merge: boolean;
  identity: { name: string; email: string };
};
export type GitDetail = { commit: GitCommit; base?: string; comparison?: string; files: { path: string; oldPath?: string; status: string; allowed: boolean }[] };
export type GitDiff = { path: string; before: string; after: string };
