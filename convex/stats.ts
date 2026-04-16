import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

type CrimeDoc = {
  report_id: string;
  report_date: string;
  crime_type: string;
  crime_against: string;
  service_area: string;
  zip_code: string;
  nibrs_group: string;
};

type ArrestDoc = {
  report_id: string;
  report_date: string;
  person_id: string;
  offense: string;
  severity: string;
  service_area: string;
  report_month?: string;
  zip_code?: string;
};

type CallDoc = {
  incident_number: string;
  response_date: string;
  priority: string;
  problem: string;
  call_type: string;
  service_area: string;
  postal_code?: string;
  disposition_type?: string;
  response_seconds?: number;
  weekday?: string;
};

type InsightsDailyDoc = {
  report_date: string;
  calls: number;
};

type ZipBoundaryDoc = {
  zip_code: string;
  properties: Record<string, unknown>;
  geometry: Record<string, unknown>;
};

type ZipBoundaryFeatureInput = {
  zip_code: string;
  properties: Record<string, unknown>;
  geometry: Record<string, unknown>;
};

const EXPECTED_SATX_ZIP_BOUNDARIES = 61;

function dateOnly(value: string): string {
  return value.split(" ")[0] ?? value;
}

function daysBackFromAnchor(anchor: string, days: number): string {
  const d = new Date(`${anchor}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10);
}

function countBy<T>(rows: T[], keyFn: (row: T) => string): [string, number][] {
  const map = new Map<string, number>();
  for (const row of rows) {
    const key = keyFn(row);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

async function getLatestCrimeDate(ctx: unknown): Promise<string | null> {
  const db = (
    ctx as {
      db: {
        query: (table: string) => {
          withIndex: (
            name: string,
          ) => {
            order: (
              direction: "asc" | "desc",
            ) => {
              first: () => Promise<{ report_date?: string } | null>;
            };
          };
        };
      };
    }
  ).db;
  const latest = await db.query("crimes").withIndex("by_report_date").order("desc").first();
  return latest?.report_date ?? null;
}

async function getLatestArrestDate(ctx: unknown): Promise<string | null> {
  const db = (
    ctx as {
      db: {
        query: (table: string) => {
          withIndex: (
            name: string,
          ) => {
            order: (
              direction: "asc" | "desc",
            ) => {
              first: () => Promise<{ report_date?: string } | null>;
            };
          };
        };
      };
    }
  ).db;
  const latest = await db.query("arrests").withIndex("by_report_date").order("desc").first();
  return latest?.report_date ?? null;
}

async function getLatestCallDate(ctx: unknown): Promise<string | null> {
  const db = (
    ctx as {
      db: {
        query: (table: string) => {
          withIndex: (
            name: string,
          ) => {
            order: (
              direction: "asc" | "desc",
            ) => {
              first: () => Promise<{ response_date?: string } | null>;
            };
          };
        };
      };
    }
  ).db;
  const latest = await db.query("calls_for_service").withIndex("by_response_date").order("desc").first();
  return latest?.response_date ?? null;
}

function normalizeZipCode(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.slice(0, 5);
}

function buildCrimeZipCounts(rows: CrimeDoc[]): [string, number][] {
  const zipCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.zip_code === "Unknown" || row.zip_code.includes("Out of")) continue;
    const zipCode = normalizeZipCode(row.zip_code);
    if (!zipCode) continue;
    zipCounts.set(zipCode, (zipCounts.get(zipCode) ?? 0) + 1);
  }
  return [...zipCounts.entries()].sort((a, b) => b[1] - a[1]);
}

function callStatsSampleLimit(days: number): number {
  if (days <= 30) return 8000;
  if (days <= 60) return 12000;
  return 16000;
}

export const getCrimeStats = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await ctx.db.query("crimes").withIndex("by_report_date").order("desc").first();
    if (!latest) {
      return {
        total_crimes: 0,
        violent_crimes: 0,
        crimes_by_type: [],
        crimes_by_category: [],
        crimes_by_area: [],
        top_zip_codes: [],
        crime_count_zip_codes: [],
        daily_trend: [],
      };
    }
    const cutoff = daysBackFromAnchor(latest.report_date, days);
    const rows = (await ctx.db
      .query("crimes")
      .withIndex("by_report_date", (q) => q.gte("report_date", cutoff))
      .collect()) as CrimeDoc[];

    const violent_crimes = rows.filter((row) =>
      /(Assault|Rape|Robbery|Homicide)/i.test(row.crime_type),
    ).length;
    const zipCounts = buildCrimeZipCounts(rows);

    return {
      total_crimes: rows.length,
      violent_crimes,
      crimes_by_type: countBy(rows, (row) => row.crime_type).slice(0, 10),
      crimes_by_category: countBy(rows, (row) => row.crime_against),
      crimes_by_area: countBy(rows, (row) => row.service_area),
      top_zip_codes: zipCounts.slice(0, 10),
      crime_count_zip_codes: zipCounts,
      daily_trend: countBy(rows, (row) => row.report_date).sort((a, b) =>
        a[0].localeCompare(b[0]),
      ),
    };
  },
});

export const seedZipBoundaries = mutation({
  args: {
    features: v.array(
      v.object({
        zip_code: v.string(),
        properties: v.any(),
        geometry: v.any(),
      }),
    ),
  },
  handler: async (ctx, { features }) => {
    let inserted = 0;
    let updated = 0;
    for (const feature of features as ZipBoundaryFeatureInput[]) {
      const zipCode = normalizeZipCode(feature.zip_code);
      if (!zipCode) continue;
      const existing = await ctx.db
        .query("zip_boundaries")
        .withIndex("by_zip_code", (q) => q.eq("zip_code", zipCode))
        .unique();
      if (existing) {
        await ctx.db.patch(existing._id, {
          properties: feature.properties,
          geometry: feature.geometry,
          updated_at: Date.now(),
        });
        updated += 1;
      } else {
        await ctx.db.insert("zip_boundaries", {
          zip_code: zipCode,
          properties: feature.properties,
          geometry: feature.geometry,
          created_at: Date.now(),
          updated_at: Date.now(),
        });
        inserted += 1;
      }
    }
    return { inserted, updated };
  },
});

export const getCrimeZipMap = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await ctx.db.query("crimes").withIndex("by_report_date").order("desc").first();
    if (!latest) {
      const boundaryRows = (await ctx.db.query("zip_boundaries").collect()) as ZipBoundaryDoc[];
      return {
        needs_seed: boundaryRows.length < EXPECTED_SATX_ZIP_BOUNDARIES,
        total_crimes: 0,
        top_zip_codes: [] as Array<{ zip_code: string; count: number; percentage: number }>,
        boundary_count: boundaryRows.length,
        total_features: 0,
        min_count: 0,
        max_count: 0,
        feature_collection: {
          type: "FeatureCollection",
          features: [],
        },
      };
    }

    const cutoff = daysBackFromAnchor(latest.report_date, days);
    const crimeRows = (await ctx.db
      .query("crimes")
      .withIndex("by_report_date", (q) => q.gte("report_date", cutoff))
      .collect()) as CrimeDoc[];

    const zipCountsList = buildCrimeZipCounts(crimeRows);
    const zipCounts = new Map<string, number>(zipCountsList);
    const totalCrimes = crimeRows.length;
    const topZipCodes = zipCountsList.slice(0, 10).map(([zip_code, count]) => ({
      zip_code,
      count,
      percentage: totalCrimes > 0 ? (count / totalCrimes) * 100 : 0,
    }));

    const boundaryRows = (await ctx.db.query("zip_boundaries").collect()) as ZipBoundaryDoc[];
    if (boundaryRows.length === 0) {
      return {
        needs_seed: true,
        total_crimes: totalCrimes,
        top_zip_codes: topZipCodes,
        boundary_count: 0,
        total_features: 0,
        min_count: 0,
        max_count: 0,
        feature_collection: {
          type: "FeatureCollection",
          features: [],
        },
      };
    }

    const features = boundaryRows
      .map((row) => {
        const count = zipCounts.get(row.zip_code) ?? 0;
        if (count <= 0) return null;
        return {
          type: "Feature",
          properties: {
            ...row.properties,
            ZCTA5CE10: row.zip_code,
            count,
            percentage: totalCrimes > 0 ? (count / totalCrimes) * 100 : 0,
          },
          geometry: row.geometry,
        };
      })
      .filter((feature): feature is NonNullable<typeof feature> => feature !== null);

    const counts = features.map((feature) => feature.properties.count);
    const hasCrimeZipData = zipCountsList.length > 0;
    const hasMatchingBoundaries = features.length > 0;
    const hasCompleteBoundarySet = boundaryRows.length >= EXPECTED_SATX_ZIP_BOUNDARIES;
    return {
      needs_seed:
        boundaryRows.length === 0 ||
        !hasCompleteBoundarySet ||
        (hasCrimeZipData && !hasMatchingBoundaries),
      total_crimes: totalCrimes,
      top_zip_codes: topZipCodes,
      boundary_count: boundaryRows.length,
      total_features: features.length,
      min_count: counts.length > 0 ? Math.min(...counts) : 0,
      max_count: counts.length > 0 ? Math.max(...counts) : 0,
      feature_collection: {
        type: "FeatureCollection",
        features,
      },
    };
  },
});

export const getArrestStats = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await ctx.db
      .query("arrests")
      .withIndex("by_report_date")
      .order("desc")
      .first();
    if (!latest) {
      return {
        total_arrests: 0,
        felony_arrests: 0,
        arrests_by_offense: [],
        arrests_by_severity: [],
        arrests_by_area: [],
        top_zip_codes: [],
        daily_trend: [],
      };
    }
    const cutoff = daysBackFromAnchor(latest.report_date, days);
    const rows = (await ctx.db
      .query("arrests")
      .withIndex("by_report_date", (q) => q.gte("report_date", cutoff))
      .collect()) as ArrestDoc[];
    return {
      total_arrests: rows.length,
      felony_arrests: rows.filter((row) => /Felony/i.test(row.severity)).length,
      arrests_by_offense: countBy(rows, (row) => row.offense).slice(0, 10),
      arrests_by_severity: countBy(rows, (row) => row.severity),
      arrests_by_area: countBy(rows, (row) => row.service_area),
      top_zip_codes: countBy(
        rows.filter((row) => row.zip_code && row.zip_code !== "Unknown"),
        (row) => row.zip_code ?? "Unknown",
      ).slice(0, 10),
      daily_trend: countBy(rows, (row) => row.report_date).sort((a, b) =>
        a[0].localeCompare(b[0]),
      ),
    };
  },
});

export const getCallsStats = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await ctx.db
      .query("calls_for_service")
      .withIndex("by_response_date")
      .order("desc")
      .first();
    if (!latest) {
      return {
        total_calls: 0,
        emergency_calls: 0,
        calls_by_problem: [],
        calls_by_priority: [],
        calls_by_type: [],
        calls_by_area: [],
        top_zip_codes: [],
        daily_trend: [],
        avg_response_minutes: null,
        calls_by_disposition: [],
      };
    }
    const anchor = dateOnly(latest.response_date);
    const cutoff = daysBackFromAnchor(anchor, days);
    const [dailyRows, rows] = await Promise.all([
      ctx.db
        .query("insights_daily")
        .withIndex("by_report_date", (q) => q.gte("report_date", cutoff).lte("report_date", anchor))
        .collect() as Promise<InsightsDailyDoc[]>,
      ctx.db
        .query("calls_for_service")
        .withIndex("by_response_date", (q) => q.gte("response_date", cutoff).lte("response_date", latest.response_date))
        .order("desc")
        .take(callStatsSampleLimit(days)) as Promise<CallDoc[]>,
    ]);
    const totalCalls = dailyRows.reduce((sum, row) => sum + (row.calls ?? 0), 0);
    const validResponseSeconds = rows
      .map((row) => row.response_seconds ?? 0)
      .filter((v2) => v2 > 0);
    const avgResponse =
      validResponseSeconds.length === 0
        ? null
        : Math.round(
            (validResponseSeconds.reduce((sum, value) => sum + value, 0) /
              validResponseSeconds.length /
              60) *
              10,
          ) / 10;
    return {
      total_calls: totalCalls,
      emergency_calls: rows.filter((row) => row.call_type === "Emergency").length,
      calls_by_problem: countBy(rows, (row) => row.problem).slice(0, 10),
      calls_by_priority: countBy(rows, (row) => row.priority),
      calls_by_type: countBy(rows, (row) => row.call_type),
      calls_by_area: countBy(rows, (row) => row.service_area),
      top_zip_codes: countBy(
        rows.filter((row) => row.postal_code && row.postal_code !== "Unknown"),
        (row) => row.postal_code ?? "Unknown",
      ).slice(0, 10),
      daily_trend: dailyRows
        .map((row) => [row.report_date, row.calls] as [string, number])
        .sort((a, b) => a[0].localeCompare(b[0])),
      avg_response_minutes: avgResponse,
      calls_by_disposition: countBy(
        rows.filter((row) => (row.disposition_type ?? "").length > 0),
        (row) => row.disposition_type ?? "",
      ).slice(0, 5),
    };
  },
});

export const getCrimesList = query({
  args: {
    days: v.number(),
    page: v.number(),
    per_page: v.number(),
    filters: v.optional(v.any()),
  },
  handler: async (ctx, { days, page, per_page, filters }) => {
    const latest = await getLatestCrimeDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(latest, days) : "";
    const crimeType = filters?.crime_type ? String(filters.crime_type) : "";
    const crimeAgainst = filters?.crime_against ? String(filters.crime_against) : "";
    const serviceArea = filters?.service_area ? String(filters.service_area) : "";
    const zipCode = filters?.zip_code ? String(filters.zip_code) : "";

    let candidateRows: CrimeDoc[];
    if (crimeType) {
      candidateRows = (await ctx.db
        .query("crimes")
        .withIndex("by_crime_type_and_report_date", (q) =>
          cutoff
            ? q.eq("crime_type", crimeType).gte("report_date", cutoff)
            : q.eq("crime_type", crimeType),
        )
        .collect()) as CrimeDoc[];
    } else if (crimeAgainst) {
      candidateRows = (await ctx.db
        .query("crimes")
        .withIndex("by_crime_against_and_report_date", (q) =>
          cutoff
            ? q.eq("crime_against", crimeAgainst).gte("report_date", cutoff)
            : q.eq("crime_against", crimeAgainst),
        )
        .collect()) as CrimeDoc[];
    } else if (serviceArea) {
      candidateRows = (await ctx.db
        .query("crimes")
        .withIndex("by_service_area_and_report_date", (q) =>
          cutoff
            ? q.eq("service_area", serviceArea).gte("report_date", cutoff)
            : q.eq("service_area", serviceArea),
        )
        .collect()) as CrimeDoc[];
    } else if (zipCode) {
      candidateRows = (await ctx.db
        .query("crimes")
        .withIndex("by_zip_code_and_report_date", (q) =>
          cutoff ? q.eq("zip_code", zipCode).gte("report_date", cutoff) : q.eq("zip_code", zipCode),
        )
        .collect()) as CrimeDoc[];
    } else {
      candidateRows = (await ctx.db
        .query("crimes")
        .withIndex("by_report_date", (q) => (cutoff ? q.gte("report_date", cutoff) : q))
        .collect()) as CrimeDoc[];
    }

    const rows = candidateRows.filter((row) => {
      if (cutoff && row.report_date < cutoff) return false;
      if (crimeType && row.crime_type !== crimeType) return false;
      if (crimeAgainst && row.crime_against !== crimeAgainst) return false;
      if (serviceArea && row.service_area !== serviceArea) return false;
      if (zipCode && row.zip_code !== zipCode) return false;
      if (filters?.date_from && row.report_date < filters.date_from) return false;
      if (filters?.date_to && row.report_date > filters.date_to) return false;
      if (filters?.search) {
        const q = String(filters.search).toLowerCase();
        if (
          !row.crime_type.toLowerCase().includes(q) &&
          !row.nibrs_group.toLowerCase().includes(q) &&
          !row.crime_against.toLowerCase().includes(q) &&
          !row.service_area.toLowerCase().includes(q) &&
          !row.zip_code.toLowerCase().includes(q) &&
          !row.report_id.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
    rows.sort((a, b) =>
      a.report_date === b.report_date
        ? b.report_id.localeCompare(a.report_id)
        : b.report_date.localeCompare(a.report_date),
    );
    const start = (page - 1) * per_page;
    return {
      rows: rows.slice(start, start + per_page),
      total: rows.length,
      page,
      per_page,
      total_pages: Math.max(1, Math.ceil(rows.length / per_page)),
    };
  },
});

export const getCrimesFilterOptions = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await getLatestCrimeDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(latest, days) : "";
    const rows = (await ctx.db
      .query("crimes")
      .withIndex("by_report_date", (q) => (cutoff ? q.gte("report_date", cutoff) : q))
      .collect()) as CrimeDoc[];

    const uniqueSorted = (values: Array<string | undefined>) =>
      [
        ...new Set(
          values.filter((value): value is string => Boolean(value && value.trim().length > 0)),
        ),
      ].sort((a, b) => a.localeCompare(b));

    return {
      crime_types: uniqueSorted(rows.map((row) => row.crime_type)),
      crime_against: uniqueSorted(rows.map((row) => row.crime_against)),
      service_areas: uniqueSorted(rows.map((row) => row.service_area)),
      zip_codes: uniqueSorted(rows.map((row) => row.zip_code)),
    };
  },
});

export const getArrestsList = query({
  args: {
    days: v.number(),
    page: v.number(),
    per_page: v.number(),
    filters: v.optional(v.any()),
  },
  handler: async (ctx, { days, page, per_page, filters }) => {
    const offense = filters?.offense ? String(filters.offense) : "";
    const severity = filters?.severity ? String(filters.severity) : "";
    const serviceArea = filters?.service_area ? String(filters.service_area) : "";
    const zipCode = filters?.zip_code ? String(filters.zip_code) : "";
    const latest = await getLatestArrestDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(latest, days) : "";

    let candidateRows: ArrestDoc[];
    const scanCap = Math.max(per_page * page * 2, 200);
    const hasDateOrSearch = Boolean(filters?.date_from || filters?.date_to || filters?.search);
    const hasStructuredFilter = Boolean(offense || severity || serviceArea || zipCode);
    const hasAnyFilter = hasStructuredFilter || hasDateOrSearch;
    if (offense) {
      candidateRows = (await ctx.db
        .query("arrests")
        .withIndex("by_offense_and_report_date", (q) =>
          cutoff ? q.eq("offense", offense).gte("report_date", cutoff) : q.eq("offense", offense),
        )
        .order("desc")
        .take(scanCap)) as ArrestDoc[];
    } else if (severity) {
      candidateRows = (await ctx.db
        .query("arrests")
        .withIndex("by_severity_and_report_date", (q) =>
          cutoff ? q.eq("severity", severity).gte("report_date", cutoff) : q.eq("severity", severity),
        )
        .order("desc")
        .take(scanCap)) as ArrestDoc[];
    } else if (serviceArea) {
      candidateRows = (await ctx.db
        .query("arrests")
        .withIndex("by_service_area_and_report_date", (q) =>
          cutoff
            ? q.eq("service_area", serviceArea).gte("report_date", cutoff)
            : q.eq("service_area", serviceArea),
        )
        .order("desc")
        .take(scanCap)) as ArrestDoc[];
    } else if (zipCode) {
      candidateRows = (await ctx.db
        .query("arrests")
        .withIndex("by_zip_code_and_report_date", (q) =>
          cutoff ? q.eq("zip_code", zipCode).gte("report_date", cutoff) : q.eq("zip_code", zipCode),
        )
        .order("desc")
        .take(scanCap)) as ArrestDoc[];
    } else {
      candidateRows = (await ctx.db
        .query("arrests")
        .withIndex("by_report_date", (q) => (cutoff ? q.gte("report_date", cutoff) : q))
        .order("desc")
        .take(scanCap)) as ArrestDoc[];
    }

    if (!hasAnyFilter) {
      const start = (page - 1) * per_page;
      const pageRows = candidateRows.slice(start, start + per_page);
      const fullyScanned = candidateRows.length < scanCap;
      const knownTotal = fullyScanned ? candidateRows.length : null;
      const knownPages = Math.max(1, Math.ceil((knownTotal ?? candidateRows.length) / per_page));
      return {
        rows: pageRows,
        total: knownTotal,
        page,
        per_page,
        total_pages: knownPages,
        has_more: !fullyScanned || pageRows.length === per_page,
      };
    }

    const rows = candidateRows.filter((row) => {
      if (cutoff && row.report_date < cutoff) return false;
      if (offense && row.offense !== offense) return false;
      if (severity && row.severity !== severity) return false;
      if (serviceArea && row.service_area !== serviceArea) return false;
      if (zipCode && row.zip_code !== zipCode) return false;
      if (filters?.date_from && row.report_date < filters.date_from) return false;
      if (filters?.date_to && row.report_date > filters.date_to) return false;
      if (filters?.search && !row.offense.toLowerCase().includes(String(filters.search).toLowerCase())) return false;
      return true;
    });
    rows.sort((a, b) =>
      a.report_date === b.report_date
        ? b.report_id.localeCompare(a.report_id)
        : b.report_date.localeCompare(a.report_date),
    );
    const start = (page - 1) * per_page;
    const pageRows = rows.slice(start, start + per_page);
    const fullyScanned = candidateRows.length < scanCap;
    const knownTotal = fullyScanned ? rows.length : null;
    const hasMore = rows.length > start + per_page || !fullyScanned;
    return {
      rows: pageRows,
      total: knownTotal,
      page,
      per_page,
      total_pages: knownTotal === null ? null : Math.max(1, Math.ceil(knownTotal / per_page)),
      has_more: hasMore,
    };
  },
});

export const getArrestsFilterOptions = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await getLatestArrestDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(latest, days) : "";
    const rows = (await ctx.db
      .query("arrests")
      .withIndex("by_report_date", (q) => (cutoff ? q.gte("report_date", cutoff) : q))
      .collect()) as ArrestDoc[];

    const uniqueSorted = (values: Array<string | undefined>) =>
      [...new Set(values.filter((v2): v2 is string => Boolean(v2 && v2.trim().length > 0)))].sort((a, b) =>
        a.localeCompare(b),
      );

    return {
      offenses: countBy(rows, (row) => row.offense)
        .slice(0, 50)
        .map(([offense]) => offense),
      severities: uniqueSorted(rows.map((row) => row.severity)),
      service_areas: uniqueSorted(rows.map((row) => row.service_area)),
      zip_codes: uniqueSorted(
        rows
          .map((row) => row.zip_code)
          .filter((zip): zip is string => Boolean(zip && zip !== "Unknown" && !zip.includes("Out of"))),
      ),
    };
  },
});

export const getCallsList = query({
  args: {
    days: v.number(),
    page: v.number(),
    per_page: v.number(),
    filters: v.optional(v.any()),
  },
  handler: async (ctx, { days, page, per_page, filters }) => {
    const problem = filters?.problem ? String(filters.problem) : "";
    const priority = filters?.priority ? String(filters.priority) : "";
    const callType = filters?.call_type ? String(filters.call_type) : "";
    const serviceArea = filters?.service_area ? String(filters.service_area) : "";
    const postalCode = filters?.postal_code ? String(filters.postal_code) : "";
    const dateFrom = filters?.date_from ? String(filters.date_from) : "";
    const dateTo = filters?.date_to ? String(filters.date_to) : "";
    const latest = await getLatestCallDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(dateOnly(latest), days) : "";

    let candidateRows: CallDoc[];
    if (problem) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_problem_and_response_date", (q) =>
          cutoff ? q.eq("problem", problem).gte("response_date", cutoff) : q.eq("problem", problem),
        )
        .collect()) as CallDoc[];
    } else if (priority) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_priority_and_response_date", (q) =>
          cutoff ? q.eq("priority", priority).gte("response_date", cutoff) : q.eq("priority", priority),
        )
        .collect()) as CallDoc[];
    } else if (callType) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_call_type_and_response_date", (q) =>
          cutoff ? q.eq("call_type", callType).gte("response_date", cutoff) : q.eq("call_type", callType),
        )
        .collect()) as CallDoc[];
    } else if (serviceArea) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_service_area_and_response_date", (q) =>
          cutoff
            ? q.eq("service_area", serviceArea).gte("response_date", cutoff)
            : q.eq("service_area", serviceArea),
        )
        .collect()) as CallDoc[];
    } else if (postalCode) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_postal_code_and_response_date", (q) =>
          cutoff
            ? q.eq("postal_code", postalCode).gte("response_date", cutoff)
            : q.eq("postal_code", postalCode),
        )
        .collect()) as CallDoc[];
    } else if (dateFrom && dateTo) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_response_date", (q) =>
          q.gte("response_date", cutoff || dateFrom).lte("response_date", dateTo),
        )
        .collect()) as CallDoc[];
    } else if (dateFrom) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_response_date", (q) => q.gte("response_date", cutoff || dateFrom))
        .collect()) as CallDoc[];
    } else if (dateTo) {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_response_date", (q) =>
          cutoff ? q.gte("response_date", cutoff).lte("response_date", dateTo) : q.lte("response_date", dateTo),
        )
        .collect()) as CallDoc[];
    } else {
      candidateRows = (await ctx.db
        .query("calls_for_service")
        .withIndex("by_response_date", (q) => (cutoff ? q.gte("response_date", cutoff) : q))
        .collect()) as CallDoc[];
    }

    const rows = candidateRows.filter((row) => {
      if (cutoff && dateOnly(row.response_date) < cutoff) return false;
      if (filters?.problem && row.problem !== filters.problem) return false;
      if (filters?.priority && row.priority !== filters.priority) return false;
      if (filters?.call_type && row.call_type !== filters.call_type) return false;
      if (filters?.service_area && row.service_area !== filters.service_area) return false;
      if (filters?.postal_code && row.postal_code !== filters.postal_code) return false;
      const rowDate = dateOnly(row.response_date);
      if (filters?.date_from && rowDate < filters.date_from) return false;
      if (filters?.date_to && rowDate > filters.date_to) return false;
      if (filters?.search) {
        const q = String(filters.search).toLowerCase();
        if (
          !row.problem.toLowerCase().includes(q) &&
          !row.priority.toLowerCase().includes(q) &&
          !row.call_type.toLowerCase().includes(q) &&
          !row.service_area.toLowerCase().includes(q) &&
          !String(row.postal_code ?? "").toLowerCase().includes(q) &&
          !String(row.disposition_type ?? "").toLowerCase().includes(q) &&
          !row.incident_number.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
    rows.sort((a, b) =>
      a.response_date === b.response_date
        ? b.incident_number.localeCompare(a.incident_number)
        : b.response_date.localeCompare(a.response_date),
    );
    const start = (page - 1) * per_page;
    return {
      rows: rows.slice(start, start + per_page),
      total: rows.length,
      page,
      per_page,
      total_pages: Math.max(1, Math.ceil(rows.length / per_page)),
    };
  },
});

export const getCallsFilterOptions = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const latest = await getLatestCallDate(ctx);
    const cutoff = latest ? daysBackFromAnchor(dateOnly(latest), days) : "";
    const rows = (await ctx.db
      .query("calls_for_service")
      .withIndex("by_response_date", (q) => (cutoff ? q.gte("response_date", cutoff) : q))
      .collect()) as CallDoc[];

    const uniqueSorted = (values: Array<string | undefined>) =>
      [...new Set(values.filter((v2): v2 is string => Boolean(v2 && v2.trim().length > 0)))].sort((a, b) =>
        a.localeCompare(b),
      );

    const priorities = uniqueSorted(rows.map((row) => row.priority)).sort((a, b) => {
      const aNumber = Number(a.replace(/\D/g, ""));
      const bNumber = Number(b.replace(/\D/g, ""));
      if (!Number.isNaN(aNumber) && !Number.isNaN(bNumber)) return aNumber - bNumber;
      return a.localeCompare(b);
    });

    return {
      problems: countBy(rows, (row) => row.problem)
        .slice(0, 75)
        .map(([problem]) => problem),
      priorities,
      call_types: uniqueSorted(rows.map((row) => row.call_type)),
      service_areas: uniqueSorted(rows.map((row) => row.service_area)),
      postal_codes: uniqueSorted(rows.map((row) => row.postal_code)).filter(
        (zip) => zip !== "Unknown" && !zip.includes("Out of"),
      ),
    };
  },
});
