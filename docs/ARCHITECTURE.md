# Architecture

Status: accepted, 24 December 2026. This was written before the code. The code must follow it, or this file must change first.

## 1. What we are building

A multi-tenant application that lets insurance carriers onboard producers, decide whether each one may sell, and pay them correctly, across P&C, life and annuities, and group. Requirement IDs (`HIE-5`, `CAL-2`) refer to the requirements specification; [REQUIREMENTS_COVERAGE.md](REQUIREMENTS_COVERAGE.md) says what is built.

Four qualities drive every decision, in this order:

| Quality       | What it means here                                                         |
| ------------- | -------------------------------------------------------------------------- |
| Correct money | Exact decimal arithmetic, pure functions, every line replayable            |
| Isolation     | One carrier can never see another's data, even if a query forgets a filter |
| Traceability  | Every amount, change and AI action explains itself later                   |
| Changeability | Rates, plans and rules are data, not code                                  |

## 2. Shape: a modular monolith

One deployable API, two web apps, two shared packages, strict one-way dependencies ([ADR-001](adr/001-modular-monolith.md)).

```mermaid
flowchart TB
  portal["apps/portal<br/>Producers and agencies"] -->|HTTP, JSON| api
  operations["apps/operations<br/>The carrier"] -->|HTTP, JSON| api
  portal --> ui["packages/ui<br/>Shared screen parts"]
  operations --> ui
  api["apps/api<br/>Fastify: routes, services, repositories"] --> domain["packages/domain<br/>Pure rules and calculations"]
  api --> db[("PostgreSQL<br/>row-level security")]
  api --> ports["Ports: language model, NIPR,<br/>background vendor, payment"]
  ui --> domain
```

- **`packages/domain`** has no I/O, clock, randomness or framework. Dates and data come in as arguments. It holds every rule that decides pay or eligibility.
- **`apps/api`** loads data, calls the domain, saves the result. Each module has routes (HTTP only), a service (one use case per function) and SQL.
- **`apps/portal`** and **`apps/operations`** display and collect. They never calculate an amount they show as fact. Each has a Configuration view and a Production preview view ([ADR-007](adr/007-two-apps.md)).
- **`packages/ui`** holds the styles, tables, forms and API client both apps use.

A lint rule stops `domain` importing from anything else.

## 3. Modules in the API

| Module                | Owns                                           | Requirements            |
| --------------------- | ---------------------------------------------- | ----------------------- |
| `identity`            | Sign-in, sessions, two roles                   | NFR-10, NFR-11          |
| `producers`           | Parties, licenses, checks, training, clearance | ONB, LIC, BGC, TRN, CON |
| `onboarding`          | Cases and their steps                          | ONB                     |
| `appointments`        | Filing rules and status                        | APT                     |
| `hierarchy`           | Dated links, moves, previews                   | HIE                     |
| `sales`               | Policies, sellers, premium events              | TXN, SPL                |
| `commissions`         | Lines, advances, chargebacks, recalculation    | CAL, ADV, CHB           |
| `incentives`          | Programs and results                           | INC                     |
| `runs`                | Runs, payments, statements                     | PAY                     |
| `disputes`            | Questions, answers, hand-off                   | DSP                     |
| `workitems`           | The in-basket                                  | INB                     |
| `sync`                | License checks, daily job, expiries            | LIC                     |
| `documents`           | Encrypted files and who may open them          | ONB                     |
| `people`              | Contact, bank, education, access               | TRN, BNK, POR           |
| `messages`            | Emails and notes                               | ONB                     |
| `statements`          | Statements, year-end totals                    | PAY                     |
| `imports`, `api-keys` | CSV files and other systems                    | TXN                     |
| `scenarios`           | Past periods under other terms                 | RAT                     |
| `records`, `reports`  | What pages and reports read                    | REP, UX                 |
| `portal`              | Portal settings: draft, publish, versions      | POR, CFG                |
| `what-if`             | Pretend sales paid by the real calculator      | RAT                     |
| `configuration`       | Rates, parameters, change sets                 | RAT, CFG                |
| `ai`                  | Agent, assistant, document reading             | AI, CHT, AGT            |
| `authority`           | States and lines a producer is approved for    | CON                     |
| `insurance`           | Cover, compared with its certificate           | ONB                     |
| `just-in-time`        | Appointments that wait for an application      | APT                     |
| `ending`, `transfers` | Contract endings and moved policies            | CON, HIE                |
| `evidence`            | The facts behind each task                     | INB                     |
| `audit`               | Append-only history                            | NFR-12                  |

A module calls another through its service, never its tables.

## 4. How one sale becomes pay

