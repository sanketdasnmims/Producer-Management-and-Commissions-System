# ADR-006: PostgreSQL everywhere, with one that comes along

**Decision.** Use PostgreSQL for production, development, the demo and tests. When `DATABASE_URL` is not set, the app starts a PostgreSQL server from the `embedded-postgres` package, on this computer only. This replaces PGlite.

**Why.** There is one engine to understand, and anyone can open the demo's data in pgAdmin or DBeaver. Tests cover real connections at the same moment, which PGlite could not: that is how a run that could be paid twice was found.

On Windows it is started and stopped with `pg_ctl`, because the server refuses to run with administrator rights and cannot be asked to stop politely. CI runs the tests and the demo on Windows as well as Linux.

**Cost.** The first install downloads PostgreSQL, about 100 MB. The package calls itself a beta because it repackages the server, so its version is pinned and production does not use it.
