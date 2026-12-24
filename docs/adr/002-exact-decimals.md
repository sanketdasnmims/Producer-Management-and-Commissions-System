# ADR-002: Exact decimals for money

**Decision.** `NUMERIC` in PostgreSQL, strings in JSON, `decimal.js` in the domain. Round half up to the cent once, at the end of a line.

**Why.** Binary floats cannot hold 0.10. A drift of a cent per line becomes a reconciliation problem over millions of lines (CAL-1, CAL-8).

**Cost.** Slower arithmetic and a little more code. Neither matters here.
