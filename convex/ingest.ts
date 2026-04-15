import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalQuery,
  internalMutation,
  mutation,
  query,
} from "./_generated/server";
import { type DatasetName, fetchDatasetPage, fetchDatasetRecords } from "./model/ckan";

const NOW = () => Date.now();
const ARRESTS_BACKFILL_FETCH_SIZE = 10_000;
const ARRESTS_BACKFILL_WRITE_CHUNK_SIZE = 250;
const CRIMES_BACKFILL_FETCH_SIZE = 10_000;
const CRIMES_BACKFILL_WRITE_CHUNK_SIZE = 250;

type CrimeInsert = {
  report_id: string;
  report_date: string;
  crime_type: string;
  crime_against: string;
  service_area: string;
  zip_code: string;
  nibrs_group: string;
  datetime_occurred?: string;
};

type ArrestInsert = {
  report_id: string;
  report_date: string;
  person_id: string;
  offense: string;
  severity: string;
  service_area: string;
  unique_key: string;
  report_month?: string;
  zip_code?: string;
  datetime_occurred?: string;
};

type ArrestRowForDedupe = {
  _id: Id<"arrests">;
  report_id: string;
  report_date: string;
  person_id: string;
  offense: string;
  severity: string;
  service_area: string;
  zip_code?: string;
  unique_key?: string;
};

type CallInsert = {
  incident_number: string;
  response_date: string;
  priority: string;
  problem: string;
  service_area: string;
  call_type: string;
  response_seconds?: number;
  weekday?: string;
  disposition_group?: string;
  disposition_type?: string;
  postal_code?: string;
};

function pickString(record: Record<string, unknown>, keys: string[], fallback = ""): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return fallback;
}

function normalizeKeyPart(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function buildArrestUniqueKey(row: {
  report_id: string;
  report_date: string;
  person_id: string;
  offense: string;
  severity: string;
  service_area: string;
  zip_code?: string;
}): string {
  return [
    normalizeKeyPart(row.report_id),
    normalizeKeyPart(row.report_date),
    normalizeKeyPart(row.person_id),
    normalizeKeyPart(row.offense),
    normalizeKeyPart(row.severity),
    normalizeKeyPart(row.service_area),
    normalizeKeyPart(row.zip_code),
  ].join("|");
}

export const upsertCrimeBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const fastInsert = Boolean(skip_existing_check);
    for (const row of rows as CrimeInsert[]) {
      if (!fastInsert) {
        const existing = await ctx.db
          .query("crimes")
          .withIndex("by_report_id", (q) => q.eq("report_id", row.report_id))
          .first();
        if (existing) continue;
      }
      await ctx.db.insert("crimes", { ...row, created_at: NOW() });
      inserted += 1;
    }
    return inserted;
  },
});

export const upsertArrestBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const fastInsert = Boolean(skip_existing_check);
    const dedupedRows = Array.from(
      new Map(
        (rows as ArrestInsert[]).map((row) => {
          const unique_key = row.unique_key || buildArrestUniqueKey(row);
          return [unique_key, { ...row, unique_key }] as const;
        }),
      ).values(),
    );
    for (const row of dedupedRows) {
      const existingByKey = await ctx.db
        .query("arrests")
        .withIndex("by_unique_key", (q) => q.eq("unique_key", row.unique_key))
        .first();
      if (existingByKey) continue;

      // Backward compatibility for old rows that predate unique_key.
      const existingByReportId = await ctx.db
        .query("arrests")
        .withIndex("by_report_id", (q) => q.eq("report_id", row.report_id))
        .collect();
      const matchingLegacy = existingByReportId.find((existing) => {
        const existingKey = buildArrestUniqueKey({
          report_id: existing.report_id,
          report_date: existing.report_date,
          person_id: existing.person_id,
          offense: existing.offense,
          severity: existing.severity,
          service_area: existing.service_area,
          zip_code: existing.zip_code,
        });
        return existingKey === row.unique_key;
      });
      if (matchingLegacy) {
        if (!matchingLegacy.unique_key) {
          await ctx.db.patch(matchingLegacy._id, { unique_key: row.unique_key });
        }
        if (fastInsert) {
          continue;
        }
        continue;
      }
      await ctx.db.insert("arrests", { ...row, created_at: NOW() });
      inserted += 1;
    }
    return inserted;
  },
});

export const upsertCallBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const fastInsert = Boolean(skip_existing_check);
    for (const row of rows as CallInsert[]) {
      if (!fastInsert) {
        const existing = await ctx.db
          .query("calls_for_service")
          .withIndex("by_incident_number", (q) =>
            q.eq("incident_number", row.incident_number),
          )
          .first();
        if (existing) {
          await ctx.db.patch(existing._id, {
            response_date: row.response_date,
            priority: row.priority,
            problem: row.problem,
            service_area: row.service_area,
            call_type: row.call_type,
            response_seconds: row.response_seconds,
            weekday: row.weekday,
            disposition_group: row.disposition_group,
            disposition_type: row.disposition_type,
            postal_code: row.postal_code,
          });
          continue;
        }
      }
      await ctx.db.insert("calls_for_service", { ...row, created_at: NOW() });
      inserted += 1;
    }
    return inserted;
  },
});

