# What is built, and what is not

This compares the code with the requirements specification. **Built** means it works from screen to database and is tested. **Partly** says what is missing. **Not yet** means no code.

This is a working first version, not a finished product. The gaps that would stop a real launch are listed first.

## Before a real carrier can use it

1. **Real connections.** NIPR, background screening, sanctions lists, course providers, email and bank payments are sample stand-ins.
2. **Legal content.** State rules, chargeback rules and contract text are examples. Licensed counsel must supply and approve them. The background check flow does not send the notices the Fair Credit Reporting Act requires.
3. **User administration.** People and roles are added by command. There is no screen to invite people, and no single sign-on or second factor (NFR-10).
4. **Tax reporting.** W-9 files are kept and year-end totals are listed, but no 1099 is made. Rules on who gets one, and on corrections, need a tax adviser.
5. **Independent checks.** No outside security test, load test or accessibility audit has been done.
6. **The language model path.** It is tested with a stand-in. It has not been run or measured against a live model.

## By area

| Area                           | Status | Detail                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Onboarding (ONB)               | Partly | Invitations, one or many, with a private link. NPN lookup, steps the carrier can order, reword, hide and add questions to, consent, typed signature, approval, owner, notes and a page per application. No e-signature provider and no agency application with several people |
| Licenses (LIC)                 | Built  | Checked one by one, in bulk or daily, with old and new values in History, tasks for a lost license, and expiry emails. The license service is simulated                                                                                                                       |
| Appointments (APT)             | Built  | Draft, sent, accepted and refused filings, fees, renewal and bulk filing with a preview. The states are simulated                                                                                                                                                             |
| Background and sanctions (BGC) | Partly | People with the right to sensitive records decide findings; the producer only sees that a check is under review. No Fair Credit Reporting Act notices                                                                                                                         |
| Training (TRN)                 | Built  | Required by line and state, and continuing education hours by state. A producer's own word never counts until verified                                                                                                                                                        |
| Contracts (CON)                | Partly | Dated levels, advance terms, recovery limits and plan per product line, all from the producer's page. No document templates                                                                                                                                                   |
| Hierarchy (HIE)                | Built  | Dated, separate per product line, loops refused, move preview, view on any day. Six kinds are stored; screens edit the compensation one                                                                                                                                       |
| Sales and splits (TXN, SPL)    | Built  | Record on screen, by API key or by CSV with a preview. Splits must total 100%. The same event never pays twice, and unmatched ones can be matched or dismissed                                                                                                                |
| Rates (RAT)                    | Built  | Spreadsheet-like grid, by state, level, year and product, with start dates. CSV import, a what-if tool, and scenarios over a past period with a forecast                                                                                                                      |
| Calculation (CAL)              | Built  | Percent by year (level, heaped), flat, two kinds of tier, per employee, trail, target and excess. Overrides by level gap. Every line shows its steps                                                                                                                          |
| Advances (ADV)                 | Built  | Loan account with its history, repayment, recovery from other pay, pause, change and write-off, which posts to the ledger. No limit on the total one producer can owe                                                                                                         |
| Chargebacks (CHB)              | Built  | Unearned premium, month bands, free look, death and carrier error                                                                                                                                                                                                             |
| Incentives (INC)               | Partly | Persistency, growth, premium and count, with any number of levels and conditions. No contests, trips or team programs                                                                                                                                                         |
| Payment runs (PAY)             | Built  | Four frequencies, two people, holds, unusual-payment flags, carry forward and balanced entries. Statements in PDF and CSV. Payment and ledger files use a sample layout. Pay goes to the producer only, not on to someone else                                                |
| Producer portal (POR)          | Built  | Pay, statements, documents, details, bank, business, clearance, team and questions. Configurable, with drafts, live preview and versions. No goals or forecasts                                                                                                               |
| Disputes (DSP)                 | Built  | Recalculated and explained at once, then a person. Automatic corrections are off until a carrier sets a limit                                                                                                                                                                 |
| In-basket (INB)                | Partly | One list by urgency, with the decision in place. An application has an owner; other tasks can be taken but not handed over. No teams or automatic steps                                                                                                                       |
| Settings (CFG)                 | Built  | Plans as a picture with live numbers, change sets with test, effect in dollars, go live, back-dated correction and undo. The plan picture explains and edits settings; its shape is fixed, so new kinds of calculation still need code                                        |
| Reports (REP)                  | Built  | Home figures, insights with filters, a scorecard per producer, seven reports, saved reports and CSV on the main lists. No free-form report builder                                                                                                                            |
| Assistant (CHT)                | Built  | Both portals. Answers come from the same figures as the screens                                                                                                                                                                                                               |
| Agent (AGT)                    | Built  | In Operations: plans, works the real screens, pauses, stops, tests, goes live, undoes. It does not configure the portal or work payment screens                                                                                                                               |
| Document reading (AI)          | Partly | Insurance certificates and rate schedules. PDFs need the language model                                                                                                                                                                                                       |
| Group (GRP)                    | Partly | Per employee and graded pay. No renewals by case or general agent splits                                                                                                                                                                                                      |
| Audit (NFR-12)                 | Built  | The database refuses edits and deletes                                                                                                                                                                                                                                        |
| Carrier separation (NFR-9)     | Built  | Enforced by the database and tested                                                                                                                                                                                                                                           |

