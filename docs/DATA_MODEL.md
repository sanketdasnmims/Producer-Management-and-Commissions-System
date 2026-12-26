# Data model

The PostgreSQL database behind both apps. Tables are grouped into schemas by business area. The files in [`apps/api/src/db/migrations`](../apps/api/src/db/migrations) create it, and the app runs them when it starts.

## Look at it yourself

Start the demo with `npm run demo`, then connect with pgAdmin, DBeaver or `psql`:

```
postgres://pmc:pmc@127.0.0.1:5433/pmc
```

That server listens on your computer only. The user owns the tables, so it sees every carrier. The app itself works as `pmc_app`, which sees one.

## Changing it, and going back

Each migration runs once, when the app starts. The last six can be taken back, newest first, with the files in [`undo`](../apps/api/src/db/migrations/undo). Stop the app, make a backup, then run:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/src/db/migrations/undo/013_finding_details.sql
```

- **013** removes the details of screening findings.
- **014** removes the status of outside services. Emails still waiting to be sent look sent afterwards.
- **015** removes workflows, their open steps, payment holds and tax treatment.
- **016** removes vesting, profit programs, loans and guarantees. It stops if a loan or guarantee is in the ledger.
- **017** removes extra contacts, birth dates, policy service details, the course list, hours by type, approval conditions and updates sent to the registry.
- **018** removes goals, dashboards and reports people built, and the schedule and sharing of saved reports.
- **019** removes the check on signatures in another name, and who may have a restricted task. Earlier contracts stay marked as replaced.
- **020** removes the Claude keys carriers added on screen. The assistants go back to built-in rules.
- **021** removes DeepSeek and Qwen keys and the choice of model. Claude keys stay.
- **012** removes pay splits, bonus schedules, age and amount rates and insurance companies. It refuses once pay was divided, a bonus was paid by schedule or a rate depends on age or amount.
- **011** removes single sign-on settings and sealed tax IDs.
- **010** keeps pictures of signatures as other files and forgets initials.
- **009** removes selling approvals, background answers, level names, saved lists and second-step sign-in. It refuses once a policy was moved or a contract ended, because going back would change who is paid.
- **008** removes documents, notes and messages. It refuses once an event was repaired or an advance was written off.

After a new migration, start the demo and run `npm run docs:data-model` to update this page.

## Rules the database enforces

- **Carriers are separate.** Every business table has `tenant_id` and a row-level security policy.
- **Paid amounts never change.** A trigger refuses to alter the amount on a commission line. A correction is a new line.
- **History cannot be edited or deleted**, by anyone.
- **Two people per payment run.** The person who approves cannot be the person who prepared.
- **Two people per change to a debt.** Whoever asks to change a recovery cannot approve it.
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

| Table            | What it holds                                                                          |
| ---------------- | -------------------------------------------------------------------------------------- |
| `ai_connection`  | The carrier's own key for a language model. Without a row, built-in rules do the work. |
| `api_key`        | A key another system uses to send policies and premium. Only a hash is kept.           |
| `app_user`       | Someone who signs in: a producer or agency, or an operations person.                   |
| `password_reset` | Links to choose a new password. Each works once and only a hash is kept.               |
| `session`        | Open sign-ins. Only a hash of each token is kept.                                      |
| `single_sign_on` | How a carrier's own people sign in with their work account, by OpenID Connect.         |
| `tenant`         | An insurance carrier. Every other business row belongs to one.                         |

```mermaid
erDiagram
  ai_connection {
    bytea api_key
    text key_ending
    text added_by
    timestamptz added_at
    text problem
    timestamptz problem_at
    text provider
    text model
    text region
    text workspace
  }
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
    integer failed_tries
    timestamptz locked_until
    bytea second_step
    boolean second_step_on
    bigint second_step_last
    text sso_subject
  }
  password_reset {
    text token_hash PK
    uuid user_id
    timestamptz expires_at
  }
  session {
    text token_hash PK
    uuid user_id
    timestamptz expires_at
  }
  single_sign_on {
    text label
    text issuer
    text client_id
    bytea client_secret
    boolean required_for_operations
    boolean is_on
    timestamptz tested_at
    text tested_by
  }
  tenant {
    uuid id PK
    text slug
    text name
    text brand_color
    boolean uses_sample_data
  }
  app_user ||--o{ password_reset : "user_id"
  app_user ||--o{ session : "user_id"
```

## Producer: `producer`

Who sells, and everything that clears them to sell.

| Table                   | What it holds                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `appointment`           | The carrier appointing a producer in a state. Ending one never deletes it.                           |
| `appointment_filing`    | One request to a state: appoint, renew or end. Each keeps its status, fee and tries.                 |
| `approval_condition`    | What an approved producer still has to finish. After the last day they cannot sell until it is done. |
| `contract`              | Commission level and advance terms, by date. A change adds a row.                                    |
| `credential_check`      | Latest background, sanctions and errors and omissions result per producer.                           |
| `document`              | A file about a producer, encrypted. Its kind decides who may open it.                                |
| `education_credit`      | Continuing education hours, by state.                                                                |
| `goal`                  | What a producer wants to sell in a year. It is optional and changes no pay.                          |
| `hierarchy_link`        | Who is above whom, by date and product line. A move adds a row.                                      |
| `invitation`            | A private link that starts an application. Only a hash of it is kept.                                |
| `license`               | A state license and the line of authority it covers, as last seen at NIPR.                           |
| `onboarding_answer`     | Answers to the questions the carrier added to its own application.                                   |
| `onboarding_case`       | One application, from NPN to approval.                                                               |
| `onboarding_disclosure` | Yes or no answers to the background questions, with what the applicant explained.                    |
| `party`                 | A producer, agency or marketing organization. A person or a business, with one NPN.                  |
| `party_contact`         | More emails, phones and addresses. The main ones stay on the producer.                               |
| `payment_method`        | A bank account by its last four digits and the bank's own reference. Never the full number.          |
| `registry_update`       | Contact details a producer asked us to pass on to the states, and whether they went.                 |
| `selling_authority`     | The states and lines the carrier approved a producer to sell. A license alone is never enough.       |
| `simulated_registry`    | What the license and state simulator answers for one NPN. Demo only.                                 |
| `training_record`       | Courses completed. Counts only once verified.                                                        |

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
    uuid entity_id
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
    uuid entity_id
    boolean unsure
  }
  approval_condition {
    uuid id PK
    uuid case_id
    uuid party_id
    text step
    text label
    date due_on
    text set_by
    timestamptz met_at
  }
  contract {
    uuid id PK
    uuid party_id
    text level
    integer advance_months
    numeric recovery_pct
    date effective_from
    date effective_to
    numeric advance_cap
    integer advance_cap_months
    jsonb vesting
    boolean vesting_lost_for_cause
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
    date notice_on
    jsonb findings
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
    jsonb reading
  }
  education_credit {
    uuid id PK
    uuid party_id
    text state
    text course
    text provider
    numeric hours
    date completed_on
    text source
    text kind
  }
  goal {
    uuid id PK
    uuid party_id
    integer year
    text measure
    numeric target
    text set_by
    timestamptz set_at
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
    jsonb terms
    uuid agency_id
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
    text principal_name
    text principal_npn
    jsonb found
    timestamptz details_at
    jsonb terms
    text resume_hash
    jsonb corrections
    text signature_kind
    text initials
    text invited_name
    timestamptz name_confirmed_at
    text signature_note
    text signature_review
  }
  onboarding_disclosure {
    uuid case_id PK
    text question_key PK
    text question
    boolean answer
    text explanation
    jsonb details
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
    date ended_on
    text ended_reason
    boolean ended_for_cause
    date renewals_end_on
    text mailing_address
    bytea tax_id
    text tax_id_last4
    text tax_treatment
    numeric vested_pct
    date birth_date
  }
  party_contact {
    uuid id PK
    uuid party_id
    text kind
    text label
    text value
    text added_by
    timestamptz added_at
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
    boolean is_main
    text confirmed_by
  }
  registry_update {
    uuid id PK
    uuid party_id
    jsonb contact
    text status
    text reference
    text asked_by
    timestamptz asked_at
    timestamptz sent_at
  }
  selling_authority {
    uuid id PK
    uuid party_id
    text state
    text product_line
    text status
    text reason
    text asked_by
    timestamptz asked_at
    text decided_by
    timestamptz decided_at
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
    text source
  }
  party ||--o{ appointment : "party_id"
  appointment ||--o{ appointment_filing : "appointment_id"
  party ||--o{ appointment_filing : "party_id"
  onboarding_case ||--o{ approval_condition : "case_id"
  party ||--o{ approval_condition : "party_id"
  party ||--o{ contract : "party_id"
  party ||--o{ credential_check : "party_id"
  party ||--o{ document : "party_id"
  party ||--o{ education_credit : "party_id"
  party ||--o{ goal : "party_id"
  party ||--o{ hierarchy_link : "lower_id"
  party ||--o{ hierarchy_link : "upper_id"
  party ||--o{ invitation : "agency_id"
  onboarding_case ||--o{ invitation : "case_id"
  party ||--o{ license : "party_id"
  onboarding_case ||--o{ onboarding_answer : "case_id"
  party ||--o{ onboarding_case : "party_id"
  onboarding_case ||--o{ onboarding_disclosure : "case_id"
  party ||--o{ party_contact : "party_id"
  party ||--o{ payment_method : "party_id"
  party ||--o{ registry_update : "party_id"
  party ||--o{ selling_authority : "party_id"
  party ||--o{ training_record : "party_id"
```

## Catalog: `catalog`

Products and the rules around them.

| Table                | What it holds                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `compensation_limit` | The most that may be paid on a sale, where law or the product sets it.                     |
| `course`             | Courses producers can take, who gives them, and where to start.                            |
| `legal_entity`       | An insurance company of the carrier. A state appoints a producer to one company at a time. |
| `product`            | What the carrier sells, and what happens to commission when a policy ends early.           |
| `state_rule`         | When each state needs an appointment, and the days allowed to file.                        |
| `training_rule`      | Courses needed before selling a line, in one state or all.                                 |

```mermaid
erDiagram
  compensation_limit {
    text product_line PK
    text state PK
    numeric limit_pct
  }
  course {
    uuid id PK
    text name
    text kind
    text provider
    numeric hours
    text_list states
    text_list lines
    text link
    date effective_from
    date effective_to
  }
  legal_entity {
    uuid id PK
    text code
    text name
    text naic
  }
  product {
    uuid id PK
    text code
    text name
    text product_line
    text line_of_authority
    integer term_months
    jsonb chargeback_rule
    integer advance_months
    uuid entity_id
  }
  state_rule {
    text state PK
    text appointment_rule
    integer filing_days
    numeric appointment_fee
    numeric renewal_fee
    integer education_hours
    integer education_months
    jsonb education_kinds
  }
  training_rule {
    uuid id PK
    text product_line
    text state
    text course
  }
  legal_entity ||--o{ product : "entity_id"
```

## Compensation: `compensation`

Plans, rates, bonuses, and the commission ledger.

| Table                 | What it holds                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `advance_account`     | Commission paid early on a policy, and how much of it is still owed.                                        |
| `commission_line`     | The ledger. One row per amount earned, repaid or corrected, with the steps behind it. Amounts never change. |
| `commission_plan`     | How a commission is worked out: the method, what it is paid on, and any tiers.                              |
| `commission_rate`     | Rates by plan, level, state, product and policy year, with start and end dates.                             |
| `incentive_exception` | A result a person asked to change, and the second person who agreed.                                        |
| `incentive_payout`    | What a bonus program has paid each producer so far.                                                         |
| `incentive_program`   | Bonus programs with levels and the targets for each.                                                        |
| `level`               | The name each commission level is shown under. The carrier can rename them.                                 |
| `pay_agreement`       | A loan to a producer, or a guaranteed amount for each payment. What is owed is the sum of its lines.        |
| `plan_assignment`     | The plan that pays a producer for a product line, by date. A sale can name another.                         |
| `profit_program`      | Contingent commission or a share of profit for agencies, for one period.                                    |
| `profit_result`       | Premium and losses of one agency in a profit program. Once paid it never changes.                           |
| `recovery_request`    | A change to how an advance is recovered. A second person approves it before it counts.                      |
| `scenario`            | A past period worked out again under other terms, with its result. Live plans are untouched.                |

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
    numeric per_run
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
    uuid agreement_id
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
    numeric advance_cap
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
    integer age_from
    integer age_to
    numeric amount_from
    numeric amount_to
  }
  incentive_exception {
    uuid id PK
    uuid program_id
    uuid party_id
    text kind
    text value
    text reason
    text status
    uuid asked_by
    uuid decided_by
    timestamptz created_at
  }
  incentive_payout {
    uuid id PK
    uuid program_id
    uuid party_id
    date through
    text level
    numeric amount
    boolean is_final
  }
  incentive_program {
    uuid id PK
    text name
    text product_line
    date period_start
    date period_end
    jsonb levels
    date finalized_on
    text pay_schedule
    integer final_after_days
    jsonb filters
    date paid_through
  }
  level {
    text code PK
    text name
  }
  pay_agreement {
    uuid id PK
    uuid party_id
    text kind
    numeric amount
    numeric per_run
    boolean recoverable
    numeric most_owed
    date starts_on
    date ends_on
    text reason
    text status
    uuid asked_by
    timestamptz asked_at
    uuid decided_by
  }
  plan_assignment {
    uuid id PK
    uuid party_id
    text product_line
    text plan_code
    date effective_from
    date effective_to
  }
  profit_program {
    uuid id PK
    text name
    date period_start
    date period_end
    jsonb rules
  }
  profit_result {
    uuid id PK
    uuid program_id
    uuid party_id
    numeric earned_premium
    numeric prior_premium
    numeric incurred_losses
    numeric carried_loss
    uuid entered_by
    timestamptz entered_at
    uuid line_id
    uuid approved_by
  }
  recovery_request {
    uuid id PK
    uuid account_id
    jsonb change
    text reason
    uuid asked_by
    timestamptz asked_at
    text status
    uuid decided_by
    timestamptz decided_at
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
  pay_agreement ||--o{ commission_line : "agreement_id"
  commission_line ||--o{ commission_line : "corrects_id"
  commission_plan ||--o{ commission_rate : "plan_code"
  incentive_program ||--o{ incentive_exception : "program_id"
  incentive_program ||--o{ incentive_payout : "program_id"
  commission_plan ||--o{ plan_assignment : "plan_code"
  commission_line ||--o{ profit_result : "line_id"
  profit_program ||--o{ profit_result : "program_id"
  advance_account ||--o{ recovery_request : "account_id"
```

## Sales: `sales`

Policies and the events that earn commission.

| Table             | What it holds                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `policy`          | A policy sold, with its premium and dates.                                                      |
| `policy_seller`   | Who sold it, their share, and the plan that pays them. Shares total 100.                        |
| `policy_transfer` | A policy moved to another producer from a date. Commission before that date stays where it was. |
| `premium_event`   | Something that can pay: issued, premium collected, employees enrolled, account value, or ended. |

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
    integer insured_age
    numeric face_amount
    uuid servicing_id
    text premium_mode
    text paid_by
  }
  policy_seller {
    uuid policy_id PK
    uuid party_id PK
    text plan_code
    numeric premium_pct
    numeric credit_pct
    text_list ineligible_because
  }
  policy_transfer {
    uuid id PK
    uuid policy_id
    uuid seller_id
    uuid from_id
    uuid to_id
    date effective_from
    text_list ineligible_because
    text reason
    text moved_by
    timestamptz moved_at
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
  policy ||--o{ policy_transfer : "policy_id"
  premium_event ||--o{ premium_event : "corrects_event_id"
  policy ||--o{ premium_event : "policy_id"
```

## Payout: `payout`

Payment runs, statements and ledger entries.

| Table            | What it holds                                                                          |
| ---------------- | -------------------------------------------------------------------------------------- |
| `commission_run` | One payment run. The person who approves it cannot be the one who prepared it.         |
| `hold_rule`      | When a payment waits, by the carrier's own rules. Checked each time a run is prepared. |
| `journal_entry`  | The balanced ledger entries for a paid run.                                            |
| `pay_split`      | How a producer's pay is divided between accounts, from a date.                         |
| `payment`        | What one producer is paid in a run, and any balance carried forward.                   |
| `payment_part`   | The part of one payment that goes to one account.                                      |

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
  hold_rule {
    uuid id PK
    text code
    text kind
    numeric value
    text_list states
    text_list levels
    text reason
    boolean is_on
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
  pay_split {
    uuid id PK
    uuid party_id
    date effective_from
    jsonb rules
    text made_by
    date made_on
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
    numeric withheld
  }
  payment_part {
    uuid id PK
    uuid payment_id
    uuid method_id
    numeric amount
  }
  commission_run ||--o{ journal_entry : "run_id"
  commission_run ||--o{ payment : "run_id"
  payment ||--o{ payment_part : "payment_id"
```

## Service: `service`

Questions and tasks.

| Table             | What it holds                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `dispute`         | A question about a commission line and what the recalculation found.                          |
| `dispute_message` | The conversation: producer, assistant and operations.                                         |
| `message`         | Every email to a producer, with whether it was only simulated.                                |
| `note`            | A note between colleagues on a producer, policy or application.                               |
| `outside_service` | When each outside service last answered and what went wrong. Holds no carrier data.           |
| `work_item`       | The in-basket. One open item per problem.                                                     |
| `workflow`        | Steps a carrier wants done when something happens, such as an approval or a new bank account. |
| `workflow_run`    | One time a workflow was started for one producer.                                             |
| `workflow_task`   | One step of a running workflow: waiting, open, done, or not needed and why.                   |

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
    text status
    integer tries
  }
  note {
    uuid id PK
    text subject_type
    uuid subject_id
    text body
    text author
    timestamptz at
  }
  outside_service {
    text key PK
    timestamptz last_success_at
    timestamptz last_failure_at
    text last_problem
    integer failures_in_a_row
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
    boolean restricted
  }
  workflow {
    uuid id PK
    jsonb draft
    text draft_by
    timestamptz tested_at
    jsonb live
    integer version
    boolean is_on
    timestamptz created_at
  }
  workflow_run {
    uuid id PK
    uuid workflow_id
    uuid party_id
    jsonb definition
    integer version
    timestamptz started_at
    timestamptz finished_at
  }
  workflow_task {
    uuid id PK
    uuid run_id
    text step_key
    integer position
    text status
    date due_on
    text note
    text done_by
    timestamptz done_at
  }
  dispute ||--o{ dispute_message : "dispute_id"
  workflow ||--o{ workflow_run : "workflow_id"
  workflow_run ||--o{ workflow_task : "run_id"
```

## Configuration: `config`

Limits, change sets and the portal.

| Table            | What it holds                                                                     |
| ---------------- | --------------------------------------------------------------------------------- |
| `change_set`     | Configuration changes that are tested, put live and undone together.              |
| `dashboard`      | Saved reports shown together on one page, in the order someone chose.             |
| `job_run`        | Each day the daily checks ran, with the result. It stops a second run on one day. |
| `parameter`      | Limits the carrier has changed from the default.                                  |
| `portal_draft`   | Portal changes not published yet. Producers never see these.                      |
| `portal_version` | Every published version of the producer portal. The highest number is live.       |
| `saved_report`   | A report with its filters, under a name.                                          |
| `saved_view`     | A list with its filters, under a name, for one person or everyone.                |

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
  dashboard {
    uuid id PK
    text name
    uuid owner_id
    boolean shared
    jsonb tiles
    timestamptz created_at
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
    uuid owner_id
    jsonb layout
    text period
    boolean shared
    text schedule
    uuid_list send_to
    date last_sent_on
  }
  saved_view {
    uuid id PK
    text name
    text path
    uuid owner_id
    boolean shared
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
