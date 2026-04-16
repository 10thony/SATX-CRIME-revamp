import { v } from "convex/values";
import { query } from "./_generated/server";

type TrendingCrime = {
  type: string;
  recent: number;
  previous: number | null;
  change: number | null;
};

type InsightsDailyDoc = {
  report_date: string;
  crimes: number;
  arrests: number;
  calls: number;
  weighted_total: number;
  weighted_violent: number;
  weighted_property: number;
};

type InsightsAreaDailyDoc = {
  report_date: string;
  service_area: string;
  crimes: number;
  arrests: number;
  calls: number;
};

type InsightsZipDailyDoc = {
  report_date: string;
  zip_code: string;
  crime_score: number;
  arrest_score: number;
};

type InsightsCrimeTypeDailyDoc = {
  report_date: string;
  crime_type: string;
  count: number;
};

type InsightsCallDoc = {
  response_date: string;
  service_area: string;
};

type InsightAreaTotals = {
  crimes: number;
  arrests: number;
  calls: number;
  total: number;
};

type InsightFinding = {
  type: string;
  text: string;
};

type InsightPayload = {
  total_incidents: number;
  total_crimes: number;
  total_arrests: number;
  total_calls: number;
  daily_crime_rate: number;
  daily_arrest_rate: number;
  arrest_rate: number;
  area_analysis: Array<[string, InsightAreaTotals]>;
  hourly_pattern: Array<[string, number]>;
  high_risk_zips: Array<[string, number]>;
  trending_crimes: TrendingCrime[];
  safety_score: number;
  safety_components: {
    crime_severity_index: number;
    violent_csi?: number;
    property_csi?: number;
    recent_trend?: number;
    total_crimes?: number;
    daily_rate?: number;
  };
  daily_combined: Array<[string, { crimes: number; arrests: number; calls: number }]>;
  key_findings: {
    improvements: InsightFinding[];
    concerns: InsightFinding[];
    overview: InsightFinding[];
  };
};

type CachedCombinedPayload = {
  payload: InsightPayload;
  expires_at: number;
};

function hasArrayField(payload: unknown, key: string): boolean {
  if (!payload || typeof payload !== "object") return false;
  const value = (payload as Record<string, unknown>)[key];
  return Array.isArray(value);
}

function isUsableCombinedPayload(payload: unknown): payload is InsightPayload {
  return (
    hasArrayField(payload, "hourly_pattern") &&
    hasArrayField(payload, "daily_combined") &&
    hasArrayField(payload, "area_analysis")
  );
}

function dateOnly(value: string): string {
  return value.split(" ")[0] ?? value;
}

function anchorCutoff(anchor: string, days: number): string {
  const d = new Date(`${anchor}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10);
}

function shiftDate(anchor: string, days: number): string {
  const d = new Date(`${anchor}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function sumBy<T>(rows: T[], getValue: (row: T) => number): number {
  return rows.reduce((total, row) => total + getValue(row), 0);
}

function percentageChange(current: number, previous: number): number {
  if (previous <= 0) {
    return current > 0 ? 100 : 0;
  }
  return ((current - previous) / previous) * 100;
}

function dateHourBucket(value: string): string | null {
  const timePart = value.includes(" ") ? value.split(" ")[1] : value.includes("T") ? value.split("T")[1] : "";
  if (!timePart) return null;
  const hour = Number.parseInt(timePart.slice(0, 2), 10);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  return hour.toString().padStart(2, "0");
}

function callHourSampleLimit(days: number): number {
  if (days <= 30) return 8000;
  if (days <= 60) return 12000;
  return 16000;
}

function buildTrendingCrimes(
  crimeDailyRows: InsightsDailyDoc[],
  crimeTypeDailyRows: InsightsCrimeTypeDailyDoc[],
  crimeMaxDate: string,
): TrendingCrime[] {
  const daysAvailable = new Set(
    crimeDailyRows.filter((row) => row.report_date <= crimeMaxDate).map((row) => row.report_date),
  ).size;

  if (daysAvailable >= 60) {
    const recentLowerBound = shiftDate(crimeMaxDate, -30);
    const previousLowerBound = shiftDate(crimeMaxDate, -60);
    const recentCounts = new Map<string, number>();
    const previousCounts = new Map<string, number>();

    for (const row of crimeTypeDailyRows) {
      const reportDate = row.report_date;
      if (reportDate > recentLowerBound && reportDate <= crimeMaxDate) {
        recentCounts.set(row.crime_type, (recentCounts.get(row.crime_type) ?? 0) + row.count);
      } else if (reportDate > previousLowerBound && reportDate <= recentLowerBound) {
        previousCounts.set(row.crime_type, (previousCounts.get(row.crime_type) ?? 0) + row.count);
      }
    }

    return [...new Set([...recentCounts.keys(), ...previousCounts.keys()])]
      .map((type) => {
        const recent = recentCounts.get(type) ?? 0;
        const previous = previousCounts.get(type) ?? 0;
        const changePercent =
          previous === 0
            ? recent > 0
              ? 100
              : 0
            : ((recent - previous) * 100) / previous;
        return {
          type,
          recent,
          previous,
          change: Math.round(changePercent * 10) / 10,
        };
      })
      .filter((crime) => crime.recent >= 10)
      .sort(
        (a, b) =>
          Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0) ||
          b.recent - a.recent ||
          a.type.localeCompare(b.type),
      )
      .slice(0, 10);
  }

  const fallbackLookbackDays = Math.min(Math.max(daysAvailable - 1, 0), 29);
  const fallbackCutoff = shiftDate(crimeMaxDate, -fallbackLookbackDays);
  const fallbackCounts = new Map<string, number>();
  for (const row of crimeTypeDailyRows) {
    if (row.report_date > fallbackCutoff && row.report_date <= crimeMaxDate) {
      fallbackCounts.set(row.crime_type, (fallbackCounts.get(row.crime_type) ?? 0) + row.count);
    }
  }
  return [...fallbackCounts.entries()]
    .filter(([, count]) => count >= 10)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([type, recent]) => ({ type, recent, previous: null, change: null }));
}

