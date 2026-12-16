# K-OS by Krona.

Krona's own project management app: Spaces, Folders, Lists and Tasks with List, Board and Calendar views, in the Krona. design. Version 0.2 adds the server: sign-in, roles and private spaces, live updates between people, email notifications with a morning digest, and an importer for ClickUp.

| Folder | What it is |
| --- | --- |
| `apps/web` | React app. `npm run build` makes the browser-only demo; `npm run build:server` makes the app that talks to the API. |
| `apps/api` | NestJS API on PostgreSQL, with Socket.IO for live updates. Serves the web app too. |

## Krona's live instance

K-OS runs on the Hostinger VPS at https://os.krona.co.id, behind the Traefik project that serves Krona's other sites. Two Docker Manager projects:

- `k-os-builder` (deploy/hostinger/builder.yml) builds the `k-os:main` image on the VPS from this repo.
- `k-os` (deploy/hostinger/docker-compose.yml) runs the app, PostgreSQL 16 and a nightly backup to `/docker/k-os/backups` (kept 14 days).

To ship a new version: push to `main`, restart `k-os-builder` and wait for KOS-BUILD-OK in its logs, then set `DEPLOY_REV` in the `k-os` project's environment to the new commit id so the app container is recreated. Secrets (database password, setup code, SMTP) live only in that project's environment on the VPS.

## Run it on another server

This uses `docker-compose.standalone.yml`, which brings its own Caddy for HTTPS. Do not use it on the Hostinger VPS: Traefik already holds ports 80 and 443 there.

Needs a Linux server with Docker, and a domain such as `os.krona.co.id` pointing at it.

1. Copy `.env.example` to `.env` and fill in `DOMAIN`, a long `POSTGRES_PASSWORD`, and `SMTP_URL` (Brevo SMTP works: `smtps://LOGIN:SMTP_KEY@smtp-relay.brevo.com:465`).
2. `docker compose -f docker-compose.standalone.yml up -d --build`
3. Open `https://<your domain>`. The first visit asks you to create the workspace and the owner account.
4. Go to **People** and invite the team. Each person gets an email with a link to set their password. If email is not set up yet, copy the link shown on screen and send it yourself.
5. Go to **Import from ClickUp** to bring your work over (below).

Caddy in the compose file gets and renews the HTTPS certificate automatically. Data lives in the `pgdata` Docker volume.

**Backups.** Run nightly and keep copies off the server:

```bash
docker compose exec -T db pg_dump -U kos kos | gzip > kos-$(date +%F).sql.gz
```

Restore with `gunzip -c file.sql.gz | docker compose -f docker-compose.standalone.yml exec -T db psql -U kos kos`. Test a restore once before rollout.

## Moving from ClickUp

1. In ClickUp: avatar menu, **Settings**, **Apps**, copy your personal API token (starts with `pk_`).
2. In K-OS: **Import from ClickUp**, paste the token, choose the spaces, start. Leave archives in ClickUp.
3. What comes over: spaces, folders, lists, each level's statuses, custom fields (dropdown, text, number, money, date, checkbox, link, labels), tasks with subtasks, assignees, watchers, priority, dates, tags, checklists, and comments.
4. People are matched by email. Anyone not in K-OS yet is added as **invited**, so their assignments survive; invite them from **People**.
5. Running it again updates what was imported before, without duplicates. Use that for rehearsals and for a final sync on switch-over day.
6. ClickUp allows about 100 requests a minute on most plans, so a large space can take a while. The screen shows progress.

Private ClickUp spaces come in as private. Grant access with **Share and access** on the space.

For a server-side rehearsal without the browser: `CLICKUP_TOKEN=pk_... node apps/api/dist/importer/cli.js` lists the spaces, then add `--team <id> --space <id>`.

## Who can see what

| Role | Can |
| --- | --- |
| Owner | Everything, including changing owners |
| Admin | Everything except changing owners: people, spaces, imports |
| Member | Every space, folder and list that is not private, plus private ones shared with them |
| Guest | Only what is shared with them (for clients) |

Sharing levels per space, folder or list: Can view, Can comment, Can edit, Full access. A grant on a space covers what is inside it unless something inside is private. A private item needs its own grant. Owners and admins always see everything. The server checks every read, write and live update the same way.

