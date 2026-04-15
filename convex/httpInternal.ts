import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";

export const validateKeyHash = query({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }) => {
    const key = await ctx.db
      .query("api_keys")
      .withIndex("by_key_hash", (q) => q.eq("key_hash", keyHash))
      .unique();
    return key && !key.revoked_at ? key : null;
  },
});

export const checkRateLimit = internalMutation({
  args: {
    identifier: v.string(),
    now: v.number(),
    windowMs: v.number(),
    maxRequests: v.number(),
  },
  handler: async (ctx, { identifier, now, windowMs, maxRequests }) => {
    const existing = await ctx.db
      .query("rate_limits")
      .withIndex("by_identifier", (q) => q.eq("identifier", identifier))
      .unique();
    const windowStart = now - windowMs;

    if (!existing) {
      await ctx.db.insert("rate_limits", {
        identifier,
        window_start: now,
        request_count: 1,
      });
      return { allowed: true, message: null };
    }

    if (existing.blocked_until && now < existing.blocked_until) {
      return { allowed: false, message: "IP temporarily blocked due to rate limit violations" };
    }

    if (existing.window_start < windowStart) {
      await ctx.db.patch("rate_limits", existing._id, {
        window_start: now,
        request_count: 1,
        blocked_until: undefined,
      });
      return { allowed: true, message: null };
    }

    const newCount = existing.request_count + 1;
    if (newCount > maxRequests) {
      await ctx.db.patch("rate_limits", existing._id, {
        request_count: newCount,
        blocked_until: now + 5 * 60 * 1000,
      });
      return {
        allowed: false,
        message: `Rate limit exceeded: ${maxRequests} requests per ${Math.round(windowMs / 1000)} seconds`,
      };
    }
    await ctx.db.patch("rate_limits", existing._id, { request_count: newCount });
    return { allowed: true, message: null };
  },
});