function findings(insight: InsightPayload): {
  improvements: InsightFinding[];
  concerns: InsightFinding[];
  overview: InsightFinding[];
} {
  const output: {
    improvements: InsightFinding[];
    concerns: InsightFinding[];
    overview: InsightFinding[];
  } = { improvements: [], concerns: [], overview: [] };

  const safeAdd = (bucket: "improvements" | "concerns" | "overview", type: string, text: string) => {
    if (!output[bucket].some((entry) => entry.text === text)) {
      output[bucket].push({ type, text });
    }
  };

  if (insight.arrest_rate > 20) {
    safeAdd(
      "improvements",
      "positive",
      `Strong law enforcement presence with ${insight.arrest_rate.toFixed(1)}% arrest rate`,
    );
  } else if (insight.arrest_rate < 12) {
    safeAdd(
      "concerns",
      "alert",
      `Low arrest conversion at ${insight.arrest_rate.toFixed(1)}% suggests follow-up pressure on open incidents`,
    );
  }

  if (Array.isArray(insight.trending_crimes)) {
    const positiveMoves = insight.trending_crimes.filter(
      (c): c is TrendingCrime & { change: number } => typeof c.change === "number" && c.change <= -20,
    );
    const concerningMoves = insight.trending_crimes.filter(
      (c): c is TrendingCrime & { change: number } => typeof c.change === "number" && c.change >= 25,
    );
    for (const trend of positiveMoves.slice(0, 3)) {
      safeAdd(
        "improvements",
        "positive",
        `${trend.type} decreased ${Math.abs(trend.change).toFixed(0)}% in the last 30 days`,
      );
    }
    for (const trend of concerningMoves.slice(0, 4)) {
      safeAdd(
        "concerns",
        "alert",
        `${trend.type} increased ${trend.change.toFixed(0)}% in the last 30 days`,
      );
    }
  }

  if (Array.isArray(insight.area_analysis) && insight.area_analysis.length > 0) {
    const [topArea, topTotals] = insight.area_analysis[0] as [string, InsightAreaTotals];
    safeAdd(
      "overview",
      "info",
      `${topArea} area has highest activity with ${topTotals.total} total incidents`,
    );
  }

  if (typeof insight.total_incidents === "number") {
    safeAdd("overview", "info", `Total of ${insight.total_incidents} incidents reported in analysis period`);
  }
  if (typeof insight.total_calls === "number") {
    safeAdd("overview", "info", `${insight.total_calls} calls for service logged in the active window`);
  }
  if ((insight.safety_components?.crime_severity_index ?? 0) > 30000) {
    safeAdd(
      "concerns",
      "alert",
      `Crime Severity Index of ${insight.safety_components.crime_severity_index.toFixed(0)} indicates elevated severity`,
    );
  }
  if ((insight.safety_components?.crime_severity_index ?? 0) < 18000 && insight.total_crimes > 0) {
    safeAdd(
      "improvements",
      "positive",
      `Crime Severity Index at ${insight.safety_components.crime_severity_index.toFixed(0)} remains comparatively moderate`,
    );
  }

  output.improvements = output.improvements.slice(0, 5);
  output.concerns = output.concerns.slice(0, 5);
  output.overview = output.overview.slice(0, 5);
  return output;
}

