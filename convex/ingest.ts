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
import { getWeightedSeverity } from "./model/crimeSeverity";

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
  unique_key?: string;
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

function responseDateOnly(value: string): string {
  return value.split(" ")[0] ?? value;
}

function hasUsableZip(value: string | undefined): value is string {
  return Boolean(value && value !== "Unknown" && !value.includes("Out of"));
}

async function applyInsightsDailyDelta(
  ctx: any,
  report_date: string,
  delta: {
    crimes?: number;
    arrests?: number;
    calls?: number;
    weighted_total?: number;
    weighted_violent?: number;
    weighted_property?: number;
  },
) {
  const existing = await ctx.db
    .query("insights_daily")
    .withIndex("by_report_date", (q: any) => q.eq("report_date", report_date))
    .unique();
  if (existing) {
    await ctx.db.patch("insights_daily", existing._id, {
      crimes: existing.crimes + (delta.crimes ?? 0),
      arrests: existing.arrests + (delta.arrests ?? 0),
      calls: existing.calls + (delta.calls ?? 0),
      weighted_total: existing.weighted_total + (delta.weighted_total ?? 0),
      weighted_violent: existing.weighted_violent + (delta.weighted_violent ?? 0),
      weighted_property: existing.weighted_property + (delta.weighted_property ?? 0),
      updated_at: NOW(),
    });
    return;
  }
  await ctx.db.insert("insights_daily", {
    report_date,
    crimes: delta.crimes ?? 0,
    arrests: delta.arrests ?? 0,
    calls: delta.calls ?? 0,
    weighted_total: delta.weighted_total ?? 0,
    weighted_violent: delta.weighted_violent ?? 0,
    weighted_property: delta.weighted_property ?? 0,
    updated_at: NOW(),
  });
}

async function applyInsightsAreaDelta(
  ctx: any,
  report_date: string,
  service_area: string,
  delta: { crimes?: number; arrests?: number; calls?: number },
) {
  const existing = await ctx.db
    .query("insights_area_daily")
    .withIndex("by_report_date_and_service_area", (q: any) =>
      q.eq("report_date", report_date).eq("service_area", service_area),
    )
    .unique();
  if (existing) {
    await ctx.db.patch("insights_area_daily", existing._id, {
      crimes: existing.crimes + (delta.crimes ?? 0),
      arrests: existing.arrests + (delta.arrests ?? 0),
      calls: existing.calls + (delta.calls ?? 0),
      updated_at: NOW(),
    });
    return;
  }
  await ctx.db.insert("insights_area_daily", {
    report_date,
    service_area,
    crimes: delta.crimes ?? 0,
    arrests: delta.arrests ?? 0,
    calls: delta.calls ?? 0,
    updated_at: NOW(),
  });
}

async function applyInsightsZipDelta(
  ctx: any,
  report_date: string,
  zip_code: string,
  delta: { crime_score?: number; arrest_score?: number },
) {
  const existing = await ctx.db
    .query("insights_zip_daily")
    .withIndex("by_report_date_and_zip_code", (q: any) =>
      q.eq("report_date", report_date).eq("zip_code", zip_code),
    )
    .unique();
  if (existing) {
    await ctx.db.patch("insights_zip_daily", existing._id, {
      crime_score: existing.crime_score + (delta.crime_score ?? 0),
      arrest_score: existing.arrest_score + (delta.arrest_score ?? 0),
      updated_at: NOW(),
    });
    return;
  }
  await ctx.db.insert("insights_zip_daily", {
    report_date,
    zip_code,
    crime_score: delta.crime_score ?? 0,
    arrest_score: delta.arrest_score ?? 0,
    updated_at: NOW(),
  });
}

async function applyInsightsCrimeTypeDelta(
  ctx: any,
  report_date: string,
  crime_type: string,
  count: number,
) {
  const existing = await ctx.db
    .query("insights_crime_type_daily")
    .withIndex("by_report_date_and_crime_type", (q: any) =>
      q.eq("report_date", report_date).eq("crime_type", crime_type),
    )
    .unique();
  if (existing) {
    await ctx.db.patch("insights_crime_type_daily", existing._id, {
      count: existing.count + count,
      updated_at: NOW(),
    });
    return;
  }
  await ctx.db.insert("insights_crime_type_daily", {
    report_date,
    crime_type,
    count,
    updated_at: NOW(),
  });
}

