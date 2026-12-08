#!/bin/sh
# Runs INSIDE a throwaway postgres:18 container (compose.yml: provision-dcc, mounted at /platform) before DCC's migrations. Creates DCC's two
# database roles and its database, and nothing else. Safe to run again: an existing role keeps its login but takes the current password
# (which is how a rotated secret reaches the database), an existing database is left as it is.
#
#   dcc_owner : owns the schema and runs the migrations. The running API never gets this login.
#   dcc_app   : what the API connects as. No superuser, cannot bypass row-level security, cannot create anything.
#
# This is DCC's own scripts/db/bootstrap.mjs, in SQL, because that script refuses anything that looks like production and needs Node
# and the whole repository: this one needs only psql and the three passwords below.
set -eu

[ -n "${PGPASSWORD:-}" ] || { echo "provision-dcc: the database superuser login is not set" >&2; exit 1; }
: "${DCC_OWNER_PASSWORD:?}"
: "${DCC_APP_PASSWORD:?}"
: "${DCC_DB_NAME:?}"
export PGHOST="${PGHOST:-postgres}" PGUSER="${PGUSER:-postgres}"

psql -v ON_ERROR_STOP=1 -d postgres \
  -v owner_pw="$DCC_OWNER_PASSWORD" -v app_pw="$DCC_APP_PASSWORD" -v db="$DCC_DB_NAME" <<'SQL'
SELECT format('%s ROLE dcc_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
  CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = 'dcc_owner') THEN 'ALTER' ELSE 'CREATE' END, :'owner_pw') \gexec
SELECT format('%s ROLE dcc_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
  CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = 'dcc_app') THEN 'ALTER' ELSE 'CREATE' END, :'app_pw') \gexec
SELECT format('CREATE DATABASE %I OWNER dcc_owner', :'db') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO dcc_app, dcc_owner', :'db') \gexec
\connect :"db"
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO dcc_app;
GRANT ALL ON SCHEMA public TO dcc_owner;
SQL

echo "database ${DCC_DB_NAME} and roles dcc_owner, dcc_app ready"
