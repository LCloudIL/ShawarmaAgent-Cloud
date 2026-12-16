BEGIN;
SET LOCAL search_path = pg_catalog;
SELECT pg_advisory_xact_lock(64153244);
DO $guard$
BEGIN
    IF current_user <> 'lavash'
       OR (current_database() <> 'lavash' AND current_database() !~ '^lavash_verify_[0-9a-f]{32}$')
       OR EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database()
                  AND pid <> pg_backend_pid() AND backend_type = 'client backend')
       OR NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = 'public')
       OR EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN
                  ('pg_catalog','information_schema','public','pg_toast'))
       OR EXISTS (SELECT FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass
                  AND refobjid = 'public'::regnamespace)
       OR EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace)
       OR EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')
       OR EXISTS (SELECT FROM pg_largeobject_metadata)
       OR EXISTS (SELECT FROM pg_foreign_server)
       OR EXISTS (SELECT FROM pg_publication)
       OR EXISTS (SELECT FROM pg_subscription WHERE subdbid =
                  (SELECT oid FROM pg_database WHERE datname = current_database()))
       OR EXISTS (SELECT FROM pg_event_trigger) THEN
        RAISE EXCEPTION 'Need a fresh isolated database';
    END IF;
END
$guard$;
