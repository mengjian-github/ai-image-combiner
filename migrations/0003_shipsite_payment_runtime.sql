-- Platform payment runtime tables read by lib/shipsite-auth.mjs (/api/auth/me plan).
CREATE TABLE IF NOT EXISTS shipsite_pay_orders (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  user_sub TEXT,
  mode TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  plan TEXT NOT NULL,
  subscription_id TEXT,
  payment_id TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  customer_email TEXT,
  created_at TEXT,
  paid_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS shipsite_entitlements (
  subject TEXT NOT NULL,
  order_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  project_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  subscription_id TEXT,
  current_period_end TEXT,
  created_at TEXT,
  updated_at TEXT,
  PRIMARY KEY (subject, order_id)
);
