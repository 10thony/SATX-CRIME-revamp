---
name: insights parity implementation
overview: Implement legacy-to-new insights parity by filling backend data gaps in Convex and wiring missing UI sections in the React bulletin page, while preserving current design language.
todos:
  - id: backend-hourly-and-trends
    content: Implement hourly_pattern, daily_* rates, and crime_rate_trend/csi_trend parity math in convex/insights.ts
    status: completed
  - id: backend-findings-and-trending-modes
    content: Align key_findings segmentation and trending-crimes dual-mode semantics with legacy spec
    status: completed
  - id: frontend-kpi-csi-parity
    content: Render simultaneous 30/60/90 KPI + CSI panels including trend labels and methodology block in App.tsx
    status: completed
  - id: frontend-hourly-and-moving-averages
    content: Add hourly call-volume chart and 7-day moving-average series in trend chart
    status: completed
  - id: frontend-findings-and-table-parity
    content: Split findings into improvements/concerns/overview and ensure trending crimes table includes previous-period column when available
    status: completed
  - id: styling-and-parity-verification
    content: Update App.css for layout parity and run side-by-side checks against legacy plus lint/type validation
    status: completed
isProject: false
---

# Insights Legacy Parity Plan

## Goal
Bring the new insights page at `http://localhost:5173/` to feature/data parity with legacy insights by restoring missing datasets and rendering the missing analytical sections.

## Key Files To Change
- [C:/Projects/satxdata-revamped/convex/insights.ts](C:/Projects/satxdata-revamped/convex/insights.ts) - source of `getCombinedInsights(days)` and `getMultiPeriodInsights()`; primary parity logic.
- [C:/Projects/satxdata-revamped/convex/schema.ts](C:/Projects/satxdata-revamped/convex/schema.ts) - verify required indexes for hourly/trending/period queries to avoid unbounded scans.
- [C:/Projects/satxdata-revamped/convex/cache.ts](C:/Projects/satxdata-revamped/convex/cache.ts) - confirm cache refresh flow uses internal functions and awaited calls.
- [C:/Projects/satxdata-revamped/src/App.tsx](C:/Projects/satxdata-revamped/src/App.tsx) - insights UI composition (KPI cards, CSI, findings, charts, tables).
- [C:/Projects/satxdata-revamped/src/App.css](C:/Projects/satxdata-revamped/src/App.css) - layout/styling support for added sections.
- [C:/Projects/satxdata-revamped/docs/insights-trending-crimes-spec.md](C:/Projects/satxdata-revamped/docs/insights-trending-crimes-spec.md) - source of truth for trending-crime semantics.
- [C:/Projects/satxdata-revamped/insights_style8.html](C:/Projects/satxdata-revamped/insights_style8.html) - visual/reference behavior for parity checks.

## Implementation Sequence
1. **Backend parity first (`convex/insights.ts`)**
   - Implement hourly calls aggregation for active window (`hourly_pattern`) from calls data source; return sorted 0-23 buckets.
   - Add explicit legacy-compatible KPI fields per period payload: `daily_crime_rate`, `daily_arrest_rate`.
   - Implement `crime_rate_trend` in `getMultiPeriodInsights()` using legacy formulas:
     - 30 vs 60
     - 60 vs 90
     - 90 internal recent-vs-prior trend
   - Verify/complete `csi_trend` calculations and ensure all 30/60/90 entries are populated when computable.
   - Ensure `key_findings` returns segmented buckets: `improvements`, `concerns`, `overview` with stable shape.
   - Confirm trending crimes exactly follows dual-mode semantics in spec (>=60-day compare mode and fallback count-only mode).
   - Keep Convex wrappers thin where practical: extract parity math/derivations into helper functions to reduce query wrapper complexity.
   - Ensure all async work is awaited (no floating promises) and avoid introducing sequential `ctx.runQuery` / `ctx.runMutation` patterns unless required.

2. **Convex best-practice hardening (same pass as backend parity)**
   - Ensure all public Convex functions touched in this effort have explicit `args` validators.
   - Ensure touched public functions enforce expected access control semantics (if public-facing); use internal functions for scheduler/run* flows.
   - Avoid `.filter` on Convex DB queries unless pagination semantics require it; prefer `.withIndex` constraints or in-code filtering for small sets.
   - Audit `.collect()` usage in touched paths and ensure results are bounded/indexed; avoid potentially unbounded collects.
   - Avoid `Date.now()`-driven logic inside Convex queries; use persisted anchors or explicit args.
   - Use explicit table name arguments for `ctx.db.get/patch/replace/delete` in any touched code.

3. **Frontend data mapping (`src/App.tsx`)**
   - Wire multi-period KPI cards to display simultaneous 30/60/90 values and period deltas from backend (`crime_rate_trend` where applicable).
   - Expand CSI panel to show 30/60/90 simultaneously with cross-window trend labels.
   - Add CSI methodology/component block adjacent to CSI metrics (static explanatory copy + dynamic component values).
   - Add dedicated **Call Volume by Hour of Day** chart section using `hourly_pattern`.
   - Extend trend chart to include 7-day moving averages for crimes and arrests (4-series total).
   - Split Findings Clip into three panels/columns using segmented buckets (`improvements`, `concerns`, `overview`).
   - Ensure Trending Crime Types table shows `last_30`, `previous_30`, and `% change` when compare-mode data exists; degrade cleanly in fallback mode.

4. **Presentation parity (`src/App.css`)**
   - Add styles for new findings segmentation blocks and hourly chart section.
   - Tune spacing/typography so added sections fit existing bulletin grid without regressions.

5. **Validation and parity checks**
   - Compare 5001 vs 5173 with same date window and verify:
     - Hourly chart appears with non-empty buckets when data exists.
     - KPI/CSI 30/60/90 values and trend directionality match legacy formulas.
     - Findings segmentation present and populated.
     - Trending crimes compare mode and fallback mode render correctly.
   - Convex best-practices verification on touched code:
     - no floating promises
     - no accidental unbounded `.collect()`
     - query constraints are index-backed where needed
     - validators/access checks are present for touched public functions
     - no `Date.now()` in query logic
   - Use the existing canvas audit (`canvases/insights-legacy-gap-audit.canvas.tsx`) as acceptance checklist and mark each gap resolved.

## Data Flow (Target)
```mermaid
flowchart TD
  sourceCrime[crime_daily_and_type_tables] --> combined[getCombinedInsights(days)]
  sourceArrests[arrests_tables] --> combined
  sourceCalls[calls_for_service] --> combined
  combined --> multi[getMultiPeriodInsights()
30_60_90_and_trends]
  combined --> app[App.tsx Insights view]
  multi --> app
  app --> sections[KPIs_CSI_Findings_Hourly_Trends_Zips_CrimeTypes]
```

## Acceptance Criteria
- New insights page contains all legacy-missing data groups identified in the audit.
- Backend responses include non-placeholder hourly data and explicit trend fields.
- UI correctly handles both full-history and limited-history trending-crime modes.
- Any Convex functions modified for parity follow current best-practice guidance (validation, access control, bounded/indexed queries, explicit awaits, and no `Date.now()` in query logic).
- No linter/type errors introduced in modified frontend or Convex files.