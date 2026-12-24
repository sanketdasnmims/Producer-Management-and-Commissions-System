# ADR-001: One deployable, strict modules

**Decision.** Build a modular monolith with a pure domain package.

**Why.** Eligibility, hierarchy and pay must change together in one transaction. Separate services would need distributed transactions to stay correct, for no benefit at this size.

**Cost.** Module boundaries depend on discipline, so lint rules and reviews enforce them. If commission runs outgrow one process, `calculateEvent` can move to a worker unchanged, because it has no I/O.
