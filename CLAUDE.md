# FinAI – מערכת סוכני AI להמלצות השקעה (שיעור 2)

Academic project: a Hebrew RTL UI for a multi-agent investment-recommendation **simulator**. The PRD is the source of truth for product behavior; DESIGN.md is the source of truth for visuals.

## Folder layout
- `docs/spec.md` – the PRD (אפיון מאוחד). Read it before changing any screen.
- `docs/code.docx` – Word export of the original dashboard (reference only).
- `design/DESIGN.md` – design system "Sovereign Intelligence Fintech" (tokens, components, RTL rules).
- `design/screen.png` – screenshot of the original dashboard.
- `design/screens/NN-name.png` – screenshots of the 8 Stitch screens.
- `frontend/app.js`, `frontend/server.js` – serves `public/` and proxies `/api/*` to the backend (one origin, no CORS).
- `frontend/public/screens/NN-name.html` – Stitch HTML for each screen, same names as the PNGs.
- `frontend/public/shared/` – scripts and CSS shared by the screens.
- `frontend/public/code.html` – original dashboard (Tailwind CDN, standalone).
- `backend/src/` – API. Verifies the Neon Auth token, then reads the Neon Data API with that same user token, so RLS applies and no connection string is needed.
- `database/` – numbered SQL migrations, their tests (run on an in-process PostgreSQL) and `README.md`. Never edit a migration that already ran; add a new one.
- `e2e/` – tests that run both servers against a fake Neon (`backend/test/fake-neon.js`).

Screen numbering (follows PRD §8): 01 onboarding-settings, 02 home-v2, 03 recommendation, 04 simulated-execution, 05 holdings, 06 personal-assistant, 07 notifications-history, 08 reports.

## Stack and deployment (PRD §9)
- Frontend: static HTML/CSS/JavaScript with Tailwind. Backend: Node.js (JavaScript). Database and auth: Neon. Hosting: Railway.
- Use the Neon CLI for database work and the Railway CLI for deployment.
- Run locally: `npm run backend` (port 3001, needs `backend/.env`) and `npm run frontend` (port 8765). Run all tests with `npm test`.
- Screens get data only through `FinAIData.get(...)` → `/api/...`; never call the Neon Data API from the browser.
- Screens wired to live data: 02 home (`/api/home`, calculated in `backend/src/home.js`), 03 recommendations (`/api/agents`), 04 simulated execution (`/api/home`, `/api/purchase/check` before a purchase and `/api/purchase` to record it), 05 holdings and 08 reports (`/api/snapshot`; the detailed report `/api/report/details`, `backend/src/reports.js`). The others still show static sample data. When wiring a screen, remove its sample numbers, and show no numbers if loading fails.
- Live agents: `backend/src/agents.js` runs one cycle on NVIDIA (א׳, ב׳ and ג׳ side by side, then ד׳) with OpenAI (`openai.js`, as the lecturer asked) and prices from `market.js`. `applyRules` and `checkFindings` enforce the product rules in code; the model may only be stricter. A run costs money (about $0.13), starts only from the button, only for users in `agent_operators`, and at most 5 times in 24 hours. Tests use fakes; never call OpenAI from a test.
- Keys `OPENAI_API_KEY` and `ALPHA_VANTAGE_API_KEY` live only in the Railway backend service. Without a price key the agents can never recommend a trade.
- Database writes go only through the `SECURITY DEFINER` functions of migration 0005, called with the user's token. After a migration, refresh the Data API schema cache of that branch, or new tables and functions return 404.
- Neon has two branches: `production` for the production site, and `dev` for the dev site and local runs. Each has its own data, users and addresses. Run a migration on `dev` first; on `production` only at release and only after the user approves it.
- Trade costs: `check_execution` calculates `fee_ils` and `fx_cost_ils` from the latest `cost_models` row, which must be approved. They are not part of `holdings.cost_ils`, so take them from the cash separately (`backend/src/costs.js`).
- The database blocks invalid simulated trades (trigger `check_execution`). The backend must still check first and explain the reason to the user: `backend/src/purchase.js` does this and only reads. `POST /api/purchase` runs it again and then calls `record_purchase` (migration 0013), which reads the price and the rate itself and refuses if the total is not the one the user confirmed. Nothing else may insert into `executions` or `holdings`. `tradeCosts` must round exactly like `check_execution` (`database/test/costs.test.js`).
- Target Railway setup: one project with two environments, each with a `frontend` and a `backend` service. `production` deploys from `main`, `dev` deploys from `dev`.
- The GitHub repo is public. Never commit secrets, connection strings or tokens; keep them in Railway environment variables, and never expose them to the frontend.

