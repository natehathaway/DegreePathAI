const authPanel = document.querySelector("#auth-panel");
const appPanel = document.querySelector("#app-panel");
const authForm = document.querySelector("#auth-form");
const authTitle = document.querySelector("#auth-title");
const authSubmit = document.querySelector("#auth-submit");
const authSwitch = document.querySelector("#auth-switch");
const nameField = document.querySelector("#name-field");
const notice = document.querySelector("#notice");
const logoutButton = document.querySelector("#logout-button");
const accountName = document.querySelector("#account-name");
const requirementsList = document.querySelector("#requirements-list");
const catalogStatus = document.querySelector("#catalog-status");
const coursesList = document.querySelector("#courses-list");
const summaryCard = document.querySelector("#summary-card");
const conversationList = document.querySelector("#conversation-list");
const messagesList = document.querySelector("#messages-list");
const questionForm = document.querySelector("#question-form");
const questionInput = document.querySelector("#question-input");
const chatEmpty = document.querySelector("#chat-empty");
const sendButton = document.querySelector("#send-button");
const planList = document.querySelector("#plan-list");
const planForm = document.querySelector("#plan-form");
const planGeneratorForm = document.querySelector("#plan-generator-form");
const planDraftPanel = document.querySelector("#plan-draft");
const prerequisiteInputForm = document.querySelector("#prerequisite-input-form");
const prerequisiteInputFields = document.querySelector("#prerequisite-input-fields");
const prerequisiteSaveButton = document.querySelector("#prerequisite-save-button");
const prerequisiteSaveStatus = document.querySelector("#prerequisite-save-status");
const extraCourseList = document.querySelector("#extra-course-list");
const extraCourseForm = document.querySelector("#extra-course-form");
let authMode = "register";
let activeConversationId = null;
let dashboardCache = null;