export const logFetchHistory = internalMutation({
  args: {
    source: v.string(),
    records_fetched: v.number(),
    date_range_start: v.string(),
    date_range_end: v.string(),
    status: v.string(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("fetch_history", {
      fetch_date: NOW(),
      ...args,
    });
  },
});

export const clearStatsCache = internalMutation({
  args: {},
  handler: async (ctx) => {
    const docs = await ctx.db.query("stats_cache").collect();
    for (const doc of docs) {
      await ctx.db.delete("stats_cache", doc._id);
    }
  },
});

export const beginIngestRun = internalMutation({
  args: {
    run_key: v.string(),
    source: v.string(),
    status: v.string(),
    message: v.optional(v.string()),
    date_range_start: v.optional(v.string()),
    date_range_end: v.optional(v.string()),
    total_target: v.optional(v.number()),
    fetched_total: v.optional(v.number()),
    inserted_total: v.optional(v.number()),
    offset: v.optional(v.number()),
    batch_size: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", args.run_key))
      .unique();
    const now = NOW();
    if (existing) {
      await ctx.db.patch(existing._id, {
        source: args.source,
        status: args.status,
        message: args.message,
        date_range_start: args.date_range_start,
        date_range_end: args.date_range_end,
        total_target: args.total_target,
        fetched_total: args.fetched_total ?? 0,
        inserted_total: args.inserted_total ?? 0,
        offset: args.offset,
        batch_size: args.batch_size,
        started_at: now,
        updated_at: now,
        finished_at: undefined,
      });
      return existing._id;
    }
    return await ctx.db.insert("ingest_runs", {
      run_key: args.run_key,
      source: args.source,
      status: args.status,
      message: args.message,
      date_range_start: args.date_range_start,
      date_range_end: args.date_range_end,
      total_target: args.total_target,
      fetched_total: args.fetched_total ?? 0,
      inserted_total: args.inserted_total ?? 0,
      offset: args.offset,
      batch_size: args.batch_size,
      started_at: now,
      updated_at: now,
    });
  },
});

export const patchIngestRun = internalMutation({
  args: {
    run_key: v.string(),
    patch: v.object({
      status: v.optional(v.string()),
      message: v.optional(v.string()),
      date_range_start: v.optional(v.string()),
      date_range_end: v.optional(v.string()),
      total_target: v.optional(v.number()),
      fetched_total: v.optional(v.number()),
      inserted_total: v.optional(v.number()),
      offset: v.optional(v.number()),
      batch_size: v.optional(v.number()),
      finished_at: v.optional(v.number()),
    }),
  },
  handler: async (ctx, { run_key, patch }) => {
    const existing = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", run_key))
      .unique();
    if (!existing) return null;
    await ctx.db.patch(existing._id, {
      ...patch,
      updated_at: NOW(),
    });
    return existing._id;
  },
});

function mapCrimes(records: Record<string, unknown>[]): CrimeInsert[] {
  return records
    .map((r) => ({
      report_id: String(r.Report_ID ?? ""),
      report_date: String(r.Report_Date ?? ""),
      crime_type: String(r.NIBRS_Code_Name ?? ""),
      crime_against: String(r.NIBRS_Crime_Against ?? ""),
      service_area: String(r.Service_Area ?? ""),
      zip_code: String(r.Zip_Code ?? "Unknown"),
      nibrs_group: String(r.NIBRS_Group ?? ""),
      datetime_occurred: String(r.DateTime ?? r.Report_Date ?? ""),
    }))
    .filter((r) => r.report_id.length > 0 && r.report_date.length > 0);
}

function mapArrests(records: Record<string, unknown>[]): ArrestInsert[] {
  return records
    .map((r) => {
      const row = {
        report_id: String(r.Report_ID ?? ""),
        report_date: String(r.Report_Date ?? ""),
        person_id: String(r.Person ?? ""),
        offense: String(r.Offense ?? ""),
        severity: String(r.Severity ?? ""),
        service_area: String(r.Service_Area ?? ""),
        report_month: String(r.Report_Month ?? ""),
        zip_code: String(r.Zip_Code ?? "Unknown"),
        datetime_occurred: String(r.DateTime ?? r.Report_Date ?? ""),
      };
      return {
        ...row,
        unique_key: buildArrestUniqueKey(row),
      };
    })
    .filter((r) => r.report_id.length > 0 && r.report_date.length > 0);
}

function mapCalls(records: Record<string, unknown>[]): CallInsert[] {
  return records
    .map((r) => ({
      incident_number: pickString(r, ["Master_Incident_Number", "master_incident_number", "incident_number"]),
      response_date: pickString(r, ["Response_Date", "response_date"]),
      priority: pickString(r, ["Priority", "priority"]),
      problem: pickString(r, ["Problem", "problem"]),
      service_area: pickString(r, ["Service_Area", "service_area"]),
      call_type: pickString(r, ["Type", "Call_Type", "call_type"]),
      response_seconds:
        typeof r.Seconds === "number"
          ? r.Seconds
          : typeof r.seconds === "number"
            ? r.seconds
            : Number(r.Seconds ?? r.seconds ?? 0) || undefined,
      weekday: pickString(r, ["Weekday", "weekday"]),
      disposition_group: pickString(r, ["Disposition_Groups", "disposition_groups", "disposition_group"]),
      disposition_type: pickString(r, ["Disposition_Type", "disposition_type"]),
      postal_code: pickString(r, ["Postal_Code", "postal_code"], "Unknown"),
    }))
    .filter((r) => r.incident_number.length > 0 && r.response_date.length > 0);
}

async function ingestDataset(
  ctx: any,
  dataset: DatasetName,
  days: number,
  fetchAll: boolean,
  runKey?: string,
) {
  const effectiveRunKey = runKey ?? `refresh:${dataset}`;
  try {
    let inserted = 0;
    const chunkSize = 250;
    const streamCallsWrites = dataset === "calls";
    const tableHasData = Boolean(await ctx.runQuery(internal.ingest.hasTableData, { dataset }));

    if (effectiveRunKey === "refresh:calls") {
      await ctx.runMutation(internal.ingest.setIngestControl, {
        key: "calls_refresh",
        enabled: true,
      });
    }
    await ctx.runMutation(internal.ingest.beginIngestRun, {
      run_key: effectiveRunKey,
      source: dataset,
      status: "running",
      message: `Fetching ${dataset} pages from CKAN`,
      fetched_total: 0,
      inserted_total: 0,
    });
    const result = await fetchDatasetRecords({
      dataset,
      days,
      fetchAll,
      shouldStop: async () => {
        if (effectiveRunKey !== "refresh:calls") return false;
        const enabled = await ctx.runQuery(internal.ingest.getIngestControlEnabled, {
          key: "calls_refresh",
        });
        return !enabled;
      },
      onPageFetched: async ({ fetched_total, total_available, offset, page_records_data }) => {
        if (streamCallsWrites) {
          const mappedPage = mapCalls(page_records_data);
          for (let i = 0; i < mappedPage.length; i += chunkSize) {
            inserted += await ctx.runMutation(internal.ingest.upsertCallBatch, {
              rows: mappedPage.slice(i, i + chunkSize),
              skip_existing_check: !tableHasData,
            });
          }
        }
        await ctx.runMutation(internal.ingest.patchIngestRun, {
          run_key: effectiveRunKey,
          patch: {
            status: "running",
            message: streamCallsWrites
              ? `Fetched ${fetched_total.toLocaleString()} ${dataset} rows · inserted ${inserted.toLocaleString()}`
              : `Fetched ${fetched_total.toLocaleString()} ${dataset} rows`,
            fetched_total,
            inserted_total: inserted,
            total_target: total_available > 0 ? total_available : undefined,
            offset,
          },
        });
      },
    });
    if (result.stopped) {
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: effectiveRunKey,
        patch: {
          status: "paused",
          message: "Calls refresh paused",
          fetched_total: result.records.length,
          inserted_total: inserted,
          total_target: result.records.length,
          finished_at: NOW(),
        },
      });
      return { dataset, inserted, fetched: result.records.length, stopped: true };
    }

    if (dataset === "crimes") {
      const mapped = mapCrimes(result.records);
      for (let i = 0; i < mapped.length; i += chunkSize) {
        inserted += await ctx.runMutation(internal.ingest.upsertCrimeBatch, {
          rows: mapped.slice(i, i + chunkSize),
          skip_existing_check: !tableHasData,
        });
        await ctx.runMutation(internal.ingest.patchIngestRun, {
          run_key: effectiveRunKey,
          patch: {
            status: "running",
            message: `Inserted ${inserted.toLocaleString()} ${dataset} rows`,
            inserted_total: inserted,
            fetched_total: result.records.length,
            total_target: result.records.length,
          },
        });
      }
    } else if (dataset === "arrests") {
      const mapped = mapArrests(result.records);
      for (let i = 0; i < mapped.length; i += chunkSize) {
        inserted += await ctx.runMutation(internal.ingest.upsertArrestBatch, {
          rows: mapped.slice(i, i + chunkSize),
          skip_existing_check: !tableHasData,
        });
        await ctx.runMutation(internal.ingest.patchIngestRun, {
          run_key: effectiveRunKey,
          patch: {
            status: "running",
            message: `Inserted ${inserted.toLocaleString()} ${dataset} rows`,
            inserted_total: inserted,
            fetched_total: result.records.length,
            total_target: result.records.length,
          },
        });
      }
    } else if (!streamCallsWrites) {
      const mapped = mapCalls(result.records);
      for (let i = 0; i < mapped.length; i += chunkSize) {
        inserted += await ctx.runMutation(internal.ingest.upsertCallBatch, {
          rows: mapped.slice(i, i + chunkSize),
          skip_existing_check: !tableHasData,
        });
        await ctx.runMutation(internal.ingest.patchIngestRun, {
          run_key: effectiveRunKey,
          patch: {
            status: "running",
            message: `Inserted ${inserted.toLocaleString()} ${dataset} rows`,
            inserted_total: inserted,
            fetched_total: result.records.length,
            total_target: result.records.length,
          },
        });
      }
    }

    await ctx.runMutation(internal.ingest.logFetchHistory, {
      source: dataset,
      records_fetched: inserted,
      date_range_start: result.startDate,
      date_range_end: result.endDate,
      status: "success",
    });
    await ctx.runMutation(internal.ingest.clearStatsCache, {});
    await ctx.runMutation(internal.ingest.patchIngestRun, {
      run_key: effectiveRunKey,
      patch: {
        status: "success",
        message: `Completed ${dataset} refresh`,
        date_range_start: result.startDate,
        date_range_end: result.endDate,
        fetched_total: result.records.length,
        inserted_total: inserted,
        total_target: result.records.length,
        finished_at: NOW(),
      },
    });
    return { dataset, inserted, fetched: result.records.length, stopped: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown ingest error";
    await ctx.runMutation(internal.ingest.logFetchHistory, {
      source: dataset,
      records_fetched: 0,
      date_range_start: "",
      date_range_end: "",
      status: "error",
      error: message,
    });
    await ctx.runMutation(internal.ingest.patchIngestRun, {
      run_key: effectiveRunKey,
      patch: {
        status: "error",
        message,
        finished_at: NOW(),
      },
    });
    throw error;
  }
}

