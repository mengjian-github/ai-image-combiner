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
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sessionOwner(request, env) {
  if (!env.DB) return null;
  const cookies = parseCookies(request);
  const token = cookies.shipsite_session;
  if (!token) return null;
  try {
    const hash = await sha256Hex(token);
    let row = null;
    try {
      row = await env.DB.prepare("SELECT user_sub, user_email, expires_at FROM shipsite_sessions WHERE token_hash=?").bind(hash).first();
    } catch {}
    if (!row) {
      try {
        row = await env.DB.prepare("SELECT user_sub, user_email, expires_at FROM sessions WHERE token_hash=?").bind(hash).first();
      } catch {}
    }
    if (!row || !row.user_sub) return null;
    if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return null;
    return { id: "u:" + row.user_sub, sub: row.user_sub, email: row.user_email || "" };
  } catch {
    return null;
  }
}

// A guest purchase keeps its plan on the checkout email. Signing in with that
// email moves the entitlement (and the order) onto the signed-in account.
async function reconcileEntitlement(env, session) {
  if (!env.DB || !session?.id || !session?.email) return;
  try {
    const current = await env.DB.prepare("SELECT tier, status FROM ship_entitlements WHERE owner=?").bind(session.id).first();
    if (current && current.status === "active") return;
    const order = await env.DB.prepare(
      "SELECT * FROM ship_orders WHERE status='paid' AND lower(email)=lower(?) ORDER BY updated_at DESC LIMIT 1",
    ).bind(session.email).first();
    if (!order || !PLANS[order.tier]) return;
    await grantEntitlement(env, {
      orderId: order.id,
      owner: session.id,
      tier: order.tier,
      providerRef: order.provider_ref,
      customer: order.stripe_customer,
      email: order.email,
      subscriptionId: order.subscription_id,
    });
    await env.DB.prepare("UPDATE ship_orders SET owner=?, updated_at=? WHERE id=?")
      .bind(session.id, new Date().toISOString(), order.id).run();
  } catch {}
}

async function ownerFor(request, env) {
  const session = await sessionOwner(request, env);
  if (session) {
    await reconcileEntitlement(env, session);
    return { id: session.id, setCookie: null, signedIn: true, email: session.email };
  }
  const v = visitorId(request);
  return { id: v.id, setCookie: v.setCookie, signedIn: false, email: "" };
}