export const getCombinedInsights = query({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const cacheKey = `combined:${days}`;
    const now = Date.now();
    const cached = await ctx.db
      .query("stats_cache")
      .withIndex("by_cache_key", (q) => q.eq("cache_key", cacheKey))
      .unique();
    if (cached && cached.expires_at > now && isUsableCombinedPayload(cached.payload)) {
      return cached.payload;
    }

    const [latestCrime, latestArrest, latestCall] = await Promise.all([
      ctx.db.query("crimes").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("arrests").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("calls_for_service").withIndex("by_response_date").order("desc").first(),
    ]);

    const crimeDailyRows = latestCrime
      ? ((await ctx.db
          .query("insights_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestCrime.report_date, days)),
          )
          .collect()) as InsightsDailyDoc[])
      : [];
    const allCrimeDailyRows = latestCrime
      ? ((await ctx.db
          .query("insights_daily")
          .withIndex("by_report_date", (q) => q.lte("report_date", latestCrime.report_date))
          .collect()) as InsightsDailyDoc[])
      : [];

    const arrestDailyRows = latestArrest
      ? ((await ctx.db
          .query("insights_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestArrest.report_date, days)),
          )
          .collect()) as InsightsDailyDoc[])
      : [];

    const callDailyRows = latestCall
      ? ((await ctx.db
          .query("insights_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(dateOnly(latestCall.response_date), days)),
          )
          .collect()) as InsightsDailyDoc[])
      : [];
    const callRows = latestCall
      ? ((await ctx.db
          .query("calls_for_service")
          .withIndex("by_response_date", (q) =>
            q
              .gte("response_date", anchorCutoff(dateOnly(latestCall.response_date), days))
              .lte("response_date", latestCall.response_date),
          )
          .order("desc")
          .take(callHourSampleLimit(days))) as InsightsCallDoc[])
      : [];

    const crimeAreaRows = latestCrime
      ? ((await ctx.db
          .query("insights_area_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestCrime.report_date, days)),
          )
          .collect()) as InsightsAreaDailyDoc[])
      : [];
    const arrestAreaRows = latestArrest
      ? ((await ctx.db
          .query("insights_area_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestArrest.report_date, days)),
          )
          .collect()) as InsightsAreaDailyDoc[])
      : [];
    const area = new Map<string, { crimes: number; arrests: number; calls: number; total: number }>();
    for (const row of crimeAreaRows) {
      const cur = area.get(row.service_area) ?? { crimes: 0, arrests: 0, calls: 0, total: 0 };
      cur.crimes += row.crimes;
      cur.total += row.crimes;
      area.set(row.service_area, cur);
    }
    for (const row of arrestAreaRows) {
      const cur = area.get(row.service_area) ?? { crimes: 0, arrests: 0, calls: 0, total: 0 };
      cur.arrests += row.arrests;
      cur.total += row.arrests;
      area.set(row.service_area, cur);
    }
    const callAreaRows = latestCall
      ? ((await ctx.db
          .query("insights_area_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(dateOnly(latestCall.response_date), days)),
          )
          .collect()) as InsightsAreaDailyDoc[])
      : [];
    for (const row of callAreaRows) {
      const cur = area.get(row.service_area) ?? { crimes: 0, arrests: 0, calls: 0, total: 0 };
      cur.calls += row.calls;
      cur.total += row.calls;
      area.set(row.service_area, cur);
    }

    const crimeZipRows = latestCrime
      ? ((await ctx.db
          .query("insights_zip_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestCrime.report_date, days)),
          )
          .collect()) as InsightsZipDailyDoc[])
      : [];
    const arrestZipRows = latestArrest
      ? ((await ctx.db
          .query("insights_zip_daily")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestArrest.report_date, days)),
          )
          .collect()) as InsightsZipDailyDoc[])
      : [];
    const zipScores = new Map<string, number>();
    for (const row of crimeZipRows) {
      if (!row.zip_code) continue;
      zipScores.set(row.zip_code, (zipScores.get(row.zip_code) ?? 0) + row.crime_score);
    }
    for (const row of arrestZipRows) {
      if (!row.zip_code) continue;
      zipScores.set(row.zip_code, (zipScores.get(row.zip_code) ?? 0) + row.arrest_score);
    }

    const weighted = crimeDailyRows.reduce(
      (acc, row) => ({
        total: acc.total + row.weighted_total,
        violent: acc.violent + row.weighted_violent,
        property: acc.property + row.weighted_property,
      }),
      { total: 0, violent: 0, property: 0 },
    );
    const population = 1_500_000;
    const crimeSeverityIndex = (weighted.total / population) * 100000 * (365 / Math.max(days, 1)) / 100;
    const violentCsi = (weighted.violent / population) * 100000 * (365 / Math.max(days, 1)) / 100;
    const propertyCsi = (weighted.property / population) * 100000 * (365 / Math.max(days, 1)) / 100;

    const byDate = new Map<string, { crimes: number; arrests: number; calls: number }>();
    for (const row of crimeDailyRows) {
      const cur = byDate.get(row.report_date) ?? { crimes: 0, arrests: 0, calls: 0 };
      cur.crimes += row.crimes;
      byDate.set(row.report_date, cur);
    }
    for (const row of arrestDailyRows) {
      const cur = byDate.get(row.report_date) ?? { crimes: 0, arrests: 0, calls: 0 };
      cur.arrests += row.arrests;
      byDate.set(row.report_date, cur);
    }

    const crimeTypeDailyRows = latestCrime
      ? ((await ctx.db
          .query("insights_crime_type_daily")
          .withIndex("by_report_date", (q) => q.gte("report_date", shiftDate(latestCrime.report_date, -60)))
          .collect()) as InsightsCrimeTypeDailyDoc[])
      : [];
    const trendingCrimes = latestCrime
      ? buildTrendingCrimes(allCrimeDailyRows, crimeTypeDailyRows, latestCrime.report_date)
      : [];

    const totalCrimes = sumBy(crimeDailyRows, (row) => row.crimes);
    const totalArrests = sumBy(arrestDailyRows, (row) => row.arrests);
    const totalCalls = sumBy(callDailyRows, (row) => row.calls);
    const dailyCrimeRate = totalCrimes / Math.max(days, 1);
    const dailyArrestRate = totalArrests / Math.max(days, 1);
    const hourlyMap = new Map<string, number>();
    for (let hour = 0; hour < 24; hour += 1) {
      hourlyMap.set(hour.toString().padStart(2, "0"), 0);
    }
    for (const row of callRows) {
      const hour = dateHourBucket(row.response_date);
      if (!hour) continue;
      hourlyMap.set(hour, (hourlyMap.get(hour) ?? 0) + 1);
    }
    const insight = {
      total_incidents: totalCrimes + totalArrests,
      total_crimes: totalCrimes,
      total_arrests: totalArrests,
      total_calls: totalCalls,
      daily_crime_rate: Number(dailyCrimeRate.toFixed(1)),
      daily_arrest_rate: Number(dailyArrestRate.toFixed(1)),
      arrest_rate: totalCrimes > 0 ? (totalArrests / totalCrimes) * 100 : 0,
      area_analysis: [...area.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 7),
      hourly_pattern: [...hourlyMap.entries()],
      high_risk_zips: [...zipScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
      trending_crimes: trendingCrimes,
      safety_score: Math.max(0, Math.min(100, ((Math.log10(Math.max(crimeSeverityIndex, 1)) - 2) / 3) * 100)),
      safety_components: {
        crime_severity_index: Number(crimeSeverityIndex.toFixed(1)),
        violent_csi: Number(violentCsi.toFixed(1)),
        property_csi: Number(propertyCsi.toFixed(1)),
        recent_trend: 0,
        total_crimes: totalCrimes,
        daily_rate: Number(dailyCrimeRate.toFixed(1)),
      },
      daily_combined: [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      key_findings: {
        improvements: [] as InsightFinding[],
        concerns: [] as InsightFinding[],
        overview: [] as InsightFinding[],
      },
    };

    insight.key_findings = findings(insight);
    return insight;
  },
});

