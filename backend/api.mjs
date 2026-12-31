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

async function sessionOwner(request, env) {
  if (!env.DB) return null;
  const cookies = parseCookies(request);
  const token = cookies.shipsite_session;
  if (!token) return null;
  try {
    const bytes = new TextEncoder().encode(token);
    const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
    const hash = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const row = await env.DB.prepare("SELECT user_sub, expires_at FROM sessions WHERE token_hash=?").bind(hash).first();
    if (!row || !row.user_sub) return null;
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return null;
    return { id: "u:" + row.user_sub, sub: row.user_sub };
  } catch {
    return null;
  }
}

async function ownerFor(request, env) {
  const session = await sessionOwner(request, env);
  if (session) return { id: session.id, setCookie: null, signedIn: true };
  const v = visitorId(request);
  return { id: v.id, setCookie: v.setCookie, signedIn: false };
}

function currentPeriod() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function getPlanFor(ownerId, env) {
  if (!env.DB) return { tier: "free", plan: PLANS.free };
  try {
    const row = await env.DB.prepare("SELECT tier, status FROM ship_entitlements WHERE owner=?").bind(ownerId).first();
    if (row && row.status === "active" && PLANS[row.tier]) return { tier: row.tier, plan: PLANS[row.tier] };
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

async function grantEntitlement(env, { orderId, owner, tier, providerRef }) {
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
    const { tier, plan } = await getPlanFor(owner.id, env);
    const used = await getUsage(owner.id, env);
    const limit = plan.limits.compositesPerMonth;
    return json({ tier, plan: tier, period, used, limit, remaining: Math.max(0, limit - used) }, 200, extra);
  }
  if (request.method === "POST") {
    const { tier, plan } = await getPlanFor(owner.id, env);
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
    export_long_edge: plan.limits.exportPx,
    batch_size: plan.limits.batch,
    presets: plan.limits.presets,
  };
}

async function handlePayPlan(request, env) {
  let tier = "free";
  if (env.DB) {
    try {
      const owner = await ownerFor(request, env);
      tier = (await getPlanFor(owner.id, env)).tier;
    } catch {}
  }
  const plan = PLANS[tier] || PLANS.free;
  return json({
    tier,
    limits: limitShape(plan),
    plans: Object.values(PLANS).map((p) => ({
      ...p,
      limits: { ...p.limits, ...limitShape(p) },
    })),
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
    cancel_url: `${origin}/pricing/?checkout=cancelled`,
    client_reference_id: orderId,
    "line_items[0][quantity]": "1",
    "metadata[order_id]": orderId,
    "metadata[shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "metadata[shipsite_tier_id]": planId,
    "subscription_data[metadata][order_id]": orderId,
    "subscription_data[metadata][shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "subscription_data[metadata][shipsite_tier_id]": planId,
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
  if (owner.signedIn) params["metadata[owner]"] = owner.id;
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
  await grantEntitlement(env, { orderId, owner: order.owner, tier: order.tier, providerRef: sessionId });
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
  return fulfillStripeEvent(event, env);
}

// Shared by POST /api/pay/webhook and the platform relay mount. Receives an
// ALREADY VERIFIED Stripe event; never verifies signatures here.
export async function fulfillStripeEvent(event, env) {
  const obj = event?.data?.object || {};
  const eventKey = `${event?.id || ""}:${event?.type || ""}:${obj?.id || ""}`;
  // Only events tagged for this project may grant anything.
  if (obj.metadata?.shipsite_project_id && env.SHIPSITE_PROJECT_ID && obj.metadata.shipsite_project_id !== env.SHIPSITE_PROJECT_ID) {
    return json({ received: true, ignored: "project_mismatch" });
  }
  if (event.type === "checkout.session.completed" || event.type === "invoice.paid") {
    const session = event.type === "checkout.session.completed" ? obj : null;
    const orderId = session?.client_reference_id || session?.metadata?.order_id || obj?.metadata?.order_id;
    const ref = session?.id || obj.subscription || obj.id || "";
    if (session && session.payment_status && session.payment_status !== "paid") return json({ received: true, pending: true });
    if (orderId && env.DB) {
      const order = await env.DB.prepare("SELECT * FROM ship_orders WHERE id=?").bind(orderId).first();
      if (!order) return json({ received: true, ignored: "unknown_order" });
      if (order.tier !== (session?.metadata?.shipsite_tier_id || order.tier)) return json({ received: true, ignored: "tier_mismatch" });
      if (session?.amount_total != null && order.amount_cents != null && session.amount_total < order.amount_cents) {
        return json({ received: true, ignored: "amount_mismatch" });
      }
      try {
        await env.DB.prepare("INSERT OR IGNORE INTO ship_events_dedupe (event_key, kind, created_at) VALUES (?,?,?)")
          .bind(eventKey, event.type, new Date().toISOString()).run();
      } catch {}
      await grantEntitlement(env, { orderId, owner: order.owner, tier: order.tier, providerRef: ref });
    }
    return json({ received: true });
  }
  if (event.type === "customer.subscription.deleted" || event.type === "charge.refunded") {
    try {
      await env.DB.prepare("INSERT OR IGNORE INTO ship_events_dedupe (event_key, kind, created_at) VALUES (?,?,?)")
        .bind(eventKey, event.type, new Date().toISOString()).run();
    } catch {}
    if (env.DB) {
      const ownerTag = obj.metadata?.owner || obj.customer;
      if (event.type === "customer.subscription.deleted" && ownerTag) {
        await env.DB.prepare("UPDATE ship_entitlements SET status='cancelled', updated_at=? WHERE owner=?")
          .bind(new Date().toISOString(), ownerTag).run();
      }
      if (event.type === "charge.refunded" && obj.id) {
        await env.DB.prepare("UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE provider_ref IN (SELECT provider_ref FROM ship_orders WHERE provider_ref=?)")
          .bind(new Date().toISOString(), obj.id).run();
      }
    }
    return json({ received: true });
  }
  return json({ received: true, ignored: true });
}

async function handlePayPortal(request, env) {
  if (!payStatus(env).keysBound) {
    return html({ title: "Billing portal", text: "Online payments are not connected yet, so there is no billing portal to open.", href: "/pricing/", link: "Back to pricing" }, 503);
  }
  const origin = originOf(request, env);
  return new Response(null, { status: 303, headers: { Location: `${origin}/contact/`, "Cache-Control": "no-store" } });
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

export async function handleApi(request, env) {
  let pathname = "/";
  try { pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/"; } catch { return null; }
  if (!pathname.startsWith("/api/")) return null;
  if (pathname === "/api/auth/config") return json({ sign_in_ready: false, email_link_ready: false });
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
