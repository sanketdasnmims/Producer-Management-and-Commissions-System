# Producer Management and Commissions System

Onboard insurance producers, know at any moment who may sell what and where, and pay everyone correctly. For carriers selling P&C, life, annuities and group. One installation serves many carriers, each fully separate.

## Try it

You need Node 22.18 or later. There is no database to install.

```sh
npm ci
npm run demo
```

Open http://localhost:4000 and choose a person. Two fictional carriers come with two years of sales, payment runs, disputes and applications.

Good first steps:

1. **Grace Kim**, plan administrator. Press **Ask AI** and type: _Raise Life level by 1 point for all levels from 2026-11-01; set the minimum payment to $50_. Watch the agent work the screens, see who it affects, go live, then undo it.
2. **Sam Rivera**, producer. See the next payment, open any line to see how it was worked out, and question it.
3. **Alex, Nina, then Felix.** Alex prepares a payment run, Nina approves it, Felix pays it. No one can approve a run they prepared.
4. **Apply as a new producer** at `/apply/northfield`. The last digit of the NPN picks the case: 7 has a background finding, 8 a regulatory action, 9 is unknown.

## How it is built

| Part                                 | What it does                                                  |
| ------------------------------------ | ------------------------------------------------------------- |
| [`packages/domain`](packages/domain) | Every rule that decides pay or eligibility, as pure functions |
| [`apps/api`](apps/api)               | Fastify API, PostgreSQL, AI                                   |
| [`apps/web`](apps/web)               | React portals for producers and carriers, settings, agent     |

- [Architecture](docs/ARCHITECTURE.md) and [decision records](docs/adr)
- [What is built and what is not](docs/REQUIREMENTS_COVERAGE.md). Read this before planning a launch.

## Develop

```sh
DEMO_MODE=1 npm run dev   # API on 4000, web on 5173, both reload
npm run check             # format, lint, types, tests, build
```

`npm test` uses an in-process PostgreSQL. Set `TEST_DATABASE_URL` to use a server, as CI does.

## Run it for real

```sh
cp .env.example .env      # then fill in the secrets
docker compose up --build
```

Add a carrier and its first administrator. The password is read from the environment, so it stays out of your command history.

```sh
docker compose exec -e ADMIN_PASSWORD app node apps/api/dist/cli/create-carrier.js \
  --slug acme --name "Acme Life" --admin "Pat Lee" --email pat@acme.com
```

Add more people the same way. A payment run needs three: an analyst, a manager and Finance. Give a producer their NPN to link their sign-in to their record.

```sh
docker compose exec -e USER_PASSWORD app node apps/api/dist/cli/add-user.js \
  --slug acme --name "Nina Patel" --email nina@acme.com --roles COMMISSION_MANAGER
```

A new carrier starts empty. In **Settings**, add products, plans and rates. Producers then apply at `/apply/acme`.

Serve it over HTTPS. The sign-in cookie is not sent over plain HTTP in production.

NIPR, background screening and bank payments are **sample stand-ins** that send nothing. Real ones implement the interfaces in [`apps/api/src/ports/registry.ts`](apps/api/src/ports/registry.ts).

## AI

With `ANTHROPIC_API_KEY` set, a language model plans agent steps, understands questions and reads certificates. Without it, built-in rules cover the common requests. Either way, the AI never works out an amount or decides eligibility, and it acts only with the rights of the person using it. It can never release payments, change bank details, grant access or alter history.
