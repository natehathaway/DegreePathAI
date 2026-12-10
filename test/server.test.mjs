import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  createApp,
  createAssistant,
  createStore,
  calculateUniqueCreditTotal,
  evaluateRequirement,
  generateSemesterPlan,
  loadCatalog,
} from "../server.mjs";

let directory;
let server;
let baseUrl;
let store;
const assistantCalls = [];

async function register(name, email) {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "demo-password-123" }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  return { cookie, user: (await response.json()).user };
}

async function request(pathname, cookie, options = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...options.headers,
    },
  });
}

before(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "degreepath-test-"));
  store = createStore(path.join(directory, "degreepath.json"));
  await store.init();
  server = createApp({
    store,
    answerQuestion: async (call) => {
      assistantCalls.push(call);
      return `Answer for: ${call.question}`;
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true });
});

test("course completion updates 2026-2027 program requirements and persists progress", async () => {
  const { cookie } = await register("Ada Demo", "ada@example.test");
  for (const courseId of ["CSE111", "CSE300"]) {
    const response = await request("/api/courses", cookie, {
      method: "POST",
      body: JSON.stringify({ courseId, completed: true }),
    });
    assert.equal(response.status, 200);
  }
  const dashboard = await request("/api/dashboard", cookie);
  const data = await dashboard.json();
  assert.equal(data.summary.completedCredits, 3);
  assert.equal(data.summary.totalCredits, 120);
  assert.equal(data.requirements.find((item) => item.id === "first-year-core").status, "blocked");
  assert.equal(data.requirements.find((item) => item.id === "core-courses").status, "blocked");
  assert.ok(data.requirementsByCategory.some((group) => group.category === "Major"));
  assert.equal(data.catalog.catalogYear, "2026-2027");
  const reloadedStore = createStore(path.join(directory, "degreepath.json"));
  await reloadedStore.init();
  assert.deepEqual(
    reloadedStore.read((database) => database.users.find((user) => user.email === "ada@example.test").completedCourseIds),
    ["CSE111", "CSE300"],
  );
});

