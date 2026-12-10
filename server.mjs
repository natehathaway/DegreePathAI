import { createServer as createHttpServer } from "node:http";
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const scrypt = promisify(scryptCallback);
const root = path.dirname(fileURLToPath(import.meta.url));
const cookieName = "degreepath_session";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const catalogPath = path.join(root, "data", "catalogs", "byui-computer-science-2026-2027.json");

function validatePrerequisiteRule(rule, courseId, courseIdSet, externalCourseIdSet, scoreInputById) {
  if (!rule || typeof rule !== "object") {
    throw new Error(`Catalog course ${courseId} has an invalid prerequisite rule.`);
  }
  if (rule.type === "course" && courseIdSet.has(rule.courseId)) return;
  if (rule.type === "externalCourse" && externalCourseIdSet.has(rule.courseId)) return;
  const scoreInput = scoreInputById.get(rule.inputId);
  if (rule.type === "score" && scoreInput
      && Number.isFinite(rule.minimum) && rule.minimum >= 0 && rule.minimum <= scoreInput.maximum) return;
  if (["allOf", "anyOf"].includes(rule.type) && Array.isArray(rule.rules) && rule.rules.length > 0) {
    for (const child of rule.rules) {
      validatePrerequisiteRule(child, courseId, courseIdSet, externalCourseIdSet, scoreInputById);
    }
    return;
  }
  throw new Error(`Catalog course ${courseId} has an invalid prerequisite rule.`);
}

export function loadCatalog(filePath = catalogPath) {
  const catalog = JSON.parse(readFileSync(filePath, "utf8"));
  if (!catalog.catalog || typeof catalog.catalog.catalogYear !== "string" || !catalog.catalog.catalogYear.trim()) {
    throw new Error("Degree catalog metadata is missing a catalog year.");
  }
  if (!Array.isArray(catalog.courses) || !Array.isArray(catalog.requirements)) {
    throw new Error("Degree catalog must contain courses and requirements arrays.");
  }
  const courseIds = catalog.courses.map((course) => course?.id);
  if (courseIds.some((id) => typeof id !== "string" || !id.trim())) {
    throw new Error("Every catalog course must have a non-empty ID.");
  }
  if (new Set(courseIds).size !== courseIds.length) {
    throw new Error("Degree catalog contains duplicate course IDs.");
  }
  const courseIdSet = new Set(courseIds);
  const externalCourses = catalog.prerequisiteOnlyCourses ?? [];
  if (!Array.isArray(externalCourses)) throw new Error("Prerequisite-only courses must be an array.");
  const externalCourseIds = externalCourses.map((course) => course?.id);
  if (externalCourseIds.some((id) => typeof id !== "string" || !id.trim())
      || new Set(externalCourseIds).size !== externalCourseIds.length
      || externalCourses.some((course) => typeof course.title !== "string" || !course.title.trim()
        || courseIdSet.has(course.id))) {
    throw new Error("Prerequisite-only courses must have unique, non-empty IDs.");
  }
  const scoreInputs = catalog.prerequisiteScoreInputs ?? [];
  if (!Array.isArray(scoreInputs)) throw new Error("Prerequisite score inputs must be an array.");
  const scoreInputIds = scoreInputs.map((input) => input?.id);
  if (scoreInputIds.some((id) => typeof id !== "string" || !id.trim())
      || new Set(scoreInputIds).size !== scoreInputIds.length
      || scoreInputs.some((input) => typeof input.label !== "string" || !input.label.trim()
        || !Number.isInteger(input.minimum) || !Number.isInteger(input.maximum)
        || input.minimum < 0 || input.maximum < input.minimum)) {
    throw new Error("Prerequisite score inputs have invalid definitions.");
  }
  const externalCourseIdSet = new Set(externalCourseIds);
  const scoreInputById = new Map(scoreInputs.map((input) => [input.id, input]));
  for (const course of catalog.courses) {
    if (typeof course.title !== "string" || !course.title.trim()) {
      throw new Error(`Catalog course ${course.id} is missing a title.`);
    }
    const credits = course.credits;
    const validFixedCredits = Number.isFinite(credits) && credits >= 0;
    const validVariableCredits = credits && typeof credits === "object"
      && Number.isFinite(credits.minimum) && Number.isFinite(credits.maximum)
      && credits.minimum >= 0 && credits.maximum >= credits.minimum;
    if (!validFixedCredits && !validVariableCredits) {
      throw new Error(`Catalog course ${course.id} has invalid credit information.`);
    }
    if (!Array.isArray(course.prerequisiteCourseIds ?? [])) {
      throw new Error(`Catalog course ${course.id} has invalid prerequisite data.`);
    }
    for (const prerequisiteId of course.prerequisiteCourseIds ?? []) {
      if (!courseIdSet.has(prerequisiteId)) throw new Error(`Unknown prerequisite course: ${prerequisiteId}`);
    }
    if (course.prerequisiteRule) {
      validatePrerequisiteRule(course.prerequisiteRule, course.id, courseIdSet, externalCourseIdSet, scoreInputById);
    }
  }
  const requirementIds = catalog.requirements.map((requirement) => requirement?.id);
  if (requirementIds.some((id) => typeof id !== "string" || !id.trim())
      || new Set(requirementIds).size !== requirementIds.length) {
    throw new Error("Catalog requirements must have unique, non-empty IDs.");
  }
  const manualItemIds = new Set();
  for (const requirement of catalog.requirements) {
    if (typeof requirement.title !== "string" || !requirement.title.trim()
        || typeof requirement.category !== "string" || !requirement.category.trim()) {
      throw new Error(`Requirement ${requirement.id} must have a title and category.`);
    }
    if (!["all", "chooseOne", "chooseN", "atLeastCredits", "manualChecklist", "oneOfOptions"].includes(requirement.type)) {
      throw new Error(`Requirement ${requirement.id} has unsupported rule type: ${requirement.type}`);
    }
    if (requirement.courseIds != null && !Array.isArray(requirement.courseIds)) {
      throw new Error(`Requirement ${requirement.id} has invalid course IDs.`);
    }
    const hasCourseCreditSource = requirement.type === "atLeastCredits"
      && requirement.creditSource === "student_confirmed_extra_coursework";
    if (requirement.type !== "manualChecklist" && requirement.type !== "oneOfOptions"
        && (!Array.isArray(requirement.courseIds) || (!requirement.courseIds.length && !hasCourseCreditSource))) {
      throw new Error(`Requirement ${requirement.id} must reference at least one course.`);
    }
    if (new Set(requirement.courseIds ?? []).size !== (requirement.courseIds ?? []).length) {
      throw new Error(`Requirement ${requirement.id} contains duplicate course IDs.`);
    }
    for (const courseId of requirement.courseIds ?? []) {
      if (!courseIdSet.has(courseId)) throw new Error(`Requirement ${requirement.id} references unknown course ${courseId}`);
    }
    if (requirement.type === "chooseN" && (!Number.isInteger(requirement.choose) || requirement.choose < 1)) {
      throw new Error(`Requirement ${requirement.id} must choose a positive whole number of courses.`);
    }
    if (requirement.type === "chooseN" && requirement.choose > requirement.courseIds.length) {
      throw new Error(`Requirement ${requirement.id} asks for more courses than it offers.`);
    }
    if (requirement.type === "chooseOne" && requirement.choose != null && requirement.choose !== 1) {
      throw new Error(`Requirement ${requirement.id} must choose exactly one course.`);
    }
    if (requirement.type === "atLeastCredits" && (!Number.isFinite(requirement.minimumCredits) || requirement.minimumCredits <= 0)) {
      throw new Error(`Requirement ${requirement.id} must have a positive minimumCredits value.`);
    }
    if (requirement.type === "oneOfOptions") {
      if (!Array.isArray(requirement.options) || requirement.options.length < 2) {
        throw new Error(`Requirement ${requirement.id} must contain at least two options.`);
      }
      const optionIds = new Set();
      for (const option of requirement.options) {
        if (typeof option.id !== "string" || !option.id.trim() || optionIds.has(option.id)
            || typeof option.label !== "string" || !option.label.trim()
            || !Array.isArray(option.courseIds) || option.courseIds.length === 0) {
          throw new Error(`Requirement ${requirement.id} contains an invalid option.`);
        }
        optionIds.add(option.id);
        if (new Set(option.courseIds).size !== option.courseIds.length) {
          throw new Error(`Requirement ${requirement.id}, option ${option.id} contains duplicate course IDs.`);
        }
        for (const courseId of option.courseIds) {
          if (!courseIdSet.has(courseId)) throw new Error(`Requirement ${requirement.id} references unknown course ${courseId}`);
        }
        if (option.minimumCredits != null) {
          if (!Number.isFinite(option.minimumCredits) || option.minimumCredits <= 0) {
            throw new Error(`Requirement ${requirement.id}, option ${option.id} must have a positive minimumCredits value.`);
          }
          const maximumCredits = option.courseIds.reduce((sum, courseId) => {
            const credits = catalog.courses.find((course) => course.id === courseId).credits;
            return sum + (typeof credits === "number" ? credits : credits.maximum);
          }, 0);
          if (option.minimumCredits > maximumCredits) {
            throw new Error(`Requirement ${requirement.id}, option ${option.id} cannot reach its minimumCredits value.`);
          }
        }
      }
    }
    if (requirement.type === "manualChecklist") {
      if (!Array.isArray(requirement.items) || requirement.items.length === 0) {
        throw new Error(`Requirement ${requirement.id} must have at least one manual checklist item.`);
      }
      for (const item of requirement.items) {
        if (typeof item.id !== "string" || !item.id.trim() || manualItemIds.has(item.id)) {
          throw new Error(`Requirement ${requirement.id} contains a missing or duplicate checklist item ID.`);
        }
        manualItemIds.add(item.id);
      }
    }
  }
  return catalog;
}

