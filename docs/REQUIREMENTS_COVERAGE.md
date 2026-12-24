# What is built, and what is not

This compares the code with the requirements specification. **Built** means it works from screen to database and is tested. **Partly** says what is missing. **Not yet** means no code.

This is a working first version, not a finished product. The gaps that would stop a real launch are listed first.

## Before a real carrier can use it

1. **Real connections.** NIPR, background screening, sanctions lists, course providers and bank payments are sample stand-ins.
2. **Legal content.** State rules, chargeback rules and contract text are examples. Licensed counsel must supply and approve them. The background check flow does not send the notices the Fair Credit Reporting Act requires.
3. **User administration.** People and roles are added by command. There is no screen to invite people, and no single sign-on or second factor (NFR-10).
4. **Tax reporting.** There is no 1099 or W-9 handling.
5. **Independent checks.** No outside security test, load test or accessibility audit has been done.
6. **The language model path.** It is tested with a stand-in. It has not been run or measured against a live model.

## By area

| Area                           | Status | Detail                                                                                                                                                                                                                                  |
| ------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Onboarding (ONB)               | Partly | NPN lookup, steps the carrier can order, reword, hide and add questions to, consent, typed signature, automatic or manual approval, funnel. No e-signature provider, no agency applications with several people, no saved link by email |
| Licenses (LIC)                 | Partly | Stored per state and line, checked on the sale date, expiry shown to producers. No scheduled refresh and no warning emails                                                                                                              |
| Appointments (APT)             | Built  | Before sale, with first sale or not required, per state. Appoint and end from the producer's page. Filing itself is a stand-in                                                                                                          |
| Background and sanctions (BGC) | Partly | Operations sees and decides findings; the producer only sees that a check is under review. No notices, no repeat screening                                                                                                              |
| Training (TRN)                 | Built  | Required by line and state. A producer's own word never counts until verified                                                                                                                                                           |
| Contracts (CON)                | Partly | Dated levels, advance terms, recovery limits and plan per product line, all from the producer's page. No document templates                                                                                                             |
| Hierarchy (HIE)                | Built  | Dated, separate per product line, loops refused, move preview, view on any day. Six kinds are stored; screens edit the compensation one                                                                                                 |
| Sales and splits (TXN, SPL)    | Built  | Record a sale, premium or ending on screen or by API. Splits must total 100%. The same event never pays twice. No file import                                                                                                           |
| Rates (RAT)                    | Built  | Spreadsheet-like grid, by state, level, year and product, with start dates. CSV import. A what-if tool compares pay today and with changes                                                                                              |
| Calculation (CAL)              | Built  | Percent by year (level, heaped), flat, two kinds of tier, per employee, trail, target and excess. Overrides by level gap. Every line shows its steps                                                                                    |
| Advances (ADV)                 | Partly | Loan account, repayment, recovery from other pay, pause, change and write-off on screen. Write-offs do not post to the ledger                                                                                                           |
| Chargebacks (CHB)              | Built  | Unearned premium, month bands, free look, death and carrier error                                                                                                                                                                       |
| Incentives (INC)               | Partly | Persistency, growth, premium and count, with levels and "what it takes". No contests, trips or team programs                                                                                                                            |
| Payment runs (PAY)             | Built  | Four frequencies, two people, holds, unusual-payment flags, carry forward, balanced entries. The payment file is a sample                                                                                                               |
| Producer portal (POR)          | Built  | Pay, steps, business, clearance, team, questions. Configurable look, pages, home layout, statement and assistant, with drafts, live preview and versions. No goals or forecasts                                                         |
| Disputes (DSP)                 | Built  | Recalculated and explained at once, then a person. Automatic corrections are off until a carrier sets a limit                                                                                                                           |
| In-basket (INB)                | Partly | One list by urgency, with the decision in place. No teams, reassignment or absence cover                                                                                                                                                |
| Settings (CFG)                 | Built  | Plans as a picture with live numbers, change sets with test, effect in dollars, go live, back-dated correction and undo. The plan picture explains and edits settings; its shape is fixed, so new kinds of calculation still need code  |
| Reports (REP)                  | Partly | One insights page and statements. No report builder or exports                                                                                                                                                                          |
| Assistant (CHT)                | Built  | Both portals. Answers come from the same figures as the screens                                                                                                                                                                         |
| Agent (AGT)                    | Built  | In Operations: plans, works the real screens, pauses, stops, tests, goes live, undoes. It does not configure the portal or work payment screens                                                                                         |
| Document reading (AI)          | Partly | Insurance certificates and rate schedules. PDFs need the language model                                                                                                                                                                 |
| Group (GRP)                    | Partly | Per employee and graded pay. No renewals by case or general agent splits                                                                                                                                                                |
| Audit (NFR-12)                 | Built  | The database refuses edits and deletes                                                                                                                                                                                                  |
| Carrier separation (NFR-9)     | Built  | Enforced by the database and tested                                                                                                                                                                                                     |

## Limits worth knowing

- Lists show at most 200 to 500 rows and have no paging.
- A back-dated change recalculates every affected event in one request. Large carriers will need a background job.
- A correction caused by a rate change does not pay down an open advance.
- There are two roles, so every operations person can see background findings and change settings. The only control between them is that no one approves a payment run they prepared.
- Payments in one run are in one currency, US dollars.
- The container files are written but have not been built yet. An earlier version of the app ran in production mode against PostgreSQL 16. The demo and tests use PostgreSQL 18.