test("requirement status covers every rule type, prerequisites, and pass/fail", () => {
  const degreeCatalog = {
    courses: [
      { id: "PRE", credits: 3, prerequisiteCourseIds: [] },
      { id: "A", credits: 3, prerequisiteCourseIds: ["PRE"] },
      { id: "B", credits: 3, prerequisiteCourseIds: [] },
    ],
  };
  const requirement = (id, type, courseIds, additional = {}) => ({
    id,
    title: id,
    category: "Major",
    type,
    courseIds,
    ...additional,
  });
  const rules = [
    { type: "all", courseIds: ["A", "B"] },
    { type: "chooseOne", courseIds: ["A"] },
    { type: "chooseN", courseIds: ["A", "B"], choose: 2 },
    { type: "atLeastCredits", courseIds: ["A", "B"], minimumCredits: 6 },
    { type: "manualChecklist", courseIds: [], items: [{ id: "first" }, { id: "second" }] },
  ];
  const evaluate = (rule, completedIds = [], records = [], checks = {}) => {
    const recordMap = new Map(records.map((record) => [record.courseId, record]));
    const passingIds = completedIds.filter((courseId) => recordMap.get(courseId)?.passFail !== "fail");
    return evaluateRequirement(rule, new Set(passingIds), recordMap, checks, degreeCatalog);
  };
  const states = {
    complete: {
      all: { completed: ["PRE", "A", "B"] },
      chooseOne: { completed: ["PRE", "A"] },
      chooseN: { completed: ["PRE", "A", "B"] },
      atLeastCredits: { completed: ["PRE", "A", "B"] },
      manualChecklist: { checks: { first: true, second: true } },
    },
    incomplete: {
      all: { completed: ["PRE", "B"] },
      chooseOne: { completed: ["PRE"] },
      chooseN: { completed: ["PRE"] },
      atLeastCredits: { completed: ["PRE", "B"] },
      manualChecklist: { checks: { first: true } },
    },
    blocked: {
      all: { completed: [] },
      chooseOne: { completed: [] },
      chooseN: { completed: [] },
      atLeastCredits: { completed: [] },
    },
    passFail: {
      all: { completed: ["PRE", "A", "B"], failed: ["B"] },
      chooseOne: { completed: ["PRE", "A"], failed: ["A"] },
      chooseN: { completed: ["PRE", "A", "B"], failed: ["B"] },
      atLeastCredits: { completed: ["B"], failed: ["B"] },
      manualChecklist: { checks: { first: true, second: true }, failed: ["B"] },
    },
  };
  const expectedPassFailCounts = { all: 1, chooseOne: 0, chooseN: 1, atLeastCredits: 0 };
  const expectedPassFailStatuses = {
    all: "incomplete",
    chooseOne: "incomplete",
    chooseN: "incomplete",
    atLeastCredits: "blocked",
    manualChecklist: "complete",
  };

  for (const ruleData of rules) {
    const rule = requirement(ruleData.type, ruleData.type, ruleData.courseIds, ruleData);
    for (const expectedStatus of ["complete", "incomplete"]) {
      const state = states[expectedStatus][ruleData.type];
      const result = evaluate(rule, state.completed, [], state.checks);
      assert.equal(result.status, expectedStatus, `${ruleData.type} should be ${expectedStatus}`);
      assert.equal(result.complete, expectedStatus === "complete");
    }

    const blockedState = states.blocked[ruleData.type];
    if (blockedState) {
      const result = evaluate(rule, blockedState.completed);
      assert.equal(result.status, "blocked", `${ruleData.type} should be blocked when no eligible path remains`);
      assert.equal(result.complete, false);
    } else {
      assert.notEqual(evaluate(rule).status, "blocked", "manual checklist status is based on student-confirmed checks");
    }

    const passFailState = states.passFail[ruleData.type];
    const failedResult = evaluate(
      rule,
      passFailState.completed,
      (passFailState.failed ?? []).map((courseId) => ({ courseId, passFail: "fail" })),
      passFailState.checks,
    );
    assert.equal(failedResult.status, expectedPassFailStatuses[ruleData.type]);
    if (ruleData.type === "manualChecklist") {
      assert.equal(failedResult.status, "complete", "course grades do not affect manual checklist confirmations");
    } else {
      assert.notEqual(failedResult.status, "complete", `${ruleData.type} must not count failed coursework`);
      assert.equal(failedResult.completedCount, expectedPassFailCounts[ruleData.type]);
      if (ruleData.type === "atLeastCredits") assert.equal(failedResult.countedCredits, 0);
    }
  }

  const blockedAll = evaluate(requirement("all-blocked", "all", ["A", "B"]));
  assert.deepEqual(blockedAll.unmetPrerequisites, ["Complete PRE"]);
});

