# DegreePath AI — Software Requirements Specification

**Status:** Proposed for instructor review  
**Project:** CSE 499 senior-project prototype  
**Priority baseline:** Five Must Have feature groups and two Stretch Goal feature groups

## 1. Purpose and scope

DegreePath AI is a student-facing prototype for reviewing progress toward the BYU–Idaho Computer Science degree, planning courses, and asking natural-language questions grounded in degree data. This SRS prioritizes the twelve supplied initial requirements. Must Have is the first-deliverable scope; Stretch Goals are retained in the product scope but are not required for that deliverable.

The Must Have scope supports one student-selected Computer Science catalog-year dataset, student-owned completed-course records, requirement/prerequisite status, a basic plan for upcoming semesters, and AI-assisted Q&A. The first deliverable can package one fixed dataset; a student-facing/admin dataset import or update workflow is deferred.

### 1.1 Explicit exclusions

The MVP does not provide official advising or an official degree audit; access to real student records or BYU–Idaho systems; course registration, enrollment, or section/seat availability; multiple degrees or programs; or production-grade deployment and operational guarantees.

## 2. Stakeholders and assumptions

- **Student:** uses an account to maintain course history, view requirements, plan, and ask questions.
- **Project team:** implements and tests the prototype and records the dataset’s provenance and verification status.
- **Instructor/reviewer:** reviews scope, test evidence, and the demonstration.

The MVP is a local senior-project prototype. It uses a single fixed Computer Science dataset for the 2026–2027 catalog year, identified in an excerpt supplied by the user. The excerpt and separately supplied prerequisite details have not been independently checked. The official BYU–Idaho Academic Catalog is the source that must be checked; the year, source URL, retrieval date, and applicable Computer Science requirements must be verified before claims of catalog accuracy are accepted.

Until that review is complete, demonstration data must be explicitly identified as fictional or unverified sample data. It must not be presented as current official degree requirements. A fixed dataset packaged with the MVP is distinct from the Stretch Goal of providing a way to load or update datasets.

DegreePath AI has no role as an official advisor or authority. Requirement, prerequisite, and progress outcomes must be based on the selected dataset and application logic, not on model-generated claims. Saved conversation history is not sent as context for a new conversation; any later conversation implementation must likewise limit AI context to the current question and relevant structured data.

## 3. Prioritized functional requirements

The IDs below preserve the one-to-one trace from the twelve original statements. Every original item appears once and has exactly one priority. “Shall” statements are mandatory for their assigned priority.

### Must Have 1 — Authentication and student data isolation

| ID | Original item | Requirement |
|---|---:|---|
| FR-01 | 1 | The system shall allow a student to create an account, sign in, and sign out. |
| FR-11 | 11 | The system shall restrict each student to viewing and managing only that student’s completed-course data and conversations. |

### Must Have 2 — Student completed-course records

| ID | Original item | Requirement |
|---|---:|---|
| FR-02 | 2 | The system shall allow a signed-in student to view and update that student’s completed courses. |

### Must Have 3 — One selected-year requirement dataset and progress

| ID | Original item | Requirement |
|---|---:|---|
| FR-03 | 3 | The system shall display the BYU–Idaho Computer Science degree requirements in the fixed dataset for the selected catalog year, grouped by requirement category. |
| FR-04 | 4 | The system shall identify each displayed degree requirement as complete, incomplete, or blocked by unmet prerequisites based on the student’s completed courses and the fixed dataset. |

### Must Have 4 — Course planning

| ID | Original item | Requirement |
|---|---:|---|
| FR-05 | 5 | The system shall let a student generate a reviewable semester-plan draft using that student’s completed courses, unmet degree requirements, selected requirement options, and prerequisite information in the fixed dataset. Unsatisfied known prerequisites shall block a course from the draft; missing or unverified prerequisite data shall be disclosed. The system shall not represent a draft as enrollment or course availability. |

### Must Have 5 — Data-grounded AI questions

| ID | Original item | Requirement |
|---|---:|---|
| FR-06 | 6 | The system shall let a student ask natural-language questions about degree requirements, course prerequisites, and the student’s plan. |
| FR-07 | 7 | The system shall generate AI responses using relevant course and degree data and shall indicate when the available data is insufficient to answer reliably. |

### Stretch Goal 1 — Saved conversation management

The earlier decision to save complete conversations remains part of the intended product. It is intentionally deferred from the first deliverable to keep the semester MVP bounded; it is not removed from the roadmap.

| ID | Original item | Requirement |
|---|---:|---|
| FR-08 | 8 | In a Stretch Goal release, the system shall create and persist a conversation when a student asks a question, including student messages and AI responses in chronological order. |
| FR-09 | 9 | In a Stretch Goal release, the system shall let a student view and reopen that student’s saved conversations. |
| FR-10 | 10 | In a Stretch Goal release, the system shall let a student delete that student’s conversations. |

### Stretch Goal 2 — Dataset loading and updating

