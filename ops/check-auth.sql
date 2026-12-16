DO $check$
DECLARE
    t record;
    populated boolean;
BEGIN
    FOR t IN SELECT schemaname, tablename FROM pg_catalog.pg_tables
             WHERE schemaname NOT IN ('pg_catalog','information_schema')
             AND tablename ~* '(^auth|session|credential|bootstrap|passkey|totp|webauthn|recovery_code|password)'
    LOOP
        EXECUTE format('SELECT EXISTS (SELECT FROM %I.%I)', t.schemaname, t.tablename) INTO populated;
        IF populated THEN RAISE EXCEPTION 'Auth data must not be restored'; END IF;
    END LOOP;
END
$check$;
