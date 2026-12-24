# Data model

The PostgreSQL database behind both apps. Tables are grouped into schemas by business area. The files in [`apps/api/src/db/migrations`](../apps/api/src/db/migrations) create it, and the app runs them when it starts.

## Look at it yourself

Start the demo with `npm run demo`, then connect with pgAdmin, DBeaver or `psql`:

```
postgres://pmc:pmc@127.0.0.1:5433/pmc
```

That server listens on your computer only. The user owns the tables, so it sees every carrier. The app itself works as `pmc_app`, which sees one.

## Changing it, and going back

Each migration runs once, when the app starts. `008_record_workspace` can be taken back with [`undo/008_record_workspace.sql`](../apps/api/src/db/migrations/undo/008_record_workspace.sql). Stop the app, make a backup, then run:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/src/db/migrations/undo/008_record_workspace.sql
```

It removes the new tables and what is in them, so documents, notes and messages are lost. It refuses if an event was repaired or an advance was written off since, because going back would lose real money history.

After a new migration, start the demo and run `npm run docs:data-model` to update this page.

## Rules the database enforces

- **Carriers are separate.** Every business table has `tenant_id` and a row-level security policy.
- **Paid amounts never change.** A trigger refuses to alter the amount on a commission line. A correction is a new line.
- **History cannot be edited or deleted**, by anyone.
- **Two people per payment run.** The person who approves cannot be the person who prepared.
- **Statements add up.** Carried in, plus activity, less paid, must equal carried forward.
- **A producer sign-in belongs to one producer or agency.** An operations sign-in belongs to none.

## How the main tables connect

```mermaid
erDiagram
  party ||--o{ advance_account : "party"
  policy ||--o{ advance_account : "policy"
  commission_line ||--o{ commission_line : "corrects"
  commission_run ||--o{ commission_line : "run"
  party ||--o{ commission_line : "party"
  party ||--o{ commission_line : "seller"
  policy ||--o{ commission_line : "policy"
  premium_event ||--o{ commission_line : "event"
  product ||--o{ commission_rate : "product code"
  commission_plan ||--o{ commission_rate : "plan code"
  commission_plan ||--o{ plan_assignment : "plan code"
  party ||--o{ plan_assignment : "party"
  commission_run ||--o{ payment : "run"
  party ||--o{ payment : "party"
  party ||--o{ contract : "party"
  party ||--o{ hierarchy_link : "upper"
  party ||--o{ hierarchy_link : "lower"
  product ||--o{ policy : "product"
  commission_plan ||--o{ policy_seller : "plan code"
  party ||--o{ policy_seller : "party"
  policy ||--o{ policy_seller : "policy"
  policy ||--o{ premium_event : "policy"
  commission_line ||--o{ dispute : "line"
  party ||--o{ dispute : "party"
```

## Identity: `identity`

Carriers and the people who sign in.

| Table      | What it holds                                                                |
| ---------- | ---------------------------------------------------------------------------- |
| `api_key`  | A key another system uses to send policies and premium. Only a hash is kept. |
| `app_user` | Someone who signs in: a producer or agency, or an operations person.         |
| `session`  | Open sign-ins. Only a hash of each token is kept.                            |
| `tenant`   | An insurance carrier. Every other business row belongs to one.               |

```mermaid
erDiagram
  api_key {
    uuid id PK
    text name
    text key_hash
    text ending
    text created_by
    timestamptz created_at
    timestamptz last_used_at
    timestamptz revoked_at
  }
  app_user {
    uuid id PK
    text email
    text name
    text password_hash
    text role
    uuid party_id
    boolean sees_sensitive
  }
  session {
    text token_hash PK
    uuid user_id
    timestamptz expires_at
  }
  tenant {
    uuid id PK
    text slug
    text name
    text brand_color
    boolean uses_sample_data
  }
  app_user ||--o{ session : "user_id"
```

## Producer: `producer`

Who sells, and everything that clears them to sell.

| Table                | What it holds                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `appointment`        | The carrier appointing a producer in a state. Ending one never deletes it.                  |
| `appointment_filing` | One request to a state: appoint, renew or end. Each keeps its status, fee and tries.        |
| `contract`           | Commission level and advance terms, by date. A change adds a row.                           |
| `credential_check`   | Latest background, sanctions and errors and omissions result per producer.                  |
| `document`           | A file about a producer, encrypted. Its kind decides who may open it.                       |
| `education_credit`   | Continuing education hours, by state.                                                       |
| `hierarchy_link`     | Who is above whom, by date and product line. A move adds a row.                             |
| `invitation`         | A private link that starts an application. Only a hash of it is kept.                       |
| `license`            | A state license and the line of authority it covers, as last seen at NIPR.                  |
| `onboarding_answer`  | Answers to the questions the carrier added to its own application.                          |
| `onboarding_case`    | One application, from NPN to approval.                                                      |
| `party`              | A producer, agency or marketing organization. A person or a business, with one NPN.         |
| `payment_method`     | A bank account by its last four digits and the bank's own reference. Never the full number. |
| `simulated_registry` | What the license and state simulator answers for one NPN. Demo only.                        |
| `training_record`    | Courses completed. Counts only once verified.                                               |

```mermaid
erDiagram
  appointment {
    uuid id PK
    uuid party_id
    text state
    text line_of_authority
    text status
    date effective_from
    date file_by
    text reference
    text note
    date ended_on
    boolean for_cause
    timestamptz created_at
    date renews_on
  }
  appointment_filing {
    uuid id PK
    uuid party_id
    uuid appointment_id
    text action
    text state
    text line_of_authority
    text status
    text reason
    text reference
    numeric fee
    date due_on
    integer tries
    boolean for_cause
    text created_by
    timestamptz created_at
    timestamptz submitted_at
    timestamptz decided_at
  }
  contract {
    uuid id PK
    uuid party_id
    text level
    integer advance_months
    numeric recovery_pct
    date effective_from
    date effective_to
  }
  credential_check {
    uuid id PK
    uuid party_id
    text kind
    text result
    text detail
    numeric limit_amount
    date expires_on
    text decided_by
    timestamptz updated_at
  }
  document {
    uuid id PK
    uuid party_id
    text kind
    text name
    text media_type
    integer size
    bytea sealed
    boolean sensitive
    text status
    text reason
    date expires_on
    text uploaded_by
    timestamptz uploaded_at
    text reviewed_by
    timestamptz reviewed_at
  }
  education_credit {
    uuid id PK
    uuid party_id
    text state
    text course
    text provider
    numeric hours
    date completed_on
  }
  hierarchy_link {
    uuid id PK
    uuid lower_id
    uuid upper_id
    text kind
    text product_line
    date effective_from
    date effective_to
    text reason
  }
  invitation {
    uuid id PK
    text email
    text name
    text token_hash
    text invited_by
    timestamptz invited_at
    date expires_on
    uuid case_id
    timestamptz withdrawn_at
  }
  license {
    uuid id PK
    uuid party_id
    text state
    text number
    text line_of_authority
    text status
    date effective_from
    date expires_on
    timestamptz checked_at
  }
  onboarding_answer {
    uuid case_id PK
    text question_key PK
    text question
    text answer
  }
  onboarding_case {
    uuid id PK
    text access_hash
    uuid party_id
    text status
    text_list requested_states
    text_list requested_lines
    timestamptz consent_at
    text signed_name
    timestamptz signed_at
    timestamptz created_at
    timestamptz updated_at
    uuid owner_id
    text source
    timestamptz submitted_at
    timestamptz decided_at
    text decision_reason
  }
  party {
    uuid id PK
    text kind
    text name
    text npn
    text email
    text channel
    text home_state
    text status
    text pay_frequency
    text bank_last4
    date bank_changed_on
    timestamptz created_at
    text phone
    text address_line
    text city
    text postal_code
    text contact_by
    timestamptz synced_at
    text sync_source
    text sync_problem
    text pay_hold_reason
  }
  payment_method {
    uuid id PK
    uuid party_id
    text bank_name
    text holder
    text account_type
    text account_last4
    text token
    text added_by
    timestamptz added_at
    timestamptz ended_at
  }
  simulated_registry {
    text npn PK
    jsonb record
    boolean failing
    text filing
  }
  training_record {
    uuid id PK
    uuid party_id
    text course
    text provider
    date completed_on
    boolean verified
  }
  party ||--o{ appointment : "party_id"
  appointment ||--o{ appointment_filing : "appointment_id"
  party ||--o{ appointment_filing : "party_id"
  party ||--o{ contract : "party_id"
  party ||--o{ credential_check : "party_id"
  party ||--o{ document : "party_id"
  party ||--o{ education_credit : "party_id"
  party ||--o{ hierarchy_link : "lower_id"
  party ||--o{ hierarchy_link : "upper_id"
  onboarding_case ||--o{ invitation : "case_id"
  party ||--o{ license : "party_id"
  onboarding_case ||--o{ onboarding_answer : "case_id"
  party ||--o{ onboarding_case : "party_id"
  party ||--o{ payment_method : "party_id"
  party ||--o{ training_record : "party_id"
```

## Catalog: `catalog`

Products and the rules around them.

| Table                | What it holds                                                                    |
| -------------------- | -------------------------------------------------------------------------------- |
| `compensation_limit` | The most that may be paid on a sale, where law or the product sets it.           |
| `product`            | What the carrier sells, and what happens to commission when a policy ends early. |
| `state_rule`         | When each state needs an appointment, and the days allowed to file.              |
| `training_rule`      | Courses needed before selling a line, in one state or all.                       |

```mermaid
erDiagram
  compensation_limit {
    text product_line PK
    text state PK
    numeric limit_pct
  }
  product {
    uuid id PK
    text code
    text name
    text product_line
    text line_of_authority
    integer term_months
    jsonb chargeback_rule
  }
  state_rule {
    text state PK
    text appointment_rule
    integer filing_days
    numeric appointment_fee
    numeric renewal_fee
    integer education_hours
    integer education_months
  }
  training_rule {
    uuid id PK
    text product_line
    text state
    text course
  }
```

## Compensation: `compensation`

Plans, rates, bonuses, and the commission ledger.

| Table               | What it holds                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `advance_account`   | Commission paid early on a policy, and how much of it is still owed.                                        |
| `commission_line`   | The ledger. One row per amount earned, repaid or corrected, with the steps behind it. Amounts never change. |
| `commission_plan`   | How a commission is worked out: the method, what it is paid on, and any tiers.                              |
| `commission_rate`   | Rates by plan, level, state, product and policy year, with start and end dates.                             |
| `incentive_program` | Bonus programs with levels and the targets for each.                                                        |
| `plan_assignment`   | The plan that pays a producer for a product line, by date. A sale can name another.                         |
| `scenario`          | A past period worked out again under other terms, with its result. Live plans are untouched.                |

```mermaid
erDiagram
  advance_account {
    uuid id PK
    uuid policy_id
    uuid party_id
    numeric advanced
    numeric repaid
    numeric recovered
    numeric written_off
    numeric recovery_pct
    date paused_until
    date opened_on
  }
  commission_line {
    uuid id PK
    bigint seq
    uuid party_id
    uuid policy_id
    uuid event_id
    uuid seller_id
    text kind
    text status
    numeric amount
    numeric basis_amount
    numeric rate
    text plan_code
    text hold_reason
    jsonb trace
    uuid corrects_id
    uuid run_id
    date earned_on
  }
  commission_plan {
    uuid id PK
    text code
    text name
    text method
    text basis
    jsonb bands
    numeric excess_rate_pct
    text renewal_hierarchy
  }
  commission_rate {
    uuid id PK
    text plan_code
    text product_code
    text state
    text level
    integer year_from
    integer year_to
    numeric value
    date effective_from
    date effective_to
  }
  incentive_program {
    uuid id PK
    text name
    text product_line
    date period_start
    date period_end
    jsonb levels
    date finalized_on
  }
  plan_assignment {
    uuid id PK
    uuid party_id
    text product_line
    text plan_code
    date effective_from
    date effective_to
  }
  scenario {
    uuid id PK
    text name
    date period_from
    date period_to
    jsonb changes
    jsonb assumptions
    jsonb result
    text created_by
    timestamptz created_at
  }
  commission_line ||--o{ commission_line : "corrects_id"
  commission_plan ||--o{ commission_rate : "plan_code"
  commission_plan ||--o{ plan_assignment : "plan_code"
```

## Sales: `sales`

Policies and the events that earn commission.

| Table           | What it holds                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `policy`        | A policy sold, with its premium and dates.                                                      |
| `policy_seller` | Who sold it, their share, and the plan that pays them. Shares total 100.                        |
| `premium_event` | Something that can pay: issued, premium collected, employees enrolled, account value, or ended. |

```mermaid
erDiagram
  policy {
    uuid id PK
    text number
    uuid product_id
    text state
    text customer
    text status
    date sale_date
    date effective_on
    date term_ends_on
    date ended_on
    text end_reason
    numeric annual_premium
    numeric monthly_premium
    numeric target_premium
  }
  policy_seller {
    uuid policy_id PK
    uuid party_id PK
    text plan_code
    numeric premium_pct
    numeric credit_pct
    text_list ineligible_because
  }
  premium_event {
    uuid id PK
    bigint seq
    text source_event_id
    uuid policy_id
    text policy_number
    text kind
    numeric amount
    date event_date
    text reason
    text status
    text resolved_by
    timestamptz resolved_at
    text resolution
    uuid corrects_event_id
  }
  policy ||--o{ policy_seller : "policy_id"
  premium_event ||--o{ premium_event : "corrects_event_id"
  policy ||--o{ premium_event : "policy_id"
```

## Payout: `payout`

Payment runs, statements and ledger entries.

| Table            | What it holds                                                                  |
| ---------------- | ------------------------------------------------------------------------------ |
| `commission_run` | One payment run. The person who approves it cannot be the one who prepared it. |
| `journal_entry`  | The balanced ledger entries for a paid run.                                    |
| `payment`        | What one producer is paid in a run, and any balance carried forward.           |

```mermaid
erDiagram
  commission_run {
    uuid id PK
    text frequency
    date period_end
    text status
    uuid prepared_by
    uuid approved_by
    date paid_on
    timestamptz created_at
  }
  journal_entry {
    uuid id PK
    uuid run_id
    text account
    numeric debit
    numeric credit
    date posted_on
    text memo
  }
  payment {
    uuid id PK
    uuid run_id
    uuid party_id
    numeric opening_balance
    numeric activity
    numeric paid
    numeric closing_balance
    text hold_reason
    text unusual
  }
  commission_run ||--o{ journal_entry : "run_id"
  commission_run ||--o{ payment : "run_id"
```

## Service: `service`

Questions and tasks.

| Table             | What it holds                                                        |
| ----------------- | -------------------------------------------------------------------- |
| `dispute`         | A question about a commission line and what the recalculation found. |
| `dispute_message` | The conversation: producer, assistant and operations.                |
| `message`         | Every email to a producer, with whether it was only simulated.       |
| `note`            | A note between colleagues on a producer, policy or application.      |
| `work_item`       | The in-basket. One open item per problem.                            |

```mermaid
erDiagram
  dispute {
    uuid id PK
    bigint number
    uuid party_id
    uuid line_id
    text status
    text finding
    numeric proposed_amount
    boolean reopened
    timestamptz created_at
  }
  dispute_message {
    uuid id PK
    bigint seq
    uuid dispute_id
    text author
    text author_name
    text body
    jsonb steps
    timestamptz created_at
  }
  message {
    uuid id PK
    uuid party_id
    text recipient
    text subject
    text body
    text once_key
    boolean simulated
    text sent_by
    timestamptz sent_at
  }
  note {
    uuid id PK
    text subject_type
    uuid subject_id
    text body
    text author
    timestamptz at
  }
  work_item {
    uuid id PK
    text type
    text title
    text detail
    text subject_type
    uuid subject_id
    numeric amount
    boolean blocks_producer
    date due_on
    text status
    uuid assignee_id
    text outcome
    timestamptz created_at
  }
  dispute ||--o{ dispute_message : "dispute_id"
```

## Configuration: `config`

Limits, change sets and the portal.

| Table            | What it holds                                                                     |
| ---------------- | --------------------------------------------------------------------------------- |
| `change_set`     | Configuration changes that are tested, put live and undone together.              |
| `job_run`        | Each day the daily checks ran, with the result. It stops a second run on one day. |
| `parameter`      | Limits the carrier has changed from the default.                                  |
| `portal_draft`   | Portal changes not published yet. Producers never see these.                      |
| `portal_version` | Every published version of the producer portal. The highest number is live.       |
| `saved_report`   | A report with its filters, under a name.                                          |

```mermaid
erDiagram
  change_set {
    uuid id PK
    bigint number
    text title
    text status
    jsonb changes
    jsonb effect
    jsonb undo
    boolean by_agent
    text prompt
    uuid created_by
    uuid released_by
    timestamptz created_at
    timestamptz released_at
  }
  job_run {
    text job PK
    date ran_on PK
    timestamptz finished_at
    jsonb result
  }
  parameter {
    text key PK
    jsonb value
  }
  portal_draft {
    jsonb settings
    text saved_by
    timestamptz saved_at
  }
  portal_version {
    uuid id PK
    integer number
    jsonb settings
    text published_by
    timestamptz published_at
  }
  saved_report {
    uuid id PK
    text name
    text report
    jsonb filters
    text created_by
    timestamptz created_at
  }
```

## Audit: `audit`

History.

| Table         | What it holds                                         |
| ------------- | ----------------------------------------------------- |
| `audit_event` | History. The database refuses to change or delete it. |

```mermaid
erDiagram
  audit_event {
    bigint id PK
    timestamptz at
    text actor
    text via
    text action
    text subject_type
    text subject_id
    text summary
    jsonb before
    jsonb after
  }
```

## Reporting: `reporting`

Ready-made views for reporting tools.

| Table               | What it holds                                                |
| ------------------- | ------------------------------------------------------------ |
| `advance_balance`   | Commission paid early and what is still owed on each policy. |
| `producer_earnings` | What each producer earned, by month, product line and kind.  |