## Development workflow (every feature, in this order)
1. Create a new branch from an up-to-date `dev` (`feature/...`, `fix/...` or `docs/...`). Never commit directly to `main` or `dev`.
2. After building the feature, write and run tests for it, plus regression and end-to-end tests of the existing flows.
3. Run the built-in `security-review` skill on the branch and fix what it finds.
4. Only when steps 1–3 have passed, open a pull request into `dev`. If a step failed or was skipped, say so; do not open the PR as if it passed.
- Releases go from `dev` to `main` in a separate pull request, which the code owner approves.
- Docs-only changes have no code to test; check the rendered text and links instead.

## Stitch
- Project: "AI Investment Advisory Agent", id `14179146316905195923`
- Design system asset: `assets/b19e556a886f442999540934e368b877`
- Always pass that design system and `DESKTOP` when generating screens.
- `generate_screen_from_text` usually times out on the client but still finishes server-side. Do not retry; poll with `list_screens`, and send one request at a time.
- `download_file` results are too large to show inline and get saved to a tool-results file as JSON (`image` is base64, or `html`); decode them with PowerShell.
- Direct `downloadUrl` fetches return 401.

## Product rules (from the PRD – never violate in UI copy or flows)
- Simulated money only: ₪30,000 = short term ₪20,000 + medium term ₪10,000. The "כסף מדומה" marker stays prominent on every screen.
- No automatic execution, no conditional orders, and no trades while the user is unavailable. Approving a card never executes a trade; execution needs its own explicit screen with a fresh revalidation.
- Stocks only, Israel and the US. No leverage, shorting, derivatives or bank access, and no purchases outside the system's recommendations.
- Risk thresholds are measured from initial capital, for each scope:
  - Total portfolio: ₪1,500 (5%) / ₪3,000 (10%)
  - Short term: ₪1,000 / ₪2,000
  - Medium term: ₪500 / ₪1,000
  - 5% opens a mandatory review; it does not pause entries.
  - 10% pauses new entries in the affected scope.
  - A price recovery does not lift a pause; that needs an explicit, documented decision. The thresholds are not a guaranteed loss cap.
- Agent D's decisions are exactly: להמליץ / להמשיך לעקוב / לפסול. The system may decline to recommend and keep cash.
- **Do not invent diversification percentages.** Agent ג׳ proposes a policy and the user approves it; until then, show values as "הצעה – ממתין לאישור".
- Response window: up to 1 hour by default. The fast window is time-limited and reverts automatically. A response window is not a guarantee of validity.
- Notifications must distinguish sent, opened and executed.
- Reports: keep the short and detailed reports separate. A metric without enough data is marked "לא ניתן להערכה", never shown as a success.
- Experiment runs from 29.12.2026 16:30 to the cutoff on 1.1.2027 00:00, Israel time (docs/spec.md §8).

## Agents
- א׳: market, stocks and data
- ב׳: news and events, separating fact from interpretation
- ג׳: profile, risk, availability and feedback
- ד׳: integration, recommendations and holdings tracking

## UI conventions
- Sidebar (`<nav aria-label="תפריט צד">`, same 8 items and order on every screen, static `href`s): דף הבית, המלצות, ביצוע מדומה, החזקות, עוזר אישי, התראות והיסטוריה, דוחות, היכרות והגדרות. The sidebar and the header icons (`data-header-icons`, first in the header) sit on the right at every width. No `href="#"` placeholders; `frontend/test/navigation.test.js` enforces this.
- Every button does something: navigation is an `<a href>`, any other action is a `data-action` handled in `frontend/public/shared/screen-actions.js` (`frontend/test/buttons.test.js` fails on a dead button). An action that is not saved on the server must say so and never report success.
- `dir="rtl" lang="he"`, Rubik font, dark theme, tokens from DESIGN.md.
- Colors: emerald = positive/active, amber = 5% review and human-in-the-loop, crimson only for 10% freeze, breaches and losses.
- Use tabular numbers. Use CSS logical properties (`inline-start`/`inline-end`), not left/right.
- Every price, FX rate and recommendation shows an update timestamp.
- Accessibility (Israeli Standard 5568 / WCAG 2.0 AA): every screen loads `frontend/public/shared/a11y.css` (with a static skip link) and `frontend/public/shared/accessibility.js` (skip link if missing, focus ring, ARIA fixes, accessibility menu, statement link). New screens must load it too, and icon-only buttons and form fields need a Hebrew `aria-label`. The statement is `frontend/public/screens/accessibility-statement.html`; its contact details are still placeholders.

## Known issues in current screens (to fix)
- Some screens show a hard-coded "20%" concentration limit, which conflicts with the no-invented-percentages rule.

## Working with the user
The user writes in Hebrew; reply in Hebrew. Look at a file before overwriting it.