function currentPeriod() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function getPlanFor(ownerId, env) {
  if (!env.DB) return { tier: "free", plan: PLANS.free, subscription: false };
  try {
    const row = await env.DB.prepare("SELECT tier, status FROM ship_entitlements WHERE owner=?").bind(ownerId).first();
    if (row && row.status === "active" && PLANS[row.tier]) {
      return { tier: row.tier, plan: PLANS[row.tier], subscription: row.tier !== "free" };
    }
  } catch {}
  return { tier: "free", plan: PLANS.free, subscription: false };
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

async function grantEntitlement(env, { orderId, owner, tier, providerRef, customer, email, subscriptionId }) {
  if (!env.DB) return;
  const now = new Date().toISOString();
  if (owner) {
    await env.DB.prepare(
      "INSERT INTO ship_entitlements (owner, tier, status, provider, provider_ref, order_id, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET tier=excluded.tier, status='active', provider_ref=excluded.provider_ref, order_id=excluded.order_id, updated_at=excluded.updated_at",
    ).bind(owner, tier, "active", "stripe", providerRef || "", orderId || "", now).run();
  }
  if (orderId) {
    const existing = await env.DB.prepare("SELECT owner FROM ship_orders WHERE id=?").bind(orderId).first();
    await env.DB.prepare(
      "UPDATE ship_orders SET status='paid', owner=?, email=COALESCE(?, email), provider_ref=COALESCE(?, provider_ref), stripe_customer=COALESCE(?, stripe_customer), subscription_id=COALESCE(?, subscription_id), updated_at=? WHERE id=?",
    ).bind(owner || existing?.owner || "", email || null, providerRef || null, customer || null, subscriptionId || null, now, orderId).run();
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
    export_max_long_edge_px: plan.limits.exportPx,
    export_long_edge: plan.limits.exportPx,
    batch_images_per_batch: plan.limits.batch,
    batch_size: plan.limits.batch,
    saved_presets: plan.limits.presets,
    presets: plan.limits.presets,
  };
}

async function handlePayPlan(request, env) {
  let tier = "free";
  if (env.DB) {
    try {
      // Cookie-free visitors are only ever told the free plan: no visitor
      // cookie is minted here and no private grant is disclosed.
      const session = await sessionOwner(request, env);
      if (session) {
        await reconcileEntitlement(env, session);
        tier = (await getPlanFor(session.id, env)).tier;
      }
    } catch {}
  }
  const plan = PLANS[tier] || PLANS.free;
  const plans = {};
  for (const p of Object.values(PLANS)) {
    plans[p.tierId] = {
      tierId: p.tierId,
      name: p.name,
      priceCents: p.priceCents,
      ...(p.introPriceCents ? { introPriceCents: p.introPriceCents } : {}),
      period: p.period,
      features: p.features,
      limits: limitShape(p),
    };
  }
  return json({
    tier,
    plan: tier,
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
  ).bind(orderId, owner.id, env.SHIPSITE_PROJECT_ID || "", planId, plan.period, amount, "usd", "pending", "stripe", now, now).run();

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
    "subscription_data[metadata][owner]": owner.id,
    "metadata[owner]": owner.id,
    "payment_intent_data[metadata][order_id]": orderId,
    "payment_intent_data[metadata][shipsite_project_id]": env.SHIPSITE_PROJECT_ID || "",
    "payment_intent_data[metadata][shipsite_tier_id]": planId,
    "payment_intent_data[metadata][owner]": owner.id,
    "after_expiration[recovery][enabled]": "true",
    "consent_collection[promotions]": "auto",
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
  await grantEntitlement(env, { orderId, owner: order.owner, tier: order.tier, providerRef: sessionId, customer: session.customer || order.stripe_customer, email: session.customer_details?.email || order.email, subscriptionId: typeof session.subscription === "string" ? session.subscription : order.subscription_id });
  const buyer = await sessionOwner(request, env);
  if (buyer) await reconcileEntitlement(env, buyer);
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
  if (!env?.DB) throw new Error("storage_unavailable");
  const db = env.DB;
  const obj = event?.data?.object || {};
  const type = event?.type || "";
  const eventKey = `${event?.id || ""}:${type}:${obj?.id || ""}`;
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  const tags = obj.metadata || obj.subscription_details?.metadata || {};
  const markEvent = async (key, kind) => {
    const res = await db.prepare("INSERT OR IGNORE INTO ship_events_dedupe (event_key, kind, created_at) VALUES (?,?,?)")
      .bind(key, kind || type, new Date().toISOString()).run();
    return Number(res?.meta?.changes ?? 0) > 0;
  };
  // Only events tagged for this project may grant anything.
  if (tags.shipsite_project_id && projectId && tags.shipsite_project_id !== projectId) {
    return json({ received: true, ignored: "project_mismatch" });
  }

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const orderId = obj.client_reference_id || obj.metadata?.order_id || "";
    if (obj.payment_status !== "paid") {
      // An unpaid session stays pending: keep the email for recovery, grant nothing.
      if (orderId) {
        await db.prepare("UPDATE ship_orders SET status=CASE WHEN status='paid' THEN 'paid' ELSE 'pending' END, email=COALESCE(email, ?), updated_at=? WHERE id=?")
          .bind(obj.customer_details?.email || obj.customer_email || null, new Date().toISOString(), orderId).run();
      }
      return json({ received: true, pending: true });
    }
    if (!orderId) return json({ received: true, ignored: "missing_order" });
    const order = await db.prepare("SELECT * FROM ship_orders WHERE id=?").bind(orderId).first();
    if (!order) return json({ received: true, ignored: "unknown_order" });
    if (projectId && order.project && order.project !== projectId) return json({ received: true, ignored: "project_mismatch" });
    if (tags.shipsite_tier_id && tags.shipsite_tier_id !== order.tier) return json({ received: true, ignored: "tier_mismatch" });
    if (obj.amount_total != null && order.amount_cents != null && Number(obj.amount_total) < Number(order.amount_cents)) {
      return json({ received: true, ignored: "amount_mismatch" });
    }
    if (order.status === "paid") {
      await markEvent(eventKey);
      return json({ received: true, duplicate: true });
    }
    const fresh = await markEvent(eventKey);
    if (!fresh) return json({ received: true, duplicate: true });
    const customer = obj.customer || order.stripe_customer || null;
    const email = obj.customer_details?.email || obj.customer_email || order.email || null;
    const subscriptionId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || order.subscription_id || null;
    const owner = order.owner || obj.metadata?.owner || "";
    await grantEntitlement(env, {
      orderId,
      owner,
      tier: order.tier,
      providerRef: obj.id,
      customer,
      email,
      subscriptionId,
    });
    // A purchase made while signed in on a different device email is recovered
    // when the buyer signs in: the entitlement lookup is keyed by owner, and a
    // guest entitlement moves on sign-in via reconcileEntitlement.
    return json({ received: true });
  }

  if (type === "invoice.paid" || type === "invoice.payment_succeeded") {
    const subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || "";
    const metaOrderId = obj.subscription_details?.metadata?.order_id || obj.metadata?.order_id || "";
    let order = metaOrderId ? await db.prepare("SELECT * FROM ship_orders WHERE id=?").bind(metaOrderId).first() : null;
    if (!order && subId) order = await db.prepare("SELECT * FROM ship_orders WHERE subscription_id=?").bind(subId).first();
    if (!order) return json({ received: true, ignored: "unknown_order" });
    const fresh = await markEvent(eventKey);
    if (!fresh) return json({ received: true, duplicate: true });
    await grantEntitlement(env, {
      orderId: order.id,
      owner: order.owner || obj.metadata?.owner || "",
      tier: order.tier,
      providerRef: order.provider_ref || obj.id,
      customer: obj.customer || order.stripe_customer || null,
      email: order.email,
      subscriptionId: subId || order.subscription_id,
    });
    return json({ received: true });
  }

  if (type === "customer.subscription.deleted" || type === "customer.subscription.updated") {
    const subId = obj.id || "";
    const status = obj.status || "";
    const now = new Date().toISOString();
    const order = subId ? await db.prepare("SELECT * FROM ship_orders WHERE subscription_id=?").bind(subId).first() : null;
    const revoke = type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(status);
    if (revoke) {
      const fresh = await markEvent(eventKey);
      if (!fresh && type === "customer.subscription.updated") return json({ received: true, duplicate: true });
      if (order) {
        await db.prepare("UPDATE ship_orders SET status='cancelled', updated_at=? WHERE id=?").bind(now, order.id).run();
        await db.prepare("UPDATE ship_entitlements SET status='cancelled', updated_at=? WHERE order_id=?").bind(now, order.id).run();
      } else if (tags.owner) {
        await db.prepare("UPDATE ship_entitlements SET status='cancelled', updated_at=? WHERE owner=?").bind(now, tags.owner).run();
      }
    } else if (["active", "trialing"].includes(status) && order) {
      await markEvent(eventKey);
      await grantEntitlement(env, {
        orderId: order.id,
        owner: order.owner || tags.owner || "",
        tier: order.tier,
        providerRef: order.provider_ref || subId,
        customer: obj.customer || order.stripe_customer || null,
        email: order.email,
        subscriptionId: subId || order.subscription_id,
      });
    } else {
      await markEvent(eventKey);
    }
    return json({ received: true });
  }

  if (type === "charge.refunded") {
    const charge = obj;
    const metaOrderId = charge.metadata?.order_id || "";
    let order = metaOrderId ? await db.prepare("SELECT * FROM ship_orders WHERE id=?").bind(metaOrderId).first() : null;
    if (!order && charge.customer) {
      order = await db.prepare("SELECT * FROM ship_orders WHERE stripe_customer=? ORDER BY updated_at DESC LIMIT 1").bind(charge.customer).first();
    }
    if (!order) return json({ received: true, ignored: "unknown_order" });
    const refundKey = `${eventKey}:${charge.id}`;
    const fresh = await markEvent(refundKey);
    if (!fresh) return json({ received: true, duplicate: true });
    const now = new Date().toISOString();
    const full = charge.amount_refunded != null && charge.amount != null && Number(charge.amount_refunded) >= Number(charge.amount);
    await db.prepare("UPDATE ship_orders SET status=?, updated_at=? WHERE id=?")
      .bind(full ? "refunded" : "partially_refunded", now, order.id).run();
    if (full) {
      await db.prepare("UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE order_id=?").bind(now, order.id).run();
      if (order.owner) await db.prepare("UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE owner=?").bind(now, order.owner).run();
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
  const session = await sessionOwner(request, env);
  const accept = request.headers.get("accept") || "";
  const wantsJson = (request.headers.get("x-requested-with") || "").toLowerCase() === "fetch" ||
    (accept.includes("application/json") && !accept.includes("text/html"));
  if (!session) {
    if (wantsJson) return json({ error: "sign_in_required" }, 401);
    const target = new URL("/", origin);
    target.searchParams.set("sign_in", "required");
    return new Response(null, { status: 303, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
  }
  await reconcileEntitlement(env, session);
  let customer = "";
  if (env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT stripe_customer FROM ship_orders WHERE stripe_customer IS NOT NULL AND stripe_customer != '' AND (owner=? OR lower(email)=lower(?)) ORDER BY updated_at DESC LIMIT 1",
      ).bind(session.id, session.email || "").first();
      customer = row?.stripe_customer || "";
    } catch {}
  }
  if (customer) {
    const portal = await stripeFetch(env, "billing_portal/sessions", { customer, return_url: `${origin}/pricing/` });
    if (portal.ok && portal.data?.url) {
      return new Response(null, { status: 303, headers: { Location: portal.data.url, "Cache-Control": "no-store" } });
    }
  }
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

function authProviderConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function wantsJsonReply(request) {
  const accept = request.headers.get("accept") || "";
  const fetchHeader = (request.headers.get("x-requested-with") || "").toLowerCase() === "fetch";
  return fetchHeader || (accept.includes("application/json") && !accept.includes("text/html"));
}

function handleAuthConfig(env) {
  return json({ sign_in_ready: authProviderConfigured(env), email_link_ready: false });
}

async function handleAuthMe(request, env) {
  const session = await sessionOwner(request, env);
  if (!session) return json({ signedIn: false }, 401);
  await reconcileEntitlement(env, session);
  const { tier } = await getPlanFor(session.id, env);
  return json({
    signedIn: true,
    user: { email: session.email || "", name: "", picture: "" },
    plan: tier,
    subscription: tier !== "free",
  });
}

async function handleAuthLogout(request, env) {
  if (env.DB) {
    try {
      const token = parseCookies(request).shipsite_session;
      if (token) {
        const hash = await sha256Hex(token);
        try { await env.DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash=?").bind(hash).run(); } catch {}
        try { await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(hash).run(); } catch {}
      }
    } catch {}
  }
  const clear = [
    "shipsite_session=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly",
    "shipsite_session_hint=; Path=/; Max-Age=0; SameSite=Lax; Secure",
  ];
  if (wantsJsonReply(request)) {
    return json({ ok: true, signedIn: false }, 200, { "Set-Cookie": clear.join(", ") });
  }
  const headers = new Headers({ Location: "/", "Cache-Control": "no-store" });
  for (const c of clear) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

// Direct Google sign-in is only available when this site has its own provider
// credentials and no broker owns the route. Without a provider the visitor is
// told sign-in is not set up here (never a dead link, never a session).
function handleGoogleStart(request, env) {
  const configured = authProviderConfigured(env);
  const code = configured ? "sign_in_broker_unavailable" : "google_auth_not_configured";
  if (wantsJsonReply(request)) return json({ error: code }, configured ? 503 : 409);
  const target = new URL("/", originOf(request, env));
  target.searchParams.set("sign_in", configured ? "unavailable" : "google_auth_not_configured");
  return new Response(null, { status: 302, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
}

function handleGoogleCallback(request, env) {
  const code = authProviderConfigured(env) ? "sign_in_broker_unavailable" : "google_auth_not_configured";
  if (wantsJsonReply(request)) return json({ error: code }, authProviderConfigured(env) ? 503 : 409);
  const target = new URL("/", originOf(request, env));
  target.searchParams.set("sign_in", code);
  return new Response(null, { status: 302, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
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