| ID | Original item | Requirement |
|---|---:|---|
| FR-12 | 12 | In a Stretch Goal release, the system shall provide a way to load or update the course and degree-requirement dataset used by the application. |

## 4. Non-functional requirements

| ID | Quality attribute | Requirement |
|---|---|---|
| NFR-SEC-01 | Security | The system shall authorize student data operations against the authenticated account and shall never expose one student’s records to another student. |
| NFR-PRIV-01 | Privacy | The system shall keep credentials and AI service keys server-side and shall not send saved messages as context for a new conversation; AI requests shall use only the current question and relevant structured degree/course data. |
| NFR-REL-01 | Reliability | The system shall report failed persistence or AI requests clearly and shall not present a failed operation as successful. |
| NFR-USE-01 | Usability | The system shall label the selected dataset’s year and verification status and shall present student tasks and requirement status using understandable labels. |
| NFR-USE-02 | Accessibility | The system shall support keyboard-operable controls, visible keyboard focus, readable content, and usable layouts on desktop and narrow mobile screens. |
| NFR-MNT-01 | Maintainability | The system shall keep degree data distinct from the logic that calculates progress and prerequisites and from AI-generated explanations. |
| NFR-TEST-01 | Testability | The project shall provide repeatable verification for authentication and ownership, course updates, requirement/prerequisite status, course-plan inputs, AI context and insufficient-data behavior, and Stretch Goal conversation/data-update behavior when implemented. |
| NFR-DEP-01 | Deployment | The MVP shall be runnable locally using the documented Node.js runtime and prototype storage, without requiring production cloud infrastructure. |

The prototype has no production availability, recovery-time, institutional compliance-certification, or scale guarantee.

## 5. Acceptance criteria and verification

The Must Have criteria below define acceptance of the first deliverable. Stretch Goal criteria apply only if those items are implemented. An unverified fictional dataset can support a clearly labeled prototype demonstration, but it does not demonstrate accurate BYU–Idaho requirements and cannot pass AC-03 as verified catalog content.

| ID | Priority | Acceptance criterion | Verification |
|---|---|---|---|
| AC-01 | Must Have | A student can create an account, sign in, and sign out. With two test accounts, neither can view or manage the other’s completed-course records or conversations. | Automated authentication/authorization tests and a two-account UI/API walkthrough. |
| AC-02 | Must Have | A signed-in student can view and update that student’s completed-course list; another account’s list remains unchanged and inaccessible. | Course-record integration tests using separate accounts and a UI walkthrough. |
| AC-03 | Must Have | Requirements are shown under categories for one selected catalog year; each requirement’s complete, incomplete, or prerequisite-blocked status matches an independently calculated expected result from a controlled test dataset and completed-course set. The production/demo dataset’s year and verified/sample status are visible. | Fixed-fixture tests for each status; inspect dataset metadata and UI. Before claiming BYU–Idaho accuracy, compare included requirements against the official Academic Catalog and record its confirmed year, URL, and retrieval date. |
| AC-04 | Must Have | A student can generate a plan draft from completed courses, requirement rules, selected options, and prerequisite inputs. Known unmet prerequisites are not scheduled; dependency courses are placed in earlier semesters; each term respects the selected credit limit; missing prerequisite data and course-free credit pools are shown as review gaps. Saving the reviewed draft does not represent enrollment. | Unit/integration tests for prerequisite alternatives, prerequisite ordering, credit limits, requirement coverage, data gaps, and plan persistence; student walkthrough using sample data. |
| AC-05 | Must Have | A student can ask natural-language questions about requirements, prerequisites, or a plan. The AI request contains relevant structured degree/course data, excludes saved conversation history for a new conversation, and indicates insufficient data in a controlled insufficient-context case. | Mocked AI-provider tests that inspect request payloads and insufficient-data responses; manual question-flow walkthrough. |
| AC-06 | Stretch Goal | When implemented, a conversation is saved with both student and AI messages in chronological order, can be listed and reopened by its owner, and can be deleted by its owner; another account cannot access it. | Persistence, ordering, ownership, and deletion integration tests followed by UI demonstration. |
| AC-07 | Stretch Goal | When implemented, the dataset load/update path accepts a valid versioned dataset and makes the updated dataset available to the requirement display and calculations; invalid data is reported rather than silently used. | Import/update tests against valid and invalid fixtures, then verify the displayed dataset version and calculated results. |

### 5.1 Verification methods

- **Automated tests:** exercise authentication, ownership, course entry, deterministic requirement and prerequisite states, planner inputs, and mocked AI behavior. Add Stretch Goal tests only when those features are implemented.
- **Manual demonstration:** walk through each Must Have acceptance criterion using isolated accounts and clearly labeled prototype data.
- **Catalog/source review:** check the official BYU–Idaho Academic Catalog and record the confirmed catalog year, source URL, and retrieval date before representing dataset content as verified.
- **Responsive/usability review:** inspect keyboard focus and the primary Must Have flows at representative desktop and narrow mobile widths.
