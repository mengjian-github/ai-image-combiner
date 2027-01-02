// AI Image Combiner backend API. Mounted from worker.mjs before static assets.
// Honest states: when payment keys are not bound, checkout answers a human page
// and /api/pay/status reports ready:false.

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

const PLANS = {
  free: {
    tierId: "free",
    name: "Free",
    priceCents: 0,
    period: "month",
    features: [
      "30 composites a month",
      "Standard export up to 1280 px",
      "Built-in subject cutout",
      "Background replacement and drop shadow",
    ],
    limits: { compositesPerMonth: 30, exportPx: 1280, presets: 0, batch: 0 },
  },
  pro: {
    tierId: "pro",
    name: "Pro Monthly",
    priceCents: 999,
    introPriceCents: 499,
    period: "month",
    features: [
      "300 composites a month",
      "Exports up to 4000 px",
      "JPG or transparent PNG export",
      "Batches of up to 50",
      "10 saved presets",
      "Built-in subject cutout",
      "Editable mask brush",
      "Background replacement and drop shadow",
    ],
    limits: { compositesPerMonth: 300, exportPx: 4000, presets: 10, batch: 50 },
  },
  "pro-annual": {
    tierId: "pro-annual",
    name: "Pro Yearly",
    priceCents: 8900,
    period: "year",
    features: [
      "300 composites a month",
      "Exports up to 4000 px",
      "JPG or transparent PNG export",
      "Batches of up to 50",
      "10 saved presets",
      "Built-in subject cutout",
      "Editable mask brush",
      "Background replacement and drop shadow",
    ],
    limits: { compositesPerMonth: 300, exportPx: 4000, presets: 10, batch: 50 },
  },
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function html(body, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI Image Combiner</title><body style="font-family:system-ui,sans-serif;background:#FFFDF6;color:#1A1712;margin:0;display:grid;place-items:center;min-height:100vh"><main style="max-width:32rem;padding:2rem;text-align:center"><h1 style="font-size:1.5rem">${body.title}</h1><p style="line-height:1.5">${body.text}</p><p><a href="${body.href}" style="color:#1F5B3A;font-weight:700">${body.link}</a></p></main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

function parseCookies(request) {
  const out = {};
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function visitorId(request) {
  const cookies = parseCookies(request);
  const existing = cookies.aic_vid;
  if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return { id: "v:" + existing, setCookie: null };
  const id = crypto.randomUUID().replace(/-/g, "");
  return {
    id: "v:" + id,
    setCookie: `aic_vid=${id}; Path=/; Max-Age=31536000; SameSite=Lax; Secure; HttpOnly`,
  };
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sessionExpired(value) {
  if (value == null || value === "") return true;
  const ms = typeof value === "number" ? value : (/^\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)));
  if (!Number.isFinite(ms)) return true;
  return ms < Date.now();
}

async function sessionRow(request, env) {
  if (!env.DB) return null;
  const cookies = parseCookies(request);
  const token = cookies.shipsite_session;
  if (!token) return null;
  try {
    const hash = await sha256Hex(token);
    const row = await env.DB.prepare("SELECT id, user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash=?").bind(hash).first();
    if (!row || !row.user_sub) return null;
    if (sessionExpired(row.expires_at)) return null;
    return row;
  } catch {
    return null;
  }
}

async function sessionOwner(request, env) {
  const row = await sessionRow(request, env);
  if (!row) return null;
  return { id: "u:" + row.user_sub, sub: row.user_sub, email: row.user_email || "" };
}

async function ownerFor(request, env) {
  const session = await sessionOwner(request, env);
  if (session) return { id: session.id, email: session.email, setCookie: null, signedIn: true };
  const v = visitorId(request);
  return { id: v.id, email: "", setCookie: v.setCookie, signedIn: false };
}

function currentPeriod() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function getPlanFor(ownerId, env, email) {
  if (!env.DB) return { tier: "free", plan: PLANS.free };
  try {
    const row = await env.DB.prepare("SELECT tier, status FROM ship_entitlements WHERE owner=?").bind(ownerId).first();
    if (row && row.status === "active" && PLANS[row.tier]) return { tier: row.tier, plan: PLANS[row.tier] };
    if (email) {
      const byEmail = await env.DB.prepare("SELECT tier, status FROM ship_entitlements WHERE owner=?").bind("email:" + String(email).toLowerCase()).first();
      if (byEmail && byEmail.status === "active" && PLANS[byEmail.tier]) return { tier: byEmail.tier, plan: PLANS[byEmail.tier] };
    }
  } catch {}
  return { tier: "free", plan: PLANS.free };
}

async function getUsage(ownerId, env) {
  if (!env.DB) return 0;
  try {
    const row = await env.DB.prepare("SELECT count FROM ship_usage WHERE owner=? AND period=?")
      .bind(ownerId, currentPeriod()).first();
    return row ? Number(row.count) : 0;
  } catch {
    return 0;
  }
}

async function bumpUsage(ownerId, env) {
  const period = currentPeriod();
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO ship_usage (owner, period, count, updated_at) VALUES (?,?,1,?) ON CONFLICT(owner, period) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at",
  ).bind(ownerId, period, now).run();
}

function stripeKey(env) {
  if (env.SHIPSITE_ENVIRONMENT === "preview") return env.PAYMENT_TEST_SECRET_KEY || "";
  return env.PAYMENT_SECRET_KEY || "";
}

function stripeMode(env) {
  const key = stripeKey(env);
  return /^(sk|rk)_live_/.test(key) ? "live" : key ? "test" : "setup";
}

function payStatus(env) {
  const key = stripeKey(env);
  const mode = stripeMode(env);
  return {
    ready: Boolean(key),
    keysBound: Boolean(key),
    mode: key ? mode : "setup",
    project: env.SHIPSITE_PROJECT_ID || "",
    products: {
      "pro": env.STRIPE_PRICE_PRO || "",
      "pro-annual": env.STRIPE_PRICE_PRO_ANNUAL || "",
    },
  };
}

async function stripeFetch(env, path, params) {
  const key = stripeKey(env);
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2024-06-20",
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function verifyStripeSignature(header, rawBody, secret) {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  const sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !sigs.length) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(t)) > 300) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && s.toLowerCase() === hex);
}

