import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { AGENTS, type AgentId } from "../lib/types";
import {
  AGENT_PROFILE_FILES,
  countProfileEntries,
  detectRemovedAxerciseSections,
  normalizeProfileContent,
  type AgentProfileBundle,
  type AgentProfileFileKind,
  type AgentProfileFileState,
} from "../lib/agent-files";
import { DATA, config } from "./store";
import { AppError } from "./http";
import { ensureHermesProfileLink, inspectHermesProfileLink } from "../../bin/hermes-profile-links.mjs";

export const agentIdSchema = z.enum(["hermes", "secretary", "developer"]);
export const profileFileKindSchema = z.enum(["soul", "memory", "user"]);

export const saveAgentFileSchema = z.object({
  agent: agentIdSchema,
  kind: profileFileKindSchema,
  content: z.string().max(120_000, "ไฟล์มีขนาดใหญ่เกิน 120,000 ตัวอักษร"),
  expectedRevision: z.string().trim().min(1).max(64).optional(),
  force: z.boolean().optional(),
}).strict();

export class ProfileRevisionConflictError extends AppError {
  constructor(public readonly bundle: AgentProfileBundle, message = "ไฟล์ถูกแก้ไขจากฝั่งอื่น (เช่น Hermes) ระหว่างที่คุณเปิดอยู่ กรุณาโหลดล่าสุดหรือยืนยันการบันทึกทับ") {
    super(message, 409);
  }
}

function contentRevision(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16);
}

export function agentFilePath(agent: AgentId, kind: AgentProfileFileKind): string {
  const home = path.join(DATA, "hermes", agent);
  if (kind === "soul") return path.join(home, "SOUL.md");
  if (kind === "memory") return path.join(home, "memories", "MEMORY.md");
  return path.join(home, "memories", "USER.md");
}

function readOneFile(agent: AgentId, kind: AgentProfileFileKind): AgentProfileFileState {
  const meta = AGENT_PROFILE_FILES.find(item => item.kind === kind)!;
  const file = agentFilePath(agent, kind);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  const exists = !!stat?.isFile();
  const raw = exists ? fs.readFileSync(file, "utf8") : "";
  const content = normalizeProfileContent(raw);
  const trimmed = content.trim();
  return {
    kind,
    filename: meta.filename,
    content,
    exists,
    updatedAt: exists && stat ? stat.mtime.toISOString() : null,
    revision: contentRevision(content),
    chars: content.length,
    lineCount: trimmed ? content.replace(/\n$/, "").split("\n").length : 0,
    entryCount: countProfileEntries(kind, content),
    recommendedLimit: meta.recommendedLimit,
  };
}

function configuredHermesPath(): string | undefined {
  try {
    return config().hermesPath;
  } catch {
    return undefined;
  }
}

export function readAgentProfileBundle(rawAgent: unknown): AgentProfileBundle {
  const agent = agentIdSchema.parse(rawAgent);
  const meta = AGENTS.find(item => item.id === agent)!;
  const link = inspectHermesProfileLink(agent, { dataDir: DATA, configuredHermesPath: configuredHermesPath() });
  return {
    agent,
    agentName: meta.name,
    hermesLink: {
      profileName: link.profileName,
      displayName: link.displayName,
      linked: link.linked,
      conflict: link.conflict,
      linkPath: link.linkPath,
      targetPath: link.targetPath,
      ...(link.reason ? { reason: link.reason } : {}),
    },
    files: {
      soul: readOneFile(agent, "soul"),
      memory: readOneFile(agent, "memory"),
      user: readOneFile(agent, "user"),
    },
  };
}

export function saveAgentProfileFile(input: unknown) {
  const parsed = saveAgentFileSchema.parse(input);
  if (parsed.content.includes("\0")) {
    throw new AppError("ไฟล์มีอักขระที่ไม่รองรับ", 400);
  }
  const current = readOneFile(parsed.agent, parsed.kind);
  if (parsed.expectedRevision && !parsed.force && parsed.expectedRevision !== current.revision) {
    throw new ProfileRevisionConflictError(readAgentProfileBundle(parsed.agent));
  }

  let normalized = normalizeProfileContent(parsed.content);
  if (parsed.kind === "soul" && !normalized.trim()) {
    throw new AppError("SOUL.md ไม่ควรว่างเปล่า กรุณาใส่คำสั่งหรือบทบาทอย่างน้อย 1 บรรทัด", 400);
  }
  if (normalized.trim() && !normalized.endsWith("\n")) {
    normalized += "\n";
  } else if (!normalized.trim()) {
    normalized = "";
  }

  const removedAxerciseSections =
    parsed.kind === "soul" ? detectRemovedAxerciseSections(current.content, normalized) : [];

  const file = agentFilePath(parsed.agent, parsed.kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, normalized, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, file);

  const bundle = readAgentProfileBundle(parsed.agent);
  return {
    bundle,
    file: bundle.files[parsed.kind],
    removedAxerciseSections,
  };
}

export function linkAgentHermesProfile(rawAgent: unknown): AgentProfileBundle {
  const agent = agentIdSchema.parse(rawAgent);
  ensureHermesProfileLink(agent, { dataDir: DATA, configuredHermesPath: configuredHermesPath() });
  return readAgentProfileBundle(agent);
}
