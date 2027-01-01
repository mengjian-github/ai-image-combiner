-- Stripe customer and subscription bindings on the site's orders, used by the
-- billing portal, subscription lifecycle events and guest-purchase recovery.
ALTER TABLE ship_orders ADD COLUMN stripe_customer TEXT;
ALTER TABLE ship_orders ADD COLUMN subscription_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ship_orders_customer ON ship_orders(stripe_customer);
CREATE INDEX IF NOT EXISTS idx_ship_orders_sub ON ship_orders(subscription_id);