function originOf(request, env) {
  // A preview returns to the origin it was actually served from, never a
  // placeholder preview host; production returns to the public site URL.
  if (env.SHIPSITE_ENVIRONMENT === "preview") return new URL(request.url).origin;
  return env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin;
}

async function grantEntitlement(env, { orderId, owner, tier, providerRef, subscriptionId, periodEnd, amountMinor, currency, email, mode }) {
  if (!env.DB) return;
  const now = new Date().toISOString();
  if (owner) {
    await env.DB.prepare(
      "INSERT INTO ship_entitlements (owner, tier, status, provider, provider_ref, order_id, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET tier=excluded.tier, status='active', provider_ref=excluded.provider_ref, order_id=excluded.order_id, updated_at=excluded.updated_at",
    ).bind(owner, tier, "active", "stripe", providerRef || "", orderId || "", now).run();
  }
  if (orderId) {
    await env.DB.prepare("UPDATE ship_orders SET status='paid', updated_at=? WHERE id=?").bind(now, orderId).run();
  }
  await ensureAccountTables(env);
  const sub = typeof owner === "string" && owner.startsWith("u:") ? owner.slice(2) : "";
  if (sub && orderId && tier) {
    const subject = "user:" + sub;
    const subId = subscriptionId && /^sub_/.test(subscriptionId) ? subscriptionId : null;
    const until = periodEnd || new Date(Date.now() + 31 * 86400000).toISOString();
    const cur = String(currency || "usd").toLowerCase();
    const amount = Number.isFinite(Number(amountMinor)) && Number(amountMinor) > 0 ? Math.round(Number(amountMinor)) : 0;
    const md = mode || (env.SHIPSITE_ENVIRONMENT === "production" ? "live" : "test");
    await env.DB.prepare(
      "INSERT INTO shipsite_pay_orders (id, user_sub, mode, provider, status, plan, subscription_id, amount_minor, currency, email, project, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET user_sub=excluded.user_sub, status='paid', plan=excluded.plan, subscription_id=excluded.subscription_id, amount_minor=excluded.amount_minor, currency=excluded.currency, email=excluded.email, updated_at=excluded.updated_at",
    ).bind(orderId, sub, md, "stripe", "paid", tier, subId, amount, cur, email || "", env.SHIPSITE_PROJECT_ID || "", now, now).run();
    await env.DB.prepare(
      "INSERT INTO shipsite_entitlements (id, subject, user_sub, order_id, plan_key, subscription_id, current_period_end, status, mode, provider, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(subject) DO UPDATE SET order_id=excluded.order_id, plan_key=excluded.plan_key, subscription_id=excluded.subscription_id, current_period_end=excluded.current_period_end, status='active', mode=excluded.mode, provider='stripe', updated_at=excluded.updated_at",
    ).bind(crypto.randomUUID(), subject, sub, orderId, tier, subId, until, "active", md, "stripe", now).run();
  }
}

async function ensureAccountTables(env) {
  if (!env.DB) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS shipsite_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, user_sub TEXT NOT NULL, user_email TEXT, expires_at TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS shipsite_identities (user_sub TEXT PRIMARY KEY, email TEXT, name TEXT, picture TEXT, updated_at TEXT)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS shipsite_pay_orders (id TEXT PRIMARY KEY, user_sub TEXT, mode TEXT, provider TEXT, status TEXT, plan TEXT, subscription_id TEXT, amount_minor INTEGER, currency TEXT, email TEXT, project TEXT, created_at TEXT, updated_at TEXT)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS shipsite_entitlements (id TEXT PRIMARY KEY, subject TEXT UNIQUE, user_sub TEXT, order_id TEXT, plan_key TEXT, subscription_id TEXT, current_period_end TEXT, status TEXT, mode TEXT, provider TEXT, updated_at TEXT)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ship_events_dedupe (event_key TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at TEXT NOT NULL)").run();
}

function prefersJson(request) {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const xrw = (request.headers.get("x-requested-with") || "").toLowerCase();
  return accept.includes("application/json") || xrw.includes("fetch") || xrw.includes("xmlhttprequest") || !accept.includes("text/html");
}

async function handleContact(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const email = String(body?.email || "").trim().slice(0, 200);
  const message = String(body?.message || "").trim().slice(0, 5000);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, stored: false, error: "invalid_email" }, 400);
  if (message.length < 2) return json({ ok: false, stored: false, error: "empty_message" }, 400);
  if (!env.DB) return json({ ok: false, stored: false, error: "storage_unavailable" }, 503);
  try {
    const id = "msg_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const payload = JSON.stringify({
      email,
      message,
      page: String(body?.path || "/contact/").slice(0, 200),
      received_at: new Date().toISOString(),
    });
    await env.DB.prepare("INSERT INTO shipsite_contact_messages (id, path, payload, created_at) VALUES (?,?,?,?)")
      .bind(id, String(body?.path || "/contact/").slice(0, 200), payload, new Date().toISOString()).run();
    return json({ ok: true, stored: true });
  } catch {
    return json({ ok: false, stored: false, error: "storage_failed" }, 503);
  }
}

const HOURLY_RECORD_LIMIT = 60;

async function hourlyCount(ownerId, env) {
  const hour = new Date().toISOString().slice(0, 13);
  const row = await env.DB.prepare("SELECT count FROM ship_rate WHERE owner=? AND hour=?").bind(ownerId, hour).first();
  return { hour, count: row ? Number(row.count) : 0 };
}

async function bumpHourly(ownerId, hour, env) {
  await env.DB.prepare(
    "INSERT INTO ship_rate (owner, hour, count) VALUES (?,?,1) ON CONFLICT(owner, hour) DO UPDATE SET count = count + 1",
  ).bind(ownerId, hour).run();
}

