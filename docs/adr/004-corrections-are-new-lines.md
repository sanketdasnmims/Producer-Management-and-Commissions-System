# ADR-004: Corrections are new lines

**Decision.** A commission line's amount never changes after posting. A correction posts the difference as a new line in the open period, linked to the original.

**Why.** Statements already sent must still add up, and an auditor must see what was believed when (CAL-6, PAY-13).

**Cost.** Totals need a sum over lines. That is what a ledger is.