async function refreshCachesBestEffort(ctx: any) {
  try {
    await ctx.runAction(api.cache.refreshAnalyticsCaches, {});
  } catch (error) {
    console.error("refreshAnalyticsCaches failed after ingest", error);
  }
}

export const hasTableData = internalQuery({
  args: {
    dataset: v.union(v.literal("crimes"), v.literal("arrests"), v.literal("calls")),
  },
  handler: async (ctx, { dataset }) => {
    if (dataset === "crimes") {
      return Boolean(await ctx.db.query("crimes").first());
    }
    if (dataset === "arrests") {
      return Boolean(await ctx.db.query("arrests").first());
    }
    return Boolean(await ctx.db.query("calls_for_service").first());
  },
});

export const refreshDataset = action({
  args: {
    dataset: v.union(v.literal("crimes"), v.literal("arrests"), v.literal("calls")),
    days: v.number(),
    fetchAll: v.optional(v.boolean()),
  },
  handler: async (ctx, { dataset, days, fetchAll }) => {
    const result = await ingestDataset(ctx, dataset, days, fetchAll ?? false, `refresh:${dataset}`);
    await refreshCachesBestEffort(ctx);
    return result;
  },
});

export const refreshCallsNow = action({
  args: {},
  handler: async (ctx) => {
    const result = await ingestDataset(ctx, "calls", 30, false, "refresh:calls");
    await refreshCachesBestEffort(ctx);
    return result;
  },
});

