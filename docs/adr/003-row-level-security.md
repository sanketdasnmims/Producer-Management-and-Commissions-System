# ADR-003: Tenant isolation in the database

**Decision.** Every business table has a row-level security policy on `tenant_id`. Requests run as the role `pmc_app`, which cannot bypass it, in a transaction that sets `app.tenant_id`.

**Why.** A filter in application code fails the first time someone forgets it. With this design a forgotten filter returns nothing (NFR-1).

**Cost.** Every request needs a transaction. Carriers that want a dedicated copy can run the same software with one tenant (NFR-2).