## Client projects

**Client projects** in the sidebar is where BD hands a signed deal to the executing team.

1. BD (or management) starts a project from the signed quotation: client, period, kickoff date, executing lead, quote number, version and amount before VAT.
2. BD writes the brief (scope, deliverables, KPI targets, roles, what the client must provide, links), chooses the executing teams and their leads, then hands it over.
3. Each team lead confirms the handover. There is no reject: a lead who is short of people raises a resource gap. When every team has confirmed (or is marked not needed), the project is running.
4. The budget lines follow the COS blocks: team deployment, variable cost, fixed / operational cost, indirect roles. **Import COS** reads them from the COS spreadsheet (an uploaded .xlsx, or the Google Sheets link) and shows them to check before they are saved; it warns when the COS was made for a different revenue than the signed quotation. Lines can also be typed in. Someone submits; an owner or admin approves and the budget locks.
5. Owners and admins can still change a running project: edit the teams, unlock the budget, close or reopen it, or delete it (typing its name to confirm).

**Divisions** (owners and admins): put each person in their division. The BD lead picker lists Business Development, the executing lead picker lists Project Management and Account Management, and a kickoff team's lead picker lists that team's division. Guests can lead a team or a project and see that project, never its price.

Reading a Google Sheet link uses the Google account connected on the Google Drive page, with read-only access. If Drive was connected before this, an owner presses **Reconnect** there once (same Google account) to allow it.

| Who | Sees |
| --- | --- |
| Owners and admins | Every project, the quotation price and planned margin. Only they approve budgets and choose who sees money. |
| People on the money list (**Who sees money**: Finance, BD) | Every project, prices and margin. They can start projects. |
| A project's BD lead | That project, with its price. |
| Its executing lead and team leads | That project and its budget lines, never the price or margin. |
| Other members and guests | Nothing. |

Every change is kept in the project's History. Amounts are whole rupiah; "4.500.000" and "4,500,000" both read as 4,500,000.

## Notifications

- Inbox items, live, when someone assigns you, mentions you with `@Name`, comments on, changes the status of, or moves the due date of a task you watch.
- Emails right away for assignments and mentions.
- A morning email at 08:00 Jakarta time with what is due today, what is overdue, and unread updates.
- Each person turns the emails on or off from the settings button at the bottom of the sidebar.

## Develop

```bash
npm run install:all
npm run dev:api        # API on :3000, data in apps/api/data (embedded PGlite, no Postgres needed)
npm run dev:web        # web on :5173, proxies /api and /socket.io to :3000
npm test               # API tests (embedded database)
```

Run the tests against PostgreSQL with `TEST_DATABASE_URL=postgres://... npm --prefix apps/api test`. Change the schema in `apps/api/src/db/schema.ts`, then `npm --prefix apps/api run db:generate` to write a migration. Migrations run automatically on start.

`apps/web/src/types.ts` and `apps/api/src/domain/types.ts` must stay identical; `npm run check:types` checks it.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `pglite:./data` | `postgres://…` in production. `pglite:<folder>` or `pglite:memory` for development. |
| `APP_URL` | `http://localhost:3000` | Public address, used in email links. Use `https://` in production (it also makes cookies secure). |
| `PORT` | `3000` | |
| `SMTP_URL` | none | Without it, emails are logged instead of sent. |
| `MAIL_FROM` | `K-OS <no-reply@krona.co.id>` | |
| `APP_TZ` / `DIGEST_HOUR` | `Asia/Jakarta` / `8` | When the morning digest goes out. |
| `WEB_DIR` | `apps/web/dist-server` | The web build the API serves. |

## Changes from the build plan

- **Drizzle instead of Prisma.** Plain SQL migrations, no engine download, and the same code runs on PostgreSQL and on embedded PGlite for development and tests.
- **Own sessions instead of Better Auth.** Email and password with bcrypt, sessions stored as hashes in the database, invitation links, and login rate limiting. Google sign-in can be added later.
- **Jobs run inside the API process instead of Redis and BullMQ.** Right for one server and Krona's size. Move to Redis when running more than one API instance.
- **Task details stored as JSON columns** (assignees, tags, checklist, custom field values). Simple and fast for a team of about 50; normalise them if server-side filtering on custom fields is needed.
