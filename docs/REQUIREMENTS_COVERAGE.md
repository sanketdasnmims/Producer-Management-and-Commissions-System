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

## Gap fix plan

These requirements were added on 24 December 2026 (specification version 0.2) and checked against the code the same day. The phases are those of the gap fix plan.

| ID     | Requirement                                                | Phase  | Status  | What is missing                                                                                                |
| ------ | ---------------------------------------------------------- | ------ | ------- | -------------------------------------------------------------------------------------------------------------- |
| LIC-8  | Sync licenses by NPN: one, bulk, daily                     | 1      | Not yet | Read once, at application                                                                                      |
| LIC-9  | Old and new values in History, one task for a lost license | 1      | Partly  | Commission on new sales is held. Nothing is recorded and no task opens when the license itself is lost         |
| LIC-10 | One view of upcoming expiries                              | 2      | Partly  | Producers see licenses within a fixed 90 days. No Operations view, and the warning days in Limits are not used |
| APT-11 | File, renew and end, singly or in bulk, with filing states | 2      | Partly  | No bulk, renewal, draft or submitted state, and no resend                                                      |
| APT-12 | Expected fee before submission                             | 2      | Not yet |                                                                                                                |
| ONB-15 | A page per application; no activation with a step open     | 3      | Partly  | Activation is refused. The page, owner, next action and invitation are missing                                 |
| ONB-16 | Documents per producer                                     | 3      | Not yet | An insurance certificate is read, then discarded                                                               |
| ONB-17 | Restricted documents, with every view recorded             | 3      | Not yet |                                                                                                                |
| TRN-8  | Continuing education hours                                 | 3      | Not yet |                                                                                                                |
| PAY-14 | Statement with lines, PDF and CSV                          | 4      | Partly  | Totals only                                                                                                    |
| POR-10 | Producers reach only their own records                     | 4      | Partly  | It holds wherever it was tried. Tests do not cover every route                                                 |
| POR-11 | Own documents and contact details                          | 4      | Not yet | Bank details cannot be changed in the app either                                                               |
| TXN-9  | Documented API with system credentials, and CSV            | 5      | Partly  | The API needs a person's sign-in. No CSV                                                                       |
| TXN-10 | Fix or dismiss an unmatched event                          | 5      | Not yet | The event is kept, but its task cannot be closed                                                               |
| TXN-11 | Report a repeated ID with different contents               | 5      | Partly  | Not paid, but not reported                                                                                     |
| PAY-15 | Exports through an interface; write-offs in the ledger     | 5      | Partly  | A sample payment CSV only                                                                                      |
| PAY-16 | Year-end totals per payee                                  | 5      | Not yet |                                                                                                                |
| RAT-10 | Named scenarios over a past period                         | 6      | Partly  | A change set reruns past business for rates and uplines only                                                   |
| RAT-11 | Comparison and forecast                                    | 6      | Partly  | Total and the five biggest differences                                                                         |
| INC-7  | Bonus form with several levels and conditions              | 6      | Partly  | The server accepts them; the form offers one level                                                             |
| REP-6  | Filters and CSV export                                     | 7      | Not yet |                                                                                                                |
| REP-7  | Saved reports that tie to the ledger                       | 7      | Not yet |                                                                                                                |
| UX-15  | Navigation at any width                                    | 7      | Partly  | Below about 860 pixels the menu scrolls without showing it                                                     |
| UX-16  | Simulated data is labeled                                  | 1 to 5 | Partly  | A banner covers the whole demo. Single values are not labeled                                                  |
| POR-12 | Portal configuration with drafts and preview               | Done   | Built   |                                                                                                                |
| UX-17  | White background, color only where needed                  | Done   | Built   |                                                                                                                |

## Limits worth knowing

- Lists show at most 200 to 500 rows and have no paging.
- A back-dated change recalculates every affected event in one request. Large carriers will need a background job.
- A correction caused by a rate change does not pay down an open advance.
- There are two roles, so every operations person can see background findings and change settings. The only control between them is that no one approves a payment run they prepared.
- Payments in one run are in one currency, US dollars.
- The container files are written but have not been built yet. An earlier version of the app ran in production mode against PostgreSQL 16. The demo and tests use PostgreSQL 18.
