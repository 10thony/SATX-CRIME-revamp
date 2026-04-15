import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import { action, internalMutation } from "./_generated/server";

export const upsertCacheEntry = internalMutation({
  args: {
    cache_key: v.string(),
    payload: v.any(),
    ttl_ms: v.number(),
  },
  handler: async (ctx, { cache_key, payload, ttl_ms }) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("stats_cache")
      .withIndex("by_cache_key", (q) => q.eq("cache_key", cache_key))
      .unique();
    if (existing) {
      await ctx.db.patch("stats_cache", existing._id, {
        payload,
        updated_at: now,
        expires_at: now + ttl_ms,
      });
      return existing._id;
    }
    return ctx.db.insert("stats_cache", {
      cache_key,
      payload,
      updated_at: now,
      expires_at: now + ttl_ms,
    });
  },
});

export const refreshAnalyticsCaches = action({
  args: {},
  handler: async (ctx) => {
    const [c30, c60, c90] = await Promise.all([
      ctx.runQuery(api.insights.getCombinedInsights, { days: 30 }),
      ctx.runQuery(api.insights.getCombinedInsights, { days: 60 }),
      ctx.runQuery(api.insights.getCombinedInsights, { days: 90 }),
    ]);
    await Promise.all([
      ctx.runMutation(internal.cache.upsertCacheEntry, {
        cache_key: "combined:30",
        payload: c30,
        ttl_ms: 5 * 60 * 1000,
      }),
      ctx.runMutation(internal.cache.upsertCacheEntry, {
        cache_key: "combined:60",
        payload: c60,
        ttl_ms: 5 * 60 * 1000,
      }),
      ctx.runMutation(internal.cache.upsertCacheEntry, {
        cache_key: "combined:90",
        payload: c90,
        ttl_ms: 5 * 60 * 1000,
      }),
    ]);
    return { ok: true };
  },
});
