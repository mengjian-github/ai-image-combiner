// Shared Stripe fulfillment for the direct webhook (/api/pay/webhook verifies
// STRIPE_WEBHOOK_SECRET first) and the platform relay (/api/pay/relay is
// verified by lib/shipsite-relay.mjs first). Receives an ALREADY VERIFIED
// Stripe event and never checks a signature itself.

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function stripeKey(env) {
  if (env.SHIPSITE_ENVIRONMENT === "preview") return env.PAYMENT_TEST_SECRET_KEY || "";
  return env.PAYMENT_SECRET_KEY || "";
}

function stripeExpectedLivemode(env) {
  const key = stripeKey(env);
  if (/^(sk|rk)_live_/.test(key)) return true;
  if (/^(sk|rk)_test_/.test(key)) return false;
  return env.SHIPSITE_ENVIRONMENT === "production";
}

function eventKeyOf(event, type, obj) {
  return String(event?.id || `${type}:${obj?.id || ""}`);
}

function idOf(value) {
  if (!value) return "";
  return typeof value === "string" ? value : String(value.id || "");
}

function dedupeStatement(env, key, kind, now) {
  return env.DB.prepare("INSERT OR IGNORE INTO ship_events_dedupe (event_key, kind, created_at) VALUES (?,?,?)")
    .bind(key, kind, now);
}

function entitlementStatement(env, { owner, tier, providerRef, orderId, now }) {
  return env.DB.prepare(
    "INSERT INTO ship_entitlements (owner, tier, status, provider, provider_ref, order_id, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET tier=excluded.tier, status='active', provider_ref=excluded.provider_ref, order_id=excluded.order_id, updated_at=excluded.updated_at",
  ).bind(owner, tier, "active", "stripe", providerRef || "", orderId || "", now);
}

async function loadOrderBy(env, where, binds) {
  const row = await env.DB.prepare(`SELECT * FROM ship_orders WHERE ${where} LIMIT 1`).bind(...binds).first();
  return row || null;
}

async function handleCheckoutPaid(event, env, session, type) {
  const meta = session?.metadata || {};
  const orderId = session?.client_reference_id || meta.order_id || "";
  if (!orderId) return json({ received: true, ignored: "no_order" });
  const order = await loadOrderBy(env, "id=?", [orderId]);
  if (!order) return json({ received: true, ignored: "unknown_order" });
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (order.project && projectId && order.project !== projectId) {
    return json({ received: false, error: "project_mismatch" }, 409);
  }
  if (session.status && session.status !== "complete") return json({ received: true, pending: true });
  if (session.payment_status !== "paid") return json({ received: true, pending: true });
  if (order.provider_ref && session.id && order.provider_ref !== session.id) {
    return json({ received: false, error: "session_mismatch" }, 409);
  }
  const tier = meta.shipsite_tier_id || order.tier;
  if (tier !== order.tier) return json({ received: false, error: "tier_mismatch" }, 409);
  if (session.currency && order.currency && String(session.currency).toLowerCase() !== String(order.currency).toLowerCase()) {
    return json({ received: false, error: "currency_mismatch" }, 409);
  }
  if (session.amount_total == null) return json({ received: false, error: "amount_missing" }, 409);
  const paidAmount = Number(session.amount_total);
  if (!Number.isFinite(paidAmount) || paidAmount <= 0) return json({ received: false, error: "amount_invalid" }, 409);
  if (order.amount_cents != null && paidAmount < Number(order.amount_cents)) {
    return json({ received: false, error: "amount_mismatch" }, 409);
  }
  const now = new Date().toISOString();
  const key = eventKeyOf(event, type, session);
  if (order.status === "refunded") {
    await dedupeStatement(env, key, type, now).run();
    return json({ received: true, ignored: "already_refunded" });
  }
  const buyerEmail = session.customer_details?.email || session.customer_email || order.customer_email || "";
  const metaOwner = meta.owner && /^[ue]:/.test(meta.owner) ? meta.owner : "";
  const ownerKey = order.owner || metaOwner || (buyerEmail ? "e:" + String(buyerEmail).trim().toLowerCase() : "");
  const subscriptionId = idOf(session.subscription);
  const paymentIntent = idOf(session.payment_intent);
  const customerId = idOf(session.customer);
  const statements = [
    dedupeStatement(env, key, type, now),
    env.DB.prepare(
      "UPDATE ship_orders SET status='paid', provider_ref=COALESCE(NULLIF(provider_ref,''), ?), subscription_id=COALESCE(NULLIF(?,''), subscription_id), payment_intent=COALESCE(NULLIF(?,''), payment_intent), customer_id=COALESCE(NULLIF(?,''), customer_id), customer_email=COALESCE(NULLIF(?,''), customer_email), updated_at=? WHERE id=?",
    ).bind(idOf(session.id), subscriptionId, paymentIntent, customerId, buyerEmail, now, orderId),
  ];
  if (ownerKey) {
    statements.push(entitlementStatement(env, { owner: ownerKey, tier: order.tier, providerRef: idOf(session.id), orderId, now }));
  }
  const results = await env.DB.batch(statements);
  const duplicate = Number(results?.[0]?.meta?.changes ?? 0) === 0;
  return json(duplicate ? { received: true, duplicate: true } : { received: true });
}

