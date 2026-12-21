# AGENT.md — Guide for AI Agents Using LeetCode Tracker

This repository is a local-first LeetCode & interview prep tracker backed by plain JSON files. You can read and edit the data files directly on disk (no server needs to be running), and the user's browser UI will reflect your changes as soon as they refresh or click **↻ Reload**.

---

## Data Layout

```text
data/
├── problems.json              # Single source of truth for all LeetCode problems (UUID-keyed map)
└── study-plans/
    └── <plan-uuid>.json       # One JSON file per study plan
```

### 1. `data/problems.json`

A JSON object mapping `problem.id` (UUID v4) → `Problem`:

```json
{
  "550e8400-e29b-41d4-a716-446655440000": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "leetcodeNumber": 146,
    "title": "LRU Cache",
    "url": "https://leetcode.com/problems/lru-cache/",
    "difficulty": "Medium",
    "topics": ["Hash Table", "Linked List", "Design"],
    "companies": ["Google", "Amazon"],
    "solved": true,
    "revise": false,
    "notes": "- Doubly linked list + hash map for O(1) get/put.",
    "updatedAt": "2026-12-16T22:00:00.000Z"
  }
}
```

### 2. `data/study-plans/<plan-uuid>.json`

One file per study plan. The filename **must** match the `id` field (`<id>.json`):

```json
{
  "id": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  "title": "Google SWE Intern — 2 Week Sprint",
  "targetCompany": "Google",
  "why": "Focus on graphs, trees, sliding window, and clean design questions commonly asked in Google SWE Intern rounds.",
  "dueDate": "2027-01-15",
  "problemIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "agentChecklist": [
    "Prepare 5 STAR behavioral stories focused on ownership and debugging",
    "Review system design basics — https://github.com/donnemartin/system-design-primer"
  ],
  "updatedAt": "2026-12-16T22:00:00.000Z"
}
```

---

## Workflow: Creating a Study Plan for a Job

When the user tells you about a target company, role, job description, or interview timeline:

1. **Inspect existing problems first:**
   Read `data/problems.json` to see which problems the user already tracks, which are already `solved: true`, and which are marked `revise: true`.
2. **Choose a focused, reasonable problem set:**
   Select a realistic number of LeetCode problems tailored to the role, company, and available time before `dueDate` (typically 10–25 problems depending on timeline). Include a smart mix of:
   - Relevant problems the user has **already solved** (especially if marked `revise: true` or high-frequency for that company — the UI will automatically label these **"Solved before"**).
   - High-signal **new/unsolved** problems covering gaps in the role's key topics.
3. **Reuse existing problem UUIDs (never duplicate):**
   - Match against `data/problems.json` by `leetcodeNumber`, `url`, or `title`.
   - If a problem already exists, **reuse its existing `id`** in `problemIds`.
   - Do **not** reset `solved: true` to `false` or overwrite the user's existing `notes`.
   - You may add `targetCompany` to the problem's `companies` array if it isn't already there and bump `updatedAt`.
4. **Add missing problems to `data/problems.json`:**
   - For each recommended problem not yet in `data/problems.json`, generate a new valid UUID v4 (e.g. via `node -e "console.log(crypto.randomUUID())"`), add it to `data/problems.json` with `solved: false`, `revise: false`, accurate `leetcodeNumber`, `title`, `url`, `difficulty`, `topics`, `companies`, and `updatedAt`.
5. **Create `data/study-plans/<plan-uuid>.json`:**
   - Generate a new UUID v4 for the study plan `id` and write `data/study-plans/<id>.json`.
   - Fill in `title`, `targetCompany`, `why` (clear rationale + focus areas), `dueDate` (`YYYY-MM-DD`, defaulting to 7 days from today—never `null`), and `problemIds` (referencing the UUIDs from `data/problems.json`).
   - Add supplementary prep strings (optionally including reference URLs) to `agentChecklist`.
6. **Report back clearly:**
   Summarize the study plan for the user, calling out:
   - Which linked problems are already **Solved before** vs. **New/Unsolved**
   - Any supplementary `agentChecklist` items added
   - A quick reminder to click **↻ Reload** in the app if it's currently open.

---

## Rules & Invariants

- **Always use valid UUID v4 strings** for `Problem.id` and `StudyPlan.id`. The server validates UUID format on all `:id` routes.
- **Required fields (never `null`):** Every `Problem` must include a positive integer `leetcodeNumber` and `difficulty` (`Easy`, `Medium`, or `Hard`); every `StudyPlan` must include a `dueDate` (`YYYY-MM-DD`).
- **Keep `data/problems.json` as the single source of truth** — never duplicate problem objects inside study plan files; store only `problemIds`.
- **Keep JSON formatted with 2-space indentation** and a trailing newline so git diffs stay clean.
- **Check `shared/types.ts`** if you ever need to verify the exact TypeScript interfaces.
