-- Local development only: gives the roles that log in a password.
--
-- deploy/sql/bootstrap.sql creates them without one, so that nothing secret
-- is in the repository. On a developer's machine the passwords are not
-- secret: Compose passes its defaults, or what deploy/compose/.env says.
-- In staging and production the passwords come from the secret store and
-- this file is not used.
--
--   psql "$SUPERUSER_URL" -v ON_ERROR_STOP=1 \
--     -v migrator_password=... -v core_password=... \
--     -f deploy/sql/local-passwords.sql
--
-- The product generator adds a line per product below core's.

alter role hk_migrator password :'migrator_password';

-- core
alter role hk_core_app password :'core_password';