async function handleSubscriptionDeleted(event, env, sub) {
  const meta = sub?.metadata || {};
  const orderId = meta.order_id || "";
  const subId = idOf(sub.id);
  const order = await loadOrderBy(
    env,
    "(id=? AND ?!='') OR (subscription_id=? AND ?!='')",
    [orderId, orderId, subId, subId],
  );
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (order?.project && projectId && order.project !== projectId) {
    return json({ received: false, error: "project_mismatch" }, 409);
  }
  const now = new Date().toISOString();
  const key = eventKeyOf(event, "customer.subscription.deleted", sub);
  const metaOwner = meta.owner && /^[ue]:/.test(meta.owner) ? meta.owner : "";
  const ownerKey = order?.owner || metaOwner || (order?.customer_email ? "e:" + String(order.customer_email).trim().toLowerCase() : "");
  if (!order && !ownerKey) {
    await dedupeStatement(env, key, "customer.subscription.deleted", now).run();
    return json({ received: true, ignored: "unknown_subscription" });
  }
  const statements = [dedupeStatement(env, key, "customer.subscription.deleted", now)];
  if (order) {
    statements.push(env.DB.prepare("UPDATE ship_orders SET status='cancelled', updated_at=? WHERE id=?").bind(now, order.id));
  }
  if (order || ownerKey) {
    statements.push(
      env.DB.prepare(
        "UPDATE ship_entitlements SET status='cancelled', updated_at=? WHERE (order_id=? AND ?!='') OR (owner=? AND ?!='')",
      ).bind(now, order?.id || "", order?.id || "", ownerKey, ownerKey),
    );
  }
  const results = await env.DB.batch(statements);
  const duplicate = Number(results?.[0]?.meta?.changes ?? 0) === 0;
  return json(duplicate ? { received: true, duplicate: true } : { received: true });
}