export const refreshAllDatasets = internalAction({
  args: {
    days: v.optional(v.number()),
    fetchAll: v.optional(v.boolean()),
  },
  handler: async (ctx, { days, fetchAll }) => {
    const range = days ?? 90;
    const full = fetchAll ?? false;
    const crimes = await ingestDataset(ctx, "crimes", range, full, "refresh:crimes");
    const arrests = await ingestDataset(ctx, "arrests", range, full, "refresh:arrests");
    const calls = await ingestDataset(ctx, "calls", range, full, "refresh:calls");
    await refreshCachesBestEffort(ctx);
    return { crimes, arrests, calls };
  },
});

export const bootstrapArrestsBackfill = action({
  args: {
    startOffset: v.optional(v.number()),
    fetchSize: v.optional(v.number()),
  },
  handler: async (ctx, { startOffset, fetchSize }) => {
    const effectiveFetchSize = Math.max(fetchSize ?? ARRESTS_BACKFILL_FETCH_SIZE, 1_000);
    await ctx.runMutation(internal.ingest.beginIngestRun, {
      run_key: "backfill:arrests",
      source: "arrests_backfill",
      status: "running",
      message: "Starting arrests backfill",
      fetched_total: 0,
      inserted_total: 0,
      offset: startOffset ?? 0,
      batch_size: effectiveFetchSize,
      date_range_start: "full-backfill",
      date_range_end: "full-backfill",
    });
    await ctx.runMutation(internal.ingest.setIngestControl, {
      key: "arrests_backfill",
      enabled: true,
    });
    await ctx.scheduler.runAfter(0, internal.ingest.backfillArrestsFromOffset, {
      offset: startOffset ?? 0,
      inserted_total: 0,
      fetched_total: 0,
      batch_size: effectiveFetchSize,
      initial_total: 0,
      consecutive_noop_pages: 0,
    });
    return { started: true, offset: startOffset ?? 0, batch_size: effectiveFetchSize };
  },
});