```mermaid
sequenceDiagram
  participant P as Policy or billing system
  participant S as sales
  participant D as domain
  participant C as commissions
  participant R as runs
  P->>S: premium event (source id)
  S->>S: seen before? policy known?
  S->>D: eligible on the sale date?
  S->>C: event, sellers, terms as of the date
  C->>D: calculateEvent(context)
  D-->>C: lines, each with its trace
  C->>C: post lines, update advance accounts
  R->>D: netPayment(lines, balances, holds)
  R->>R: prepare, approve (someone else), pay, close
```

`calculateEvent` is the heart. It takes everything it needs as one value and returns lines. The same function serves the live run, the replay in a dispute, a back-dated correction and the "what would this change cost?" preview. They cannot disagree, because they are the same code.

## 5. Data rules

- **Tenancy.** Every business table has `tenant_id` and a row-level security policy. The API works as a database role that cannot bypass it, inside a transaction that sets the tenant ([ADR-003](adr/003-row-level-security.md)).
- **Money** is `NUMERIC(14,2)` in the database, a string on the wire and `Decimal` in the domain. Never a float ([ADR-002](adr/002-exact-decimals.md)).
- **History.** Hierarchy links, contracts and rates have start and end dates. We end a row and add a new one.
- **Paid lines never change.** A correction is a new line that points to the old one ([ADR-004](adr/004-corrections-are-new-lines.md)).
- **Idempotency.** A premium event's `source_event_id` is unique per tenant.
- **Audit** rows are written in the same transaction as the change, and a trigger refuses updates and deletes.

## 6. Configuration and AI

Rates and settings change only through a **change set**: draft, tested, live, undone. Testing recalculates past business with the new terms and shows the difference in dollars and people.

**Documents** are read inside the API, photos included, and a person confirms every value ([ADR-008](adr/008-read-documents-inside.md)).

The **configuration agent** uses the same change sets and the same permission checks as a person ([ADR-005](adr/005-agent-uses-the-same-doors.md)):

1. The planner turns a request into typed steps. It is Claude when a key is set, and a small rule-based parser otherwise.
2. The browser carries out each step on the real screen, with a visible cursor, and calls the normal API.
3. The API validates the step, checks the user's rights and stores the change in the draft.
4. The change is tested, the effect is shown, and it goes live according to the autonomy the user chose. A change to pay, and any move in the hierarchy, waits for a second person.

**Claude reads, a person acts** ([ADR-009](adr/009-claude-reads-a-person-acts.md)). Lookups run read-only as the person asking, each figure in an answer is checked against what they returned, and tasks are worked through steps the server prepares.

AI never decides an eligibility result, and works out figures only with an exact calculator. Text from documents is passed as data, and the planner can only choose from a fixed list of tools. No tool releases payments, changes bank details, grants rights or alters the log.

## 7. Security

| Threat              | Control                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Cross-tenant access | Row-level security, plus tests that try it                                                                                      |
| Stolen session      | HttpOnly, SameSite=Strict signed cookie; hashed session tokens; 8-hour life                                                     |
| Cross-site request  | SameSite=Strict and an Origin check on writes                                                                                   |
| Password theft      | scrypt with a salt per user; authenticator code; lock after five tries; the same answer for every refusal                       |
| Injection           | Parameterized SQL only; every input validated by schema                                                                         |
| Prompt injection    | Fixed tools, user rights, documents as data, suspicious text reported                                                           |
| Leaked document     | Files encrypted with a key outside the database; a separate right for sensitive ones; every opening recorded                    |
| Leaked bank number  | Never stored: the provider keeps it, the database keeps four digits                                                             |
| Stolen system key   | Only a hash is kept; it can record policies and events, nothing else; it can be switched off                                    |
| Payment fraud       | Two people per run, per move and per change to a debt; bank-change hold; an application never opens on an active producer's NPN |

## 8. Outside services

Each outside service is an interface in `apps/api/src/ports/registry.ts`: licenses, state filings, screening, bank accounts, email, payment files and file storage. Today a simulator implements them all, and screens label what it answers. A real connection is a new implementation of the same interface, written from that provider's own documents and access.

## 9. Running it

Node 22 and PostgreSQL. Without a `DATABASE_URL`, the app starts the PostgreSQL that comes with it ([ADR-006](adr/006-one-database-engine.md)). [DATA_MODEL.md](DATA_MODEL.md) describes the tables.

A daily job checks licenses, collects state answers and sends expiry emails. The app looks every hour and runs it once per carrier per day.

## 10. Coding standards

- TypeScript strict, with unchecked index access and exact optional types on. No `any`.
- Validate at the edge with Zod; trust types inside.
- Small functions named for what they return. Comments say why, not what.
- Domain changes need a test with a worked example from the specification.
- Errors are typed (`NotFound`, `Forbidden`, `Conflict`, `Invalid`) and mapped to HTTP in one place.
- CI runs format, lint, type check, tests and build. All must pass.