function element(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatCourseCredits(courseIds, courses) {
  const selected = courseIds.map((id) => courses.find((course) => course.id === id)).filter(Boolean);
  const minimum = selected.reduce((sum, course) => sum + (typeof course.credits === "number" ? course.credits : course.credits.minimum), 0);
  const maximum = selected.reduce((sum, course) => sum + (typeof course.credits === "number" ? course.credits : course.credits.maximum), 0);
  return minimum === maximum ? `${minimum} credits` : `${minimum}-${maximum} credits`;
}

function showNotice(message) {
  notice.textContent = message;
  notice.classList.remove("hidden");
  window.clearTimeout(showNotice.timeout);
  showNotice.timeout = window.setTimeout(() => notice.classList.add("hidden"), 6000);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request failed.");
  return result;
}

function showAuth(mode = "register") {
  authMode = mode;
  authPanel.classList.remove("hidden");
  appPanel.classList.add("hidden");
  logoutButton.classList.add("hidden");
  accountName.textContent = "";
  nameField.classList.toggle("hidden", mode === "login");
  authForm.elements.name.required = mode === "register";
  authForm.elements.password.autocomplete = mode === "register" ? "new-password" : "current-password";
  authTitle.textContent = mode === "register" ? "Create your demo account" : "Welcome back";
  authSubmit.textContent = mode === "register" ? "Create account" : "Sign in";
  authSwitch.textContent = mode === "register" ? "Already have an account? Sign in" : "New here? Create an account";
}

async function loadDashboard() {
  const data = await api("/api/dashboard");
  dashboardCache = data;
  accountName.textContent = data.user.name;
  summaryCard.replaceChildren();
  summaryCard.append(element("span", "", `${data.summary.progressPercent}%`));
  summaryCard.append(document.createTextNode(` · ${data.summary.completedCredits}/${data.summary.totalCredits} counted credits`));

  const yearNote = `catalog year ${data.catalog.catalogYear}`;
  catalogStatus.textContent = `${yearNote} · ${
    data.catalog.verificationStatus === "user_supplied_unverified"
      ? "user-supplied catalog excerpt; not independently verified"
      : data.catalog.verificationStatus
  }`;
  renderPrerequisiteInputs(data);
  requirementsList.replaceChildren(...data.requirementsByCategory.map((group) => {
    const category = element("section", "requirement-group");
    category.append(element("h3", "requirement-category-title", group.category));
    const cards = group.requirements.map((requirement) => {
      const card = element("div", "requirement-card");
      const top = element("div", "requirement-top");
      top.append(element("span", "requirement-name", requirement.title));
      const selectedOption = requirement.options?.find((option) => option.id === requirement.selectedOption);
      const progressUnit = requirement.type === "atLeastCredits"
        || (requirement.type === "oneOfOptions" && selectedOption?.minimumCredits != null)
        ? " credits"
        : " courses";
      const totalCredits = requirement.type === "all" && requirement.minimumCredits
        ? ` · ${requirement.minimumCredits} credits total`
        : "";
      top.append(element("span", "requirement-count", `${requirement.status} · ${requirement.completedCount}/${requirement.totalCount}${progressUnit}${totalCredits}`));
      const track = element("div", "progress-track");
      const fill = element("div", "progress-fill");
      const percent = requirement.totalCount
        ? Math.min(100, Math.round((requirement.completedCount / requirement.totalCount) * 100))
        : 0;
      fill.style.transform = `scaleX(${percent / 100})`;
      track.append(fill);
      card.append(top, track);
      if (requirement.type === "oneOfOptions") {
        const options = element("details", "requirement-details");
        options.append(element("summary", "", "Options and credits"));
        for (const option of requirement.options) {
          const optionNote = option.id === requirement.selectedOption
            ? requirement.complete ? " (satisfies requirement)" : " (closest option)"
            : "";
          options.append(element(
            "div",
            "course-meta",
            `${option.label}${optionNote}: ${option.courseIds.join(", ")} · ${formatCourseCredits(option.courseIds, data.courses)}${
              option.minimumCredits != null
                ? ` · at least ${option.minimumCredits} counted credits (${option.countedCredits} counted)`
                : ""
            }`,
          ));
        }
        card.append(options);
      } else if (requirement.courseIds?.length) {
        const courseDetails = element("details", "requirement-details");
        courseDetails.append(element("summary", "", "Courses and credits"));
        courseDetails.append(element(
          "div",
          "course-meta",
          requirement.courseIds.map((courseId) =>
            `${courseId} (${formatCourseCredits([courseId], data.courses)})`,
          ).join(", "),
        ));
        card.append(courseDetails);
      }
      if (requirement.status === "blocked" && requirement.unmetPrerequisites.length) {
        card.append(element("p", "requirement-blocker", `Unmet prerequisites: ${requirement.unmetPrerequisites.join(", ")}`));
      }
      return card;
    });
    category.append(...cards);
    return category;
  }));

  coursesList.replaceChildren(...data.courses.map((course) => {
    const card = element("article", "course-card");
    const titleRow = element("div", "course-title-row");
    const title = element("div");
    title.append(element("span", "course-id", course.id), element("span", "course-title", course.title));
    titleRow.append(title);
    const creditText = typeof course.credits === "number"
      ? `${course.credits} credits`
      : `${course.credits.minimum}-${course.credits.maximum} variable credits`;
    const prerequisiteText = course.prerequisites.length
      ? `Prerequisites: ${course.prerequisites.join(", ")}`
      : course.prerequisiteNotes.length
        ? course.prerequisiteNotes.join(" ")
        : course.prerequisiteStatus === "user_supplied_unverified"
          ? "No prerequisite listed in user-supplied data"
        : "Prerequisite data not supplied";
    const prerequisiteReview = course.prerequisiteNeedsReview ? " · prerequisite details need review" : "";
    const meta = element("div", "course-meta", `${creditText} · ${prerequisiteText}${prerequisiteReview} · ${course.verificationStatus}`);
    const action = element("button", "button course-action", course.completed ? "Mark incomplete" : "Mark complete");
    action.classList.add(course.completed ? "button-secondary" : "button-primary");
    action.type = "button";
    action.disabled = false;
    action.title = course.completed
      ? ""
      : course.prerequisiteStatus === "verified" && course.canComplete
        ? "Prerequisites are met for future planning."
        : "Prerequisite data is incomplete; this records past completion only.";
    let creditsInput = null;
    if (typeof course.credits === "object") {
      creditsInput = element("input", "", "");
      creditsInput.type = "number";
      creditsInput.min = String(course.credits.minimum);
      creditsInput.max = String(course.credits.maximum);
      creditsInput.step = "1";
      creditsInput.value = String(course.recordedCredits ?? course.credits.minimum);
      creditsInput.setAttribute("aria-label", `${course.id} counted credits`);
      creditsInput.style.cssText = "margin-top:10px;display:block;width:110px;border:1px solid #c9d5df;border-radius:7px;padding:8px;";
    }
    const passFail = element("select");
    passFail.setAttribute("aria-label", `${course.id} grade result`);
    passFail.style.cssText = "margin-top:10px;margin-right:8px;border:1px solid #c9d5df;border-radius:7px;padding:8px;";
    passFail.append(element("option", "", "Pass"), element("option", "", "Fail"));
    passFail.options[0].value = "pass";
    passFail.options[1].value = "fail";
    passFail.value = course.passFail || "pass";
    action.addEventListener("click", async () => {
      action.disabled = true;
      try {
        const body = { courseId: course.id, completed: !course.completed, passFail: passFail.value };
        if (creditsInput) body.credits = Number(creditsInput.value);
        await api("/api/courses", {
          method: "POST",
          body: JSON.stringify(body),
        });
        planDraftPanel.replaceChildren();
        await loadDashboard();
      } catch (error) {
        showNotice(error.message);
      }
    });
    card.append(titleRow, meta);
    if (!course.completed) card.append(passFail);
    if (!course.completed && creditsInput) card.append(creditsInput);
    card.append(action);
    return card;
  }));
  extraCourseList.replaceChildren(...(data.extraCoursework ?? []).map((course) => {
    const row = element("article", "course-card");
    const allocations = Object.entries(course.requirementCredits ?? {})
      .filter(([, credits]) => credits > 0)
      .map(([requirementId, credits]) => `${requirementId}: ${credits} credits`);
    row.append(element("div", "course-title", course.title));
    row.append(element("div", "course-meta", `${course.credits} total credits · ${allocations.length ? allocations.join(" · ") : "not allocated to GE or unspecified electives"}`));
    return row;
  }));
  await loadPlan();
}

function renderPrerequisiteInputs(data) {
  const scoreFields = element("div", "prerequisite-score-grid");
  for (const input of data.prerequisiteScoreInputs ?? []) {
    const field = element("label", "form-field", `${input.label} (self-reported)`);
    const control = element("input");
    control.type = "number";
    control.min = String(input.minimum);
    control.max = String(input.maximum);
    control.step = "1";
    control.value = data.prerequisiteInputs?.[input.id] ?? "";
    control.dataset.scoreInputId = input.id;
    field.append(control);
    scoreFields.append(field);
  }
  const externalCourses = element("fieldset", "prerequisite-course-fieldset");
  externalCourses.append(element("legend", "", "Completed prerequisite courses outside the listed degree requirements"));
  const choices = element("div", "prerequisite-course-grid");
  for (const course of data.prerequisiteOnlyCourses ?? []) {
    const label = element("label", "prerequisite-course-choice");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = (data.completedPrerequisiteCourseIds ?? []).includes(course.id);
    checkbox.dataset.prerequisiteCourseId = course.id;
    label.append(checkbox, element("span", "", `${course.id} — ${course.title}`));
    choices.append(label);
  }
  externalCourses.append(choices);
  prerequisiteInputFields.replaceChildren(scoreFields, externalCourses);
}

function renderGeneratedPlan(draft) {
  planDraftPanel.replaceChildren();
  const heading = element("h3", "", `Draft plan · ${draft.status.replaceAll("_", " ")}`);
  planDraftPanel.append(heading);
  for (const warning of draft.warnings) {
    planDraftPanel.append(element("p", "plan-warning", warning));
  }
  for (const semester of draft.semesters) {
    const section = element("section", "plan-draft-term");
    section.append(element("h4", "", `${semester.name} · ${semester.credits} credits`));
    const list = element("ul", "plan-course-list");
    for (const course of semester.courses) {
      const item = element("li");
      item.append(element("strong", "", `${course.courseId} — ${course.title}`));
      const purpose = course.isPrerequisiteOnly
        ? `prerequisite for ${course.prerequisiteForCourseIds.join(", ")} · not a listed degree requirement`
        : course.requirementIds.map((id) =>
          dashboardCache?.requirements.find((requirement) => requirement.id === id)?.title ?? id,
        ).join(", ");
      item.append(document.createTextNode(` · ${course.credits} credits · ${purpose}`));
      if (course.needsPrerequisiteReview) {
        item.append(element("span", "plan-warning", " Prerequisite details are unverified."));
      }
      list.append(item);
    }
    section.append(list);
    planDraftPanel.append(section);
  }
  if (draft.blockedCourses.length) {
    const blocked = element("section", "plan-draft-gap");
    blocked.append(element("h4", "", "Blocked by prerequisite information"));
    const list = element("ul", "plan-course-list");
    for (const course of draft.blockedCourses) {
      const item = element("li");
      const reason = course.unmetPrerequisites.join("; ") || "Prerequisite needs confirmation.";
      item.textContent = `${course.courseId}: ${reason}`;
      list.append(item);
    }
    blocked.append(list);
    planDraftPanel.append(blocked);
  }
  if (draft.unplannedRequirements.length) {
    const gaps = element("section", "plan-draft-gap");
    gaps.append(element("h4", "", "Not assigned to specific courses"));
    const list = element("ul", "plan-course-list");
    for (const gap of draft.unplannedRequirements) {
      const creditText = gap.remainingCredits == null ? "" : ` · ${gap.remainingCredits} credits remaining`;
      list.append(element("li", "", `${gap.title}${creditText}: ${gap.reason}`));
    }
    gaps.append(list);
    planDraftPanel.append(gaps);
  }
  const saveButton = element("button", "button button-secondary", "Save this draft");
  saveButton.type = "button";
  saveButton.disabled = draft.semesters.length === 0;
  saveButton.addEventListener("click", async () => {
    if (planCache.length && !window.confirm("Saving this generated draft will replace your current saved semester plan. Continue?")) return;
    saveButton.disabled = true;
    try {
      const semesters = draft.semesters.map((semester) => ({
        name: semester.name,
        courseIds: semester.courses.map((course) => course.courseId),
        courseCredits: Object.fromEntries(semester.courses.map((course) => [course.courseId, course.credits])),
      }));
      await api("/api/plan", { method: "POST", body: JSON.stringify({ semesters }) });
      await loadPlan();
      showNotice("Generated draft saved.");
    } catch (error) {
      showNotice(error.message);
    } finally {
      saveButton.disabled = false;
    }
  });
  planDraftPanel.append(saveButton);
}

extraCourseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = document.querySelector("#extra-course-title").value.trim();
  const credits = Number(document.querySelector("#extra-course-credits").value);
  const geCredits = Number(document.querySelector("#extra-course-ge-credits").value);
  const electiveCredits = Number(document.querySelector("#extra-course-elective-credits").value);
  if (geCredits + electiveCredits > credits) {
    showNotice("GE and elective allocations cannot exceed this course's total credits.");
    return;
  }
  try {
    const dashboard = await api("/api/dashboard");
    const courses = [...(dashboard.extraCoursework ?? []), {
      title,
      credits,
      requirementCredits: {
        "general-education-credits": geCredits,
        "unspecified-electives": electiveCredits,
      },
    }];
    await api("/api/extra-coursework", { method: "POST", body: JSON.stringify({ courses }) });
    extraCourseForm.reset();
    await loadDashboard();
  } catch (error) {
    showNotice(error.message);
  }
});