async function handleUsage(request, env) {
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  const owner = await ownerFor(request, env);
  const extra = owner.setCookie ? { "Set-Cookie": owner.setCookie } : {};
  const period = currentPeriod();
  if (request.method === "GET") {
    const { tier, plan } = await getPlanFor(owner.id, env, owner.email);
    const used = await getUsage(owner.id, env);
    const limit = plan.limits.compositesPerMonth;
    return json({ tier, plan: tier, period, used, limit, remaining: Math.max(0, limit - used) }, 200, extra);
  }
  if (request.method === "POST") {
    const { tier, plan } = await getPlanFor(owner.id, env, owner.email);
    const used = await getUsage(owner.id, env);
    const limit = plan.limits.compositesPerMonth;
    if (used >= limit) {
      return json(
        { error: "limit_reached", code: "limit_reached", tier, plan: tier, period, used, limit, remaining: 0, allowed: false },
        429,
        { ...extra, "Retry-After": "3600" },
      );
    }
    const hourly = await hourlyCount(owner.id, env);
    if (hourly.count >= HOURLY_RECORD_LIMIT) {
      return json(
        { error: "rate_limited", tier, plan: tier, period, used, limit, remaining: Math.max(0, limit - used), allowed: false },
        429,
        { ...extra, "Retry-After": "600" },
      );
    }
    await bumpUsage(owner.id, env);
    await bumpHourly(owner.id, hourly.hour, env);
    const next = used + 1;
    return json({ tier, plan: tier, period, used: next, limit, remaining: Math.max(0, limit - next), allowed: true }, 200, extra);
  }
  return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST" });
}

async function handlePresets(request, env) {
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  const session = await sessionOwner(request, env);
  if (!session) return json({ error: "not_authenticated" }, 401);
  const ownerId = session.id;
  const { plan } = await getPlanFor(ownerId, env);
  const max = plan.limits.presets;
  if (request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, title, feather, shadow_direction, shadow_softness, created_at FROM ship_presets WHERE owner=? ORDER BY created_at DESC LIMIT 50",
    ).bind(ownerId).all();
    return json({ presets: rows.results || [], limit: max });
  }
  if (request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const title = String(body?.title ?? "").trim().slice(0, 60);
    if (!title) return json({ error: "title_required" }, 400);
    const feather = Number(body?.feather ?? 0);
    if (!Number.isFinite(feather) || feather < 0 || feather > 1000 || feather % 25 !== 0) {
      return json({ error: "invalid_feather" }, 400);
    }
    const direction = String(body?.shadow_direction ?? "S");
    if (!["N", "S", "E", "W"].includes(direction)) return json({ error: "invalid_shadow_direction" }, 400);
    const softness = Number(body?.shadow_softness ?? 0);
    if (!Number.isFinite(softness) || softness < 0 || softness > 100) {
      return json({ error: "invalid_shadow_softness" }, 400);
    }
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM ship_presets WHERE owner=?").bind(ownerId).first();
    const count = Number(countRow?.n || 0);
    if (count >= max) return json({ error: "preset_limit_reached", code: "limit_reached", limit: max }, 403);
    const id = "prs_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const createdAt = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO ship_presets (id, owner, title, feather, shadow_direction, shadow_softness, created_at) VALUES (?,?,?,?,?,?,?)",
    ).bind(id, ownerId, title, feather, direction, softness, createdAt).run();
    return json({ id, title, created_at: createdAt, count: count + 1 }, 201);
  }
  if (request.method === "DELETE") {
    let body = {};
    try { body = await request.json(); } catch { body = {}; }
    const url = new URL(request.url);
    const id = String(body?.id || url.searchParams.get("id") || "");
    if (!id) return json({ error: "id_required" }, 400);
    const existing = await env.DB.prepare("SELECT id FROM ship_presets WHERE id=? AND owner=?").bind(id, ownerId).first();
    if (!existing) return json({ error: "not_found" }, 404);
    await env.DB.prepare("DELETE FROM ship_presets WHERE id=? AND owner=?").bind(id, ownerId).run();
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM ship_presets WHERE owner=?").bind(ownerId).first();
    return json({ deleted: true, count: Number(countRow?.n || 0) });
  }
  return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST, DELETE" });
}

function limitShape(plan) {
  return {
    composites_per_month: plan.limits.compositesPerMonth,
    export_max_long_edge_px: plan.limits.exportPx,
    batch_images_per_batch: plan.limits.batch,
    saved_presets: plan.limits.presets,
  };
}

async function handlePayPlan(request, env) {
  let tier = "free";
  let used = 0;
  if (env.DB) {
    try {
      const owner = await ownerFor(request, env);
      const found = await getPlanFor(owner.id, env, owner.email);
      tier = found.tier;
      if (tier === "free") used = await getUsage(owner.id, env);
    } catch {}
  }
  const plan = PLANS[tier] || PLANS.free;
  const plans = {};
  for (const [id, p] of Object.entries(PLANS)) plans[id] = { limits: limitShape(p) };
  return json({
    paid: tier !== "free",
    plan: tier,
    tier,
    used,
    limits: limitShape(plan),
    plans,
    offer: {
      id: "pro-intro",
      tierId: "pro",
      button: "Go Pro — $4.99 first month",
      terms: "Then $9.99/month. Cancel anytime.",
      href: "/api/pay/checkout?plan=pro",
    },
    currency: "usd",
  });
}