export const getMultiPeriodInsights = query({
  args: {},
  handler: async (ctx) => {
    const [latestCrime, latestArrest, latestCall] = await Promise.all([
      ctx.db.query("crimes").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("arrests").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("calls_for_service").withIndex("by_response_date").order("desc").first(),
    ]);
    if (!latestCrime && !latestArrest && !latestCall) {
      return { 30: {}, 60: {}, 90: {} };
    }
    const [d30, d60, d90] = (await Promise.all([
      ctx.db
        .query("stats_cache")
        .withIndex("by_cache_key", (q) => q.eq("cache_key", "combined:30"))
        .unique(),
      ctx.db
        .query("stats_cache")
        .withIndex("by_cache_key", (q) => q.eq("cache_key", "combined:60"))
        .unique(),
      ctx.db
        .query("stats_cache")
        .withIndex("by_cache_key", (q) => q.eq("cache_key", "combined:90"))
        .unique(),
    ])) as Array<CachedCombinedPayload | null>;
    const fallback = async (days: 30 | 60 | 90) => {
      const cache = await ctx.db
        .query("stats_cache")
        .withIndex("by_cache_key", (q) => q.eq("cache_key", `combined:${days}`))
        .unique();
      if (cache) return cache.payload;
      // return minimal fallback to avoid query writes
      return {
        total_incidents: 0,
        total_crimes: 0,
        total_arrests: 0,
        total_calls: 0,
        daily_crime_rate: 0,
        daily_arrest_rate: 0,
        arrest_rate: 0,
        area_analysis: [],
        hourly_pattern: [],
        high_risk_zips: [],
        trending_crimes: [],
        safety_score: 0,
        safety_components: { crime_severity_index: 0, recent_trend: 0 },
        daily_combined: [],
        key_findings: { improvements: [], concerns: [], overview: [] },
      };
    };
    const r30 = d30?.payload ?? (await fallback(30));
    const r60 = d60?.payload ?? (await fallback(60));
    const r90 = d90?.payload ?? (await fallback(90));
    const byPeriod: Record<number, typeof r30> = { 30: r30, 60: r60, 90: r90 };
    byPeriod[30].daily_crime_rate = byPeriod[30].daily_crime_rate ?? byPeriod[30]?.safety_components?.daily_rate ?? 0;
    byPeriod[60].daily_crime_rate = byPeriod[60].daily_crime_rate ?? byPeriod[60]?.safety_components?.daily_rate ?? 0;
    byPeriod[90].daily_crime_rate = byPeriod[90].daily_crime_rate ?? byPeriod[90]?.safety_components?.daily_rate ?? 0;
    byPeriod[30].daily_arrest_rate = byPeriod[30].daily_arrest_rate ?? byPeriod[30].total_arrests / 30;
    byPeriod[60].daily_arrest_rate = byPeriod[60].daily_arrest_rate ?? byPeriod[60].total_arrests / 60;
    byPeriod[90].daily_arrest_rate = byPeriod[90].daily_arrest_rate ?? byPeriod[90].total_arrests / 90;
    byPeriod[30].crime_rate_trend = percentageChange(byPeriod[30].daily_crime_rate, byPeriod[60].daily_crime_rate);
    byPeriod[60].crime_rate_trend = percentageChange(byPeriod[60].daily_crime_rate, byPeriod[90].daily_crime_rate);
    const ninetyDaily = Array.isArray(byPeriod[90].daily_combined)
      ? byPeriod[90].daily_combined
      : [];
    if (ninetyDaily.length >= 30) {
      const recent30 = ninetyDaily.slice(-30);
      const priorWindow = ninetyDaily.slice(0, Math.max(0, ninetyDaily.length - 30));
      const recentRate =
        recent30.reduce((total: number, row: [string, { crimes: number }]) => total + (row[1]?.crimes ?? 0), 0) /
        Math.max(recent30.length, 1);
      const priorRate =
        priorWindow.reduce((total: number, row: [string, { crimes: number }]) => total + (row[1]?.crimes ?? 0), 0) /
        Math.max(priorWindow.length, 1);
      byPeriod[90].crime_rate_trend = percentageChange(recentRate, priorRate);
    } else {
      byPeriod[90].crime_rate_trend = 0;
    }
    byPeriod[30].csi_trend =
      r60.safety_components.crime_severity_index > 0
        ? percentageChange(r30.safety_components.crime_severity_index, r60.safety_components.crime_severity_index)
        : 0;
    byPeriod[60].csi_trend =
      r90.safety_components.crime_severity_index > 0
        ? percentageChange(r60.safety_components.crime_severity_index, r90.safety_components.crime_severity_index)
        : 0;
    byPeriod[90].csi_trend = r90.safety_components.recent_trend;
    return byPeriod;
  },
});