function renderConversationList(conversations) {
  conversationList.replaceChildren();
  for (const conversation of conversations) {
    const item = element("div", `conversation-item${conversation.id === activeConversationId ? " active" : ""}`);
    const open = element("button", "conversation-title", conversation.title);
    open.type = "button";
    open.title = conversation.title;
    open.addEventListener("click", () => openConversation(conversation.id));
    const preview = element("span", "conversation-preview", conversation.preview);
    const remove = element("button", "delete-chat", "Delete conversation");
    remove.type = "button";
    remove.addEventListener("click", async () => {
      try {
        await api(`/api/conversations/${conversation.id}`, { method: "DELETE" });
        if (activeConversationId === conversation.id) {
          activeConversationId = null;
          renderMessages(null);
        }
        await refreshConversations();
      } catch (error) {
        showNotice(error.message);
      }
    });
    item.append(open, preview, remove);
    conversationList.append(item);
  }
}

function renderMessages(conversation) {
  messagesList.replaceChildren();
  const hasConversation = Boolean(conversation);
  chatEmpty.classList.toggle("hidden", hasConversation);
  questionForm.classList.toggle("hidden", !hasConversation && activeConversationId !== null);
  if (!hasConversation) {
    questionForm.classList.toggle("hidden", activeConversationId === null);
    return;
  }
  questionForm.classList.remove("hidden");
  for (const message of conversation.messages) {
    const bubble = element("div", `message message-${message.role}`);
    bubble.append(element("span", "message-role", message.role === "user" ? "You" : "DegreePath demo"));
    bubble.append(document.createTextNode(message.content));
    messagesList.append(bubble);
  }
  messagesList.scrollTop = messagesList.scrollHeight;
}

