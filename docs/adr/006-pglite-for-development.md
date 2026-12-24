# ADR-006: PGlite for development and tests

**Decision.** Use PostgreSQL in production and PGlite, PostgreSQL compiled to WebAssembly, for development and tests. Both sit behind one `Database` interface.

**Why.** `npm install && npm run dev` works with nothing else installed, and tests exercise the real SQL, roles and policies. SQLite or mocks would not test row-level security at all.

**Cost.** PGlite uses one connection, so it says nothing about concurrency or speed. Those need PostgreSQL.