async function handleCheckout(request, env) {
  const url = new URL(request.url);
  const planId = url.searchParams.get("plan") || "";
  const plan = PLANS[planId];
  const redirectUnavailable = (reason) => {
    const target = new URL("/pricing/", originOf(request, env));
    target.searchParams.set("checkout", reason);
    return new Response(null, { status: 303, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
  };
  if (!plan || plan.priceCents <= 0) return redirectUnavailable("unknown_plan");
  const status = payStatus(env);
  if (!status.keysBound) {
    const accept = request.headers.get("accept") || "";
    if (accept.includes("text/html")) {
      return html({
        title: "Checkout is not open yet",
        text: "Online payment for AI Image Combiner is not connected yet. The image combiner stays free to use in the meantime.",
        href: "/",
        link: "Back to the combiner",
      }, 503);
    }
    return json({ error: "payments_not_connected", detail: "Payment keys are not bound on this Worker yet." }, 503);
  }
  if (!env.DB) {
    return html({ title: "Checkout is not available", text: "Payment storage is not ready. Please try again later.", href: "/pricing/", link: "Back to pricing" }, 503);
  }
  const owner = await ownerFor(request, env);
  const origin = originOf(request, env);
  const orderId = "ord_" + crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const amount = plan.introPriceCents || plan.priceCents;
  await env.DB.prepare(
    "INSERT INTO ship_orders (id, owner, project, tier, period, amount_cents, currency, status, provider, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).bind(orderId, owner.signedIn ? owner.id : "", env.SHIPSITE_PROJECT_ID || "", planId, plan.period, amount, "usd", "pending", "stripe", now, now).run();

  const params = {
    mode: "subscription",
    success_url: `${origin}/api/pay/return?order=${encodeURIComponent(orderId)}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/pricing/?checkout=cancelled&plan=${encodeURIComponent(planId)}`,
    client_reference_id: orderId,
    "after_expiration[recovery][enabled]": "true",
    "consent_collection[promotions]": "auto",
    "line_items[0][quantity]": "1",
    "metadata[order_id]": orderId,
    "metadata[shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "metadata[shipsite_tier_id]": planId,
    "subscription_data[metadata][order_id]": orderId,
    "subscription_data[metadata][shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "subscription_data[metadata][shipsite_tier_id]": planId,
    "payment_intent_data[metadata][order_id]": orderId,
    "payment_intent_data[metadata][shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "payment_intent_data[metadata][shipsite_tier_id]": planId,
  };
  const priceId = planId === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_PRO_ANNUAL;
  if (priceId) {
    params["line_items[0][price]"] = priceId;
  } else {
    params["line_items[0][price_data][currency]"] = "usd";
    params["line_items[0][price_data][unit_amount]"] = String(plan.priceCents);
    params["line_items[0][price_data][recurring][interval]"] = plan.period;
    params["line_items[0][price_data][product_data][name]"] = "AI Image Combiner " + plan.name;
    params["line_items[0][price_data][product_data][metadata][shipsite_project_id]"] = env.SHIPSITE_PROJECT_ID || "";
    params["line_items[0][price_data][product_data][metadata][shipsite_tier_id]"] = planId;
  }
  if (plan.introPriceCents && env.STRIPE_INTRO_PROMO && planId === "pro") {
    const promo = env.STRIPE_INTRO_PROMO;
    if (/^promo_/.test(promo)) params["discounts[0][promotion_code]"] = promo;
    else params["discounts[0][coupon]"] = promo;
  }
  if (owner.signedIn) {
    params["metadata[owner]"] = owner.id;
    params["subscription_data[metadata][owner]"] = owner.id;
    params["payment_intent_data[metadata][owner]"] = owner.id;
  }
  const created = await stripeFetch(env, "checkout/sessions", params);
  if (!created.ok || !created.data?.url) {
    await env.DB.prepare("UPDATE ship_orders SET status='failed', updated_at=? WHERE id=?").bind(new Date().toISOString(), orderId).run();
    return html({ title: "Checkout could not start", text: "The payment page did not open. No charge was made — please try again.", href: "/pricing/", link: "Back to pricing" }, 502);
  }
  await env.DB.prepare("UPDATE ship_orders SET provider_ref=?, updated_at=? WHERE id=?").bind(created.data.id, new Date().toISOString(), orderId).run();
  const headers = { Location: created.data.url, "Cache-Control": "no-store" };
  const cookies = [owner.setCookie, `aic_order=${orderId}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`].filter(Boolean);
  if (cookies.length) headers["Set-Cookie"] = cookies.join(", ");
  return new Response(null, { status: 303, headers });
}

async function handlePayReturn(request, env) {
  const url = new URL(request.url);
  const orderId = url.searchParams.get("order") || "";
  const sessionId = url.searchParams.get("session_id") || "";
  const origin = originOf(request, env);
  const done = (status) => new Response(null, { status: 303, headers: { Location: `${origin}/pricing/?checkout=${status}`, "Cache-Control": "no-store" } });
  if (!env.DB) return done("error");
  const order = orderId ? await env.DB.prepare("SELECT * FROM ship_orders WHERE id=?").bind(orderId).first() : null;
  if (!order) return done("unknown");
  if (order.status === "paid") return done("success");
  const key = stripeKey(env);
  if (!key || !sessionId) return done("pending");
  if (!order.provider_ref || order.provider_ref !== sessionId) return done("mismatch");
  const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2024-06-20" },
  });
  const session = await res.json().catch(() => ({}));
  if (!res.ok || !session) return done("pending");
  if (session.payment_status !== "paid") return done("pending");
  if (session.client_reference_id && session.client_reference_id !== orderId) return done("mismatch");
  if (session.metadata?.shipsite_project_id && env.SHIPSITE_PROJECT_ID && session.metadata.shipsite_project_id !== env.SHIPSITE_PROJECT_ID) return done("mismatch");
  if (session.metadata?.shipsite_tier_id && session.metadata.shipsite_tier_id !== order.tier) return done("mismatch");
  const buyerEmail = String(order.email || session.customer_details?.email || session.customer_email || "").trim().toLowerCase();
  const buyerOwner = order.owner || (buyerEmail ? "email:" + buyerEmail : "");
  if (buyerOwner) {
    await grantEntitlement(env, { orderId, owner: buyerOwner, tier: order.tier, providerRef: sessionId });
  } else {
    await env.DB.prepare("UPDATE ship_orders SET status='paid', provider_ref=?, updated_at=? WHERE id=?").bind(sessionId, new Date().toISOString(), orderId).run();
  }
  if (buyerEmail && !order.email) {
    await env.DB.prepare("UPDATE ship_orders SET email=?, updated_at=? WHERE id=?").bind(buyerEmail, new Date().toISOString(), orderId).run();
  }
  return done("success");
}

async function handlePayWebhook(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const raw = await request.text();
  // Direct Stripe delivery is disabled on an unregistered preview. Never use a live secret there.
  const preview = env.SHIPSITE_ENVIRONMENT === "preview";
  const secret = preview
    ? env.PAYMENT_TEST_WEBHOOK_SECRET || env.STRIPE_TEST_WEBHOOK_SECRET
    : env.SHIPSITE_ENVIRONMENT === "production" ? env.PAYMENT_WEBHOOK_SECRET || env.STRIPE_WEBHOOK_SECRET : undefined;
  if (!secret) {
    if (preview) return json({ ok: false, error: "direct_webhook_disabled" }, 403);
    return json({ ok: false, error: "webhook_not_configured" }, 503);
  }
  const valid = await verifyStripeSignature(request.headers.get("stripe-signature"), raw, secret);
  if (!valid) return json({ error: "invalid_signature" }, 400);
  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: "invalid_json" }, 400); }
  let out;
  try {
    out = await fulfillStripeEvent(event, env);
  } catch {
    return json({ received: false, error: "fulfillment_failed" }, 503);
  }
  if (out === false || !out || out.received !== true) {
    return json({ received: false, error: "fulfillment_failed" }, 503);
  }
  return json(out, 200);
}