async function refreshConversations() {
  const result = await api("/api/conversations");
  renderConversationList(result.conversations);
}

async function openConversation(id) {
  try {
    const result = await api(`/api/conversations/${id}`);
    activeConversationId = id;
    renderMessages(result.conversation);
    await refreshConversations();
  } catch (error) {
    showNotice(error.message);
  }
}

let planCache = [];

async function loadPlan() {
  const data = await api("/api/plan");
  planCache = data.plan ?? [];
  planList.replaceChildren(...planCache.map((semester) => {
    const card = element("article", "course-card");
    const credits = semester.courseIds.reduce((sum, courseId) => sum + Number(
      semester.courseCredits?.[courseId]
        ?? dashboardCache?.courses.find((course) => course.id === courseId)?.recordedCredits
        ?? 0,
    ), 0);
    card.append(element("div", "course-title", `${semester.name} · ${credits} credits`));
    const courses = semester.courseIds.map((courseId) => {
      const course = dashboardCache?.courses.find((item) => item.id === courseId)
        ?? dashboardCache?.prerequisiteOnlyCourses.find((item) => item.id === courseId);
      const courseCredits = semester.courseCredits?.[courseId]
        ?? (typeof course?.credits === "number" ? course.credits : course?.credits?.minimum);
      return `${courseId}${courseCredits ? ` (${courseCredits} credits)` : ""}`;
    });
    card.append(element("div", "course-meta", courses.length ? courses.join(", ") : "No courses entered"));
    return card;
  }));
  if (!planCache.length) {
    planList.append(element("div", "course-card course-meta", "No semester plan saved."));
  }
}

