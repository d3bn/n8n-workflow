-- n8n database is created by POSTGRES_DB env var.
-- This script creates the separate API database.

SELECT 'CREATE DATABASE api'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'api')
\gexec