test("conversation messages are ordered, persist, and remain private to their owner", async () => {
  const owner = await register("Grace Demo", "grace@example.test");
  const other = await register("Lin Demo", "lin@example.test");
  const created = await request("/api/conversations", owner.cookie, {
    method: "POST",
    body: JSON.stringify({ question: "What sample course is next?" }),
  });
  assert.equal(created.status, 201);
  const conversation = (await created.json()).conversation;
  assert.deepEqual(conversation.messages.map((message) => message.role), ["user", "assistant"]);

  const added = await request(`/api/conversations/${conversation.id}/messages`, owner.cookie, {
    method: "POST",
    body: JSON.stringify({ question: "And after that?" }),
  });
  assert.equal(added.status, 200);
  const updated = (await added.json()).conversation;
  assert.deepEqual(updated.messages.map((message) => message.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(assistantCalls.at(-1).question, "And after that?");
  assert.equal("messages" in assistantCalls.at(-1).context, false);
  const reopened = await request(`/api/conversations/${conversation.id}`, owner.cookie);
  assert.deepEqual((await reopened.json()).conversation.messages, updated.messages);

  const hidden = await request(`/api/conversations/${conversation.id}`, other.cookie);
  assert.equal(hidden.status, 404);
  const forbiddenDelete = await request(`/api/conversations/${conversation.id}`, other.cookie, { method: "DELETE" });
  assert.equal(forbiddenDelete.status, 404);
  const list = await request("/api/conversations", other.cookie);
  assert.deepEqual((await list.json()).conversations, []);
  const deleted = await request(`/api/conversations/${conversation.id}`, owner.cookie, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  const reloadedStore = createStore(path.join(directory, "degreepath.json"));
  await reloadedStore.init();
  assert.equal(reloadedStore.read((database) => database.conversations.some((item) => item.id === conversation.id)), false);
});

test("new conversations pass only the current question and current structured context", async () => {
  const { cookie } = await register("Katherine Demo", "katherine@example.test");
  await request("/api/prerequisite-inputs", cookie, {
    method: "POST",
    body: JSON.stringify({ scores: { lucTestScore: 110 }, completedCourses: ["MATH109"] }),
  });
  const response = await request("/api/conversations", cookie, {
    method: "POST",
    body: JSON.stringify({ question: "Start fresh" }),
  });
  assert.equal(response.status, 201);
  const call = assistantCalls.at(-1);
  assert.equal(call.question, "Start fresh");
  assert.equal(Array.isArray(call.context.courses), true);
  assert.equal(Array.isArray(call.context.requirements), true);
  assert.equal("messages" in call.context, false);
  assert.equal("email" in call.context, false);
  assert.equal("prerequisiteInputs" in call.context, false);
  assert.equal("completedPrerequisiteCourseIds" in call.context, false);
});

test("unconfigured assistant labels its local response as a demo", async () => {
  const answer = createAssistant({ apiKey: "" });
  const response = await answer({
    question: "What is next?",
    context: {
      courses: [
        { id: "CSE 101", title: "Introduction to Computing", completed: false, prerequisites: [], prerequisiteStatus: "verified" },
      ],
      summary: { completedCredits: 0, totalCredits: 12 },
      completedCourseIds: [],
    },
  });
  assert.match(response, /Demo planning response \(AI is not configured\)/);
  assert.match(response, /CSE 101/);
});

test("sign-in restores the account session and sign-out revokes it", async () => {
  const account = await register("Margaret Demo", "margaret@example.test");
  const login = await request("/api/auth/login", null, {
    method: "POST",
    body: JSON.stringify({ email: " MARGARET@example.test ", password: "demo-password-123" }),
  });
  assert.equal(login.status, 200);
  const sessionCookie = login.headers.get("set-cookie").split(";")[0];
  const session = await request("/api/session", sessionCookie);
  assert.equal((await session.json()).user.id, account.user.id);

  const logout = await request("/api/auth/logout", sessionCookie, { method: "POST", body: "{}" });
  assert.equal(logout.status, 200);
  const revoked = await request("/api/dashboard", sessionCookie);
  assert.equal(revoked.status, 401);
});

test("serves the application and static browser assets", async () => {
  const [page, script, stylesheet] = await Promise.all([
    request("/", null),
    request("/app.js", null),
    request("/styles.css", null),
  ]);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  const html = await page.text();
  assert.match(html, /Unverified catalog excerpt/);
  assert.match(html, /extra-course-form/);
  assert.match(html, /Credits allocated to General Education/);
  assert.match(html, /Credits allocated to unspecified electives/);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.match(stylesheet.headers.get("content-type"), /text\/css/);
});

test("2026-2027 catalog includes supplied program requirements and course data", () => {
  const catalog = loadCatalog();
  assert.equal(catalog.catalog.catalogYear, "2026-2027");
  assert.equal(catalog.catalog.catalogYearStatus, "identified_in_user_supplied_excerpt");
  assert.equal(catalog.catalog.verificationStatus, "user_supplied_unverified");
  assert.equal(catalog.graduationCreditPolicy.minimumCredits, 120);
  assert.equal(catalog.courses.find((course) => course.id === "CSE399R").repeatable.maxAttempts, 3);
  assert.equal(catalog.courses.find((course) => course.id === "CSE399R").repeatable.maxCountedCredits, 6);
  assert.equal(catalog.courses.find((course) => course.id === "CSE399R").credits, 2);
  assert.deepEqual(
    catalog.courses.find((course) => course.id === "CSE398").credits,
    { minimum: 1, maximum: 4 },
  );
  assert.equal(catalog.courses.find((course) => course.id === "CSE498R").repeatable.maxCountedCredits, 4);
  assert.equal(catalog.courses.length, 30);
  assert.equal(catalog.courses.some((course) => ["CSE390R", "WDD235", "CSE372", "CSE374"].includes(course.id)), false);
  assert.equal(catalog.courses.find((course) => course.id === "CSE490R").credits, 3);
  assert.equal(catalog.courses.find((course) => course.id === "CSE490R").sourceUrl,
    "https://www.byui.edu/catalog/#/courses/view/65202e6934c03e33b913b027");
  const firstYear = catalog.requirements.find((requirement) => requirement.id === "first-year-core");
  assert.equal(firstYear.minimumCredits, 14);
  assert.equal(firstYear.courseIds.reduce((sum, id) => sum + catalog.courses.find((course) => course.id === id).credits, 0), 14);
  const core = catalog.requirements.find((requirement) => requirement.id === "core-courses");
  assert.equal(core.courseIds.length, 13);
  assert.equal(core.minimumCredits, 31);
  const courseById = new Map(catalog.courses.map((course) => [course.id, course]));
  assert.equal(core.courseIds.reduce((sum, id) => sum + courseById.get(id).credits, 0), 31);
  assert.equal(catalog.requirements.find((requirement) => requirement.id === "general-education-credits").minimumCredits, 39);
  assert.equal(catalog.requirements.find((requirement) => requirement.id === "unspecified-electives").minimumCredits, 23);
  const categoryMinimums = catalog.requirements.reduce((sum, requirement) => {
    if (requirement.minimumCredits != null) return sum + requirement.minimumCredits;
    if (requirement.type === "chooseOne") {
      return sum + courseById.get(requirement.courseIds[0]).credits;
    }
    if (requirement.type === "oneOfOptions") {
      return sum + Math.min(...requirement.options.map((option) =>
        option.minimumCredits ?? option.courseIds.reduce((credits, id) => credits + courseById.get(id).credits, 0),
      ));
    }
    return sum;
  }, 0);
  assert.equal(categoryMinimums, 120);
  const experientialRule = catalog.requirements.find((requirement) => requirement.id === "experiential-learning");
  const noRecords = new Map();
  const noProgress = evaluateRequirement(experientialRule, new Set(["CSE397"]), noRecords, {}, catalog);
  assert.equal(noProgress.status, "complete");
  assert.equal(noProgress.selectedOption, "option-b");
  assert.equal(noProgress.options.find((option) => option.id === "option-a").complete, false);
});

test("alternative, credit-minimum, repeatable, GE, and elective requirements calculate deterministically", () => {
  const catalog = loadCatalog();
  const records = [
    { courseId: "CSE398", credits: 4, passFail: "pass" },
    { courseId: "CSE399R", credits: 6, passFail: "pass", attempts: 3 },
    { courseId: "CSE450", credits: 3, passFail: "pass" },
    { courseId: "DS460", credits: 3, passFail: "pass" },
  ];
  const user = {
    completedCourseIds: ["CSE398", "CSE399R", "CSE450", "DS460"],
    courseRecords: records,
    extraCoursework: [{
      id: "extra-1",
      title: "Student-confirmed university course",
      credits: 4,
      creditEligibility: "student_confirmed",
      requirementCredits: { "general-education-credits": 2, "unspecified-electives": 2 },
    }],
  };
  const recordMap = new Map(records.map((record) => [record.courseId, record]));
  const experiential = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "experiential-learning"),
    new Set(user.completedCourseIds),
    recordMap,
    {},
    catalog,
    user,
  );
  assert.equal(experiential.complete, true);
  assert.equal(experiential.selectedOption, "option-a");
  const advanced = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "advanced-topics"),
    new Set(user.completedCourseIds),
    recordMap,
    {},
    catalog,
    user,
  );
  assert.equal(advanced.status, "complete");
  const ge = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "general-education-credits"),
    new Set(),
    recordMap,
    {},
    catalog,
    user,
  );
  assert.equal(ge.status, "incomplete");
  assert.equal(ge.completedCount, 2);
  const electives = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "unspecified-electives"),
    new Set(),
    recordMap,
    {},
    catalog,
    user,
  );
  assert.equal(electives.completedCount, 2);
  assert.equal(calculateUniqueCreditTotal(user, catalog), 20);
});