## Gap fix plan

Every item is built. The license service, states, background checks, bank, email and ledger behind them are simulated and labeled so.

| ID     | Requirement                                                | Phase  | Status | Where to see it                        |
| ------ | ---------------------------------------------------------- | ------ | ------ | -------------------------------------- |
| LIC-8  | Sync licenses by NPN: one, bulk, daily                     | 1      | Built  | Producer, Compliance; Daily checks     |
| LIC-9  | Old and new values in History, one task for a lost license | 1      | Built  | Producer, Activity; Tasks              |
| LIC-10 | One view of upcoming expiries                              | 2      | Built  | Expiring soon; portal home             |
| APT-11 | File, renew and end, singly or in bulk, with filing states | 2      | Built  | State filings; Appoint many            |
| APT-12 | Expected fee before submission                             | 2      | Built  | Appoint many; Selling rules            |
| ONB-15 | A page per application; no activation with a step open     | 3      | Built  | Onboarding, any application            |
| ONB-16 | Documents per producer                                     | 3      | Built  | Producer, Documents                    |
| ONB-17 | Restricted documents, with every view recorded             | 3      | Built  | Access; History                        |
| TRN-8  | Continuing education hours                                 | 3      | Built  | Education; Selling rules               |
| PAY-14 | Statement with lines, PDF and CSV                          | 4      | Built  | Any payment run or the portal Pay page |
| POR-10 | Producers reach only their own records                     | 4      | Built  | Tested on every route                  |
| POR-11 | Own documents and contact details                          | 4      | Built  | Portal, Documents and My details       |
| TXN-9  | Documented API with system credentials, and CSV            | 5      | Built  | Connections; Import a file             |
| TXN-10 | Fix or dismiss an unmatched event                          | 5      | Built  | Unmatched events                       |
| TXN-11 | Report a repeated ID with different contents               | 5      | Built  | Tasks                                  |
| PAY-15 | Exports through an interface; write-offs in the ledger     | 5      | Built  | Payment runs; Ledger                   |
| PAY-16 | Year-end totals per payee                                  | 5      | Built  | Reports, Year-end totals               |
| RAT-10 | Named scenarios over a past period                         | 6      | Built  | Scenarios                              |
| RAT-11 | Comparison and forecast                                    | 6      | Built  | Scenarios                              |
| INC-7  | Bonus form with several levels and conditions              | 6      | Built  | Bonus programs, New program            |
| REP-6  | Filters and CSV export                                     | 7      | Built  | Insights; Reports                      |
| REP-7  | Saved reports that tie to the ledger                       | 7      | Built  | Reports                                |
| UX-15  | Navigation at any width                                    | 7      | Built  | Every page                             |
| UX-16  | Simulated data is labeled                                  | 1 to 5 | Built  | Every simulated value                  |
| POR-12 | Portal configuration with drafts and preview               | Done   | Built  | Portal, Configuration                  |
| UX-17  | White background, color only where needed                  | Done   | Built  | Every page                             |

## Limits worth knowing

- Lists show at most 200 to 500 rows and have no paging. Exports hold every row.
- A back-dated change recalculates every affected event in one request. Large carriers will need a background job.
- A correction caused by a rate change does not pay down an open advance.
- There are two roles, so every operations person can change settings. Two controls stand between them: no one approves a payment run they prepared, and only people given the right can open sensitive records.
- Payments in one run are in one currency, US dollars.
- The container files are written but have not been built yet. An earlier version of the app ran in production mode against PostgreSQL 16. The demo and tests use PostgreSQL 18.