export const bootstrapCrimesBackfill = action({
  args: {
    startOffset: v.optional(v.number()),
    fetchSize: v.optional(v.number()),
    year: v.optional(v.number()),
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
  },
  handler: async (ctx, { startOffset, fetchSize, year, startDate, endDate }) => {
    const effectiveFetchSize = Math.max(fetchSize ?? CRIMES_BACKFILL_FETCH_SIZE, 1_000);
    const targetYear = year ?? new Date().getUTCFullYear();
    const rangeStart = startDate ?? `${targetYear}-01-01`;
    const rangeEnd = endDate ?? `${targetYear}-12-31`;
    await ctx.runMutation(internal.ingest.beginIngestRun, {
      run_key: "backfill:crimes",
      source: "crimes_backfill",
      status: "running",
      message: `Starting crimes backfill for ${rangeStart} to ${rangeEnd}`,
      fetched_total: 0,
      inserted_total: 0,
      offset: startOffset ?? 0,
      batch_size: effectiveFetchSize,
      date_range_start: rangeStart,
      date_range_end: rangeEnd,
    });
    await ctx.runMutation(internal.ingest.setIngestControl, {
      key: "crimes_backfill",
      enabled: true,
    });
    await ctx.scheduler.runAfter(0, internal.ingest.backfillCrimesFromOffset, {
      offset: startOffset ?? 0,
      inserted_total: 0,
      fetched_total: 0,
      batch_size: effectiveFetchSize,
      initial_total: 0,
      consecutive_noop_pages: 0,
      start_date: rangeStart,
      end_date: rangeEnd,
    });
    return {
      started: true,
      offset: startOffset ?? 0,
      batch_size: effectiveFetchSize,
      start_date: rangeStart,
      end_date: rangeEnd,
    };
  },
});

export const backfillArrestsFromOffset = internalAction({
  args: {
    offset: v.number(),
    inserted_total: v.number(),
    fetched_total: v.number(),
    batch_size: v.number(),
    initial_total: v.number(),
    consecutive_noop_pages: v.number(),
  },
  handler: async (ctx, { offset, inserted_total, fetched_total, batch_size, initial_total, consecutive_noop_pages }) => {
    const isEnabled = await ctx.runQuery(internal.ingest.getIngestControlEnabled, {
      key: "arrests_backfill",
    });
    if (!isEnabled) {
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:arrests",
        patch: {
          status: "paused",
          message: "Arrests backfill paused",
          fetched_total,
          inserted_total,
          offset,
        },
      });
      return {
        done: true,
        stopped: true,
        reason: "manually_disabled",
        inserted_total,
        fetched_total,
        offset,
      };
    }

    const page = await fetchDatasetPage({
      dataset: "arrests",
      offset,
      limit: batch_size,
    });
    const totalTarget = initial_total > 0 ? initial_total : page.total;
    if (page.records.length === 0) {
      await ctx.runMutation(internal.ingest.logFetchHistory, {
        source: "arrests_backfill",
        records_fetched: inserted_total,
        date_range_start: "full-backfill",
        date_range_end: "full-backfill",
        status: "success",
      });
      await ctx.runMutation(internal.ingest.clearStatsCache, {});
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:arrests",
        patch: {
          status: "success",
          message: "Arrests backfill complete",
          fetched_total,
          inserted_total,
          total_target: totalTarget,
          offset,
          finished_at: NOW(),
        },
      });
      return {
        done: true,
        inserted_total,
        fetched_total,
        offset,
        total: totalTarget,
      };
    }

    // Deduplicate report IDs inside this CKAN page before inserting.
    const mapped = Array.from(
      new Map(mapArrests(page.records).map((row) => [row.report_id, row])).values(),
    );
    let inserted = 0;
    for (let i = 0; i < mapped.length; i += ARRESTS_BACKFILL_WRITE_CHUNK_SIZE) {
      inserted += await ctx.runMutation(internal.ingest.upsertArrestBatch, {
        rows: mapped.slice(i, i + ARRESTS_BACKFILL_WRITE_CHUNK_SIZE),
      });
    }

    const nextOffset = offset + page.records.length;
    const nextFetchedTotal = fetched_total + page.records.length;
    const nextInsertedTotal = inserted_total + inserted;
    const nextNoopPages = inserted === 0 ? consecutive_noop_pages + 1 : 0;
    const reachedEnd = page.records.length < batch_size || nextFetchedTotal >= totalTarget;
    const noProgressStop = nextNoopPages >= 5;

    if (reachedEnd || noProgressStop) {
      await ctx.runMutation(internal.ingest.logFetchHistory, {
        source: "arrests_backfill",
        records_fetched: nextInsertedTotal,
        date_range_start: "full-backfill",
        date_range_end: "full-backfill",
        status: noProgressStop ? "stopped_noop" : "success",
      });
      await ctx.runMutation(internal.ingest.clearStatsCache, {});
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:arrests",
        patch: {
          status: noProgressStop ? "stopped_noop" : "success",
          message: noProgressStop
            ? "Arrests backfill stopped after repeated no-op pages"
            : "Arrests backfill complete",
          fetched_total: nextFetchedTotal,
          inserted_total: nextInsertedTotal,
          total_target: totalTarget,
          offset: nextOffset,
          finished_at: NOW(),
        },
      });
      return {
        done: true,
        inserted_this_page: inserted,
        inserted_total: nextInsertedTotal,
        fetched_total: nextFetchedTotal,
        offset: nextOffset,
        total: totalTarget,
        stopped: noProgressStop,
        reason: noProgressStop ? "no_new_records" : "complete",
      };
    }

    await ctx.runMutation(internal.ingest.patchIngestRun, {
      run_key: "backfill:arrests",
      patch: {
        status: "running",
        message: `Arrests backfill in progress (${nextFetchedTotal.toLocaleString()} fetched)`,
        fetched_total: nextFetchedTotal,
        inserted_total: nextInsertedTotal,
        total_target: totalTarget,
        offset: nextOffset,
        batch_size,
      },
    });

    await ctx.scheduler.runAfter(0, internal.ingest.backfillArrestsFromOffset, {
      offset: nextOffset,
      inserted_total: nextInsertedTotal,
      fetched_total: nextFetchedTotal,
      batch_size,
      initial_total: totalTarget,
      consecutive_noop_pages: nextNoopPages,
    });

    return {
      done: false,
      inserted_this_page: inserted,
      inserted_total: nextInsertedTotal,
      fetched_total: nextFetchedTotal,
      offset: nextOffset,
      total: totalTarget,
      next_batch_size: batch_size,
    };
  },
});