test("CSE398 experiential option requires at least 3 counted credits", () => {
  const catalog = loadCatalog();
  const requirement = catalog.requirements.find((item) => item.id === "experiential-learning");
  for (const credits of [1, 2]) {
    const records = new Map([["CSE398", { courseId: "CSE398", credits, passFail: "pass" }]]);
    const status = evaluateRequirement(requirement, new Set(["CSE398"]), records, {}, catalog);
    assert.equal(status.status, "incomplete", `${credits} CSE398 credits must not satisfy Option A`);
    assert.equal(status.countedCredits, credits);
    assert.equal(status.totalCount, 3);
  }
  for (const credits of [3, 4]) {
    const qualifyingOption = evaluateRequirement(
      requirement,
      new Set(["CSE398"]),
      new Map([["CSE398", { courseId: "CSE398", credits, passFail: "pass" }]]),
      {},
      catalog,
    );
    assert.equal(qualifyingOption.status, "complete", `${credits} CSE398 credits should satisfy Option A`);
    assert.equal(qualifyingOption.selectedOption, "option-a");
  }
  const failedOption = evaluateRequirement(
    requirement,
    new Set(),
    new Map([["CSE398", { courseId: "CSE398", credits: 3, passFail: "fail" }]]),
    {},
    catalog,
  );
  assert.notEqual(failedOption.status, "complete");
});

