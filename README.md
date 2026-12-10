# DegreePath AI

A small, local-first senior-project prototype for exploring degree progress and planning questions. **Node.js 20+ is the application runtime and backend server**: `server.mjs` serves the browser app, exposes the authenticated API, evaluates listed prerequisites and requirement rules, manages sessions, and persists data to a local JSON file. The frontend is plain browser HTML, CSS, and JavaScript. There are no npm dependencies, separate runtime, database server, or paid-service requirement.

## Run it

1. Install Node.js 20 or newer.
2. From the repository folder, run `node server.mjs` to start the Node.js application server.
3. Open [http://localhost:3000](http://localhost:3000), create a demo account, and try the course tracker and planner.

The first run creates `data\degreepath.json` with empty accounts and conversations. Keep the server running to use the app. The data file is local and is excluded from Git. Set `PORT` to change the port.

### Optional AI responses

Without configuration, the app clearly labels responses as **demo planning responses**, generated locally from the current sample progress. To enable AI responses, set `AI_API_KEY` in the server environment and restart. The prototype calls an OpenAI-compatible chat-completions endpoint. Optional settings are `AI_BASE_URL` (defaults to `https://api.openai.com/v1/chat/completions`) and `AI_MODEL` (defaults to `gpt-4o-mini`). Keep the key on the server; it is never sent to the browser.

For a straightforward OpenAI setup, use the default chat-completions URL, `https://api.openai.com/v1/chat/completions`, and model, `gpt-4o-mini`. Model availability and pricing can change, so check that your account has access and review current pricing before using it.

In PowerShell, configure the endpoint, model, and key for the current terminal, then start the server:

```powershell
$env:AI_BASE_URL = "https://api.openai.com/v1/chat/completions"
$env:AI_MODEL = "gpt-4o-mini"
$env:AI_API_KEY = "your-key"
node server.mjs
```

For each AI answer, the server sends the current question plus structured course, prerequisite, requirement, and progress data. It does not send account details, saved messages, raw prerequisite test scores, or the student's prerequisite-only course confirmations. The planner does not use previous messages as AI context, including when continuing a saved conversation.

## Prototype scope and important limitations

- The Computer Science program requirements and course details in `data/catalogs/byui-computer-science-2026-2027.json` were transcribed from the 2026–2027 catalog excerpt supplied by the user. They have not been independently checked and must be verified against the official BYU–Idaho Academic Catalog before they are presented as authoritative or current.
- Earlier user-supplied notes provide prerequisite alternatives for CSE111, CSE199R, WDD131, CSE210, CSE212, CSE280, MATH112X, and MATH119. These rules and score thresholds are unverified; most other course prerequisites remain unknown and are not invented.
- The semester planner generates a draft from unmet course requirements, explicit prerequisites, and the student's chosen Math and Experiential options. Entered test scores and prerequisite-only course completions are self-reported. Courses with missing or unverified prerequisite data are flagged for review; unsatisfied known prerequisite paths are left out. General Education and unspecified elective pools remain unassigned because the dataset has no course-level choices for them.
- Prerequisite-only confirmations help evaluate eligibility but do not automatically add credits to the 120-credit total. If appropriate, students must separately record eligible credits under Other eligible coursework. Saved generated drafts replace the current saved plan only after confirmation.
- The supplied category minima are General Education (39), First Year Core (14), Core (31), Math (4), Advanced Topics (6), Experiential Learning (3), and Unspecified Electives (23), totaling 120 credits. General Education and unspecified electives are represented as credit pools. Students can record other coursework and allocate credits to these pools only when they have confirmed eligibility; the app does not verify course eligibility or infer overlap between categories.
- Experiential Option A requires at least 3 counted credits from variable-credit CSE398; Option B is CSE397 (3 credits). Advanced Topics requires at least 6 credits from its listed course options. Repeatable course credits are capped at the supplied limits and count only once toward the overall credit total.
- Accounts, hashed passwords, sessions, completed-course lists, and conversations persist in the local JSON file. Conversation and student data are scoped to the signed-in account by server-side ownership checks.
- This is a single-process, local demo, not production authentication or storage. It lacks production-grade account recovery, rate limiting, deployment hardening, a managed database, and multi-instance coordination. Use HTTPS and replace these pieces before any public or real-student deployment.
- AI output is explanatory only. Deterministic requirement arithmetic uses the supplied dataset; an LLM cannot alter those calculations. AI may be inaccurate and must not be treated as an official advisor.

## Checks

Run the built-in tests with `node --test`.