async function loadApp() {
  authPanel.classList.add("hidden");
  appPanel.classList.remove("hidden");
  logoutButton.classList.remove("hidden");
  activeConversationId = null;
  questionForm.classList.add("hidden");
  renderMessages(null);
  await Promise.all([loadDashboard(), refreshConversations()]);
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = new FormData(authForm);
  const body = {
    name: values.get("name"),
    email: values.get("email"),
    password: values.get("password"),
  };
  authSubmit.disabled = true;
  try {
    await api(`/api/auth/${authMode}`, { method: "POST", body: JSON.stringify(body) });
    authForm.reset();
    await loadApp();
  } catch (error) {
    showNotice(error.message);
  } finally {
    authSubmit.disabled = false;
  }
});

authSwitch.addEventListener("click", () => showAuth(authMode === "register" ? "login" : "register"));

logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    showAuth("login");
  } catch (error) {
    showNotice(error.message);
  }
});

planForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const semesterName = document.querySelector("#plan-semester").value.trim();
  const rawCourseIds = document.querySelector("#plan-courses").value;
  const courseIds = rawCourseIds
    .split(",")
    .map((courseId) => courseId.trim())
    .filter(Boolean);
  const semesters = [...planCache];
  const existingIndex = semesters.findIndex((semester) => semester.name.toLowerCase() === semesterName.toLowerCase());
  if (existingIndex >= 0) semesters[existingIndex] = { name: semesterName, courseIds };
  else semesters.push({ name: semesterName, courseIds });
  try {
    await api("/api/plan", { method: "POST", body: JSON.stringify({ semesters }) });
    planDraftPanel.replaceChildren();
    document.querySelector("#plan-semester").value = "";
    document.querySelector("#plan-courses").value = "";
    await loadPlan();
  } catch (error) {
    showNotice(error.message);
  }
});

prerequisiteInputForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  prerequisiteSaveButton.disabled = true;
  prerequisiteSaveStatus.textContent = "Saving…";
  const scores = {};
  for (const input of prerequisiteInputFields.querySelectorAll("[data-score-input-id]")) {
    scores[input.dataset.scoreInputId] = input.value === "" ? null : Number(input.value);
  }
  const completedCourses = [...prerequisiteInputFields.querySelectorAll("[data-prerequisite-course-id]")]
    .filter((input) => input.checked)
    .map((input) => input.dataset.prerequisiteCourseId);
  try {
    await api("/api/prerequisite-inputs", {
      method: "POST",
      body: JSON.stringify({ scores, completedCourses }),
    });
    planDraftPanel.replaceChildren();
    await loadDashboard();
    prerequisiteSaveStatus.textContent = "Saved to your account.";
  } catch (error) {
    prerequisiteSaveStatus.textContent = "";
    showNotice(error.message);
  } finally {
    prerequisiteSaveButton.disabled = false;
  }
});

planGeneratorForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const generateButton = document.querySelector("#generate-plan-button");
  generateButton.disabled = true;
  generateButton.textContent = "Generating…";
  try {
    const result = await api("/api/plan/generate", {
      method: "POST",
      body: JSON.stringify({
        startSemester: document.querySelector("#plan-start-semester").value.trim(),
        maxCredits: Number(document.querySelector("#plan-credit-limit").value),
        choices: {
          "math-choice": document.querySelector("#plan-math-choice").value,
          "experiential-learning": document.querySelector("#plan-experiential-choice").value,
        },
      }),
    });
    renderGeneratedPlan(result.draft);
  } catch (error) {
    showNotice(error.message);
  } finally {
    generateButton.disabled = false;
    generateButton.textContent = "Generate draft";
  }
});

document.querySelector("#new-chat-button").addEventListener("click", () => {
  activeConversationId = null;
  renderMessages(null);
  questionForm.classList.remove("hidden");
  chatEmpty.classList.add("hidden");
  questionInput.focus();
  renderConversationListFromCurrent();
});

function renderConversationListFromCurrent() {
  refreshConversations().catch((error) => showNotice(error.message));
}

questionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = questionInput.value.trim();
  if (!question) return;
  sendButton.disabled = true;
  try {
    const url = activeConversationId
      ? `/api/conversations/${activeConversationId}/messages`
      : "/api/conversations";
    const result = await api(url, { method: "POST", body: JSON.stringify({ question }) });
    activeConversationId = result.conversation.id;
    questionInput.value = "";
    renderMessages(result.conversation);
    await refreshConversations();
  } catch (error) {
    showNotice(error.message);
  } finally {
    sendButton.disabled = false;
  }
});

async function initialize() {
  try {
    const session = await api("/api/session");
    if (session.user) await loadApp();
    else showAuth();
  } catch (error) {
    showAuth();
    showNotice(error.message);
  }
}

initialize();