async function handleChargeRefunded(event, env, charge) {
  const refunds = charge?.refunds?.data || [];
  const refundId = refunds[0]?.id || idOf(charge?.id);
  if (!refundId) return json({ received: true, ignored: "no_refund" });
  const now = new Date().toISOString();
  const key = eventKeyOf(event, "charge.refunded", charge);
  const refundKey = "refund:" + refundId;
  const paymentIntent = idOf(charge.payment_intent);
  const invoice = idOf(charge.invoice);
  const customer = idOf(charge.customer);
  const order = await loadOrderBy(
    env,
    "provider_ref IN (?,?,?) OR subscription_id IN (?,?) OR payment_intent IN (?,?) OR customer_id=?",
    [idOf(charge.id), paymentIntent, invoice, invoice, paymentIntent, paymentIntent, invoice, customer],
  );
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (order?.project && projectId && order.project !== projectId) {
    return json({ received: false, error: "project_mismatch" }, 409);
  }
  const amount = Number(charge.amount || 0);
  const refundedAmount = Number(charge.amount_refunded || 0);
  const fullRefund = charge.refunded === true || (amount > 0 && refundedAmount >= amount);
  const statements = [
    dedupeStatement(env, key, "charge.refunded", now),
    dedupeStatement(env, refundKey, "refund", now),
  ];
  if (order && fullRefund) {
    statements.push(env.DB.prepare("UPDATE ship_orders SET status='refunded', updated_at=? WHERE id=?").bind(now, order.id));
    statements.push(
      env.DB.prepare(
        "UPDATE ship_entitlements SET status='refunded', updated_at=? WHERE order_id=? OR (owner=? AND ?!='') OR (provider_ref IN (SELECT provider_ref FROM ship_orders WHERE id=?) AND COALESCE(provider_ref,'')!='')",
      ).bind(now, order.id, order.owner || "", order.owner || "", order.id),
    );
  }
  const results = await env.DB.batch(statements);
  const duplicate = Number(results?.[0]?.meta?.changes ?? 0) === 0 && Number(results?.[1]?.meta?.changes ?? 0) === 0;
  if (duplicate) return json({ received: true, duplicate: true });
  return json({ received: true, ...(order && fullRefund ? {} : { ignored: "no_order" }) });
}

async function handleInvoicePaid(event, env, invoice) {
  const meta = invoice?.metadata || {};
  const orderId = meta.order_id || "";
  const subId = idOf(invoice?.subscription);
  const order = await loadOrderBy(
    env,
    "(id=? AND ?!='') OR (subscription_id=? AND ?!='')",
    [orderId, orderId, subId, subId],
  );
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (order?.project && projectId && order.project !== projectId) {
    return json({ received: false, error: "project_mismatch" }, 409);
  }
  if (!order) return json({ received: true, ignored: "unknown_order" });
  if (invoice.status && invoice.status !== "paid") return json({ received: true, pending: true });
  if (invoice.paid === false) return json({ received: true, pending: true });
  if (invoice.amount_paid != null && order.amount_cents != null && Number(invoice.amount_paid) < Number(order.amount_cents)) {
    return json({ received: false, error: "amount_mismatch" }, 409);
  }
  const now = new Date().toISOString();
  const key = eventKeyOf(event, "invoice.paid", invoice);
  const metaOwner = meta.owner && /^[ue]:/.test(meta.owner) ? meta.owner : "";
  const ownerKey = order.owner || metaOwner || (order.customer_email ? "e:" + String(order.customer_email).trim().toLowerCase() : "");
  const statements = [dedupeStatement(env, key, "invoice.paid", now)];
  if (ownerKey) {
    statements.push(
      entitlementStatement(env, { owner: ownerKey, tier: order.tier, providerRef: idOf(invoice.id), orderId: order.id, now }),
    );
  }
  const results = await env.DB.batch(statements);
  const duplicate = Number(results?.[0]?.meta?.changes ?? 0) === 0;
  return json(duplicate ? { received: true, duplicate: true } : { received: true });
}

export async function fulfillStripeEvent(event, env) {
  if (!env?.DB) return json({ received: false, error: "storage_unavailable" }, 503);
  const type = String(event?.type || "");
  const obj = event?.data?.object || {};
  if (typeof event?.livemode === "boolean" && event.livemode !== stripeExpectedLivemode(env)) {
    return json({ received: true, ignored: "livemode_mismatch" });
  }
  const meta = obj?.metadata || {};
  const projectId = env.SHIPSITE_PROJECT_ID || "";
  if (meta.shipsite_project_id && projectId && meta.shipsite_project_id !== projectId) {
    return json({ received: false, error: "project_mismatch" }, 409);
  }
  try {
    if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
      return await handleCheckoutPaid(event, env, obj, type);
    }
    if (type === "customer.subscription.deleted") return await handleSubscriptionDeleted(event, env, obj);
    if (type === "charge.refunded") return await handleChargeRefunded(event, env, obj);
    if (type === "invoice.paid") return await handleInvoicePaid(event, env, obj);
    return json({ received: true, ignored: true });
  } catch (err) {
    return json({ received: false, error: "fulfillment_failed", detail: String(err?.message || err).slice(0, 200) }, 500);
  }
}
