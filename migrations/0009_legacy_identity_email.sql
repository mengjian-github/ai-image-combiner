-- Legacy direct-identity table predates the platform auth module. Add the
-- nullable email column so the module recognises this site's legacy layout
-- and keeps broker identities in its own bridge table (same database).
ALTER TABLE shipsite_auth_identities ADD COLUMN email TEXT;
