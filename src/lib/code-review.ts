import type { GitCommit, GitDetail } from "./code-git";
export type ReviewCheck = {
  id: "test" | "typecheck" | "build";
  command: string;
  available: boolean;
  status: "not-run" | "running" | "passed" | "failed" | "stale" | "interrupted";
  output: string;
  exitCode: number | null;
  startedAt?: number;
  finishedAt?: number;
  source?: string;
  target?: string;
};
export type ReviewSnapshot = {
  project: string; revision: string; source: string; target: string; base: string;
  branch: string; dirty: boolean; canMerge: boolean; blockers: string[];
  commits: GitCommit[]; files: GitDetail["files"]; checks: ReviewCheck[];
  acceptance?: { source: string; target: string; at: number; merged: string };
};
