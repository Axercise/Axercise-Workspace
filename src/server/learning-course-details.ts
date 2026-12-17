import { z } from "zod";
import { learningSchemas, type Course } from "../lib/learning";
import { AppError } from "./http";
import { changeLearning, readLearning } from "./learning-store";

export const MAX_COURSE_EXTRA_DETAILS = 50000;

export type CourseDetailsMode = "append" | "replace" | "read";

export type CourseDetailsResult = {
  courseId: string;
  code: string;
  title: string;
  revision: number;
  mode: CourseDetailsMode;
  extraDetails: string;
  updatedAt: string;
  url: string;
};

function normalizeLookup(value: string): string {
  return value.toLowerCase().replace(/[\s\-_.:/()[\],]+/g, "");
}

function tokenizeLookup(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s\-_.:/()[\],]+/)
    .map(part => part.trim())
    .filter(part => part.length >= 2);
}

function summarizeCourses(courses: Course[]): string {
  return courses
    .slice(0, 20)
    .map(c => `${c.code ? `${c.code} ` : ""}${c.title} (id: ${c.id})`)
    .join(", ");
}

export function resolveCourse(courses: Course[], rawQuery: string): Course {
  const query = rawQuery.trim();
  if (!query) {
    throw new AppError("กรุณาระบุชื่อ รหัส หรือ ID ของรายวิชา", 400);
  }

  // 1. Exact ID match (works even for archived courses if explicitly targeted by UUID)
  const byId = courses.find(c => c.id.toLowerCase() === query.toLowerCase());
  if (byId) return byId;

  const active = courses.filter(c => !c.archived);
  const lower = query.toLowerCase();

  // 2. Exact code or title match (case-insensitive)
  const exactCode = active.filter(c => c.code.trim().toLowerCase() === lower);
  if (exactCode.length === 1) return exactCode[0];
  if (exactCode.length > 1) {
    throw new AppError(`พบหลายวิชาที่มีรหัสตรงกัน กรุณาระบุ course ID: ${summarizeCourses(exactCode)}`, 409);
  }

  const exactTitle = active.filter(c => c.title.trim().toLowerCase() === lower);
  if (exactTitle.length === 1) return exactTitle[0];
  if (exactTitle.length > 1) {
    throw new AppError(`พบหลายวิชาที่มีชื่อตรงกัน กรุณาระบุ course ID: ${summarizeCourses(exactTitle)}`, 409);
  }

  // 3. Normalized exact match (ignoring spaces, dashes, punctuation)
  const norm = normalizeLookup(query);
  if (norm) {
    const exactNorm = active.filter(c => {
      const codeNorm = normalizeLookup(c.code);
      const titleNorm = normalizeLookup(c.title);
      const combinedNorm = normalizeLookup(`${c.code} ${c.title}`);
      return codeNorm === norm || titleNorm === norm || combinedNorm === norm;
    });
    if (exactNorm.length === 1) return exactNorm[0];
    if (exactNorm.length > 1) {
      throw new AppError(`พบหลายวิชาที่ตรงกับ "${query}" กรุณาระบุ course ID: ${summarizeCourses(exactNorm)}`, 409);
    }

    // 4. Substring match on normalized code/title
    const partial = active.filter(c => {
      const codeNorm = normalizeLookup(c.code);
      const titleNorm = normalizeLookup(c.title);
      const combinedNorm = normalizeLookup(`${c.code} ${c.title}`);
      return (
        combinedNorm.includes(norm) ||
        (codeNorm.length >= 2 && norm.includes(codeNorm)) ||
        (titleNorm.length >= 3 && norm.includes(titleNorm))
      );
    });
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) {
      throw new AppError(`พบหลายวิชาที่ใกล้เคียงกับ "${query}" กรุณาระบุชื่อเต็มหรือ course ID: ${summarizeCourses(partial)}`, 409);
    }
  }

  // 5. Token-all match (every meaningful token appears in code + title)
  const tokens = tokenizeLookup(query);
  if (tokens.length > 0) {
    const tokenMatches = active.filter(c => {
      const haystack = `${c.code} ${c.title}`.toLowerCase();
      return tokens.every(token => haystack.includes(token));
    });
    if (tokenMatches.length === 1) return tokenMatches[0];
    if (tokenMatches.length > 1) {
      throw new AppError(`พบหลายวิชาที่ตรงกับคำค้น "${query}" กรุณาระบุชื่อเต็มหรือ course ID: ${summarizeCourses(tokenMatches)}`, 409);
    }
  }

  // 6. Check archived courses to provide a clear hint rather than silent miss
  const archivedMatch = courses.find(
    c =>
      c.archived &&
      (c.code.trim().toLowerCase() === lower ||
        c.title.trim().toLowerCase() === lower ||
        (norm && normalizeLookup(`${c.code} ${c.title}`).includes(norm))),
  );
  if (archivedMatch) {
    throw new AppError(
      `วิชา "${archivedMatch.title}" ถูกเก็บย้อนหลังอยู่ หากต้องการแก้ให้ส่ง course ID โดยตรง: ${archivedMatch.id}`,
      404,
    );
  }

  const hint = active.length
    ? ` รายวิชาที่มีอยู่: ${summarizeCourses(active)}`
    : " ยังไม่มีรายวิชาในหน้าเรียน กรุณาสร้างรายวิชาก่อน";
  throw new AppError(`ไม่พบรายวิชา "${query}".${hint}`, 404);
}