async function applyCrimeInsightRollups(ctx: any, rows: CrimeInsert[]) {
  const daily = new Map<
    string,
    {
      crimes: number;
      weighted_total: number;
      weighted_violent: number;
      weighted_property: number;
    }
  >();
  const area = new Map<string, { report_date: string; service_area: string; crimes: number }>();
  const zip = new Map<string, { report_date: string; zip_code: string; crime_score: number }>();
  const crimeType = new Map<string, { report_date: string; crime_type: string; count: number }>();

  for (const row of rows) {
    const severity = getWeightedSeverity(row.crime_type, row.crime_against);
    const dailyEntry = daily.get(row.report_date) ?? {
      crimes: 0,
      weighted_total: 0,
      weighted_violent: 0,
      weighted_property: 0,
    };
    dailyEntry.crimes += 1;
    dailyEntry.weighted_total += severity;
    if ((row.crime_against ?? "").toUpperCase() === "PERSON") {
      dailyEntry.weighted_violent += severity;
    } else {
      dailyEntry.weighted_property += severity;
    }
    daily.set(row.report_date, dailyEntry);

    const areaKey = `${row.report_date}|${row.service_area}`;
    const areaEntry = area.get(areaKey) ?? {
      report_date: row.report_date,
      service_area: row.service_area,
      crimes: 0,
    };
    areaEntry.crimes += 1;
    area.set(areaKey, areaEntry);

    if (hasUsableZip(row.zip_code)) {
      const zipKey = `${row.report_date}|${row.zip_code}`;
      const zipEntry = zip.get(zipKey) ?? {
        report_date: row.report_date,
        zip_code: row.zip_code,
        crime_score: 0,
      };
      zipEntry.crime_score += 3;
      zip.set(zipKey, zipEntry);
    }

    const crimeTypeKey = `${row.report_date}|${row.crime_type}`;
    const crimeTypeEntry = crimeType.get(crimeTypeKey) ?? {
      report_date: row.report_date,
      crime_type: row.crime_type,
      count: 0,
    };
    crimeTypeEntry.count += 1;
    crimeType.set(crimeTypeKey, crimeTypeEntry);
  }

  for (const [report_date, delta] of daily.entries()) {
    await applyInsightsDailyDelta(ctx, report_date, delta);
  }
  for (const delta of area.values()) {
    await applyInsightsAreaDelta(ctx, delta.report_date, delta.service_area, {
      crimes: delta.crimes,
    });
  }
  for (const delta of zip.values()) {
    await applyInsightsZipDelta(ctx, delta.report_date, delta.zip_code, {
      crime_score: delta.crime_score,
    });
  }
  for (const delta of crimeType.values()) {
    await applyInsightsCrimeTypeDelta(ctx, delta.report_date, delta.crime_type, delta.count);
  }
}

async function applyArrestInsightRollups(ctx: any, rows: ArrestInsert[]) {
  const daily = new Map<string, { arrests: number }>();
  const area = new Map<string, { report_date: string; service_area: string; arrests: number }>();
  const zip = new Map<string, { report_date: string; zip_code: string; arrest_score: number }>();

  for (const row of rows) {
    const dailyEntry = daily.get(row.report_date) ?? { arrests: 0 };
    dailyEntry.arrests += 1;
    daily.set(row.report_date, dailyEntry);

    const areaKey = `${row.report_date}|${row.service_area}`;
    const areaEntry = area.get(areaKey) ?? {
      report_date: row.report_date,
      service_area: row.service_area,
      arrests: 0,
    };
    areaEntry.arrests += 1;
    area.set(areaKey, areaEntry);

    if (hasUsableZip(row.zip_code)) {
      const zipKey = `${row.report_date}|${row.zip_code}`;
      const zipEntry = zip.get(zipKey) ?? {
        report_date: row.report_date,
        zip_code: row.zip_code,
        arrest_score: 0,
      };
      zipEntry.arrest_score += 2;
      zip.set(zipKey, zipEntry);
    }
  }

  for (const [report_date, delta] of daily.entries()) {
    await applyInsightsDailyDelta(ctx, report_date, delta);
  }
  for (const delta of area.values()) {
    await applyInsightsAreaDelta(ctx, delta.report_date, delta.service_area, {
      arrests: delta.arrests,
    });
  }
  for (const delta of zip.values()) {
    await applyInsightsZipDelta(ctx, delta.report_date, delta.zip_code, {
      arrest_score: delta.arrest_score,
    });
  }
}

async function applyCallInsightRollups(
  ctx: any,
  rows: Array<{ response_date: string; service_area: string }>,
  direction: 1 | -1 = 1,
) {
  const daily = new Map<string, { calls: number }>();
  const area = new Map<string, { report_date: string; service_area: string; calls: number }>();

  for (const row of rows) {
    const report_date = responseDateOnly(row.response_date);
    const dailyEntry = daily.get(report_date) ?? { calls: 0 };
    dailyEntry.calls += direction;
    daily.set(report_date, dailyEntry);

    const areaKey = `${report_date}|${row.service_area}`;
    const areaEntry = area.get(areaKey) ?? {
      report_date,
      service_area: row.service_area,
      calls: 0,
    };
    areaEntry.calls += direction;
    area.set(areaKey, areaEntry);
  }

  for (const [report_date, delta] of daily.entries()) {
    await applyInsightsDailyDelta(ctx, report_date, delta);
  }
  for (const delta of area.values()) {
    await applyInsightsAreaDelta(ctx, delta.report_date, delta.service_area, {
      calls: delta.calls,
    });
  }
}

