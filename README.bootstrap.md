# Bootstrap Checklist (Standalone Repo)

Purpose: fast, deterministic setup for turning this directory into an independent project repository.

## Scope

- This folder (`web/`) is the full project root for the standalone app.
- No code dependencies are required from parent directories.

## 1) Create New Repository

1. Copy the entire `web/` directory contents into a new empty repository root.
2. Ensure hidden files/folders are included:
   - `.gitignore`
   - `.env.local` (or recreate from secrets manager)
   - `.convex/` (optional local state; can be regenerated)
3. Initialize git and create first commit.

## 2) Required Runtime Config

Create `.env.local` in repo root with:

```bash
VITE_CONVEX_URL=https://<your-convex-deployment>.convex.cloud
```

Notes:
- This is required by the React app at startup.
- Use environment-specific deployment URLs (dev/staging/prod).

## 3) Install Dependencies

```bash
bun install
```

Validation:
- `node_modules/` exists
- no install errors

## 4) Verify Build

```bash
bun run build
```

Validation:
- command exits 0
- `dist/` is created

## 5) Start Local Development

```bash
bun run dev
```

What this does:
- starts Vite UI dev server (`dev:ui`)
- starts Convex dev process (`dev:convex`)

Validation:
- Vite binds to `http://localhost:5173`
- Convex dev connects successfully
- app loads in browser

## 6) Convex Generation/Sync

If Convex generated files are missing or stale:

```bash
bun run dev:convex
```

Alternative:

```bash
npx convex dev
```

Validation:
- `convex/_generated/` contains current API/data model files
- frontend imports from `convex/_generated/api` resolve

## 7) Health Checks

Run:

```bash
bun run lint
```

Expected:
- lint exits cleanly (or only known/accepted warnings)

Manual checks:
- key dashboard screens render
- map/chart components load
- Convex-backed queries return data

## 8) Common Failure Modes

- Missing `VITE_CONVEX_URL`
  - Symptom: startup/env validation failure in client
  - Fix: add/update `.env.local`

- Port `5173` already in use
  - Symptom: Vite fails to start (`strictPort: true`)
  - Fix: free port or update `vite.config.ts`

- Convex auth or deployment mismatch
  - Symptom: Convex dev fails to connect/deploy
  - Fix: run `npx convex dev` and complete auth/setup

## 9) Minimal CI Command Set

Use this command sequence in CI:

```bash
bun install
bun run lint
bun run build
```

## 10) Definition of Done

Bootstrap is complete when all are true:
- dependencies install successfully
- lint runs
- production build succeeds
- `bun run dev` starts both UI and Convex
- app successfully reads data from configured Convex deployment
