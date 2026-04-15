import { v } from "convex/values";
import { query } from "./_generated/server";
import { getWeightedSeverity } from "./model/crimeSeverity";

type CrimeDoc = {
  report_date: string;
  crime_type: string;
  crime_against: string;
  service_area: string;
  zip_code: string;
};

type ArrestDoc = {
  report_date: string;
  offense: string;
  service_area: string;
  zip_code?: string;
};

type CallDoc = {
  response_date: string;
  service_area: string;
};

function dateOnly(value: string): string {
  return value.split(" ")[0] ?? value;
}

function anchorCutoff(anchor: string, days: number): string {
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

function findings(insight: any): {
  improvements: Array<{ type: string; text: string }>;
  concerns: Array<{ type: string; text: string }>;
  overview: Array<{ type: string; text: string }>;
} {
  const output = { improvements: [] as any[], concerns: [] as any[], overview: [] as any[] };
  if (insight.arrest_rate > 20) {
    output.improvements.push({
      type: "positive",
      text: `Strong law enforcement presence with ${insight.arrest_rate.toFixed(1)}% arrest rate`,
    });
  }
  if (insight.area_analysis.length > 0) {
    const top = insight.area_analysis[0];
    output.overview.push({
      type: "info",
      text: `${top[0]} area has highest activity with ${top[1].total} total incidents`,
    });
  }
  const firstTrend = insight.trending_crimes.find((c: any) => typeof c.change === "number" && c.change > 30);
  if (firstTrend) {
    output.concerns.push({
      type: "alert",
      text: `${firstTrend.type} increased ${firstTrend.change.toFixed(0)}% in the last 30 days`,
    });
  }
  output.overview.push({
    type: "info",
    text: `Total of ${insight.total_incidents} incidents reported in analysis period`,
  });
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
    if (cached && cached.expires_at > now) {
      return cached.payload;
    }

    const [latestCrime, latestArrest, latestCall] = await Promise.all([
      ctx.db.query("crimes").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("arrests").withIndex("by_report_date").order("desc").first(),
      ctx.db.query("calls_for_service").withIndex("by_response_date").order("desc").first(),
    ]);

    const crimes = latestCrime
      ? ((await ctx.db
          .query("crimes")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestCrime.report_date, days)),
          )
          .collect()) as CrimeDoc[])
      : [];

    const arrests = latestArrest
      ? ((await ctx.db
          .query("arrests")
          .withIndex("by_report_date", (q) =>
            q.gte("report_date", anchorCutoff(latestArrest.report_date, days)),
          )
          .collect()) as ArrestDoc[])
      : [];

    const calls = latestCall
      ? ((await ctx.db
          .query("calls_for_service")
          .withIndex("by_response_date", (q) =>
            q.gte("response_date", anchorCutoff(dateOnly(latestCall.response_date), days)),
          )
          .collect()) as CallDoc[])
      : [];

    const area = new Map<string, { crimes: number; arrests: number; calls: number; total: number }>();
    for (const row of crimes) {
      const cur = area.get(row.service_area) ?? { crimes: 0, arrests: 0, calls: 0, total: 0 };
      cur.crimes += 1;
      cur.total += 1;
      area.set(row.service_area, cur);
    }
    for (const row of arrests) {
      const cur = area.get(row.service_area) ?? { crimes: 0, arrests: 0, calls: 0, total: 0 };
      cur.arrests += 1;
      cur.total += 1;
      area.set(row.service_area, cur);
    }

    const zipScores = new Map<string, number>();
    for (const row of crimes) {
      if (!row.zip_code || row.zip_code === "Unknown" || row.zip_code.includes("Out of")) continue;
      zipScores.set(row.zip_code, (zipScores.get(row.zip_code) ?? 0) + 3);
    }
    for (const row of arrests) {
      if (!row.zip_code || row.zip_code === "Unknown" || row.zip_code.includes("Out of")) continue;
      zipScores.set(row.zip_code, (zipScores.get(row.zip_code) ?? 0) + 2);
    }

    const weighted = crimes.reduce(
      (acc, row) => {
        const score = getWeightedSeverity(row.crime_type, row.crime_against);
        acc.total += score;
        if ((row.crime_against ?? "").toUpperCase() === "PERSON") acc.violent += score;
        else acc.property += score;
        return acc;
      },
      { total: 0, violent: 0, property: 0 },
    );
    const population = 1_500_000;
    const crimeSeverityIndex = (weighted.total / population) * 100000 * (365 / Math.max(days, 1)) / 100;
    const violentCsi = (weighted.violent / population) * 100000 * (365 / Math.max(days, 1)) / 100;
    const propertyCsi = (weighted.property / population) * 100000 * (365 / Math.max(days, 1)) / 100;

    const byDate = new Map<string, { crimes: number; arrests: number; calls: number }>();
    for (const row of crimes) {
      const cur = byDate.get(row.report_date) ?? { crimes: 0, arrests: 0, calls: 0 };
      cur.crimes += 1;
      byDate.set(row.report_date, cur);
    }
    for (const row of arrests) {
      const cur = byDate.get(row.report_date) ?? { crimes: 0, arrests: 0, calls: 0 };
      cur.arrests += 1;
      byDate.set(row.report_date, cur);
    }

    const trendingCrimes = countBy(crimes, (row) => row.crime_type)
      .slice(0, 10)
      .map(([type, count]) => ({ type, recent: count, previous: null, change: null }));

    const insight: any = {
      total_incidents: crimes.length + arrests.length,
      total_crimes: crimes.length,
      total_arrests: arrests.length,
      total_calls: calls.length,
      arrest_rate: crimes.length > 0 ? (arrests.length / crimes.length) * 100 : 0,
      area_analysis: [...area.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 7),
      hourly_pattern: countBy(calls, (row) => dateOnly(row.response_date).slice(11, 13) || "00"),
      high_risk_zips: [...zipScores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
      trending_crimes: trendingCrimes,
      safety_score: Math.max(0, Math.min(100, ((Math.log10(Math.max(crimeSeverityIndex, 1)) - 2) / 3) * 100)),
      safety_components: {
        crime_severity_index: Number(crimeSeverityIndex.toFixed(1)),
        violent_csi: Number(violentCsi.toFixed(1)),
        property_csi: Number(propertyCsi.toFixed(1)),
        recent_trend: 0,
        total_crimes: crimes.length,
        daily_rate: Number((crimes.length / Math.max(days, 1)).toFixed(1)),
      },
      daily_combined: [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      key_findings: { improvements: [], concerns: [], overview: [] },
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
    ])) as Array<{ payload: any; expires_at: number } | null>;
    const fallback = async (days: 30 | 60 | 90) => {
      const cache = await ctx.db
        .query("stats_cache")
        .withIndex("by_cache_key", (q) => q.eq("cache_key", `combined:${days}`))
        .unique();
      if (cache && cache.expires_at > Date.now()) return cache.payload;
      // return minimal fallback to avoid query writes
      return {
        total_incidents: 0,
        total_crimes: 0,
        total_arrests: 0,
        total_calls: 0,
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
    const byPeriod: Record<number, any> = { 30: r30, 60: r60, 90: r90 };
    byPeriod[30].csi_trend =
      r60.safety_components.crime_severity_index > 0
        ? ((r30.safety_components.crime_severity_index - r60.safety_components.crime_severity_index) /
            r60.safety_components.crime_severity_index) *
          100
        : 0;
    byPeriod[60].csi_trend =
      r90.safety_components.crime_severity_index > 0
        ? ((r60.safety_components.crime_severity_index - r90.safety_components.crime_severity_index) /
            r90.safety_components.crime_severity_index) *
          100
        : 0;
    byPeriod[90].csi_trend = r90.safety_components.recent_trend;
    return byPeriod;
  },
});
