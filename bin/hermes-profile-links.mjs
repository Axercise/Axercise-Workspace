import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { locateHermes } from "./hermes-install.mjs";

export const HERMES_PROFILE_MAP = {
  hermes: {
    profileName: "axercise-hermes",
    displayName: "Axercise · Hermes",
    description: "เชื่อมกับ Axercise Workspace (ผู้ช่วยหลัก)",
  },
  secretary: {
    profileName: "axercise-secretary",
    displayName: "Axercise · Secretary",
    description: "เชื่อมกับ Axercise Workspace (เลขาส่วนตัว)",
  },
  developer: {
    profileName: "axercise-developer",
    displayName: "Axercise · Developer",
    description: "เชื่อมกับ Axercise Workspace (ผู้ช่วยเขียนโค้ด)",
  },
};

function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function resolveHermesProfilesRoot({ profilesRoot, configuredHermesPath } = {}) {
  if (profilesRoot) return path.resolve(/* turbopackIgnore: true */ profilesRoot);
  if (process.env.AXERCISE_HERMES_PROFILES_DIR) return path.resolve(/* turbopackIgnore: true */ process.env.AXERCISE_HERMES_PROFILES_DIR);
  if (process.env.AXERCISE_SKIP_PROFILE_LINKS === "1") return null;
  // Guard against unit tests overriding AXERCISE_DATA_DIR without specifying an isolated profiles dir.
  if (process.env.AXERCISE_DATA_DIR) return null;

  const runtime = locateHermes(configuredHermesPath);
  if (runtime?.install && path.basename(runtime.install).toLowerCase() === "hermes-agent") {
    const parent = path.dirname(runtime.install);
    if (fs.existsSync(parent)) return path.join(parent, "profiles");
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const hermesHome = path.join(process.env.LOCALAPPDATA, "hermes");
    if (fs.existsSync(hermesHome)) return path.join(hermesHome, "profiles");
  }
  const posixHome = path.join(os.homedir(), ".hermes");
  if (fs.existsSync(posixHome)) return path.join(posixHome, "profiles");
  return null;
}

export function ensureProfileMetadata(agentId, targetDir) {
  const meta = HERMES_PROFILE_MAP[agentId];
  if (!meta) return;
  fs.mkdirSync(targetDir, { recursive: true });
  const metaPath = path.join(targetDir, "profile.yaml");
  if (fs.existsSync(metaPath)) return;
  const temp = `${metaPath}.${process.pid}.tmp`;
  fs.writeFileSync(
    temp,
    stringify({
      display_name: meta.displayName,
      description: meta.description,
      description_auto: false,
    }),
    { mode: 0o600 },
  );
  fs.renameSync(temp, metaPath);
}

export function inspectHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath } = {}) {
  const meta = HERMES_PROFILE_MAP[agentId];
  if (!meta) {
    return {
      profileName: "",
      displayName: "",
      linked: false,
      conflict: false,
      linkPath: null,
      targetPath: null,
      hermesProfilesRoot: null,
      reason: "ไม่พบข้อมูล Agent",
    };
  }
  const targetPath = path.resolve(dataDir, "hermes", agentId);
  const root = resolveHermesProfilesRoot({ profilesRoot, configuredHermesPath });
  if (!root) {
    return {
      profileName: meta.profileName,
      displayName: meta.displayName,
      linked: false,
      conflict: false,
      linkPath: null,
      targetPath,
      hermesProfilesRoot: null,
      reason: "ไม่พบโฟลเดอร์ Hermes บนเครื่อง",
    };
  }
  const linkPath = path.join(/* turbopackIgnore: true */ root, meta.profileName);
  const stat = fs.lstatSync(/* turbopackIgnore: true */ linkPath, { throwIfNoEntry: false });
  if (!stat) {
    return {
      profileName: meta.profileName,
      displayName: meta.displayName,
      linked: false,
      conflict: false,
      linkPath,
      targetPath,
      hermesProfilesRoot: root,
      reason: "ยังไม่ได้เชื่อมโปรไฟล์กับ Hermes",
    };
  }
  if (!stat.isSymbolicLink()) {
    return {
      profileName: meta.profileName,
      displayName: meta.displayName,
      linked: false,
      conflict: true,
      linkPath,
      targetPath,
      hermesProfilesRoot: root,
      reason: "พบโฟลเดอร์ชื่อซ้ำที่ไม่ใช่ลิงก์ใน Hermes profiles",
    };
  }
  try {
    const resolvedLink = fs.realpathSync(/* turbopackIgnore: true */ linkPath);
    const resolvedTarget = fs.existsSync(/* turbopackIgnore: true */ targetPath) ? fs.realpathSync(/* turbopackIgnore: true */ targetPath) : targetPath;
    if (samePath(resolvedLink, resolvedTarget)) {
      return {
        profileName: meta.profileName,
        displayName: meta.displayName,
        linked: true,
        conflict: false,
        linkPath,
        targetPath: resolvedTarget,
        hermesProfilesRoot: root,
      };
    }
    return {
      profileName: meta.profileName,
      displayName: meta.displayName,
      linked: false,
      conflict: false,
      linkPath,
      targetPath: resolvedTarget,
      hermesProfilesRoot: root,
      reason: "ลิงก์ใน Hermes ชี้ไปคนละโฟลเดอร์",
    };
  } catch {
    return {
      profileName: meta.profileName,
      displayName: meta.displayName,
      linked: false,
      conflict: false,
      linkPath,
      targetPath,
      hermesProfilesRoot: root,
      reason: "ลิงก์ใน Hermes ไม่สมบูรณ์",
    };
  }
}

export function ensureHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath } = {}) {
  const meta = HERMES_PROFILE_MAP[agentId];
  if (!meta) return inspectHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath });
  const targetPath = path.resolve(dataDir, "hermes", agentId);
  fs.mkdirSync(path.join(targetPath, "memories"), { recursive: true });
  ensureProfileMetadata(agentId, targetPath);

  const current = inspectHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath });
  if (current.linked || current.conflict || !current.hermesProfilesRoot || !current.linkPath) {
    return current;
  }

  fs.mkdirSync(current.hermesProfilesRoot, { recursive: true });
  const existing = fs.lstatSync(current.linkPath, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isSymbolicLink()) return current;
    fs.unlinkSync(current.linkPath);
  }
  fs.symlinkSync(targetPath, current.linkPath, process.platform === "win32" ? "junction" : "dir");
  return inspectHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath });
}

export function ensureHermesProfileLinks({ dataDir, profilesRoot, configuredHermesPath } = {}) {
  return Object.fromEntries(
    Object.keys(HERMES_PROFILE_MAP).map(agentId => [
      agentId,
      ensureHermesProfileLink(agentId, { dataDir, profilesRoot, configuredHermesPath }),
    ]),
  );
}