// Shared by POST /api/pay/webhook and the platform relay mount. Receives an
// ALREADY VERIFIED Stripe event; never verifies signatures here.
export async function fulfillStripeEvent(event, env) {
  if (!event || typeof event !== "object" || !event.type) return false;
  if (!env.DB) throw new Error("db_missing");
  await ensureAccountTables(env);
  const obj = event?.data?.object || {};
  const eventKey = `${event?.id || ""}:${event?.type || ""}:${obj?.id || ""}`;
  const nowIso = new Date().toISOString();
  // Only events tagged for this project may grant anything.
  if (obj.metadata?.shipsite_project_id && env.SHIPSITE_PROJECT_ID && obj.metadata.shipsite_project_id !== env.SHIPSITE_PROJECT_ID) {
    return { received: true, ignored: "project_mismatch" };
  }
  const mode = env.SHIPSITE_ENVIRONMENT === "production" ? "live" : "test";
  if (typeof obj.livemode === "boolean" && mode === "live" && obj.livemode !== true) return { received: true, ignored: "mode_mismatch" };
  if (typeof obj.livemode === "boolean" && mode === "test" && obj.livemode === true) return { received: true, ignored: "mode_mismatch" };

  // Dedupe by Stripe event id; the key is recorded only after the business
  // writes commit so a failed grant can be retried.
  if (event.id) {
    const seen = await env.DB.prepare("SELECT event_key FROM ship_events_dedupe WHERE event_key=?").bind(eventKey).first();
    if (seen) return { received: true, duplicate: true };
  }

  const applyEvent = async () => {
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = obj;
    if (session.payment_status !== "paid") return { received: true, pending: true };
    const orderId = session.client_reference_id || session.metadata?.order_id || "";
    if (!orderId) return { received: true, ignored: "no_order_reference" };
    const order = await env.DB.prepare("SELECT * FROM ship_orders WHERE id=?").bind(orderId).first();
    if (!order) return { received: true, ignored: "unknown_order" };
    if (order.status === "paid") return { received: true, duplicate: true };
    if (session.metadata?.shipsite_project_id && env.SHIPSITE_PROJECT_ID && session.metadata.shipsite_project_id !== env.SHIPSITE_PROJECT_ID) {
      return { received: true, ignored: "project_mismatch" };
    }
    if (session.metadata?.shipsite_tier_id && session.metadata.shipsite_tier_id !== order.tier) return { received: true, ignored: "tier_mismatch" };
    if (session.amount_total != null && order.amount_cents != null && Number(session.amount_total) < Number(order.amount_cents)) {
      return { received: true, ignored: "amount_mismatch" };
    }
    if (session.currency && order.currency && String(session.currency).toLowerCase() !== String(order.currency).toLowerCase()) {
      return { received: true, ignored: "currency_mismatch" };
    }
    const buyerEmail = String(order.email || session.customer_details?.email || session.customer_email || "").trim().toLowerCase();
    let owner = order.owner || "";
    if (!owner && buyerEmail) owner = "email:" + buyerEmail;
    if (owner.startsWith("email:") && buyerEmail && owner !== "email:" + buyerEmail) owner = "email:" + buyerEmail;
    const subscriptionId = typeof session.subscription === "string" ? session.subscription : null;
    const ref = subscriptionId || session.payment_intent || session.id || "";
    await grantEntitlement(env, {
      orderId,
      owner,
      tier: order.tier,
      providerRef: ref,
      subscriptionId,
      periodEnd: new Date(Date.now() + 31 * 86400000).toISOString(),
      amountMinor: session.amount_total ?? order.amount_cents,
      currency: session.currency || order.currency,
      email: buyerEmail,
      mode,
    });
    if (buyerEmail && !order.email) {
      await env.DB.prepare("UPDATE ship_orders SET email=?, updated_at=? WHERE id=?").bind(buyerEmail, nowIso, orderId).run();
    }
    if (subscriptionId) {
      try { await env.DB.prepare("UPDATE ship_orders SET subscription_id=?, updated_at=? WHERE id=?").bind(subscriptionId, nowIso, orderId).run(); } catch { /* optional column */ }
    }
    return { received: true };
  }

  if (event.type === "invoice.paid") {
    const subId = typeof obj.subscription === "string" ? obj.subscription : "";
    if (!subId) return { received: true, ignored: true };
    const line = Array.isArray(obj.lines?.data) ? obj.lines.data[0] : null;
    const periodEndSec = line?.period?.end || obj.period_end;
    if (periodEndSec) {
      const until = new Date(Number(periodEndSec) * 1000).toISOString();
      await env.DB.prepare("UPDATE shipsite_entitlements SET current_period_end=?, status='active', updated_at=? WHERE subscription_id=?")
        .bind(until, nowIso, subId).run();
    }
    return { received: true };
  }

  if (event.type === "customer.subscription.deleted") {
    const subId = typeof obj.id === "string" ? obj.id : "";
    if (subId) {
      await env.DB.prepare("UPDATE ship_entitlements SET status='cancelled', updated_at=? WHERE provider_ref=?").bind(nowIso, subId).run();
      await env.DB.prepare("UPDATE shipsite_entitlements SET status='cancelled', updated_at=? WHERE subscription_id=?").bind(nowIso, subId).run();
      try { await env.DB.prepare("UPDATE shipsite_pay_orders SET status='cancelled', updated_at=? WHERE subscription_id=?").bind(nowIso, subId).run(); } catch { /* older table */ }
      try { await env.DB.prepare("UPDATE ship_orders SET status='cancelled', updated_at=? WHERE provider_ref=?").bind(nowIso, subId).run(); } catch { /* older table */ }
    }
    return { received: true };
  }

  if (event.type === "charge.refunded") {
    const chargeId = obj.id || "";
    const pi = obj.payment_intent || "";
    const refunded = obj.refunded === true || (Number(obj.amount_refunded) > 0 && Number(obj.amount_refunded) >= Number(obj.amount));
    if (!refunded) return { received: true, ignored: "partial_refund" };
    const refs = [chargeId, pi].filter(Boolean);
    for (const ref of refs) {
      await env.DB.prepare("UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE provider_ref=? OR order_id IN (SELECT id FROM ship_orders WHERE provider_ref=?)")
        .bind(nowIso, ref, ref).run();
      await env.DB.prepare("UPDATE shipsite_entitlements SET status='refunded', updated_at=? WHERE subscription_id=? OR order_id IN (SELECT id FROM shipsite_pay_orders WHERE subscription_id=?) OR order_id IN (SELECT id FROM ship_orders WHERE provider_ref=?)")
        .bind(nowIso, ref, ref, ref).run();
      try { await env.DB.prepare("UPDATE ship_orders SET status='refunded', updated_at=? WHERE provider_ref=?").bind(nowIso, ref).run(); } catch { /* optional */ }
    }
    if (obj.metadata?.order_id) {
      await env.DB.prepare("UPDATE shipsite_entitlements SET status='refunded', updated_at=? WHERE order_id=?").bind(nowIso, obj.metadata.order_id).run();
      await env.DB.prepare("UPDATE shipsite_pay_orders SET status='refunded', updated_at=? WHERE id=?").bind(nowIso, obj.metadata.order_id).run();
      await env.DB.prepare("UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE order_id=?").bind(nowIso, obj.metadata.order_id).run();
      await env.DB.prepare("UPDATE ship_orders SET status='refunded', updated_at=? WHERE id=?").bind(nowIso, obj.metadata.order_id).run();
    }
    return { received: true };
  }

  return { received: true, ignored: true };
  };
  const result = await applyEvent();
  if (event.id && result && result.received === true) {
    await env.DB.prepare("INSERT OR IGNORE INTO ship_events_dedupe (event_key, kind, created_at) VALUES (?,?,?)")
      .bind(eventKey, event.type, nowIso).run();
  }
  return result;
}