export const upsertCrimeBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const insertedRows: CrimeInsert[] = [];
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
      insertedRows.push(row);
    }
    if (insertedRows.length > 0) {
      await applyCrimeInsightRollups(ctx, insertedRows);
    }
    return inserted;
  },
});

export const upsertArrestBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const insertedRows: ArrestInsert[] = [];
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
      insertedRows.push(row);
    }
    if (insertedRows.length > 0) {
      await applyArrestInsightRollups(ctx, insertedRows);
    }
    return inserted;
  },
});

export const upsertCallBatch = internalMutation({
  args: { rows: v.array(v.any()), skip_existing_check: v.optional(v.boolean()) },
  handler: async (ctx, { rows, skip_existing_check }) => {
    let inserted = 0;
    const insertedRows: CallInsert[] = [];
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
          const oldDate = responseDateOnly(existing.response_date);
          const nextDate = responseDateOnly(row.response_date);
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
          if (oldDate !== nextDate || existing.service_area !== row.service_area) {
            await applyCallInsightRollups(
              ctx,
              [{ response_date: existing.response_date, service_area: existing.service_area }],
              -1,
            );
            await applyCallInsightRollups(
              ctx,
              [{ response_date: row.response_date, service_area: row.service_area }],
              1,
            );
          }
          continue;
        }
      }
      await ctx.db.insert("calls_for_service", { ...row, created_at: NOW() });
      inserted += 1;
      insertedRows.push(row);
    }
    if (insertedRows.length > 0) {
      await applyCallInsightRollups(ctx, insertedRows);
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

export const getInsightRollupStatus = internalQuery({
  args: {},
  handler: async (ctx) => {
    const [daily, area, zip, crimeType] = await Promise.all([
      ctx.db.query("insights_daily").first(),
      ctx.db.query("insights_area_daily").first(),
      ctx.db.query("insights_zip_daily").first(),
      ctx.db.query("insights_crime_type_daily").first(),
    ]);
    return {
      has_daily: Boolean(daily),
      has_area: Boolean(area),
      has_zip: Boolean(zip),
      has_crime_type: Boolean(crimeType),
    };
  },
});

export const getCrimesPageForInsightRollups = internalQuery({
  args: { cursor: v.optional(v.string()), pageSize: v.number() },
  handler: async (ctx, { cursor, pageSize }) => {
    return await ctx.db
      .query("crimes")
      .withIndex("by_report_date")
      .paginate({ cursor: cursor ?? null, numItems: pageSize });
  },
});

export const getArrestsPageForInsightRollups = internalQuery({
  args: { cursor: v.optional(v.string()), pageSize: v.number() },
  handler: async (ctx, { cursor, pageSize }) => {
    return await ctx.db
      .query("arrests")
      .withIndex("by_report_date")
      .paginate({ cursor: cursor ?? null, numItems: pageSize });
  },
});

export const getCallsPageForInsightRollups = internalQuery({
  args: { cursor: v.optional(v.string()), pageSize: v.number() },
  handler: async (ctx, { cursor, pageSize }) => {
    return await ctx.db
      .query("calls_for_service")
      .withIndex("by_response_date")
      .paginate({ cursor: cursor ?? null, numItems: pageSize });
  },
});

export const applyCrimeInsightRollupPage = internalMutation({
  args: { rows: v.array(v.any()) },
  handler: async (ctx, { rows }) => {
    await applyCrimeInsightRollups(ctx, rows as CrimeInsert[]);
    return rows.length;
  },
});

export const applyArrestInsightRollupPage = internalMutation({
  args: { rows: v.array(v.any()) },
  handler: async (ctx, { rows }) => {
    await applyArrestInsightRollups(ctx, rows as ArrestInsert[]);
    return rows.length;
  },
});

export const applyCallInsightRollupPage = internalMutation({
  args: { rows: v.array(v.any()) },
  handler: async (ctx, { rows }) => {
    await applyCallInsightRollups(
      ctx,
      (rows as CallInsert[]).map((row) => ({
        response_date: row.response_date,
        service_area: row.service_area,
      })),
    );
    return rows.length;
  },
});

export const getInsightsDailyIdsPage = internalQuery({
  args: { pageSize: v.number() },
  handler: async (ctx, { pageSize }) => {
    return (await ctx.db.query("insights_daily").take(pageSize)).map((doc) => doc._id);
  },
});

export const getInsightsAreaIdsPage = internalQuery({
  args: { pageSize: v.number() },
  handler: async (ctx, { pageSize }) => {
    return (await ctx.db.query("insights_area_daily").take(pageSize)).map((doc) => doc._id);
  },
});

export const getInsightsZipIdsPage = internalQuery({
  args: { pageSize: v.number() },
  handler: async (ctx, { pageSize }) => {
    return (await ctx.db.query("insights_zip_daily").take(pageSize)).map((doc) => doc._id);
  },
});

export const getInsightsCrimeTypeIdsPage = internalQuery({
  args: { pageSize: v.number() },
  handler: async (ctx, { pageSize }) => {
    return (await ctx.db.query("insights_crime_type_daily").take(pageSize)).map((doc) => doc._id);
  },
});

export const deleteInsightsDailyByIds = internalMutation({
  args: { ids: v.array(v.id("insights_daily")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      await ctx.db.delete("insights_daily", id);
    }
    return ids.length;
  },
});

export const deleteInsightsAreaByIds = internalMutation({
  args: { ids: v.array(v.id("insights_area_daily")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      await ctx.db.delete("insights_area_daily", id);
    }
    return ids.length;
  },
});

export const deleteInsightsZipByIds = internalMutation({
  args: { ids: v.array(v.id("insights_zip_daily")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      await ctx.db.delete("insights_zip_daily", id);
    }
    return ids.length;
  },
});

export const deleteInsightsCrimeTypeByIds = internalMutation({
  args: { ids: v.array(v.id("insights_crime_type_daily")) },
  handler: async (ctx, { ids }) => {
    for (const id of ids) {
      await ctx.db.delete("insights_crime_type_daily", id);
    }
    return ids.length;
  },
});

export const rebuildInsightRollups = action({
  args: {},
  handler: async (ctx) => {
    const pageSize = 500;
    type RollupPage<T> = {
      page: T[];
      isDone: boolean;
      continueCursor: string;
    };

    while (true) {
      const ids = await ctx.runQuery(internal.ingest.getInsightsDailyIdsPage, { pageSize });
      if (ids.length === 0) break;
      await ctx.runMutation(internal.ingest.deleteInsightsDailyByIds, { ids });
    }
    while (true) {
      const ids = await ctx.runQuery(internal.ingest.getInsightsAreaIdsPage, { pageSize });
      if (ids.length === 0) break;
      await ctx.runMutation(internal.ingest.deleteInsightsAreaByIds, { ids });
    }
    while (true) {
      const ids = await ctx.runQuery(internal.ingest.getInsightsZipIdsPage, { pageSize });
      if (ids.length === 0) break;
      await ctx.runMutation(internal.ingest.deleteInsightsZipByIds, { ids });
    }
    while (true) {
      const ids = await ctx.runQuery(internal.ingest.getInsightsCrimeTypeIdsPage, { pageSize });
      if (ids.length === 0) break;
      await ctx.runMutation(internal.ingest.deleteInsightsCrimeTypeByIds, { ids });
    }

    let crimeCursor: string | null = null;
    let crimeRows = 0;
    while (true) {
      const page: RollupPage<CrimeInsert> = await ctx.runQuery(
        internal.ingest.getCrimesPageForInsightRollups,
        {
        cursor: crimeCursor ?? undefined,
        pageSize,
        },
      );
      if (page.page.length === 0) break;
      await ctx.runMutation(internal.ingest.applyCrimeInsightRollupPage, {
        rows: page.page,
      });
      crimeRows += page.page.length;
      if (page.isDone) break;
      crimeCursor = page.continueCursor;
    }

    let arrestCursor: string | null = null;
    let arrestRows = 0;
    while (true) {
      const page: RollupPage<ArrestInsert> = await ctx.runQuery(
        internal.ingest.getArrestsPageForInsightRollups,
        {
        cursor: arrestCursor ?? undefined,
        pageSize,
        },
      );
      if (page.page.length === 0) break;
      await ctx.runMutation(internal.ingest.applyArrestInsightRollupPage, {
        rows: page.page,
      });
      arrestRows += page.page.length;
      if (page.isDone) break;
      arrestCursor = page.continueCursor;
    }

    let callCursor: string | null = null;
    let callRows = 0;
    while (true) {
      const page: RollupPage<CallInsert> = await ctx.runQuery(
        internal.ingest.getCallsPageForInsightRollups,
        {
        cursor: callCursor ?? undefined,
        pageSize,
        },
      );
      if (page.page.length === 0) break;
      await ctx.runMutation(internal.ingest.applyCallInsightRollupPage, {
        rows: page.page,
      });
      callRows += page.page.length;
      if (page.isDone) break;
      callCursor = page.continueCursor;
    }

    await ctx.runMutation(internal.ingest.clearStatsCache, {});
    await ctx.runAction(api.cache.refreshAnalyticsCaches, {});

    return {
      ok: true,
      crimeRows,
      arrestRows,
      callRows,
    };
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