export const backfillCrimesFromOffset = internalAction({
  args: {
    offset: v.number(),
    inserted_total: v.number(),
    fetched_total: v.number(),
    batch_size: v.number(),
    initial_total: v.number(),
    consecutive_noop_pages: v.number(),
    start_date: v.string(),
    end_date: v.string(),
  },
  handler: async (
    ctx,
    {
      offset,
      inserted_total,
      fetched_total,
      batch_size,
      initial_total,
      consecutive_noop_pages,
      start_date,
      end_date,
    },
  ) => {
    const isEnabled = await ctx.runQuery(internal.ingest.getIngestControlEnabled, {
      key: "crimes_backfill",
    });
    if (!isEnabled) {
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:crimes",
        patch: {
          status: "paused",
          message: "Crimes backfill paused",
          fetched_total,
          inserted_total,
          offset,
        },
      });
      return {
        done: true,
        stopped: true,
        reason: "manually_disabled",
        inserted_total,
        fetched_total,
        offset,
      };
    }

    const page = await fetchDatasetPage({
      dataset: "crimes",
      offset,
      limit: batch_size,
    });
    const totalTarget = initial_total > 0 ? initial_total : page.total;
    if (page.records.length === 0) {
      await ctx.runMutation(internal.ingest.logFetchHistory, {
        source: "crimes_backfill",
        records_fetched: inserted_total,
        date_range_start: start_date,
        date_range_end: end_date,
        status: "success",
      });
      await ctx.runMutation(internal.ingest.clearStatsCache, {});
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:crimes",
        patch: {
          status: "success",
          message: "Crimes backfill complete",
          fetched_total,
          inserted_total,
          total_target: totalTarget,
          offset,
          finished_at: NOW(),
        },
      });
      return {
        done: true,
        inserted_total,
        fetched_total,
        offset,
        total: totalTarget,
      };
    }

    const oldestPageDate = String(page.records[page.records.length - 1]?.Report_Date ?? "");
    const filteredPageRecords = page.records.filter((record) => {
      const reportDate = String(record.Report_Date ?? "");
      return reportDate.length > 0 && reportDate >= start_date && reportDate <= end_date;
    });
    const mapped = Array.from(
      new Map(mapCrimes(filteredPageRecords).map((row) => [row.report_id, row])).values(),
    );
    let inserted = 0;
    for (let i = 0; i < mapped.length; i += CRIMES_BACKFILL_WRITE_CHUNK_SIZE) {
      inserted += await ctx.runMutation(internal.ingest.upsertCrimeBatch, {
        rows: mapped.slice(i, i + CRIMES_BACKFILL_WRITE_CHUNK_SIZE),
      });
    }

    const nextOffset = offset + page.records.length;
    const nextFetchedTotal = fetched_total + page.records.length;
    const nextInsertedTotal = inserted_total + inserted;
    const nextNoopPages = inserted === 0 ? consecutive_noop_pages + 1 : 0;
    const passedDateRange = oldestPageDate.length > 0 && oldestPageDate < start_date;
    const reachedEnd = page.records.length < batch_size || nextFetchedTotal >= totalTarget;
    const noProgressStop = nextNoopPages >= 5;

    if (reachedEnd || noProgressStop || passedDateRange) {
      await ctx.runMutation(internal.ingest.logFetchHistory, {
        source: "crimes_backfill",
        records_fetched: nextInsertedTotal,
        date_range_start: start_date,
        date_range_end: end_date,
        status: noProgressStop ? "stopped_noop" : "success",
      });
      await ctx.runMutation(internal.ingest.clearStatsCache, {});
      await ctx.runMutation(internal.ingest.patchIngestRun, {
        run_key: "backfill:crimes",
        patch: {
          status: noProgressStop ? "stopped_noop" : "success",
          message: noProgressStop
            ? "Crimes backfill stopped after repeated no-op pages"
            : passedDateRange
              ? "Crimes backfill complete for requested date range"
              : "Crimes backfill complete",
          fetched_total: nextFetchedTotal,
          inserted_total: nextInsertedTotal,
          total_target: totalTarget,
          offset: nextOffset,
          date_range_start: start_date,
          date_range_end: end_date,
          finished_at: NOW(),
        },
      });
      return {
        done: true,
        inserted_this_page: inserted,
        inserted_total: nextInsertedTotal,
        fetched_total: nextFetchedTotal,
        offset: nextOffset,
        total: totalTarget,
        stopped: noProgressStop,
        reason: noProgressStop
          ? "no_new_records"
          : passedDateRange
            ? "range_exhausted"
            : "complete",
      };
    }

    await ctx.runMutation(internal.ingest.patchIngestRun, {
      run_key: "backfill:crimes",
      patch: {
        status: "running",
        message: `Crimes backfill in progress (${nextFetchedTotal.toLocaleString()} fetched)`,
        fetched_total: nextFetchedTotal,
        inserted_total: nextInsertedTotal,
        total_target: totalTarget,
        offset: nextOffset,
        batch_size,
        date_range_start: start_date,
        date_range_end: end_date,
      },
    });

    await ctx.scheduler.runAfter(0, internal.ingest.backfillCrimesFromOffset, {
      offset: nextOffset,
      inserted_total: nextInsertedTotal,
      fetched_total: nextFetchedTotal,
      batch_size,
      initial_total: totalTarget,
      consecutive_noop_pages: nextNoopPages,
      start_date,
      end_date,
    });

    return {
      done: false,
      inserted_this_page: inserted,
      inserted_total: nextInsertedTotal,
      fetched_total: nextFetchedTotal,
      offset: nextOffset,
      total: totalTarget,
      next_batch_size: batch_size,
      start_date,
      end_date,
    };
  },
});