test("generated semester drafts follow known prerequisites and report unscheduled requirement gaps", () => {
  const catalog = loadCatalog();
  const student = {
    completedCourseIds: [],
    courseRecords: [],
    prerequisiteInputs: {},
    completedPrerequisiteCourseIds: [],
  };
  const draft = generateSemesterPlan(student, {
    startSemester: "Fall 2027",
    maxCredits: 15,
    choices: {
      "math-choice": "MATH112X",
      "experiential-learning": "option-b",
    },
  }, catalog);
  const termFor = (courseId) => draft.semesters.findIndex((semester) =>
    semester.courses.some((course) => course.courseId === courseId),
  );
  assert.equal(draft.status, "provisional");
  assert.equal(draft.semesters[0].name, "Fall 2027");
  assert.ok(draft.semesters.every((semester) => semester.credits <= 15));
  assert.ok(termFor("CSE110") < termFor("CSE111"));
  assert.ok(termFor("CSE111") < termFor("CSE210"));
  assert.ok(termFor("CSE210") < termFor("CSE212"));
  assert.ok(termFor("CSE210") < termFor("CSE280"));
  assert.ok(termFor("WDD130") < termFor("WDD131"));
  assert.ok(termFor("WDD130") < termFor("CSE199R"));
  const mathSupportTerm = termFor("MATH109");
  assert.ok(mathSupportTerm >= 0);
  assert.ok(mathSupportTerm < termFor("MATH112X"));
  assert.ok(draft.semesters[mathSupportTerm].courses
    .some((course) => course.courseId === "MATH109" && course.isPrerequisiteOnly));
  assert.ok(draft.unplannedRequirements.some((item) =>
    item.requirementId === "general-education-credits" && item.remainingCredits === 39,
  ));
  assert.ok(draft.unplannedRequirements.some((item) =>
    item.requirementId === "unspecified-electives" && item.remainingCredits === 23,
  ));
  assert.ok(draft.semesters.flatMap((semester) => semester.courses)
    .filter((course) => course.courseId === "CSE450" || course.courseId === "CSE481")
    .every((course) => course.requirementIds.includes("advanced-topics")));

  const scoreEligible = generateSemesterPlan({
    ...student,
    prerequisiteInputs: { actScore: 27 },
  }, {
    startSemester: "Winter 2028",
    maxCredits: 15,
    choices: { "math-choice": "MATH112X", "experiential-learning": "option-b" },
  }, catalog);
  assert.ok(scoreEligible.semesters.some((semester) =>
    semester.courses.some((course) => course.courseId === "MATH112X"),
  ));

  const courseEligible = generateSemesterPlan({
    ...student,
    completedPrerequisiteCourseIds: ["MATH109", "CHEM105"],
  }, {
    startSemester: "Winter 2028",
    maxCredits: 15,
    choices: { "math-choice": "MATH119", "experiential-learning": "option-b" },
  }, catalog);
  assert.ok(courseEligible.semesters.some((semester) =>
    semester.courses.some((course) => course.courseId === "MATH119"),
  ));
  assert.equal(courseEligible.semesters.flatMap((semester) => semester.courses)
    .some((course) => course.courseId === "MATH112X"), false);
});

