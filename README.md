# Producer Management and Commissions System

Onboard insurance producers, know at any moment who may sell what and where, and pay everyone correctly. For carriers selling P&C, life, annuities and group. One installation serves many carriers, each fully separate.

## Try it

You need Node 22.18 or later. PostgreSQL comes with the project, so there is nothing else to install.

```sh
npm ci
npm run demo
```

Open http://localhost:4000 and choose an app. Then choose a person; the demo needs no password.

| App                 | Address                           | Who uses it            |
| ------------------- | --------------------------------- | ---------------------- |
| **Producer portal** | http://localhost:4000/portal/     | Producers and agencies |
| **Operations**      | http://localhost:4000/operations/ | The carrier            |

Operations people see two views in each app, at the top of the menu: **Configuration** to set it up, and **Production preview** to use it or see it as producers do.

Good first steps:

1. **Operations, as Grace Kim.** Open **Life heaped** to see the plan as a picture with a real calculation running through it. Change a rate, then use **Try it** to compare pay today and with your change.
2. **Ask AI**, in Operations. Type: _Raise Life level by 1 point for all levels from 2027-02-01; set the minimum payment to $50_. Watch it work the screens, see who is affected, go live, then undo.
3. **Portal, as Grace Kim.** Change the color, reorder the home page or add an onboarding question. The preview follows as you type. Publish when it is right.
4. **Portal, as Sam Rivera.** See the next payment, open a line to see how it was worked out, and question it.
5. **A producer record**, in Production preview. Open Priya Natarajan and go through the tabs. Under **Compliance**, open the simulator, let a Texas license lapse and see what follows.
6. **Onboarding.** Invite a producer, open their link, apply, and follow it on the application page.
7. **Payment run.** Prepare one as Grace, then approve and pay it as Alex. Grace cannot approve her own.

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

Under **Configuration, Connections**, make a key for your policy or billing system. It sends policies to `POST /api/v1/policies` and events to `POST /api/v1/events`, with the key as a bearer token. `/api/v1/openapi.json` describes both. CSV files go in under **Data, Import a file**.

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

A new carrier starts empty. In Operations, under Configuration, add products, plans and rates. Producers then apply at `/portal/apply/acme`.

Serve it over HTTPS. The sign-in cookie is not sent over plain HTTP in production.

Keep `FILE_KEY` safe and backed up apart from the database. Without it, stored documents cannot be opened.

NIPR, state filings, background screening, email and bank payments are **sample stand-ins** that send nothing. Real ones implement the interfaces in [`apps/api/src/ports/registry.ts`](apps/api/src/ports/registry.ts).

## AI

With `ANTHROPIC_API_KEY` set, a language model plans agent steps, understands questions and reads certificates. Without it, built-in rules cover the common requests. Either way, the AI never works out an amount or decides eligibility, and it acts only with the rights of the person using it. It can never release payments, change bank details, grant access or alter history.
