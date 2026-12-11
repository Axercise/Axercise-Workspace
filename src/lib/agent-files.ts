import type { AgentId } from "./types";

export type AgentProfileFileKind = "soul" | "memory" | "user";

export type AgentProfileFileMeta = {
  kind: AgentProfileFileKind;
  filename: "SOUL.md" | "MEMORY.md" | "USER.md";
  title: string;
  subtitle: string;
  recommendedLimit: number | null;
  entryDelimiter: "\n§\n" | null;
};

export const AGENT_PROFILE_FILES: AgentProfileFileMeta[] = [
  {
    kind: "soul",
    filename: "SOUL.md",
    title: "SOUL.md",
    subtitle: "ตัวตน บุคลิก และคำสั่งตั้งต้น",
    recommendedLimit: null,
    entryDelimiter: null,
  },
  {
    kind: "memory",
    filename: "MEMORY.md",
    title: "MEMORY.md",
    subtitle: "ความจำระยะยาวของ Agent",
    recommendedLimit: 2200,
    entryDelimiter: "\n§\n",
  },
  {
    kind: "user",
    filename: "USER.md",
    title: "USER.md",
    subtitle: "ข้อมูลโปรไฟล์ผู้ใช้",
    recommendedLimit: 1375,
    entryDelimiter: "\n§\n",
  },
];

export const AGENT_PROFILE_FILE_KINDS: AgentProfileFileKind[] = ["soul", "memory", "user"];

export function profileFileMeta(kind: AgentProfileFileKind): AgentProfileFileMeta {
  return AGENT_PROFILE_FILES.find(item => item.kind === kind) || AGENT_PROFILE_FILES[0];
}

export type AgentProfileFileState = {
  kind: AgentProfileFileKind;
  filename: "SOUL.md" | "MEMORY.md" | "USER.md";
  content: string;
  exists: boolean;
  updatedAt: string | null;
  revision: string;
  chars: number;
  lineCount: number;
  entryCount: number;
  recommendedLimit: number | null;
};

export type AgentHermesLinkState = {
  profileName: string;
  displayName: string;
  linked: boolean;
  conflict: boolean;
  linkPath: string | null;
  targetPath: string | null;
  reason?: string;
};

export type AgentProfileBundle = {
  agent: AgentId;
  agentName: string;
  hermesLink: AgentHermesLinkState;
  files: Record<AgentProfileFileKind, AgentProfileFileState>;
};

export function normalizeProfileContent(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function countProfileEntries(kind: AgentProfileFileKind, content: string): number {
  const normalized = normalizeProfileContent(content).trim();
  if (!normalized) return 0;
  if (kind === "soul") {
    return normalized.split("\n").filter(line => /^##\s+\S/.test(line.trim())).length;
  }
  return normalized
    .split("\n§\n")
    .map(entry => entry.trim())
    .filter(Boolean).length;
}

export function extractAxerciseHeadings(soulContent: string): string[] {
  return normalizeProfileContent(soulContent)
    .split("\n")
    .map(line => line.trim())
    .filter(line => /^##\s+Axercise\b/.test(line));
}

export function detectRemovedAxerciseSections(previousSoul: string, nextSoul: string): string[] {
  const before = extractAxerciseHeadings(previousSoul);
  if (!before.length) return [];
  const afterSet = new Set(extractAxerciseHeadings(nextSoul));
  return before.filter(heading => !afterSet.has(heading));
}