test("prerequisite inputs are account-scoped and generated plans save through the existing plan flow", async () => {
  const student = await register("Plan Demo", "plan-demo@example.test");
  const savedInputs = await request("/api/prerequisite-inputs", student.cookie, {
    method: "POST",
    body: JSON.stringify({ scores: { lucTestScore: 110 }, completedCourses: ["MATH109"] }),
  });
  assert.equal(savedInputs.status, 200);
  const dashboard = await savedInputs.json();
  assert.equal(dashboard.prerequisiteInputs.lucTestScore, 110);
  assert.deepEqual(dashboard.completedPrerequisiteCourseIds, ["MATH109"]);

  const invalidInput = await request("/api/prerequisite-inputs", student.cookie, {
    method: "POST",
    body: JSON.stringify({ scores: { actScore: 40 }, completedCourses: [] }),
  });
  assert.equal(invalidInput.status, 400);

  const generated = await request("/api/plan/generate", student.cookie, {
    method: "POST",
    body: JSON.stringify({
      startSemester: "Winter 2028",
      maxCredits: 15,
      choices: { "math-choice": "MATH112X", "experiential-learning": "option-b" },
    }),
  });
  assert.equal(generated.status, 200);
  const draft = (await generated.json()).draft;
  assert.ok(draft.semesters.some((semester) =>
    semester.courses.some((course) => course.courseId === "CSE111"),
  ));
  assert.ok(draft.semesters.flatMap((semester) => semester.courses)
    .filter((course) => course.courseId === "CSE111")
    .every((course) => course.needsPrerequisiteReview));
  const persisted = await request("/api/plan", student.cookie, {
    method: "POST",
    body: JSON.stringify({
      semesters: draft.semesters.map((semester) => ({
        name: semester.name,
        courseIds: semester.courses.map((course) => course.courseId),
      })),
    }),
  });
  assert.equal(persisted.status, 200);
  const restored = await request("/api/plan", student.cookie);
  assert.equal((await restored.json()).plan.length, draft.semesters.length);

  await request("/api/prerequisite-inputs", student.cookie, {
    method: "POST",
    body: JSON.stringify({ scores: { lucTestScore: null }, completedCourses: [] }),
  });
  const prerequisiteDraftResponse = await request("/api/plan/generate", student.cookie, {
    method: "POST",
    body: JSON.stringify({
      startSemester: "Next draft",
      maxCredits: 15,
      choices: { "math-choice": "MATH112X", "experiential-learning": "option-b" },
    }),
  });
  const prerequisiteDraft = (await prerequisiteDraftResponse.json()).draft;
  assert.ok(prerequisiteDraft.semesters.some((semester) =>
    semester.courses.some((course) => course.courseId === "MATH109" && course.isPrerequisiteOnly),
  ));
  await request("/api/plan", student.cookie, {
    method: "POST",
    body: JSON.stringify({
      semesters: prerequisiteDraft.semesters.map((semester) => ({
        name: semester.name,
        courseIds: semester.courses.map((course) => course.courseId),
        courseCredits: Object.fromEntries(semester.courses.map((course) => [course.courseId, course.credits])),
      })),
    }),
  });
  const prerequisitePlan = await request("/api/plan", student.cookie);
  const savedPrerequisite = (await prerequisitePlan.json()).plan
    .flatMap((semester) => semester.courseIds.map((courseId) => ({
      courseId,
      credits: semester.courseCredits[courseId],
    })))
    .find((course) => course.courseId === "MATH109");
  assert.deepEqual(savedPrerequisite, { courseId: "MATH109", credits: 5 });

  const other = await register("Other Student", "other-plan@example.test");
  const otherDashboard = await request("/api/dashboard", other.cookie);
  const otherData = await otherDashboard.json();
  assert.deepEqual(otherData.prerequisiteInputs, {});
  assert.deepEqual(otherData.completedPrerequisiteCourseIds, []);
});