export const setIngestControl = internalMutation({
  args: { key: v.string(), enabled: v.boolean() },
  handler: async (ctx, { key, enabled }) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled, updated_at: NOW() });
      return existing._id;
    }
    return await ctx.db.insert("ingest_controls", { key, enabled, updated_at: NOW() });
  },
});

export const getIngestControlEnabled = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const control = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return control?.enabled ?? true;
  },
});

export const stopArrestsBackfill = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", "arrests_backfill"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: false, updated_at: NOW() });
    } else {
      await ctx.db.insert("ingest_controls", {
        key: "arrests_backfill",
        enabled: false,
        updated_at: NOW(),
      });
    }
    const run = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", "backfill:arrests"))
      .unique();
    if (run) {
      await ctx.db.patch(run._id, {
        status: "paused",
        message: "Arrests backfill paused",
        updated_at: NOW(),
      });
    }
    return { stopped: true };
  },
});

export const stopCrimesBackfill = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", "crimes_backfill"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: false, updated_at: NOW() });
    } else {
      await ctx.db.insert("ingest_controls", {
        key: "crimes_backfill",
        enabled: false,
        updated_at: NOW(),
      });
    }
    const run = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", "backfill:crimes"))
      .unique();
    if (run) {
      await ctx.db.patch(run._id, {
        status: "paused",
        message: "Crimes backfill paused",
        updated_at: NOW(),
      });
    }
    return { stopped: true };
  },
});

export const stopCallsRefresh = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", "calls_refresh"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: false, updated_at: NOW() });
    } else {
      await ctx.db.insert("ingest_controls", {
        key: "calls_refresh",
        enabled: false,
        updated_at: NOW(),
      });
    }
    const run = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", "refresh:calls"))
      .unique();
    if (run) {
      await ctx.db.patch(run._id, {
        status: "paused",
        message: "Calls refresh paused",
        updated_at: NOW(),
        finished_at: NOW(),
      });
    }
    return { stopped: true };
  },
});

export const startArrestsBackfill = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", "arrests_backfill"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: true, updated_at: NOW() });
    } else {
      await ctx.db.insert("ingest_controls", {
        key: "arrests_backfill",
        enabled: true,
        updated_at: NOW(),
      });
    }
    const run = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", "backfill:arrests"))
      .unique();
    if (run) {
      await ctx.db.patch(run._id, {
        status: "running",
        message: "Arrests backfill resumed",
        updated_at: NOW(),
      });
    }
    return { started: true };
  },
});

export const startCrimesBackfill = mutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", "crimes_backfill"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled: true, updated_at: NOW() });
    } else {
      await ctx.db.insert("ingest_controls", {
        key: "crimes_backfill",
        enabled: true,
        updated_at: NOW(),
      });
    }
    const run = await ctx.db
      .query("ingest_runs")
      .withIndex("by_run_key", (q) => q.eq("run_key", "backfill:crimes"))
      .unique();
    if (run) {
      await ctx.db.patch(run._id, {
        status: "running",
        message: "Crimes backfill resumed",
        updated_at: NOW(),
      });
    }
    return { started: true };
  },
});

