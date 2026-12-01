import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createApp, createAssistant, createStore, calculateUniqueCreditTotal, evaluateRequirement, loadCatalog } from "../server.mjs";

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

test("course completion follows sample prerequisites and persists progress", async () => {
  const { cookie } = await register("Ada Demo", "ada@example.test");
  for (const courseId of ["CSE 101", "CSE 102", "CSE 201"]) {
    const response = await request("/api/courses", cookie, {
      method: "POST",
      body: JSON.stringify({ courseId, completed: true }),
    });
    assert.equal(response.status, 200);
  }
  const dashboard = await request("/api/dashboard", cookie);
  const data = await dashboard.json();
  assert.equal(data.summary.completedCredits, 9);
  assert.equal(data.summary.totalCredits, 120);
  assert.equal(data.requirements.find((item) => item.id === "software-placeholder").complete, true);
  assert.equal(data.requirements.find((item) => item.id === "software-placeholder").completedCount, 2);
  assert.ok(data.requirementsByCategory.some((group) => group.category === "Major"));
  assert.equal(data.catalog.catalogYear, "2026-2027");
  const reloadedStore = createStore(path.join(directory, "degreepath.json"));
  await reloadedStore.init();
  assert.deepEqual(
    reloadedStore.read((database) => database.users.find((user) => user.email === "ada@example.test").completedCourseIds),
    ["CSE 101", "CSE 102", "CSE 201"],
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
  assert.deepEqual(blockedAll.unmetPrerequisites, ["PRE"]);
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
});

test("unconfigured assistant labels its local response as a demo", async () => {
  const answer = createAssistant({ apiKey: "" });
  const response = await answer({
    question: "What is next?",
    context: {
      courses: [
        { id: "CSE 101", title: "Introduction to Computing", completed: false, prerequisites: [] },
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
  assert.match(await page.text(), /Unverified sample data/);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.match(stylesheet.headers.get("content-type"), /text\/css/);
});

test("2026-2027 catalog loads with placeholders and supplied repeatable courses", () => {
  const catalog = loadCatalog();
  assert.equal(catalog.catalog.catalogYear, "2026-2027");
  assert.equal(catalog.catalog.verificationStatus, "unverified_pending_catalog_extraction");
  assert.equal(catalog.graduationCreditPolicy.minimumCredits, 120);
  assert.equal(catalog.courses.find((course) => course.id === "CSE399R").repeatable.maxAttempts, 3);
  assert.equal(catalog.courses.find((course) => course.id === "CSE399R").repeatable.maxCountedCredits, 6);
  assert.deepEqual(
    catalog.courses.find((course) => course.id === "CSE398").credits,
    { minimum: 1, maximum: 4 },
  );
  assert.equal(catalog.courses.find((course) => course.id === "CSE498R").repeatable.maxCountedCredits, 4);
});

test("choose-one, at-least-credit, manual GE, repeatable, and 120-credit rules calculate deterministically", () => {
  const catalog = loadCatalog();
  const records = [
    { courseId: "CSE398", credits: 4, passFail: "pass" },
    { courseId: "CSE399R", credits: 6, passFail: "pass", attempts: 3 },
    { courseId: "CSE450", credits: 3, passFail: "pass" },
  ];
  const user = {
    completedCourseIds: ["CSE398", "CSE399R", "CSE450"],
    courseRecords: records,
    manualRequirementChecks: { "ge-placeholder-writing": true },
    extraCoursework: [{ id: "extra-1", title: "Student-confirmed university course", credits: 4, creditEligibility: "student_confirmed" }],
  };
  const recordMap = new Map(records.map((record) => [record.courseId, record]));
  const experiential = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "experiential-option-a-placeholder"),
    new Set(user.completedCourseIds),
    recordMap,
    user.manualRequirementChecks,
  );
  assert.equal(experiential.complete, true);
  assert.equal(experiential.countedCredits, 9);
  const choice = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "upper-elective-choice-placeholder"),
    new Set(user.completedCourseIds),
    recordMap,
    user.manualRequirementChecks,
  );
  assert.equal(choice.status, "complete");
  const ge = evaluateRequirement(
    catalog.requirements.find((requirement) => requirement.id === "ge-manual-placeholder"),
    new Set(),
    recordMap,
    user.manualRequirementChecks,
  );
  assert.equal(ge.status, "incomplete");
  assert.equal(ge.completedCount, 1);
  assert.equal(calculateUniqueCreditTotal(user, catalog), 17);
});

test("semester plans, manual checks, variable credits, repeatables, and extra coursework persist", async () => {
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

  const manual = await request("/api/manual-checks", cookie, {
    method: "POST",
    body: JSON.stringify({ checks: { "ge-placeholder-writing": true } }),
  });
  assert.equal(manual.status, 200);

  const extra = await request("/api/extra-coursework", cookie, {
    method: "POST",
    body: JSON.stringify({
      courses: [{ id: "extra-1", title: "Student-confirmed elective", credits: 4 }],
    }),
  });
  assert.equal(extra.status, 200);
  const extraData = await extra.json();
  assert.equal(extraData.summary.completedCredits, 14);

  const plan = await request("/api/plan", cookie, {
    method: "POST",
    body: JSON.stringify({
      semesters: [{ name: "Fall 2026", courseIds: ["CSE397", "CSE450"] }],
    }),
  });
  assert.equal(plan.status, 200);
  const savedPlan = await request("/api/plan", cookie);
  assert.deepEqual((await savedPlan.json()).plan, [{ name: "Fall 2026", courseIds: ["CSE397", "CSE450"] }]);
});

test("student data routes require authentication and reject cross-account access", async () => {
  const owner = await register("Ownership Owner", "owner@example.test");
  const other = await register("Ownership Other", "other@example.test");

  const protectedRoutes = [
    ["/api/dashboard", "GET"],
    ["/api/courses", "POST"],
    ["/api/plan", "GET"],
    ["/api/plan", "POST"],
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

  const ownerChecks = await request("/api/manual-checks", owner.cookie, {
    method: "POST",
    body: JSON.stringify({ checks: { "ge-placeholder-writing": true } }),
  });
  assert.equal(ownerChecks.status, 200);

  const ownerExtra = await request("/api/extra-coursework", owner.cookie, {
    method: "POST",
    body: JSON.stringify({
      courses: [{ id: "owner-extra", title: "Owner university course", credits: 3 }],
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
  assert.equal(otherData.extraCoursework, undefined);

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
  assert.deepEqual(ownerData.plan, [{ name: "Fall 2026", courseIds: ["CSE397"] }]);
  assert.equal(ownerData.manualRequirementChecks["ge-placeholder-writing"], true);
});