test("semester plans, variable credits, repeatables, and extra requirement-credit allocations persist", async () => {
  const { cookie } = await register("Ada Plan", "ada-plan@example.test");

  const internship = await request("/api/courses", cookie, {
    method: "POST",
    body: JSON.stringify({ courseId: "CSE398", completed: true, credits: 4, passFail: "pass" }),
  });
  assert.equal(internship.status, 200);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const product = await request("/api/courses", cookie, {
      method: "POST",
      body: JSON.stringify({ courseId: "CSE399R", completed: true, passFail: "pass" }),
    });
    assert.equal(product.status, 200);
  }
  const fourthAttempt = await request("/api/courses", cookie, {
    method: "POST",
    body: JSON.stringify({ courseId: "CSE399R", completed: true, passFail: "pass" }),
  });
  assert.equal(fourthAttempt.status, 409);

  const extra = await request("/api/extra-coursework", cookie, {
    method: "POST",
    body: JSON.stringify({
      courses: [{
        id: "extra-1",
        title: "Student-confirmed elective",
        credits: 4,
        requirementCredits: { "general-education-credits": 1, "unspecified-electives": 2 },
      }],
    }),
  });
  assert.equal(extra.status, 200);
  const extraData = await extra.json();
  assert.equal(extraData.summary.completedCredits, 14);
  assert.equal(extraData.requirements.find((item) => item.id === "general-education-credits").completedCount, 1);
  assert.equal(extraData.requirements.find((item) => item.id === "unspecified-electives").completedCount, 2);

  const overAllocated = await request("/api/extra-coursework", cookie, {
    method: "POST",
    body: JSON.stringify({
      courses: [{
        title: "Over-allocated course",
        credits: 2,
        requirementCredits: { "general-education-credits": 2, "unspecified-electives": 1 },
      }],
    }),
  });
  assert.equal(overAllocated.status, 400);

  const plan = await request("/api/plan", cookie, {
    method: "POST",
    body: JSON.stringify({
      semesters: [{ name: "Fall 2026", courseIds: ["CSE397", "CSE450"] }],
    }),
  });
  assert.equal(plan.status, 200);
  const savedPlan = await request("/api/plan", cookie);
  assert.deepEqual((await savedPlan.json()).plan, [{
    name: "Fall 2026",
    courseIds: ["CSE397", "CSE450"],
    courseCredits: { CSE397: 3, CSE450: 3 },
  }]);
});

