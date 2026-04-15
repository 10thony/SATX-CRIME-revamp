import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { api, internal } from "./_generated/api";

const router = httpRouter();

async function sha256(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authorizeAndRateLimit(request: Request, ctx: any, maxRequests = 100, windowSec = 60) {
  const apiKey = request.headers.get("x-api-key") ?? new URL(request.url).searchParams.get("api_key");
  if (!apiKey) {
    return new Response(JSON.stringify({ error: "API key required" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  const keyHash = await sha256(apiKey);
  const key = await ctx.runQuery(api.httpInternal.validateKeyHash, { keyHash });
  if (!key) {
    return new Response(JSON.stringify({ error: "Invalid API key" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const identifier = `key:${keyHash}`;
  const now = Date.now();
  const result = await ctx.runMutation(internal.httpInternal.checkRateLimit, {
    identifier,
    now,
    windowMs: windowSec * 1000,
    maxRequests,
  });
  if (!result.allowed) {
    return new Response(JSON.stringify({ error: result.message }), {
      status: 429,
      headers: { "content-type": "application/json" },
    });
  }
  return null;
}

router.route({
  path: "/api/health",
  method: "GET",
  handler: httpAction(async () => {
    return new Response(
      JSON.stringify({ status: "healthy", timestamp: new Date().toISOString() }),
      { headers: { "content-type": "application/json" } },
    );
  }),
});

router.route({
  path: "/api/stats",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authorizeAndRateLimit(request, ctx);
    if (auth) return auth;
    const days = Number(new URL(request.url).searchParams.get("days") ?? "30");
    const safeDays = [30, 60, 90].includes(days) ? days : 30;
    const stats = await ctx.runQuery(api.stats.getCrimeStats, { days: safeDays });
    return new Response(JSON.stringify(stats), {
      headers: { "content-type": "application/json" },
    });
  }),
});

router.route({
  path: "/api/crimes",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authorizeAndRateLimit(request, ctx);
    if (auth) return auth;
    const url = new URL(request.url);
    const days = Number(url.searchParams.get("days") ?? "30");
    const safeDays = [30, 60, 90].includes(days) ? days : 30;
    const page = Number(url.searchParams.get("page") ?? "1");
    const per_page = Number(url.searchParams.get("per_page") ?? "100");
    const filters: Record<string, string> = {};
    for (const key of ["crime_type", "crime_against", "service_area", "zip_code", "date_from", "date_to", "search"]) {
      const value = url.searchParams.get(key);
      if (value) filters[key] = value;
    }
    const data = await ctx.runQuery(api.stats.getCrimesList, {
      days: safeDays,
      page,
      per_page,
      filters,
    });
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  }),
});

router.route({
  path: "/api/arrests",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authorizeAndRateLimit(request, ctx);
    if (auth) return auth;
    const url = new URL(request.url);
    const days = Number(url.searchParams.get("days") ?? "30");
    const safeDays = [30, 60, 90].includes(days) ? days : 30;
    const page = Number(url.searchParams.get("page") ?? "1");
    const per_page = Number(url.searchParams.get("per_page") ?? "100");
    const filters: Record<string, string> = {};
    for (const key of ["offense", "severity", "service_area", "zip_code", "date_from", "date_to", "search"]) {
      const value = url.searchParams.get(key);
      if (value) filters[key] = value;
    }
    const data = await ctx.runQuery(api.stats.getArrestsList, {
      days: safeDays,
      page,
      per_page,
      filters,
    });
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  }),
});

router.route({
  path: "/api/calls",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authorizeAndRateLimit(request, ctx);
    if (auth) return auth;
    const url = new URL(request.url);
    const days = Number(url.searchParams.get("days") ?? "30");
    const safeDays = [30, 60, 90].includes(days) ? days : 30;
    const page = Number(url.searchParams.get("page") ?? "1");
    const per_page = Number(url.searchParams.get("per_page") ?? "100");
    const filters: Record<string, string> = {};
    for (const key of ["problem", "priority", "call_type", "service_area", "postal_code", "date_from", "date_to", "search"]) {
      const value = url.searchParams.get(key);
      if (value) filters[key] = value;
    }
    const data = await ctx.runQuery(api.stats.getCallsList, { days: safeDays, page, per_page, filters });
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  }),
});

router.route({
  path: "/admin/generate-api-key",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const forwardedFor = request.headers.get("x-forwarded-for") ?? "";
    const remote = forwardedFor.split(",")[0]?.trim() ?? "";
    if (remote && remote !== "127.0.0.1" && remote !== "::1") {
      return new Response(JSON.stringify({ error: "Access denied" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    const body = await request.json().catch(() => ({}));
    const description = String(body.description ?? `Generated at ${new Date().toISOString()}`);
    const rawKey = crypto.randomUUID() + crypto.randomUUID();
    const keyHash = await sha256(rawKey);
    await ctx.runMutation(api.ingest.seedApiKey, { key_hash: keyHash, description });
    return new Response(
      JSON.stringify({
        api_key: rawKey,
        description,
        message: "Store this key securely. It cannot be retrieved again.",
      }),
      { headers: { "content-type": "application/json" } },
    );
  }),
});

export default router;