export const getIngestControlStatus = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const existing = await ctx.db
      .query("ingest_controls")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return {
      enabled: existing?.enabled ?? true,
      updated_at: existing?.updated_at ?? null,
    };
  },
});

export const getIngestRuns = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("ingest_runs").withIndex("by_updated_at").order("desc").take(12);
  },
});

export const getArrestsPageForDedupe = internalQuery({
  args: { cursor: v.optional(v.string()), pageSize: v.number() },
  handler: async (ctx, { cursor, pageSize }) => {
    return await ctx.db
      .query("arrests")
      .withIndex("by_report_date")
      .paginate({ cursor: cursor ?? null, numItems: pageSize });
  },
});

export const deleteArrestsByIds = internalMutation({
  args: { ids: v.array(v.id("arrests")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      await ctx.db.delete(id);
    }
    return ids.length;
  },
});

export const patchArrestsUniqueKeys = internalMutation({
  args: { rows: v.array(v.object({ id: v.id("arrests"), unique_key: v.string() })) },
  handler: async (ctx, { rows }) => {
    for (const row of rows) {
      await ctx.db.patch(row.id, { unique_key: row.unique_key });
    }
    return rows.length;
  },
});

export const dedupeArrests = action({
  args: {
    pageSize: v.optional(v.number()),
    deleteChunkSize: v.optional(v.number()),
    cursor: v.optional(v.string()),
    maxPages: v.optional(v.number()),
  },
  handler: async (ctx, { pageSize, deleteChunkSize, cursor, maxPages }) => {
    const effectivePageSize = Math.max(100, Math.min(pageSize ?? 2000, 5000));
    const effectiveDeleteChunk = Math.max(50, Math.min(deleteChunkSize ?? 500, 1000));
    const effectiveMaxPages = Math.max(1, Math.min(maxPages ?? 50, 200));
    const seen = new Set<string>();
    let nextCursor: string | null = cursor ?? null;
    let duplicatesDeleted = 0;
    let keysPatched = 0;
    let scanned = 0;
    let pages = 0;

    while (pages < effectiveMaxPages) {
      const page: {
        page: ArrestRowForDedupe[];
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runQuery(internal.ingest.getArrestsPageForDedupe, {
        cursor: nextCursor ?? undefined,
        pageSize: effectivePageSize,
      });
      pages += 1;
      scanned += page.page.length;

      const duplicateIds: Id<"arrests">[] = [];
      const missingKeyPatches: Array<{ id: Id<"arrests">; unique_key: string }> = [];
      for (const row of page.page) {
        const uniqueKey =
          row.unique_key ||
          buildArrestUniqueKey({
            report_id: row.report_id,
            report_date: row.report_date,
            person_id: row.person_id,
            offense: row.offense,
            severity: row.severity,
            service_area: row.service_area,
            zip_code: row.zip_code,
          });
        if (!row.unique_key) {
          missingKeyPatches.push({ id: row._id, unique_key: uniqueKey });
        }
        if (seen.has(uniqueKey)) {
          duplicateIds.push(row._id);
          continue;
        }
        seen.add(uniqueKey);
      }

      for (let i = 0; i < duplicateIds.length; i += effectiveDeleteChunk) {
        const chunk = duplicateIds.slice(i, i + effectiveDeleteChunk);
        duplicatesDeleted += await ctx.runMutation(internal.ingest.deleteArrestsByIds, {
          ids: chunk,
        });
      }
      for (let i = 0; i < missingKeyPatches.length; i += effectiveDeleteChunk) {
        const chunk = missingKeyPatches.slice(i, i + effectiveDeleteChunk);
        keysPatched += await ctx.runMutation(internal.ingest.patchArrestsUniqueKeys, {
          rows: chunk,
        });
      }

      if (page.isDone) {
        nextCursor = null;
        break;
      }
      nextCursor = page.continueCursor;
    }

    return {
      scanned,
      duplicates_deleted: duplicatesDeleted,
      unique_keys_patched: keysPatched,
      unique_remaining_estimate: seen.size,
      pages,
      next_cursor: nextCursor,
      finished: nextCursor === null,
    };
  },
});


export const seedApiKey = mutation({
  args: { key_hash: v.string(), description: v.string() },
  handler: async (ctx, { key_hash, description }) => {
    const existing = await ctx.db
      .query("api_keys")
      .withIndex("by_key_hash", (q) => q.eq("key_hash", key_hash))
      .unique();
    if (existing) return existing._id;
    return ctx.db.insert("api_keys", {
      key_hash,
      description,
      created_at: NOW(),
    });
  },
});

export const latestFetches = query({
  args: {},
  handler: async (ctx) => {
    return ctx.db.query("fetch_history").order("desc").take(20);
  },
});