test("student data routes require authentication and reject cross-account access", async () => {
  const owner = await register("Ownership Owner", "owner@example.test");
  const other = await register("Ownership Other", "other@example.test");

  const protectedRoutes = [
    ["/api/dashboard", "GET"],
    ["/api/courses", "POST"],
    ["/api/plan", "GET"],
    ["/api/plan", "POST"],
    ["/api/plan/generate", "POST"],
    ["/api/prerequisite-inputs", "POST"],
    ["/api/manual-checks", "POST"],
    ["/api/extra-coursework", "POST"],
    ["/api/conversations", "GET"],
  ];
  for (const [pathname, method] of protectedRoutes) {
    const response = await request(pathname, null, {
      method,
      body: method === "GET" ? undefined : "{}",
    });
    assert.equal(response.status, 401, `${method} ${pathname} should require authentication`);
  }

  const ownerCourse = await request("/api/courses", owner.cookie, {
    method: "POST",
    body: JSON.stringify({ courseId: "CSE397", completed: true, credits: 3, passFail: "pass" }),
  });
  assert.equal(ownerCourse.status, 200);

  const ownerPlan = await request("/api/plan", owner.cookie, {
    method: "POST",
    body: JSON.stringify({ semesters: [{ name: "Fall 2026", courseIds: ["CSE397"] }] }),
  });
  assert.equal(ownerPlan.status, 200);

  const ownerExtra = await request("/api/extra-coursework", owner.cookie, {
    method: "POST",
    body: JSON.stringify({
      courses: [{
        id: "owner-extra",
        title: "Owner university course",
        credits: 3,
        requirementCredits: { "general-education-credits": 2 },
      }],
    }),
  });
  assert.equal(ownerExtra.status, 200);

  const ownerConversation = await request("/api/conversations", owner.cookie, {
    method: "POST",
    body: JSON.stringify({ question: "Private owner question" }),
  });
  assert.equal(ownerConversation.status, 201);
  const conversationId = (await ownerConversation.json()).conversation.id;

  const otherDashboard = await request("/api/dashboard", other.cookie);
  assert.equal(otherDashboard.status, 200);
  const otherData = await otherDashboard.json();
  assert.equal(otherData.summary.completedCredits, 0);
  assert.equal(otherData.courses.find((course) => course.id === "CSE397").completed, false);
  assert.deepEqual(otherData.plan, []);
  assert.deepEqual(otherData.manualRequirementChecks, {});
  assert.deepEqual(otherData.extraCoursework, []);
  assert.equal(otherData.requirements.find((item) => item.id === "general-education-credits").completedCount, 0);

  const otherPlan = await request("/api/plan", other.cookie);
  assert.equal(otherPlan.status, 200);
  assert.deepEqual((await otherPlan.json()).plan, []);

  const otherConversationList = await request("/api/conversations", other.cookie);
  assert.equal(otherConversationList.status, 200);
  assert.deepEqual((await otherConversationList.json()).conversations, []);

  const otherConversationRead = await request(`/api/conversations/${conversationId}`, other.cookie);
  assert.equal(otherConversationRead.status, 404);
  const otherConversationDelete = await request(`/api/conversations/${conversationId}`, other.cookie, {
    method: "DELETE",
  });
  assert.equal(otherConversationDelete.status, 404);

  const ownerDashboard = await request("/api/dashboard", owner.cookie);
  const ownerData = await ownerDashboard.json();
  assert.equal(ownerData.summary.completedCredits, 6);
  assert.equal(ownerData.courses.find((course) => course.id === "CSE397").completed, true);
  assert.deepEqual(ownerData.plan, [{
    name: "Fall 2026",
    courseIds: ["CSE397"],
    courseCredits: { CSE397: 3 },
  }]);
  assert.equal(ownerData.requirements.find((item) => item.id === "general-education-credits").completedCount, 2);
});