async function handlePayPortal(request, env) {
  const jsonw = prefersJson(request);
  if (!payStatus(env).keysBound) {
    if (jsonw) return json({ error: "payments_not_configured" }, 503);
    return html({ title: "Billing portal", text: "Online payments are not connected yet, so there is no billing portal to open.", href: "/pricing/", link: "Back to pricing" }, 503);
  }
  const origin = originOf(request, env);
  const session = await sessionOwner(request, env);
  if (!session) {
    if (jsonw) return json({ error: "sign_in_required" }, 401);
    return new Response(null, { status: 303, headers: { Location: `${origin}/pricing/?billing=sign_in`, "Cache-Control": "no-store" } });
  }
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  let subId = "";
  try {
    await ensureAccountTables(env);
    const row = await env.DB.prepare("SELECT subscription_id FROM shipsite_pay_orders WHERE user_sub=? AND subscription_id LIKE 'sub_%' AND status='paid' ORDER BY updated_at DESC LIMIT 1")
      .bind(session.sub).first();
    subId = row?.subscription_id || "";
    if (!subId) {
      const legacy = await env.DB.prepare("SELECT provider_ref FROM ship_orders WHERE owner=? AND provider_ref LIKE 'sub_%' ORDER BY updated_at DESC LIMIT 1")
        .bind(session.id).first();
      subId = legacy?.provider_ref || "";
    }
  } catch { /* fall through to no subscription */ }
  if (!subId) {
    if (jsonw) return json({ error: "no_subscription" }, 404);
    return new Response(null, { status: 303, headers: { Location: `${origin}/pricing/?billing=none`, "Cache-Control": "no-store" } });
  }
  const key = stripeKey(env);
  let customer = "";
  try {
    const res = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subId)}`, {
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2024-06-20" },
    });
    const data = await res.json().catch(() => ({}));
    customer = typeof data?.customer === "string" ? data.customer : data?.customer?.id || "";
  } catch { customer = ""; }
  if (!customer) return json({ error: "billing_portal_unavailable" }, 502);
  const portal = await stripeFetch(env, "billing_portal/sessions", { customer, return_url: `${origin}/pricing/` });
  if (!portal.ok || !portal.data?.url) return json({ error: "billing_portal_unavailable" }, 502);
  if (jsonw) return json({ url: portal.data.url }, 200);
  return new Response(null, { status: 303, headers: { Location: portal.data.url, "Cache-Control": "no-store" } });
}

async function handleEvents(request, env) {
  if (request.method !== "POST") return json({ ok: true }, 200);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false }, 400); }
  const name = String(body?.name || "").slice(0, 80);
  if (!name) return json({ ok: false }, 400);
  if (env.DB) {
    try {
      await env.DB.prepare("INSERT INTO shipsite_events (name, path, props, sid, created_at) VALUES (?,?,?,?,?)")
        .bind(name, String(body?.path || "").slice(0, 200), JSON.stringify(body?.props || {}).slice(0, 2000), body?.sid ? String(body.sid).slice(0, 80) : null, new Date().toISOString()).run();
    } catch {}
  }
  return json({ ok: true }, 202);
}

function googleAuthConfig(env) {
  const id = String(env.GOOGLE_CLIENT_ID || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const secret = String(env.GOOGLE_CLIENT_SECRET || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  return { id, secret, ready: Boolean(id && secret) };
}

async function linkEmailPurchases(env, userSub, email) {
  if (!env.DB || !userSub || !email) return;
  try {
    await ensureAccountTables(env);
    const now = new Date().toISOString();
    const emailKey = "email:" + String(email).trim().toLowerCase();
    const legacy = await env.DB.prepare("SELECT tier, provider_ref, order_id FROM ship_entitlements WHERE owner=? AND status='active'").bind(emailKey).first();
    if (legacy) {
      await env.DB.prepare(
        "INSERT INTO ship_entitlements (owner, tier, status, provider, provider_ref, order_id, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET tier=excluded.tier, status='active', provider_ref=excluded.provider_ref, order_id=excluded.order_id, updated_at=excluded.updated_at",
      ).bind("u:" + userSub, legacy.tier, "active", "stripe", legacy.provider_ref || "", legacy.order_id || "", now).run();
    }
    const orders = await env.DB.prepare("SELECT id, tier, provider_ref, amount_cents, currency, email FROM ship_orders WHERE owner=? AND status='paid'").bind(emailKey).all();
    for (const o of orders?.results || []) {
      const subId = typeof o.provider_ref === "string" && /^sub_/.test(o.provider_ref) ? o.provider_ref : null;
      const md = env.SHIPSITE_ENVIRONMENT === "production" ? "live" : "test";
      await env.DB.prepare(
        "INSERT INTO shipsite_pay_orders (id, user_sub, mode, provider, status, plan, subscription_id, amount_minor, currency, email, project, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_sub=excluded.user_sub, updated_at=excluded.updated_at",
      ).bind(o.id, userSub, md, "stripe", "paid", o.tier, subId, Number(o.amount_cents) || 0, String(o.currency || "usd").toLowerCase(), o.email || email, env.SHIPSITE_PROJECT_ID || "", now, now).run();
      await env.DB.prepare(
        "INSERT INTO shipsite_entitlements (id, subject, user_sub, order_id, plan_key, subscription_id, current_period_end, status, mode, provider, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(subject) DO UPDATE SET order_id=excluded.order_id, plan_key=excluded.plan_key, subscription_id=excluded.subscription_id, status='active', updated_at=excluded.updated_at",
      ).bind(crypto.randomUUID(), "user:" + userSub, userSub, o.id, o.tier, subId, new Date(Date.now() + 31 * 86400000).toISOString(), "active", md, "stripe", now).run();
      await env.DB.prepare("UPDATE ship_orders SET owner=?, updated_at=? WHERE id=?").bind("u:" + userSub, now, o.id).run();
    }
  } catch { /* linking is best effort and never breaks sign-in */ }
}

async function handleAuthConfig(env) {
  const g = googleAuthConfig(env);
  return json({ sign_in_ready: g.ready, email_link_ready: false });
}

async function handleAuthMe(request, env) {
  if (!env.DB) return json({ signedIn: false }, 401);
  const cookies = parseCookies(request);
  const token = cookies.shipsite_session || "";
  if (!token || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return json({ signedIn: false }, 401);
  try {
    const hash = await sha256Hex(token);
    const row = await env.DB.prepare("SELECT id, user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash=? LIMIT 1").bind(hash).first();
    if (!row || !row.user_sub) return json({ signedIn: false }, 401);
    if (sessionExpired(row.expires_at)) return json({ signedIn: false }, 401);
    let name = null;
    let picture = null;
    try {
      const identity = await env.DB.prepare("SELECT name, picture FROM shipsite_identities WHERE user_sub=? LIMIT 1").bind(row.user_sub).first();
      if (identity) { name = identity.name || null; picture = identity.picture || null; }
    } catch { /* optional */ }
    let plan = "free";
    let subscription = false;
    try {
      await ensureAccountTables(env);
      const md = env.SHIPSITE_ENVIRONMENT === "production" ? "live" : "test";
      const paid = await env.DB.prepare(
        "SELECT e.plan_key, e.subscription_id FROM shipsite_entitlements e JOIN shipsite_pay_orders o ON o.id=e.order_id " +
        "WHERE e.subject=? AND e.user_sub=? AND o.user_sub=? AND e.mode=? AND o.mode=? AND e.status='active' AND o.status='paid' " +
        "AND e.plan_key=o.plan AND e.plan_key<>'free' AND o.amount_minor>0 AND lower(o.currency)='usd' LIMIT 1",
      ).bind("user:" + row.user_sub, row.user_sub, row.user_sub, md, md).first();
      if (paid?.plan_key) {
        plan = paid.plan_key;
        subscription = Boolean(paid.subscription_id && /^sub_/.test(paid.subscription_id));
      } else {
        const legacy = await env.DB.prepare("SELECT tier FROM ship_entitlements WHERE owner=? AND status='active'").bind("u:" + row.user_sub).first();
        if (legacy?.tier && legacy.tier !== "free") { plan = legacy.tier; subscription = true; }
      }
    } catch { /* plan lookup optional */ }
    return json({ signedIn: true, user: { email: row.user_email || null, name, picture }, plan, subscription }, 200, { "Cache-Control": "no-store" });
  } catch {
    return json({ signedIn: false }, 401);
  }
}

async function handleAuthLogout(request, env) {
  const cookies = parseCookies(request);
  const token = cookies.shipsite_session || "";
  if (token && env.DB) {
    try {
      const hash = await sha256Hex(token);
      await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash=?").bind(hash).run();
    } catch { /* best effort */ }
  }
  const clear = [
    "shipsite_session=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly",
    "shipsite_session_hint=; Path=/; Max-Age=0; SameSite=Lax; Secure",
  ];
  const headers = new Headers({ "Cache-Control": "no-store", Pragma: "no-cache" });
  for (const c of clear) headers.append("Set-Cookie", c);
  if (prefersJson(request)) {
    headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ ok: true, signedIn: false }), { status: 200, headers });
  }
  headers.set("Location", new URL(request.url).origin + "/");
  return new Response(null, { status: 303, headers });
}

async function handleGoogleStart(request, env) {
  const g = googleAuthConfig(env);
  const origin = new URL(request.url).origin;
  if (!g.ready) {
    if (prefersJson(request)) return json({ error: "google_auth_not_configured" }, 409);
    return new Response(null, { status: 302, headers: { Location: origin + "/?sign_in=google_auth_not_configured", "Cache-Control": "no-store" } });
  }
  const state = crypto.randomUUID().replace(/-/g, "");
  const redirectUri = origin + "/api/auth/google/callback";
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", g.id);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  const headers = new Headers({
    Location: url.toString(),
    "Cache-Control": "no-store",
    "Set-Cookie": `aic_oauth_state=${state}; Path=/; Max-Age=600; SameSite=Lax; Secure; HttpOnly`,
  });
  if (prefersJson(request)) {
    headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ url: url.toString() }), { status: 200, headers });
  }
  return new Response(null, { status: 302, headers });
}

async function handleGoogleCallback(request, env) {
  const url = new URL(request.url);
  const origin = url.origin;
  const fail = (code) => {
    if (prefersJson(request)) return json({ error: code }, 400);
    return new Response(null, { status: 302, headers: { Location: origin + "/?sign_in=" + encodeURIComponent(code), "Cache-Control": "no-store" } });
  };
  const g = googleAuthConfig(env);
  if (!g.ready) return fail("google_auth_not_configured");
  const state = url.searchParams.get("state") || "";
  const cookieState = parseCookies(request).aic_oauth_state || "";
  if (!state || !cookieState || state !== cookieState) return fail("state_invalid");
  const code = url.searchParams.get("code") || "";
  if (!code) return fail("google_login_cancelled");
  if (!env.DB) return json({ error: "storage_unavailable" }, 503);
  let identity = null;
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: g.id,
        client_secret: g.secret,
        redirect_uri: origin + "/api/auth/google/callback",
        grant_type: "authorization_code",
      }).toString(),
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData?.access_token) return fail("google_exchange_failed");
    const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const info = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok || !info?.sub || !info?.email) return fail("google_profile_failed");
    identity = { sub: String(info.sub), email: String(info.email).toLowerCase(), name: info.name || null, picture: info.picture || null };
  } catch {
    return fail("google_exchange_failed");
  }
  try {
    await ensureAccountTables(env);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO shipsite_identities (user_sub, email, name, picture, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(user_sub) DO UPDATE SET email=excluded.email, name=excluded.name, picture=excluded.picture, updated_at=excluded.updated_at",
    ).bind(identity.sub, identity.email, identity.name, identity.picture, nowIso).run();
    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
    await env.DB.prepare("INSERT INTO shipsite_sessions (id, token_hash, user_sub, user_email, expires_at) VALUES (?,?,?,?,?)")
      .bind(crypto.randomUUID(), tokenHash, identity.sub, identity.email, expiresAt).run();
    await linkEmailPurchases(env, identity.sub, identity.email);
    const headers = new Headers({ Location: origin + "/", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `shipsite_session=${token}; Path=/; Max-Age=2592000; SameSite=Lax; Secure; HttpOnly`);
    headers.append("Set-Cookie", `shipsite_session_hint=${encodeURIComponent(identity.email)}; Path=/; Max-Age=2592000; SameSite=Lax; Secure`);
    headers.append("Set-Cookie", "aic_oauth_state=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly");
    return new Response(null, { status: 302, headers });
  } catch {
    return fail("session_failed");
  }
}

export async function handleApi(request, env) {
  let pathname = "/";
  try { pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/"; } catch { return null; }
  if (!pathname.startsWith("/api/")) return null;
  if (pathname === "/api/auth/config") return handleAuthConfig(env);
  if (pathname === "/api/auth/me") return handleAuthMe(request, env);
  if (pathname === "/api/auth/logout") return handleAuthLogout(request, env);
  if (pathname === "/api/auth/google/start") return handleGoogleStart(request, env);
  if (pathname === "/api/auth/google/callback") return handleGoogleCallback(request, env);
  if (pathname === "/api/contact" || pathname === "/api/_site/contact") return handleContact(request, env);
  if (pathname === "/api/_site/events") return handleEvents(request, env);
  if (pathname === "/api/usage/composite") return handleUsage(request, env);
  if (pathname === "/api/presets") return handlePresets(request, env);
  if (pathname === "/api/pay/plan") return handlePayPlan(request, env);
  if (pathname === "/api/pay/status") return json(payStatus(env));
  if (pathname === "/api/pay/checkout") return handleCheckout(request, env);
  if (pathname === "/api/pay/return") return handlePayReturn(request, env);
  if (pathname === "/api/pay/webhook") return handlePayWebhook(request, env);
  if (pathname === "/api/pay/portal") return handlePayPortal(request, env);
  return json({ error: "not_found" }, 404);
}