export function formatCourseExtraDetails(
  existing: string,
  incoming: string,
  mode: "append" | "replace",
  heading?: string,
): string {
  const cleanIncoming = incoming.replace(/\r\n/g, "\n").trim();
  const cleanHeading = (heading || "").replace(/\r\n/g, "\n").trim();

  if (mode === "append" && !cleanIncoming) {
    throw new AppError("กรุณาระบุข้อความรายละเอียดเพิ่มเติมที่ต้องการเพิ่ม", 400);
  }

  const block = cleanHeading
    ? cleanIncoming
      ? `[${cleanHeading}]\n${cleanIncoming}`
      : `[${cleanHeading}]`
    : cleanIncoming;

  let next: string;
  if (mode === "replace") {
    next = block;
  } else {
    const base = existing.replace(/\r\n/g, "\n").trimEnd();
    next = base ? `${base}\n\n${block}` : block;
  }

  if (next.length > MAX_COURSE_EXTRA_DETAILS) {
    throw new AppError(`รายละเอียดเพิ่มเติมของรายวิชายาวเกิน ${MAX_COURSE_EXTRA_DETAILS.toLocaleString()} ตัวอักษร`, 400);
  }
  return next;
}

const modeSchema = z.enum(["append", "replace", "read"]);

export function manageCourseExtraDetails(rawArgs: Record<string, unknown>): CourseDetailsResult {
  const rawCourse = rawArgs.course ?? rawArgs.courseId ?? rawArgs.id;
  const courseQuery = z.string().trim().min(1, "กรุณาระบุชื่อ รหัส หรือ ID ของรายวิชา").max(300).parse(rawCourse);

  const rawText = rawArgs.text ?? rawArgs.content ?? rawArgs.details ?? rawArgs.extraDetails;
  const hasText = rawText !== undefined && rawText !== null;
  const text = hasText ? z.string().max(MAX_COURSE_EXTRA_DETAILS).parse(rawText) : undefined;

  const rawHeading = rawArgs.heading ?? rawArgs.section;
  const heading = rawHeading !== undefined && rawHeading !== null ? z.string().max(200).parse(rawHeading) : undefined;

  const mode: CourseDetailsMode = rawArgs.mode !== undefined
    ? modeSchema.parse(rawArgs.mode)
    : hasText
      ? "append"
      : "read";

  if (mode === "read") {
    const state = readLearning();
    const course = resolveCourse(state.records.courses, courseQuery);
    return {
      courseId: course.id,
      code: course.code,
      title: course.title,
      revision: course.revision,
      mode: "read",
      extraDetails: course.extraDetails,
      updatedAt: course.updatedAt,
      url: `http://127.0.0.1:3210/learning?course=${course.id}`,
    };
  }

  if (mode === "append" && text === undefined) {
    throw new AppError("กรุณาระบุข้อความในช่อง text เพื่อเพิ่มรายละเอียดเพิ่มเติม", 400);
  }
  if (mode === "replace" && text === undefined) {
    throw new AppError("กรุณาระบุข้อความในช่อง text เพื่อแทนที่รายละเอียดเพิ่มเติม (ส่งค่าว่าง \"\" หากต้องการล้าง)", 400);
  }

  return changeLearning(state => {
    const target = resolveCourse(state.records.courses, courseQuery);
    const nextExtraDetails = formatCourseExtraDetails(target.extraDetails || "", text ?? "", mode, heading);
    const now = new Date().toISOString();
    const updated = learningSchemas.courses.parse({
      ...target,
      extraDetails: nextExtraDetails,
      updatedAt: now,
      revision: target.revision + 1,
    });
    const index = state.records.courses.findIndex(c => c.id === target.id);
    state.records.courses[index] = updated;
    return {
      courseId: updated.id,
      code: updated.code,
      title: updated.title,
      revision: updated.revision,
      mode,
      extraDetails: updated.extraDetails,
      updatedAt: updated.updatedAt,
      url: `http://127.0.0.1:3210/learning?course=${updated.id}`,
    };
  });
}
