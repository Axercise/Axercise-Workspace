import type { CodeChange } from "./code-project";

export type CodeFollowSnapshot = CodeChange & { original: string; line: number };
export type CodeFollowState = {
  paused: boolean; display?: CodeFollowSnapshot; latest?: CodeFollowSnapshot;
  files: CodeFollowSnapshot[]; pending: CodeFollowSnapshot[]; count: number;
};
export const initialCodeFollow = (): CodeFollowState => ({ paused: false, files: [], pending: [], count: 0 });

// Compare the immediately preceding write, rather than all changes since the
// session began, so an earlier edit near EOF cannot pull the viewport away.
export function latestChangedLine(before: string, after: string) {
  const oldLines = before.split(/\r\n|\n|\r/), lines = after.split(/\r\n|\n|\r/);
  let suffix = 0;
  while (suffix < oldLines.length && suffix < lines.length && oldLines[oldLines.length - suffix - 1] === lines[lines.length - suffix - 1]) suffix++;
  return Math.max(1, lines.length - suffix);
}

function bounded(items: CodeFollowSnapshot[], max: number, bytes: number) {
  const result: CodeFollowSnapshot[] = [];
  let used = 0;
  for (let index = items.length - 1; index >= 0 && result.length < max; index--) {
    const item = items[index], size = (item.original.length + item.before.length + (item.file?.content.length || 0)) * 2;
    if (used + size > bytes && result.length) break;
    used += size; result.unshift(item);
  }
  return result;
}

export function receiveCodeChange(state: CodeFollowState, change: CodeChange): CodeFollowState {
  const previous = state.files.find(item => item.path === change.path);
  const snapshot: CodeFollowSnapshot = {
    ...change, original: previous?.original ?? change.before,
    line: latestChangedLine(change.before, change.file?.content || ""),
  };
  return {
    ...state, latest: snapshot, count: state.count + 1,
    files: bounded([...state.files.filter(item => item.path !== change.path), snapshot], 32, 16 * 1024 * 1024),
    pending: state.paused ? bounded([...state.pending, snapshot], 20, 8 * 1024 * 1024) : [],
    display: state.paused ? state.display : snapshot,
  };
}

export function resumeCodeFollow(state: CodeFollowState): CodeFollowState {
  return { ...state, paused: false, display: state.latest || state.display, pending: [] };
}
export function nextCodeChange(state: CodeFollowState): CodeFollowState {
  return state.pending.length ? { ...state, paused: true, display: state.pending[0], pending: state.pending.slice(1) } : state;
}
