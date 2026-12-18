# LeetCode Tracker

A local-first web app for tracking LeetCode problems, company-targeted study plans, and non-coding interview prep.

- **Plain JSON storage** — everything lives in `data/` on your machine (gitignored by default). No database, no accounts, no cloud lock-in.
- **Single source of truth** — solve a problem once and every study plan referencing it updates automatically (with a **Solved before** badge).
- **Optional local AI workflows** — generate tailored study plans or bulk-update problems using your own local AI CLI, with live web research and deterministic saving.

---

## Install & Run

**Requires:** [Node.js](https://nodejs.org/) 20+ and npm.

```bash
git clone https://github.com/raghumanimehta/leetcode-tracker.git
cd leetcode-tracker
npm install
npm run dev
```

Open the local URL printed by Vite (default `http://localhost:5173`). The `data/` folder is created automatically on first run.

### Useful Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the local app + `/api/*` server in dev mode |
| `npm run build` | Type-check and build production assets to `dist/` |
| `npm run preview` | Serve the production build with the same `/api/*` endpoints |
| `npm test` | Run the Vitest backend test suite |
| `npm run typecheck` | Run TypeScript checks without emitting files |

---

## How to Use

### 1. Track Problems (`Problems` tab)
- Click **+ Add Problem** to log a LeetCode number, title, link, difficulty, topics, companies, and Markdown notes.
- Toggle **Done** or **Revise** inline from the table.
- Filter by status (`All`, `Unsolved`, `Solved`, `Revise`), company, or search across titles, `#`, topics, companies, and notes.

### 2. Build Study Plans (`Study Plans` tab)
- Click **+ Manual Plan** or **✦ Generate Study Plan** to group problems around a target company, role, and due date.
- Add non-LeetCode prep under **Other Prep Items** (system design, OOD, behavioral stories, reading links).
- Track combined progress across linked problems and prep items with a single progress bar.

### 3. Run AI Workflows (`✦ Run Agent`)
- **Study Plan mode:** Enter a company, role, optional job description, and due date. Check *Only problems I haven't solved yet* to skip completed problems.
- **Freeform mode:** Ask the agent to add topic-specific problems, fill in missing metadata, or enrich notes for problems marked **Revise**.
- **Custom instructions:** Expand *Custom instructions* in the modal to save persistent preferences (stored in browser `localStorage`).

### 4. Edit Directly with External Agents
- Any coding agent can read or edit `data/` directly following [AGENT.md](AGENT.md).
- Click **↻ Reload** in the top bar to pull external disk changes into the UI.

---

## Prerequisites for AI Features

Manual tracking works 100% offline with zero setup.

To use **✦ Run Agent** or **✦ Generate Study Plan**, install and sign in to at least one supported local CLI:

| Provider | Default Binary | Custom Path Env Var | Notes |
| --- | --- | --- | --- |
| **Antigravity CLI** | `agy` | `AGY_CLI_BIN` | Must be authenticated and reachable on `PATH` |
| **Codex CLI** | `codex` | `CODEX_CLI_BIN` | Runs in `read-only` sandbox with live web search enabled |

**How the app detects CLIs:**
- On startup (and on **↻ Reload**), the server checks `PATH` plus `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, and `~/.npm-global/bin`.
- A green dot in the top-bar CLI selector means the binary is ready; switch providers anytime from the dropdown.
- AI runs need internet access for live web search and time out after 5 minutes (cancellable at any time).

---

## Architecture

Everything runs in a single Vite process—no separate backend daemon or database server.

### System Overview

```mermaid
flowchart LR
    UI["React SPA (src/)"]
    API["Vite API Middleware (server/apiPlugin.ts)"]
    Store["LocalStore (server/store.ts)"]
    Runner["CliRunner (server/cliRunner.ts)"]
    Applier["Plan Applier (server/planApplier.ts)"]
    Disk[("data/ JSON files")]
    CLI["Local AI CLI (agy / codex)"]

    UI -- "REST /api/*" --> API
    API -- "SSE /api/cli/*" --> UI
    API --> Store
    API --> Runner
    Runner -- "spawn (read-only)" --> CLI
    Runner -- "structured JSON" --> Applier
    Applier --> Store
    Store -- "queued atomic writes" --> Disk
```

- **Zero-daemon backend:** `localApiPlugin()` hooks into both Vite's `dev` and `preview` servers to expose `/api/problems`, `/api/study-plans`, and `/api/cli/*`.
- **Safe disk writes:** `LocalStore` serializes mutations through an in-memory write queue and writes via temp file + `rename` so JSON files are never half-written.

### AI Run Flow

The AI CLI never touches your files. It researches and returns schema-validated JSON; the backend handles deduplication and persistence.

```mermaid
sequenceDiagram
    participant UI as AgentCliModal
    participant API as apiPlugin.ts
    participant Runner as CliRunner
    participant CLI as agy / codex
    participant Applier as planApplier.ts
    participant Store as LocalStore

    UI->>API: POST /api/cli/:provider (SSE)
    API->>Runner: startRun()
    Runner->>Store: read problems.json (context)
    Runner->>CLI: spawn with prompt + JSON schema
    loop Live NDJSON stream
        CLI-->>Runner: web search / tool events
        Runner-->>UI: SSE progress (search queries)
    end
    CLI-->>Runner: structured JSON proposal
    Runner->>Applier: reconcile & dedupe (UUID v5)
    Applier->>Store: atomic write to data/
    Runner-->>UI: SSE applied + done
    UI->>API: reload problems & open plan
```

- **Deterministic reconciliation:** `planApplier.ts` matches proposed problems by `leetcodeNumber` → normalized URL → title, reuses existing UUIDs, merges new topics/companies, and never overwrites `solved` status or your personal `notes`.
- **Single-flight execution:** Only one CLI subprocess runs at a time (`409` on overlap); closing or cancelling aborts the process group cleanly (`SIGTERM`, then `SIGKILL` fallback).

### Codebase Map

```text
.
├── shared/
│   └── types.ts                # Shared domain, API, and SSE event contracts
├── server/
│   ├── apiPlugin.ts            # Vite middleware routing REST + SSE endpoints
│   ├── store.ts                # Validated, queued, atomic JSON file storage
│   ├── cliRunner.ts            # Subprocess manager & NDJSON-to-SSE bridge
│   └── planApplier.ts          # JSON schemas + deterministic UUID v5 reconciliation
├── src/
│   ├── App.tsx                 # Top-level state, tab routing, CLI provider selector
│   ├── api.ts                  # Typed fetch + SSE stream client
│   └── components/
│       ├── ProblemsView.tsx    # Filterable problems table + inline toggles
│       ├── ProblemModal.tsx    # Add/edit problem form with Markdown preview
│       ├── StudyPlansView.tsx  # Study plan grid & progress cards
│       ├── StudyPlanDetail.tsx # Linked problems, research summary, other prep
│       ├── StudyPlanModal.tsx  # Create/edit study plan metadata
│       ├── AgentCliModal.tsx   # Study plan / freeform AI runner + live progress
│       └── ResearchSummary.tsx # Renders agent reasoning & search queries
└── data/                       # Local JSON storage (gitignored)
    ├── problems.json
    └── study-plans/<uuid>.json
```

### Data Seam

Study plans reference problems by ID rather than copying them, keeping progress synced everywhere:

```ts
// data/problems.json — Record<ProblemId, Problem>
interface Problem {
  id: string;            // UUID (v4 manual, v5 deterministic for AI)
  leetcodeNumber?: number;
  title: string;
  url: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  topics: string[];
  companies: string[];
  solved: boolean;
  revise: boolean;
  notes: string;
  updatedAt: string;
}

// data/study-plans/<plan-id>.json
interface StudyPlan {
  id: string;
  title: string;
  targetCompany: string;
  why: string;
  dueDate: string | null;
  problemIds: string[];          // References keys in data/problems.json
  otherItems: StudyPlanItem[];   // Non-LeetCode prep items
  researchSummary?: string;
  searchQueries?: string[];
  updatedAt: string;
}
```

---

## Contributing

Contributions are welcome — feel free to open an issue or submit a pull request.

Before opening a PR, run `npm run typecheck` and `npm test` to make sure checks pass.

---

## License

[MIT](LICENSE)
