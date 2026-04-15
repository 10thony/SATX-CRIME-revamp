# SATX Data Web App

React + TypeScript + Vite frontend with a Convex backend (`web/convex`) for San Antonio public safety data analytics.

This README is written for creating an **independent repo** from this directory.

## What This Project Includes

- `src/`: React client app (Vite)
- `convex/`: Convex functions, schema, and generated API types
- `public/`: static assets
- `package.json`: all app + Convex scripts
- `convex.json`: Convex project config

The `web` directory is self-contained and does not require code from parent directories.

## Prerequisites

- [Bun](https://bun.sh/) 1.x
- Node.js 18+ (required by parts of frontend tooling)
- A Convex account/project (for backend deployment + local dev sync)

## Environment Variables

Create `.env.local` in the project root (same level as `package.json`):

```bash
VITE_CONVEX_URL=https://<your-convex-deployment>.convex.cloud
```

This variable is required for the React client to connect to Convex.

## Install

```bash
bun install
```

## Development

Run frontend and Convex together:

```bash
bun run dev
```

Available scripts:

- `bun run dev`: runs `dev:ui` and `dev:convex` concurrently
- `bun run dev:ui`: starts Vite dev server
- `bun run dev:convex`: starts Convex dev process
- `bun run convex`: alias for Convex dev
- `bun run convex:once`: run Convex dev one-shot sync

## Build

```bash
bun run build
```

This runs TypeScript project builds and creates production assets in `dist/`.

## Lint

```bash
bun run lint
```

## Recommended Repo Extraction Steps

1. Copy this entire `web` directory to a new repository root.
2. Keep hidden files:
   - `.env.local` (or create a new one from your secret manager)
   - `.gitignore`
   - `.convex/` (local Convex state; optional to keep, usually regenerated)
3. Initialize git in the new root and commit.
4. Run:
   - `bun install`
   - `bun run build`
   - `bun run dev`
5. Confirm the UI loads and Convex functions are reachable.

## Convex Notes

- `convex/_generated/*` is expected and used by the app for typed API imports.
- If generated files are out of date, run:

```bash
bun run dev:convex
```

or

```bash
npx convex dev
```

## Troubleshooting

- Missing `VITE_CONVEX_URL`: app will fail at startup with environment validation errors.
- Port conflicts: Vite is configured for port `5173` with `strictPort: true`; free the port or change `vite.config.ts`.
- Convex auth/deployment mismatch: run `npx convex dev` and complete the interactive setup.
