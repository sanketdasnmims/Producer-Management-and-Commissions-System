# Producer Management and Commissions System

Onboard insurance producers, know at any moment who may sell what and where, and pay everyone correctly. For carriers selling P&C, life, annuities and group. One installation serves many carriers, each fully separate.

## Try it

You need Node 22.18 or later. PostgreSQL comes with the project, so there is nothing else to install.

```sh
npm ci
npm run demo
```

Open http://localhost:4000. Choose **Producer portal** or **Operations** in the list, then open **Demo: sign in as a sample person**. The demo needs no password.

| App                 | Address                           | Who uses it            |
| ------------------- | --------------------------------- | ---------------------- |
| **Producer portal** | http://localhost:4000/portal/     | Producers and agencies |
| **Operations**      | http://localhost:4000/operations/ | The carrier            |

Operations opens on daily work. **Setup**, at the bottom of the menu, holds plans, rules and access. In the portal, operations people see **Set up** and **View as producer**.

Good first steps:

1. **Apply.** Open http://localhost:4000/portal/apply/northfield and use any NPN of 5 to 10 digits, such as 30030011.
2. **Review it**, in Operations as Grace Kim: Producers, Onboarding. Send it back for a correction, or approve it. The applicant then makes a sign-in.
3. **Tasks.** Open the held commission. It shows what stops it, and links to the form that fixes it.
4. **Hierarchy.** Drag a producer onto another agency, test the change, then sign in as Alex Morgan to put it live. Moves need two people.
5. **A producer record.** Under Actions, move policies to someone else or end the contract, and see what it affects first.
6. **State filings.** Choose **Appoint producers** with several states. Some go now, others wait for a first application.
7. **Ask AI**, in Operations. Type: _Raise Life level by 1 point for all levels from 2027-02-01_. Watch it work the screens. A colleague puts it live, because it changes pay.
8. **Portal, as Sam Rivera.** See the next payment, My contract, and where Sam can sell.
9. **Payment run.** Prepare one as Grace, then approve and pay it as Alex. Grace cannot approve her own.

New producers apply at `/portal/apply/northfield`. The last digit of the NPN picks the case: 7 has a background finding, 8 a regulatory action, 9 is unknown.

### Look at the database

While the demo runs, connect pgAdmin, DBeaver or `psql` to `postgres://pmc:pmc@127.0.0.1:5433/pmc`. [The data model](docs/DATA_MODEL.md) explains every table.

## How it is built

| Part                                 | What it does                                                  |
| ------------------------------------ | ------------------------------------------------------------- |
| [`packages/domain`](packages/domain) | Every rule that decides pay or eligibility, as pure functions |
| [`packages/ui`](packages/ui)         | Styles and screen parts both apps share                       |
| [`apps/api`](apps/api)               | Fastify API, PostgreSQL, AI                                   |
| [`apps/portal`](apps/portal)         | The producer portal                                           |
| [`apps/operations`](apps/operations) | The operations system                                         |

- [Architecture](docs/ARCHITECTURE.md), [decision records](docs/adr) and [data model](docs/DATA_MODEL.md)
- [What is built and what is not](docs/REQUIREMENTS_COVERAGE.md). Read this before planning a launch.

## Develop

```sh
DEMO_MODE=1 npm run dev   # API on 4000, portal on 5173/portal/, operations on 5174/operations/
npm run check             # format, lint, types, tests, build
```

`npm test` starts its own PostgreSQL. Set `TEST_DATABASE_URL` to use another server.

### Send data in

Under **Setup, Control, Connections**, make a key for your policy or billing system. It sends new applications to `POST /api/v1/applications`, policies to `POST /api/v1/policies` and events to `POST /api/v1/events`, with the key as a bearer token. `/api/v1/openapi.json` describes them. An application releases the appointment that waited for it. CSV files go in under **Data, Import a file**.

## Run it for real

```sh
cp .env.example .env      # then fill in the secrets
docker compose up --build
```

Add a carrier and its first operations person. The password is read from the environment, so it stays out of your command history.

```sh
docker compose exec -e ADMIN_PASSWORD app node apps/api/dist/cli/create-carrier.js \
  --slug acme --name "Acme Life" --admin "Pat Lee" --email pat@acme.com
```

Add more people the same way. A payment run needs two operations people. For a producer or agency, add `--npn` to link the sign-in to their record. Add `--sensitive` for someone in operations who may open W-9s, voided checks and background findings.

```sh
docker compose exec -e USER_PASSWORD app node apps/api/dist/cli/add-user.js \
  --slug acme --name "Nina Patel" --email nina@acme.com
```

A new carrier starts empty. In Operations, under Setup, add products, plans and rates. Producers then apply at `/portal/apply/acme`.

To let people use their work account, open Operations, Setup, Sign-in. Save the details from your IT team, test it with your own account, then switch it on. It works with any OpenID Connect provider. Once it is on, operations people can no longer use a password, unless you allow it there.

Everyone who signs in with a password adds an authenticator app the first time. Five wrong tries lock an account for 15 minutes. Send people to `/?carrier=acme` to show the carrier's name on the sign-in page.

Serve it over HTTPS. The sign-in cookie is not sent over plain HTTP in production.

Keep `FILE_KEY` safe and backed up apart from the database. Without it, stored documents cannot be opened.

NIPR, state filings, background screening, email and bank payments are **sample stand-ins** that send nothing. Real ones implement the interfaces in [`apps/api/src/ports/registry.ts`](apps/api/src/ports/registry.ts).

## AI

To connect an AI service, open Operations, **Setup > Control > AI**, choose Claude, DeepSeek or Qwen, and paste a key from that service. It is tried first and kept sealed. With DeepSeek or Qwen, no document leaves the server ([ADR-010](docs/adr/010-choice-of-ai-service.md)). `ANTHROPIC_API_KEY` on the server does the same for every carrier without a key of its own. Without a key, built-in rules cover the common requests, and photos, scans and PDFs are read inside the server, so no file leaves it.

**Ask AI** has three parts:

- **Ask.** With an AI service, any question about producers, policies, pay or open work. It looks up the records with the rights of the person asking, and every figure it writes must be in them. Producers can only ask about their own.
- **Do a task.** Finds why a piece of work is stuck, prepares each step and waits for a person to approve it. Works with or without an AI service.
- **Settings.** Plans a settings change from plain words and works the screens while you watch.

**Priorities** ranks everything that waits by urgency, money and difficulty, by fixed rules.

The AI never decides eligibility and acts only with the rights of the person using it. It can never release payments, change bank details, grant access or alter history. A change it makes to pay always waits for a second person. See [ADR-009](docs/adr/009-claude-reads-a-person-acts.md) for what is sent to the service and what the checks do not catch.
