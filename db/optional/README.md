# Not applied

These files were in `db/migrations` before version 3.0. They need PostGIS or pgvector, conflict with each other
and with `001_initial.sql`, and nothing in the application reads their tables. On plain PostgreSQL 16 the first of
them failed, which stopped every later migration too.

They are kept for reference only. `db/migrations` holds what the application uses.