let catalog = loadCatalog();
const { courses, requirements } = catalog;

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function emptyDatabase() {
  return { users: [], sessions: [], conversations: [] };
}

export function createStore(filePath = path.join(root, "data", "degreepath.json")) {
  let state;
  let queue = Promise.resolve();

  async function persist(nextState) {
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(nextState, null, 2)}\n`, { flag: "wx" });
    await rename(temporaryPath, filePath);
  }

  return {
    async init() {
      await mkdir(path.dirname(filePath), { recursive: true });
      try {
        const contents = await readFile(filePath, "utf8");
        const parsed = JSON.parse(contents);
        if (!parsed || !Array.isArray(parsed.users) || !Array.isArray(parsed.sessions) || !Array.isArray(parsed.conversations)) {
          throw new Error("The database file has an invalid structure.");
        }
        state = parsed;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        state = emptyDatabase();
        await persist(state);
      }
    },
    read(selector) {
      if (!state) throw new Error("The database has not been initialized.");
      return selector(state);
    },
    mutate(mutator) {
      if (!state) throw new Error("The database has not been initialized.");
      const operation = queue.then(async () => {
        const nextState = structuredClone(state);
        const result = mutator(nextState);
        await persist(nextState);
        state = nextState;
        return result;
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}

function safeUser(user) {
  return { id: user.id, name: user.name, email: user.email };
}

function cookieHeader(token, maxAge = sessionLifetimeMs / 1000) {
  return `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

function sessionToken(request) {
  const cookie = request.headers.cookie ?? "";
  const pair = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`));
  return pair ? pair.slice(cookieName.length + 1) : null;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let oversized = false;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (oversized) return;
      body += chunk;
      if (Buffer.byteLength(body, "utf8") > 32_000) {
        oversized = true;
        body = "";
        reject(new AppError(413, "Request body is too large."));
      }
    });
    request.on("end", () => {
      if (oversized) return;
      try {
        const parsed = JSON.parse(body);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new AppError(400, "Request body must be a JSON object."));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new AppError(400, "Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function courseCountedCredits(course, record) {
  if (record?.passFail === "fail") return 0;
  if (typeof course.credits === "number") {
    return Number(record?.credits ?? course.credits);
  }
  const minimum = course.credits?.minimum ?? 0;
  const maximum = course.credits?.maximum ?? minimum;
  const requested = Number(record?.credits ?? minimum);
  if (!Number.isFinite(requested)) return minimum;
  return Math.min(maximum, Math.max(minimum, requested));
}

export function calculateUniqueCreditTotal(user, degreeCatalog = catalog) {
  const records = new Map((user.courseRecords ?? []).map((record) => [record.courseId, record]));
  let total = 0;
  for (const course of degreeCatalog.courses) {
    if (!(user.completedCourseIds ?? []).includes(course.id)) continue;
    const record = records.get(course.id);
    let credits = courseCountedCredits(course, record);
    if (course.repeatable?.maxCountedCredits != null) {
      credits = Math.min(credits, course.repeatable.maxCountedCredits);
    }
    total += credits;
  }
  for (const course of user.extraCoursework ?? []) {
    if (course.creditEligibility !== "student_confirmed") continue;
    if (!Number.isFinite(Number(course.credits))) continue;
    total += Number(course.credits);
  }
  return total;
}

function evaluatePrerequisiteRule(rule, completed, userData, degreeCatalog) {
  const enteredPrerequisites = userData.prerequisiteInputs ?? {};
  const completedExternalCourses = new Set(userData.completedPrerequisiteCourseIds ?? []);
  if (rule.type === "course") {
    const satisfied = completed.has(rule.courseId);
    return { satisfied, reasons: satisfied ? [] : [`Complete ${rule.courseId}`] };
  }
  if (rule.type === "externalCourse") {
    const satisfied = completedExternalCourses.has(rule.courseId);
    const title = degreeCatalog.prerequisiteOnlyCourses?.find((course) => course.id === rule.courseId)?.title;
    return { satisfied, reasons: satisfied ? [] : [`Confirm ${rule.courseId}${title ? ` (${title})` : ""} completed`] };
  }
  if (rule.type === "score") {
    const input = degreeCatalog.prerequisiteScoreInputs?.find((item) => item.id === rule.inputId);
    const score = Number(enteredPrerequisites[rule.inputId]);
    const satisfied = Number.isFinite(score) && score >= rule.minimum;
    return {
      satisfied,
      reasons: satisfied ? [] : [`Enter ${input?.label ?? rule.inputId} of at least ${rule.minimum}`],
    };
  }
  const results = rule.rules.map((child) =>
    evaluatePrerequisiteRule(child, completed, userData, degreeCatalog),
  );
  if (rule.type === "allOf") {
    return {
      satisfied: results.every((result) => result.satisfied),
      reasons: results.flatMap((result) => result.reasons),
    };
  }
  if (results.some((result) => result.satisfied)) return { satisfied: true, reasons: [] };
  return {
    satisfied: false,
    reasons: [`Satisfy one prerequisite path: ${results.map((result) => result.reasons.join(" and ")).join(" or ")}`],
  };
}

function coursePrerequisiteEvaluation(course, completed, userData, degreeCatalog) {
  let result;
  if (course.prerequisiteRule) {
    result = evaluatePrerequisiteRule(course.prerequisiteRule, completed, userData, degreeCatalog);
  } else {
    const unmetPrerequisites = (course.prerequisiteCourseIds ?? []).filter((id) => !completed.has(id));
    result = {
      satisfied: unmetPrerequisites.length === 0,
      reasons: unmetPrerequisites.map((id) => `Complete ${id}`),
    };
  }
  return {
    ...result,
    unknown: (course.prerequisiteStatus ?? "not_supplied") !== "verified",
    hasRule: Boolean(course.prerequisiteRule || (course.prerequisiteCourseIds ?? []).length),
  };
}

function describePrerequisiteRule(rule, degreeCatalog) {
  if (rule.type === "course") return rule.courseId;
  if (rule.type === "externalCourse") {
    const course = degreeCatalog.prerequisiteOnlyCourses?.find((item) => item.id === rule.courseId);
    return course ? `${course.id} (${course.title})` : rule.courseId;
  }
  if (rule.type === "score") {
    const input = degreeCatalog.prerequisiteScoreInputs?.find((item) => item.id === rule.inputId);
    return `${input?.label ?? rule.inputId} ≥ ${rule.minimum}`;
  }
  const connector = rule.type === "allOf" ? " and " : " or ";
  return rule.rules.map((child) => {
    const description = describePrerequisiteRule(child, degreeCatalog);
    return ["allOf", "anyOf"].includes(child.type) && child.type !== rule.type
      ? `(${description})`
      : description;
  }).join(connector);
}

export function evaluateRequirement(requirement, completed, records, manualChecks, degreeCatalog = catalog, userData = {}) {
  const optionCourseIds = requirement.type === "oneOfOptions"
    ? requirement.options.flatMap((option) => option.courseIds)
    : [];
  const courseIds = [...new Set([...(requirement.courseIds ?? []), ...optionCourseIds])];
  const completedIds = courseIds.filter((courseId) => completed.has(courseId));
  const courseById = new Map(degreeCatalog.courses.map((course) => [course.id, course]));
  const courseProgress = courseIds.map((courseId) => {
    const course = courseById.get(courseId);
    const prerequisiteResult = course
      ? coursePrerequisiteEvaluation(course, completed, userData, degreeCatalog)
      : { satisfied: false, reasons: [], unknown: true };
    return {
      courseId,
      completed: completed.has(courseId),
      unmetPrerequisites: prerequisiteResult.reasons,
      prerequisiteStatus: course?.prerequisiteStatus ?? "not_supplied",
      prerequisiteNeedsReview: prerequisiteResult.unknown,
      available: completed.has(courseId) || prerequisiteResult.satisfied || !prerequisiteResult.hasRule,
    };
  });
  let completedCount = 0;
  let countedCredits = 0;
  let complete = false;
  let blocked = false;
  let selectedOption = null;
  let evaluatedOptions = null;

  if (requirement.type === "all") {
    completedCount = completedIds.length;
    complete = courseIds.length > 0 && completedCount === courseIds.length;
  } else if (requirement.type === "chooseOne" || requirement.type === "chooseN") {
    const needed = requirement.choose ?? (requirement.type === "chooseOne" ? 1 : 0);
    completedCount = Math.min(completedIds.length, needed);
    complete = completedIds.length >= needed;
    blocked = !complete && completedCount + courseProgress.filter((item) => !item.completed && item.available).length < needed;
  } else if (requirement.type === "atLeastCredits") {
    for (const courseId of courseIds) {
      if (!completed.has(courseId)) continue;
      const course = courseById.get(courseId);
      if (!course) continue;
      const record = records.get(courseId);
      let credits = courseCountedCredits(course, record);
      const cap = requirement.countableCourseIdCaps?.[courseId];
      if (cap != null) credits = Math.min(credits, cap);
      countedCredits += credits;
    }
    if (requirement.creditSource === "student_confirmed_extra_coursework") {
      countedCredits += (userData.extraCoursework ?? []).reduce(
        (sum, course) => sum + Number(course.requirementCredits?.[requirement.id] ?? 0),
        0,
      );
    }
    countedCredits = Number(countedCredits.toFixed(2));
    completedCount = countedCredits;
    complete = countedCredits >= (requirement.minimumCredits ?? 0);
    if (!complete) {
      const availableCredits = courseProgress.reduce((sum, item) => {
        if (item.completed || !item.available) return sum;
        const course = courseById.get(item.courseId);
        const maxCredits = typeof course.credits === "number" ? course.credits : course.credits.maximum;
        const cap = requirement.countableCourseIdCaps?.[item.courseId];
        return sum + (cap == null ? maxCredits : Math.min(maxCredits, cap));
      }, 0);
      blocked = requirement.creditSource == null && countedCredits + availableCredits < requirement.minimumCredits;
    }
  } else if (requirement.type === "manualChecklist") {
    const items = requirement.items ?? [];
    completedCount = items.filter((item) => manualChecks[item.id] === true).length;
    complete = items.length > 0 && completedCount === items.length;
  } else if (requirement.type === "oneOfOptions") {
    const optionResults = requirement.options.map((option) => {
      const completedOptionCourses = option.courseIds.filter((courseId) => completed.has(courseId));
      const missingCourses = option.courseIds.filter((courseId) => !completed.has(courseId));
      const optionCountedCredits = completedOptionCourses.reduce((sum, courseId) => {
        const course = courseById.get(courseId);
        const cap = requirement.countableCourseIdCaps?.[courseId];
        const credits = courseCountedCredits(course, records.get(courseId));
        return sum + (cap == null ? credits : Math.min(credits, cap));
      }, 0);
      const requiredCredits = option.minimumCredits ?? 0;
      const available = missingCourses.every((courseId) => {
        const course = courseById.get(courseId);
        const prerequisiteResult = course
          ? coursePrerequisiteEvaluation(course, completed, userData, degreeCatalog)
          : { satisfied: false, unknown: false };
        return prerequisiteResult.satisfied || !prerequisiteResult.hasRule;
      });
      return {
        ...option,
        completedCount: completedOptionCourses.length,
        totalCount: option.courseIds.length,
        countedCredits: Number(optionCountedCredits.toFixed(2)),
        requiredCredits,
        complete: completedOptionCourses.length === option.courseIds.length && optionCountedCredits >= requiredCredits,
        available,
      };
    });
    const completedOption = optionResults.find((option) => option.complete);
    selectedOption = completedOption ?? [...optionResults]
      .sort((left, right) => {
        const leftProgress = left.requiredCredits
          ? Math.min(left.countedCredits / left.requiredCredits, 1)
          : left.completedCount / left.totalCount;
        const rightProgress = right.requiredCredits
          ? Math.min(right.countedCredits / right.requiredCredits, 1)
          : right.completedCount / right.totalCount;
        return rightProgress - leftProgress;
      })[0];
    countedCredits = selectedOption.countedCredits;
    completedCount = selectedOption.requiredCredits ? selectedOption.countedCredits : selectedOption.completedCount;
    complete = Boolean(completedOption);
    blocked = !complete && !optionResults.some((option) => option.available);
    evaluatedOptions = optionResults;
  }

  if (requirement.type === "all" && !complete) {
    blocked = courseProgress.some((item) => !item.completed && !item.available);
  }
  const unmetPrerequisites = courseProgress.flatMap((item) => item.completed ? [] : item.unmetPrerequisites);
  const totalCount = requirement.type === "oneOfOptions"
    ? selectedOption?.requiredCredits || selectedOption?.totalCount || 0
    : requirement.type === "atLeastCredits"
    ? requirement.minimumCredits
    : requirement.type === "manualChecklist"
      ? (requirement.items ?? []).length
      : requirement.type === "chooseOne"
        ? (requirement.choose ?? 1)
        : requirement.type === "chooseN"
          ? requirement.choose
          : courseIds.length;

  return {
    ...requirement,
    ...(evaluatedOptions ? { options: evaluatedOptions } : {}),
    courseProgress,
    completedCount,
    countedCredits,
    totalCount,
    complete,
    selectedOption: selectedOption?.id ?? null,
    status: complete ? "complete" : blocked ? "blocked" : "incomplete",
    unmetPrerequisites: [...new Set(unmetPrerequisites)],
  };
}

function dashboardFor(user) {
  const records = new Map((user.courseRecords ?? []).map((record) => [record.courseId, record]));
  const completed = new Set((user.completedCourseIds ?? []).filter((courseId) => records.get(courseId)?.passFail !== "fail"));
  const courseList = courses.map((course) => {
    const record = records.get(course.id);
    const prerequisiteEvaluation = coursePrerequisiteEvaluation(course, completed, user, catalog);
    return {
      ...course,
      prerequisites: course.prerequisiteCourseIds ?? [],
      prerequisiteNotes: course.prerequisiteRule
        ? [describePrerequisiteRule(course.prerequisiteRule, catalog)]
        : course.prerequisiteNotes ?? [],
      prerequisiteStatus: course.prerequisiteStatus ?? "not_supplied",
      prerequisiteNeedsReview: prerequisiteEvaluation.unknown,
      unmetPrerequisites: prerequisiteEvaluation.reasons,
      completed: completed.has(course.id),
      canComplete: course.prerequisiteStatus === "verified"
        && prerequisiteEvaluation.satisfied,
      recordedCredits: typeof course.credits === "number" ? course.credits : record?.credits ?? null,
      passFail: record?.passFail ?? "pass",
    };
  });
  const manualChecks = user.manualRequirementChecks ?? {};
  const requirementList = requirements.map((requirement) =>
    evaluateRequirement(requirement, completed, records, manualChecks, catalog, user),
  );
  const requirementsByCategory = [];
  const categoryGroups = new Map();
  for (const requirement of requirementList) {
    if (!categoryGroups.has(requirement.category)) {
      const group = { category: requirement.category, requirements: [] };
      categoryGroups.set(requirement.category, group);
      requirementsByCategory.push(group);
    }
    categoryGroups.get(requirement.category).requirements.push(requirement);
  }
  const countedCourseCredits = calculateUniqueCreditTotal(user, catalog);
  const minimumCredits = catalog.graduationCreditPolicy?.minimumCredits ?? 120;
  return {
    courses: courseList,
    requirements: requirementList,
    requirementsByCategory,
    catalog: catalog.catalog,
    graduationCreditPolicy: catalog.graduationCreditPolicy,
    manualRequirementChecks: manualChecks,
    extraCoursework: user.extraCoursework ?? [],
    prerequisiteInputs: user.prerequisiteInputs ?? {},
    completedPrerequisiteCourseIds: user.completedPrerequisiteCourseIds ?? [],
    prerequisiteScoreInputs: catalog.prerequisiteScoreInputs ?? [],
    prerequisiteOnlyCourses: catalog.prerequisiteOnlyCourses ?? [],
    plan: user.plan ?? [],
    summary: {
      completedCredits: countedCourseCredits,
      totalCredits: minimumCredits,
      progressPercent: Math.min(100, Math.round((countedCourseCredits / minimumCredits) * 100)),
    },
    dataNotice: "Catalog details were transcribed from a user-supplied excerpt and have not been independently verified.",
  };
}

function assistantContextFor(user) {
  const {
    prerequisiteInputs,
    completedPrerequisiteCourseIds,
    prerequisiteScoreInputs,
    prerequisiteOnlyCourses,
    ...context
  } = dashboardFor(user);
  return {
    ...context,
    completedCourseIds: [...(user.completedCourseIds ?? [])],
  };
}

function plannedCreditsFor(course, targetCredits = null) {
  if (typeof course.credits === "number") return course.credits;
  const minimum = course.credits.minimum;
  const maximum = course.credits.maximum;
  const target = targetCredits == null ? minimum : Math.max(minimum, targetCredits);
  return Math.min(maximum, target);
}

export function generateSemesterPlan(user, options = {}, degreeCatalog = catalog) {
  const startSemester = String(options.startSemester ?? "Semester 1").trim() || "Semester 1";
  const maxCredits = Number(options.maxCredits ?? 15);
  const choices = options.choices ?? {};
  const records = new Map((user.courseRecords ?? []).map((record) => [record.courseId, record]));
  const completed = new Set((user.completedCourseIds ?? [])
    .filter((courseId) => records.get(courseId)?.passFail !== "fail"));
  const courseById = new Map(degreeCatalog.courses.map((course) => [course.id, course]));
  const plannedCourses = new Map();
  const unplannedRequirements = [];

  const addCourse = (courseId, requirement, targetCredits = null) => {
    const course = courseById.get(courseId);
    if (!course || completed.has(courseId)) return;
    const existing = plannedCourses.get(courseId);
    const credits = plannedCreditsFor(course, targetCredits);
    if (existing) {
      if (!existing.requirementIds.includes(requirement.id)) existing.requirementIds.push(requirement.id);
      if (targetCredits != null && typeof course.credits !== "number") {
        existing.credits = Math.min(course.credits.maximum, Math.max(existing.credits, credits));
      }
      return;
    }
    plannedCourses.set(courseId, {
      courseId,
      title: course.title,
      credits,
      requirementIds: [requirement.id],
    });
  };

  for (const requirement of degreeCatalog.requirements) {
    const status = evaluateRequirement(
      requirement,
      completed,
      records,
      user.manualRequirementChecks ?? {},
      degreeCatalog,
      user,
    );
    if (status.complete) continue;

    if (requirement.creditSource === "student_confirmed_extra_coursework") {
      const remainingCredits = Math.max(0, requirement.minimumCredits - (status.countedCredits ?? 0));
      if (remainingCredits > 0) {
        unplannedRequirements.push({
          requirementId: requirement.id,
          title: requirement.title,
          remainingCredits,
          reason: "The dataset has no course-level options for this credit pool. Add eligible coursework you have confirmed.",
        });
      }
      continue;
    }

    if (requirement.type === "all") {
      for (const courseId of requirement.courseIds) {
        if (!completed.has(courseId)) addCourse(courseId, requirement);
      }
      continue;
    }

    if (requirement.type === "chooseOne" || requirement.type === "chooseN") {
      const needed = requirement.type === "chooseOne" ? 1 : requirement.choose;
      const remaining = Math.max(0, needed - status.completedCount);
      const selectedIds = requirement.type === "chooseOne"
        ? [choices[requirement.id] ?? requirement.courseIds.find((courseId) => !completed.has(courseId))]
        : (choices[requirement.id] ?? requirement.courseIds.filter((courseId) => !completed.has(courseId))).slice(0, remaining);
      for (const courseId of selectedIds.filter(Boolean)) addCourse(courseId, requirement);
      continue;
    }

    if (requirement.type === "atLeastCredits") {
      let remainingCredits = Math.max(0, requirement.minimumCredits - (status.countedCredits ?? 0));
      for (const courseId of requirement.courseIds) {
        if (remainingCredits <= 0) break;
        if (completed.has(courseId)) continue;
        const course = courseById.get(courseId);
        const alreadyPlanned = plannedCourses.get(courseId);
        const maximum = typeof course.credits === "number" ? course.credits : course.credits.maximum;
        const cap = requirement.countableCourseIdCaps?.[courseId];
        const countableMaximum = cap == null ? maximum : Math.min(maximum, cap);
        addCourse(courseId, requirement, Math.min(remainingCredits, countableMaximum));
        remainingCredits -= Math.min(plannedCourses.get(courseId).credits, countableMaximum);
        if (alreadyPlanned) continue;
      }
      continue;
    }

    if (requirement.type === "oneOfOptions") {
      const option = requirement.options.find((item) => item.id === choices[requirement.id])
        ?? requirement.options[0];
      const completedOption = option.courseIds.every((courseId) => completed.has(courseId));
      if (completedOption && !option.minimumCredits) continue;
      const missing = option.courseIds.filter((courseId) => !completed.has(courseId));
      const creditsAlreadyCompleted = option.courseIds.reduce((sum, courseId) => {
        if (!completed.has(courseId)) return sum;
        return sum + courseCountedCredits(courseById.get(courseId), records.get(courseId));
      }, 0);
      let remainingOptionCredits = Math.max(0, (option.minimumCredits ?? 0) - creditsAlreadyCompleted);
      for (const courseId of missing) {
        const target = remainingOptionCredits > 0 ? remainingOptionCredits : null;
        addCourse(courseId, requirement, target);
        if (target != null) remainingOptionCredits -= plannedCourses.get(courseId).credits;
      }
      if (completedOption && remainingOptionCredits > 0) {
        unplannedRequirements.push({
          requirementId: requirement.id,
          title: requirement.title,
          remainingCredits: remainingOptionCredits,
          reason: "The completed variable-credit course is below this option’s minimum; update its recorded credits if appropriate.",
        });
      }
      continue;
    }

    unplannedRequirements.push({
      requirementId: requirement.id,
      title: requirement.title,
      remainingCredits: null,
      reason: "This requirement needs student-entered completion details and cannot be scheduled as a catalog course.",
    });
  }

  const externalCourseById = new Map((degreeCatalog.prerequisiteOnlyCourses ?? [])
    .map((course) => [course.id, course]));
  const externalCoursesAlreadyCompleted = new Set(user.completedPrerequisiteCourseIds ?? []);
  const solvePrerequisitePath = (rule, targetCourseId) => {
    if (rule.type === "course") {
      return completed.has(rule.courseId) || plannedCourses.has(rule.courseId)
        ? { solvable: true, additions: [] }
        : { solvable: false, additions: [] };
    }
    if (rule.type === "externalCourse") {
      if (externalCoursesAlreadyCompleted.has(rule.courseId)) return { solvable: true, additions: [] };
      const existing = plannedCourses.get(rule.courseId);
      if (existing) return { solvable: true, additions: [] };
      const course = externalCourseById.get(rule.courseId);
      if (!Number.isFinite(course?.credits)) return { solvable: false, additions: [] };
      return {
        solvable: true,
        additions: [{
          courseId: course.id,
          title: course.title,
          credits: course.credits,
          requirementIds: [],
          prerequisiteForCourseIds: [targetCourseId],
          isPrerequisiteOnly: true,
        }],
      };
    }
    if (rule.type === "score") {
      const result = evaluatePrerequisiteRule(rule, completed, user, degreeCatalog);
      return { solvable: result.satisfied, additions: [] };
    }
    const paths = rule.rules.map((child) => solvePrerequisitePath(child, targetCourseId));
    if (rule.type === "allOf") {
      if (paths.some((path) => !path.solvable)) return { solvable: false, additions: [] };
      const additions = new Map();
      for (const path of paths) {
        for (const course of path.additions) additions.set(course.courseId, course);
      }
      return { solvable: true, additions: [...additions.values()] };
    }
    const possiblePaths = paths.filter((path) => path.solvable);
    possiblePaths.sort((left, right) =>
      left.additions.reduce((sum, course) => sum + course.credits, 0)
      - right.additions.reduce((sum, course) => sum + course.credits, 0),
    );
    return possiblePaths[0] ?? { solvable: false, additions: [] };
  };
  for (const item of [...plannedCourses.values()]) {
    const course = courseById.get(item.courseId);
    if (!course?.prerequisiteRule) continue;
    const solution = solvePrerequisitePath(course.prerequisiteRule, course.id);
    if (!solution.solvable) continue;
    for (const prerequisiteCourse of solution.additions) {
      const existing = plannedCourses.get(prerequisiteCourse.courseId);
      if (existing) existing.prerequisiteForCourseIds = [
        ...new Set([...(existing.prerequisiteForCourseIds ?? []), ...prerequisiteCourse.prerequisiteForCourseIds]),
      ];
      else plannedCourses.set(prerequisiteCourse.courseId, prerequisiteCourse);
    }
  }

  const pending = [...plannedCourses.values()];
  const semesters = [];
  const completedBeforePlan = new Set(completed);
  const completedExternalBeforePlan = new Set(externalCoursesAlreadyCompleted);
  for (let termIndex = 0; pending.length > 0 && termIndex < 16; termIndex += 1) {
    const semesterCourses = [];
    let semesterCredits = 0;
    let foundCourse = true;
    while (foundCourse) {
      foundCourse = false;
      for (let index = 0; index < pending.length; index += 1) {
        const item = pending[index];
        if (semesterCredits + item.credits > maxCredits) continue;
        const course = courseById.get(item.courseId) ?? externalCourseById.get(item.courseId);
        const prerequisiteUser = {
          ...user,
          completedPrerequisiteCourseIds: [...completedExternalBeforePlan],
        };
        const prerequisite = coursePrerequisiteEvaluation(course, completedBeforePlan, prerequisiteUser, degreeCatalog);
        if (prerequisite.hasRule && !prerequisite.satisfied) continue;
        semesterCourses.push({
          ...item,
          prerequisites: course.prerequisiteRule
            ? [describePrerequisiteRule(course.prerequisiteRule, degreeCatalog)]
            : course.prerequisiteCourseIds ?? [],
          prerequisiteStatus: course.prerequisiteStatus ?? "not_supplied",
          needsPrerequisiteReview: item.isPrerequisiteOnly || prerequisite.unknown,
        });
        semesterCredits += item.credits;
        pending.splice(index, 1);
        foundCourse = true;
        break;
      }
    }
    if (!semesterCourses.length) break;
    semesters.push({
      name: termIndex === 0 ? startSemester : `Semester ${termIndex + 1}`,
      credits: Number(semesterCredits.toFixed(2)),
      courses: semesterCourses,
    });
    for (const item of semesterCourses) {
      if (item.isPrerequisiteOnly) completedExternalBeforePlan.add(item.courseId);
      else completedBeforePlan.add(item.courseId);
    }
  }

  const blockedCourses = pending.map((item) => {
    const course = courseById.get(item.courseId) ?? externalCourseById.get(item.courseId);
    const prerequisiteUser = {
      ...user,
      completedPrerequisiteCourseIds: [...completedExternalBeforePlan],
    };
    const prerequisite = coursePrerequisiteEvaluation(course, completedBeforePlan, prerequisiteUser, degreeCatalog);
    return {
      ...item,
      prerequisites: course.prerequisiteRule
        ? [describePrerequisiteRule(course.prerequisiteRule, degreeCatalog)]
        : course.prerequisiteCourseIds ?? [],
      unmetPrerequisites: prerequisite.reasons,
      requirementIds: item.requirementIds,
    };
  });
  for (const requirementId of new Set(blockedCourses.flatMap((item) => item.requirementIds))) {
    if (unplannedRequirements.some((item) => item.requirementId === requirementId)) continue;
    const blocked = blockedCourses.filter((item) => item.requirementIds.includes(requirementId));
    const requirement = degreeCatalog.requirements.find((item) => item.id === requirementId);
    unplannedRequirements.push({
      requirementId,
      title: requirement?.title ?? requirementId,
      remainingCredits: null,
      reason: `Prerequisites need confirmation for: ${blocked.map((item) => item.courseId).join(", ")}.`,
    });
  }
  const needsPrerequisiteReview = semesters.some((semester) =>
    semester.courses.some((course) => course.needsPrerequisiteReview),
  );
  const warnings = [];
  if (needsPrerequisiteReview) {
    warnings.push("Some scheduled courses have user-supplied or missing prerequisite data; confirm those details before relying on this sequence.");
  }
  if (blockedCourses.length) {
    warnings.push("Some required courses were left out because their known prerequisite paths are not yet satisfied.");
  }
  if (unplannedRequirements.some((item) => item.remainingCredits > 0)) {
    warnings.push("General Education and unspecified elective credits cannot be assigned to specific courses from the available dataset.");
  }
  return {
    status: warnings.length ? "provisional" : "ready_for_review",
    startSemester,
    maxCreditsPerSemester: maxCredits,
    semesters,
    blockedCourses,
    unplannedRequirements,
    warnings,
  };
}

function localAnswer(question, context) {
  const remaining = context.courses.filter((course) => !course.completed);
  const nextAvailable = remaining.find((course) =>
    course.prerequisiteStatus === "verified"
      && course.prerequisites.every((id) => context.completedCourseIds.includes(id)),
  );
  const progress = `${context.summary.completedCredits} of ${context.summary.totalCredits} catalog-credit policy credits`;
  const nextStep = nextAvailable
    ? ` The next listed course without an unmet prerequisite is ${nextAvailable.id}: ${nextAvailable.title}.`
    : remaining.length
      ? " I cannot identify a next eligible course because prerequisite information is incomplete or unverified."
      : " All courses in the supplied degree dataset are complete.";
  return `Demo planning response (AI is not configured): You have completed ${progress}.${nextStep} This is based only on the unverified user-supplied catalog excerpt and is not official BYU–Idaho advice.`;
}

export function createAssistant({ apiKey = process.env.AI_API_KEY, baseUrl = process.env.AI_BASE_URL, model = process.env.AI_MODEL } = {}) {
  return async ({ question, context }) => {
    if (!apiKey) return localAnswer(question, context);
    let response;
    try {
      response = await fetch(baseUrl || "https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
          model: model || "gpt-4o-mini",
          messages: [
            {
              role: "system",
              content: "You explain degree-planning possibilities using only the supplied structured context. The catalog excerpt is user-supplied and unverified, not official confirmed BYU–Idaho requirements. Course prerequisite data may be incomplete. Do not invent requirements, change prerequisite or progress calculations, or imply academic approval. Clearly identify the data limitation. The current question and context are the only information available; do not assume prior conversation.",
            },
            { role: "user", content: JSON.stringify({ question, degreeContext: context }) },
          ],
        }),
      });
    } catch {
      throw new AppError(502, "The configured AI provider could not be reached. Check server configuration and try again.");
    }
    if (!response.ok) {
      throw new AppError(502, "The configured AI provider returned an error. Check server configuration and try again.");
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw new AppError(502, "The configured AI provider returned an invalid response.");
    }
    const answer = result.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || !answer.trim()) {
      throw new AppError(502, "The configured AI provider did not return an answer.");
    }
    return answer.trim();
  };
}

function conversationPreview(conversation) {
  const lastMessage = conversation.messages.at(-1);
  return {
    id: conversation.id,
    title: conversation.title,
    updatedAt: conversation.updatedAt,
    preview: lastMessage?.content ?? "",
  };
}

function validateQuestion(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 2_000) {
    throw new AppError(400, "Enter a question of 1 to 2,000 characters.");
  }
  return value.trim();
}

export function createApp({ store = createStore(), answerQuestion = createAssistant() } = {}) {
  const server = createHttpServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
      const pathname = requestUrl.pathname;

      if (request.headers.origin) {
        const origin = new URL(request.headers.origin);
        if (origin.host !== request.headers.host) throw new AppError(403, "Cross-origin requests are not allowed.");
      }

      if (request.method === "GET" && pathname === "/") {
        const html = await readFile(path.join(root, "public", "index.html"));
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" });
        response.end(html);
        return;
      }
      if (request.method === "GET" && (pathname === "/app.js" || pathname === "/styles.css")) {
        const contentType = pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8";
        const file = await readFile(path.join(root, "public", pathname.slice(1)));
        response.writeHead(200, { "Content-Type": contentType, "X-Content-Type-Options": "nosniff" });
        response.end(file);
        return;
      }

      if (request.method === "POST" && (pathname === "/api/auth/register" || pathname === "/api/auth/login")) {
        const body = await readBody(request);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (pathname.endsWith("register")) {
          const name = typeof body.name === "string" ? body.name.trim() : "";
          if (name.length < 2 || name.length > 60 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 256) {
            throw new AppError(400, "Use a name of 2–60 characters, a valid email, and a password of 8–256 characters.");
          }
          const salt = randomBytes(16);
          const passwordHash = await scrypt(password, salt, 64);
          const token = randomBytes(32).toString("base64url");
          const user = await store.mutate((database) => {
            if (database.users.some((record) => record.email === email)) throw new AppError(409, "An account with that email already exists.");
            const newUser = {
              id: randomUUID(),
              name,
              email,
              salt: salt.toString("hex"),
              passwordHash: passwordHash.toString("hex"),
              completedCourseIds: [],
              courseRecords: [],
              prerequisiteInputs: {},
              completedPrerequisiteCourseIds: [],
              manualRequirementChecks: {},
              extraCoursework: [],
              plan: [],
            };
            database.users.push(newUser);
            database.sessions.push({ token, userId: newUser.id, expiresAt: Date.now() + sessionLifetimeMs });
            return safeUser(newUser);
          });
          sendJson(response, 201, { user }, { "Set-Cookie": cookieHeader(token) });
          return;
        }
        const userRecord = store.read((database) => database.users.find((record) => record.email === email));
        if (!userRecord) throw new AppError(401, "Email or password is incorrect.");
        const candidate = await scrypt(password, Buffer.from(userRecord.salt, "hex"), 64);
        if (!timingSafeEqual(candidate, Buffer.from(userRecord.passwordHash, "hex"))) {
          throw new AppError(401, "Email or password is incorrect.");
        }
        const token = randomBytes(32).toString("base64url");
        await store.mutate((database) => {
          database.sessions.push({ token, userId: userRecord.id, expiresAt: Date.now() + sessionLifetimeMs });
        });
        sendJson(response, 200, { user: safeUser(userRecord) }, { "Set-Cookie": cookieHeader(token) });
        return;
      }

      if (pathname.startsWith("/api/")) {
        const token = sessionToken(request);
        const session = token ? store.read((database) => database.sessions.find((record) => record.token === token && record.expiresAt > Date.now())) : null;
        const user = session ? store.read((database) => database.users.find((record) => record.id === session.userId)) : null;
        if (pathname === "/api/session" && request.method === "GET") {
          sendJson(response, 200, { user: user ? safeUser(user) : null });
          return;
        }
        if (!user) throw new AppError(401, "Sign in to continue.");

        if (pathname === "/api/auth/logout" && request.method === "POST") {
          if (token) await store.mutate((database) => {
            database.sessions = database.sessions.filter((record) => record.token !== token);
          });
          sendJson(response, 200, { ok: true }, { "Set-Cookie": cookieHeader("", 0) });
          return;
        }
        if (pathname === "/api/dashboard" && request.method === "GET") {
          sendJson(response, 200, { user: safeUser(user), ...dashboardFor(user) });
          return;
        }
        if (pathname === "/api/courses" && request.method === "POST") {
          const body = await readBody(request);
          const course = courses.find((item) => item.id === body.courseId);
          if (!course || typeof body.completed !== "boolean") throw new AppError(400, "Choose a valid course and completion status.");
          const passFail = body.passFail === "fail" ? "fail" : "pass";
          let recordedCredits = null;
          if (typeof course.credits === "object") {
            const minimum = course.credits.minimum;
            const maximum = course.credits.maximum;
            recordedCredits = Number(body.credits);
            if (!body.completed && recordedCredits === null) recordedCredits = null;
            if (body.completed && (!Number.isFinite(recordedCredits) || recordedCredits < minimum || recordedCredits > maximum)) {
              throw new AppError(400, `${course.id} requires ${minimum}-${maximum} recorded credits.`);
            }
          } else if (body.credits != null) {
            recordedCredits = Number(body.credits);
            if (!Number.isFinite(recordedCredits) || recordedCredits <= 0) throw new AppError(400, "Recorded credits must be a positive number.");
          }
          await store.mutate((database) => {
            const currentUser = database.users.find((record) => record.id === user.id);
            currentUser.completedCourseIds ??= [];
            currentUser.courseRecords ??= [];
            const completed = new Set(currentUser.completedCourseIds);
            if (body.completed) {
              if (passFail === "pass") {
                if (course.repeatable?.maxAttempts != null) {
                  const existingAttempt = currentUser.courseRecords.find((record) => record.courseId === course.id);
                  const attemptCount = existingAttempt?.attempts ?? 0;
                  if (attemptCount >= course.repeatable.maxAttempts) throw new AppError(409, `${course.id} has reached its maximum attempt count.`);
                }
                completed.add(course.id);
              } else {
                completed.delete(course.id);
              }
              const existingRecord = currentUser.courseRecords.find((record) => record.courseId === course.id);
              const attemptNumber = passFail === "pass"
                ? (existingRecord?.attempts ?? 0) + 1
                : (existingRecord?.attempts ?? 0);
              let nextCredits = recordedCredits ?? (typeof course.credits === "number" ? course.credits : null);
              if (course.id === "CSE399R" && course.repeatable?.maxCountedCredits != null) {
                nextCredits = Math.min(attemptNumber * (typeof course.credits === "number" ? course.credits : 0), course.repeatable.maxCountedCredits);
              }
              const nextRecord = {
                courseId: course.id,
                credits: nextCredits,
                passFail,
                attempts: attemptNumber,
                creditEligibility: "catalog_pending_verification",
                prerequisiteInputs: course.prerequisiteInputs ?? [],
              };
              currentUser.courseRecords = currentUser.courseRecords.filter((record) => record.courseId !== course.id);
              currentUser.courseRecords.push(nextRecord);
            } else {
              completed.delete(course.id);
              currentUser.courseRecords = currentUser.courseRecords.filter((record) => record.courseId !== course.id);
            }
            currentUser.completedCourseIds = [...completed];
          });
          const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
          sendJson(response, 200, dashboardFor(currentUser));
          return;
        }
        if (pathname === "/api/prerequisite-inputs" && request.method === "POST") {
          const body = await readBody(request);
          const scores = body.scores ?? {};
          const completedExternalCourses = body.completedCourses ?? [];
          if (!scores || typeof scores !== "object" || Array.isArray(scores)
              || !Array.isArray(completedExternalCourses)) {
            throw new AppError(400, "Provide prerequisite scores and completed prerequisite courses.");
          }
          const allowedScores = new Map((catalog.prerequisiteScoreInputs ?? []).map((input) => [input.id, input]));
          const normalizedScores = {};
          for (const [inputId, value] of Object.entries(scores)) {
            const definition = allowedScores.get(inputId);
            if (!definition) throw new AppError(400, `Unknown prerequisite score: ${inputId}`);
            if (value == null || value === "") continue;
            const score = Number(value);
            if (!Number.isInteger(score) || score < definition.minimum || score > definition.maximum) {
              throw new AppError(400, `${definition.label} must be a whole number from ${definition.minimum} to ${definition.maximum}.`);
            }
            normalizedScores[inputId] = score;
          }
          const allowedExternalCourses = new Set((catalog.prerequisiteOnlyCourses ?? []).map((course) => course.id));
          if (new Set(completedExternalCourses).size !== completedExternalCourses.length
              || completedExternalCourses.some((courseId) => !allowedExternalCourses.has(courseId))) {
            throw new AppError(400, "Choose only listed prerequisite courses and do not duplicate them.");
          }
          await store.mutate((database) => {
            const currentUser = database.users.find((record) => record.id === user.id);
            currentUser.prerequisiteInputs = normalizedScores;
            currentUser.completedPrerequisiteCourseIds = completedExternalCourses;
          });
          const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
          sendJson(response, 200, dashboardFor(currentUser));
          return;
        }
        if (pathname === "/api/plan/generate" && request.method === "POST") {
          const body = await readBody(request);
          const startSemester = typeof body.startSemester === "string" ? body.startSemester.trim() : "";
          const maxCredits = Number(body.maxCredits);
          const choices = body.choices ?? {};
          if (!startSemester || startSemester.length > 80) {
            throw new AppError(400, "Enter a starting semester label of 1–80 characters.");
          }
          if (!Number.isInteger(maxCredits) || maxCredits < 6 || maxCredits > 24) {
            throw new AppError(400, "Choose a whole-number semester credit limit from 6 to 24.");
          }
          if (!choices || typeof choices !== "object" || Array.isArray(choices)) {
            throw new AppError(400, "Plan choices must be an object.");
          }
          for (const [requirementId, choice] of Object.entries(choices)) {
            const requirement = requirements.find((item) => item.id === requirementId);
            const allowedChoices = requirement?.type === "chooseOne"
              ? requirement.courseIds
              : requirement?.type === "oneOfOptions"
                ? requirement.options.map((option) => option.id)
                : [];
            if (!allowedChoices.includes(choice)) {
              throw new AppError(400, `Invalid plan choice for ${requirementId}.`);
            }
          }
          sendJson(response, 200, {
            draft: generateSemesterPlan(user, { startSemester, maxCredits, choices }, catalog),
          });
          return;
        }
        if (pathname === "/api/plan" && request.method === "GET") {
          const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
          sendJson(response, 200, { plan: currentUser.plan ?? [], catalogNotice: catalog.catalog });
          return;
        }
        if (pathname === "/api/plan" && request.method === "POST") {
          const body = await readBody(request);
          if (!Array.isArray(body.semesters)) throw new AppError(400, "Plan must contain a semesters array.");
          if (body.semesters.length > 16) throw new AppError(400, "A plan cannot contain more than 16 semesters.");
          const normalized = [];
          for (const semester of body.semesters) {
            if (!semester || typeof semester.name !== "string" || semester.name.trim().length === 0 || semester.name.length > 80) {
              throw new AppError(400, "Each semester requires a name of 1–80 characters.");
            }
            if (!Array.isArray(semester.courseIds) || semester.courseIds.length > 30) {
              throw new AppError(400, "Each semester must contain a courseIds array of at most 30 courses.");
            }
            const courseIds = [];
            for (const courseId of semester.courseIds) {
              const isDegreeCourse = courses.some((course) => course.id === courseId);
              const isPrerequisiteOnlyCourse = (catalog.prerequisiteOnlyCourses ?? [])
                .some((course) => course.id === courseId);
              if (!isDegreeCourse && !isPrerequisiteOnlyCourse) throw new AppError(400, `Unknown course in plan: ${courseId}`);
              if (!courseIds.includes(courseId)) courseIds.push(courseId);
            }
            const requestedCredits = semester.courseCredits ?? {};
            if (!requestedCredits || typeof requestedCredits !== "object" || Array.isArray(requestedCredits)) {
              throw new AppError(400, `Semester ${semester.name} has invalid course credits.`);
            }
            const courseCredits = {};
            for (const [courseId, value] of Object.entries(requestedCredits)) {
              const course = courses.find((item) => item.id === courseId)
                ?? (catalog.prerequisiteOnlyCourses ?? []).find((item) => item.id === courseId);
              const credits = Number(value);
              if (!courseIds.includes(courseId) || !Number.isFinite(credits) || credits <= 0) {
                throw new AppError(400, `Invalid planned credits for ${courseId}.`);
              }
              if (typeof course.credits === "number" && credits !== course.credits) {
                throw new AppError(400, `${courseId} must be planned for ${course.credits} credits.`);
              }
              if (course.credits && typeof course.credits === "object"
                  && (credits < course.credits.minimum || credits > course.credits.maximum)) {
                throw new AppError(400, `${courseId} must be planned between ${course.credits.minimum} and ${course.credits.maximum} credits.`);
              }
              courseCredits[courseId] = credits;
            }
            for (const courseId of courseIds) {
              const course = courses.find((item) => item.id === courseId)
                ?? (catalog.prerequisiteOnlyCourses ?? []).find((item) => item.id === courseId);
              if (courseCredits[courseId] == null) {
                if (typeof course.credits === "number") courseCredits[courseId] = course.credits;
                else if (course.credits && typeof course.credits === "object") courseCredits[courseId] = course.credits.minimum;
                else throw new AppError(400, `Planned credits are not supplied for ${courseId}.`);
              }
            }
            normalized.push({ name: semester.name.trim(), courseIds, courseCredits });
          }
          await store.mutate((database) => {
            const currentUser = database.users.find((record) => record.id === user.id);
            currentUser.plan = normalized;
          });
          sendJson(response, 200, { plan: normalized });
          return;
        }
        if (pathname === "/api/manual-checks" && request.method === "POST") {
          const body = await readBody(request);
          if (!body.checks || typeof body.checks !== "object" || Array.isArray(body.checks)) {
            throw new AppError(400, "Manual checks must be an object.");
          }
          const allowedIds = new Set(requirements.flatMap((requirement) =>
            (requirement.items ?? []).map((item) => item.id),
          ));
          for (const [checkId, checked] of Object.entries(body.checks)) {
            if (!allowedIds.has(checkId) || typeof checked !== "boolean") {
              throw new AppError(400, "Manual check is unknown or has an invalid value.");
            }
          }
          await store.mutate((database) => {
            const currentUser = database.users.find((record) => record.id === user.id);
            currentUser.manualRequirementChecks = body.checks;
          });
          const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
          sendJson(response, 200, dashboardFor(currentUser));
          return;
        }
        if (pathname === "/api/extra-coursework" && request.method === "POST") {
          const body = await readBody(request);
          if (!Array.isArray(body.courses) || body.courses.length > 100) {
            throw new AppError(400, "Extra coursework must be an array of at most 100 entries.");
          }
          const creditPoolRequirementIds = new Set(requirements
            .filter((requirement) => requirement.creditSource === "student_confirmed_extra_coursework")
            .map((requirement) => requirement.id));
          const normalized = body.courses.map((course) => {
            if (!course || typeof course.title !== "string" || course.title.trim().length === 0 || course.title.length > 120) {
              throw new AppError(400, "Each extra course requires a title of 1–120 characters.");
            }
            const credits = Number(course.credits);
            if (!Number.isFinite(credits) || credits <= 0 || credits > 20) {
              throw new AppError(400, "Extra-course credits must be greater than zero and at most 20.");
            }
            const requirementCredits = course.requirementCredits ?? {};
            if (!requirementCredits || typeof requirementCredits !== "object" || Array.isArray(requirementCredits)) {
              throw new AppError(400, "Requirement credit allocations must be an object.");
            }
            let allocatedCredits = 0;
            for (const [requirementId, amount] of Object.entries(requirementCredits)) {
              if (!creditPoolRequirementIds.has(requirementId) || !Number.isFinite(amount) || amount < 0) {
                throw new AppError(400, "Requirement credit allocations contain an unsupported requirement or invalid amount.");
              }
              allocatedCredits += amount;
            }
            if (allocatedCredits > credits) {
              throw new AppError(400, "Allocated requirement credits cannot exceed the extra course's total credits.");
            }
            return {
              id: typeof course.id === "string" && course.id.trim() ? course.id.trim().slice(0, 100) : randomUUID(),
              title: course.title.trim(),
              credits,
              creditEligibility: "student_confirmed",
              requirementCredits,
            };
          });
          await store.mutate((database) => {
            const currentUser = database.users.find((record) => record.id === user.id);
            currentUser.extraCoursework = normalized;
          });
          const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
          sendJson(response, 200, dashboardFor(currentUser));
          return;
        }
        if (pathname === "/api/conversations" && request.method === "GET") {
          const list = store.read((database) => database.conversations
            .filter((conversation) => conversation.userId === user.id)
            .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
            .map(conversationPreview));
          sendJson(response, 200, { conversations: list });
          return;
        }
        if (pathname === "/api/conversations" && request.method === "POST") {
          const body = await readBody(request);
          const question = validateQuestion(body.question);
          const context = assistantContextFor(user);
          const answer = await answerQuestion({ question, context });
          const now = new Date().toISOString();
          const conversation = {
            id: randomUUID(),
            userId: user.id,
            title: question.slice(0, 72),
            createdAt: now,
            updatedAt: now,
            messages: [
              { id: randomUUID(), role: "user", content: question, createdAt: now },
              { id: randomUUID(), role: "assistant", content: answer, createdAt: new Date().toISOString() },
            ],
          };
          await store.mutate((database) => database.conversations.push(conversation));
          sendJson(response, 201, { conversation });
          return;
        }
        const conversationMatch = pathname.match(/^\/api\/conversations\/([0-9a-f-]+)(?:\/messages)?$/i);
        if (conversationMatch) {
          const conversationId = conversationMatch[1];
          const isMessagesRoute = pathname.endsWith("/messages");
          const ownedConversation = store.read((database) => database.conversations.find((item) => item.id === conversationId && item.userId === user.id));
          if (!ownedConversation) throw new AppError(404, "Conversation not found.");
          if (request.method === "GET" && !isMessagesRoute) {
            sendJson(response, 200, { conversation: ownedConversation });
            return;
          }
          if (request.method === "DELETE" && !isMessagesRoute) {
            await store.mutate((database) => {
              database.conversations = database.conversations.filter((item) => !(item.id === conversationId && item.userId === user.id));
            });
            sendJson(response, 200, { ok: true });
            return;
          }
          if (request.method === "POST" && isMessagesRoute) {
            const body = await readBody(request);
            const question = validateQuestion(body.question);
            const currentUser = store.read((database) => database.users.find((record) => record.id === user.id));
            const context = assistantContextFor(currentUser);
            const answer = await answerQuestion({ question, context });
            const userMessage = { id: randomUUID(), role: "user", content: question, createdAt: new Date().toISOString() };
            const assistantMessage = { id: randomUUID(), role: "assistant", content: answer, createdAt: new Date().toISOString() };
            const updated = await store.mutate((database) => {
              const conversation = database.conversations.find((item) => item.id === conversationId && item.userId === user.id);
              if (!conversation) throw new AppError(404, "Conversation not found.");
              conversation.messages.push(userMessage, assistantMessage);
              conversation.updatedAt = assistantMessage.createdAt;
              return conversation;
            });
            sendJson(response, 200, { conversation: updated });
            return;
          }
        }
      }
      sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof AppError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error(error);
      sendJson(response, 500, { error: "An unexpected server error occurred." });
    }
  });
  return server;
}

async function start() {
  const store = createStore();
  await store.init();
  const server = createApp({ store });
  const port = Number(process.env.PORT || 3000);
  server.listen(port, "127.0.0.1", () => console.log(`DegreePath AI is running at http://localhost:${port}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch((error) => {
    console.error("Unable to start DegreePath AI:", error);
    process.exitCode = 1;
  });
}
