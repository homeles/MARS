# MARS: dashboard for GitHub Enterprise Importer migrations

**M**igration **A**nalysis & **R**eporting **S**ystem tracks every repository migration you run with [GitHub Enterprise Importer](https://docs.github.com/en/migrations/using-github-enterprise-importer) (GEI) across all the organizations in a GitHub Enterprise Cloud account. It shows which migrations failed and why, keeps each migration's log after GitHub deletes its copy, and reports success rates by organization.

[![CI](https://github.com/homeles/MARS/actions/workflows/ci.yml/badge.svg)](https://github.com/homeles/MARS/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The MARS migrations dashboard, showing 420 migrations across 7 organizations with counts per status](docs/images/dashboard.png)

## Why MARS

GEI migrations are spread across organizations, and GitHub has no single page that lists them. The `gh gei` CLI reports one migration at a time. The migration log, which explains every warning, is a download link that [expires 24 hours after the migration finishes](https://docs.github.com/en/migrations/using-github-enterprise-importer/completing-your-migration-with-github-enterprise-importer/accessing-your-migration-logs-for-github-enterprise-importer).

When a migration wave moves hundreds of repositories, you need answers such as these:

- Which migrations failed last night, and what was the error?
- Which repositories finished with warnings, and what did GEI skip?
- What is the success rate per organization, and what are the most common failure reasons?

MARS syncs the migration history of every organization into its own database, so you can answer these questions from one page.

## Features

### Every migration in one table

- Sync the migrations of all organizations in an enterprise, or only the ones you select.
- Filter by status with the summary cards, by organization, or with a search that matches repository names, organizations, and failure reasons.
- See failures and warning counts inline. Open any migration for its source, destination, IDs, and log.
- Export the full list to CSV.
- Run the sync on a schedule (cron), and follow its progress live.

### Migration logs that don't expire

<img src="docs/images/migration-log-failed.png" alt="The migration log of a failed migration: the errors, the warnings, the failed phase, and the full log" width="600">

For every finished migration, MARS gets the GEI log, saves it, and shows it on the migration's page:

- Errors and warnings at the top, so you see what went wrong first.
- How long each phase took (Git source migration, extraction, transformation, and import), with the real run time from the log.
- The full log, with a filter for warnings or errors, a search box, and a download button.

MARS reads the log from one of two places:

1. **The GitHub API.** Each sync downloads the log of every recently finished migration while GitHub's 24-hour link still works.
2. **The "Migration Log" issue** that GEI opens in the destination repository. MARS reads this issue when the link has expired, so migrations that finished before you installed MARS get their logs too. MARS checks the migration ID in the log, so the log of another migration of the same repository is never shown.

When MARS can't find a log, it shows the reason, for example "Issues are turned off in acme/api, so GitHub didn't create a Migration Log issue there".

<details>
<summary>The log of a successful migration, with warnings and phase timings</summary>

<img src="docs/images/migration-log.png" alt="The migration log of a successful migration with 4 warnings and 4 completed phases" width="600">

</details>

### Reports

![The reports page: migrations started per week by outcome, success rate, results per organization, and top failure reasons](docs/images/reports.png)

- Success rate, median duration, and average warnings for a time range: 30 days, 90 days, 12 months, or all time.
- Migrations started per week, split by outcome.
- Results per organization, the most common failure reasons, and the share of each source (GitHub, Azure DevOps, Bitbucket Server).

## Get started

MARS runs as three containers: a React UI, a Node.js API, and MongoDB.

### Before you start

You need the following:

- [Docker](https://docs.docker.com/get-docker/) with Docker Compose.
- The slug of your enterprise account on GitHub.com: the `acme` part of `https://github.com/enterprises/acme`.
- A **personal access token (classic)**. GEI does not support fine-grained tokens. The token needs these scopes:

  | Your role in the destination organizations | Scopes |
  |---|---|
  | Organization owner | `repo`, `admin:org`, `workflow`, `read:enterprise` |
  | [Migrator role](https://docs.github.com/en/migrations/using-github-enterprise-importer/migrating-between-github-products/managing-access-for-a-migration-between-github-products#about-the-migrator-role) | `repo`, `read:org`, `workflow`, `read:enterprise` |

  These are the scopes GitHub [requires to read migrations and download migration logs](https://docs.github.com/en/migrations/using-github-enterprise-importer/migrating-between-github-products/managing-access-for-a-migration-between-github-products#required-scopes-for-personal-access-tokens), plus `read:enterprise` to list the enterprise's organizations. If an organization uses SAML single sign-on, [authorize the token for that organization](https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-saml-single-sign-on/authorizing-a-personal-access-token-for-use-with-saml-single-sign-on).

### Run MARS

1. Clone the repository:

   ```bash
   git clone https://github.com/homeles/MARS.git
   cd MARS
   ```

2. Create the configuration file from the example:

   ```bash
   cp .env.example .env
   ```

3. In `.env`, set your token and your enterprise slug:

   ```bash
   GITHUB_TOKEN=ghp_your_token
   GITHUB_ENTERPRISE_NAME=acme
   ```

4. Start the containers:

   ```bash
   docker compose up -d --build
   ```

5. Open http://localhost:3001.

### Sync your migrations

1. Go to **Settings**.
2. Click **Check access**. MARS lists the organizations in your enterprise and marks the ones whose migrations your token can read.
3. Select the organizations to track.
4. Click **Sync N selected**. MARS shows the progress of each organization while the sync runs.
5. To keep the data current, turn on **Sync on a schedule** and pick a frequency.

## Security

> [!WARNING]
> Run MARS only on a network you trust. MARS has no login. Anyone who can open the UI can see your migration data. The UI also receives the GitHub token from `.env` to call the API, so anyone who opens the UI can read the token. Do not expose MARS to the internet.

MARS uses GitHub's signed log link only on the server, to download the log. It does not store the link, and it never sends your token to the storage host that serves the log.

## Configuration

Set these values in `.env`:

| Variable | Description |
|---|---|
| `GITHUB_TOKEN` | Personal access token (classic). See [Before you start](#before-you-start) for the scopes. |
| `GITHUB_ENTERPRISE_NAME` | Slug of the enterprise account whose organizations MARS syncs. |
| `PORT` | Port of the API server inside its container. Default: `4000`. |
| `MONGO_URI` | MongoDB connection string. Default: `mongodb://mongo:27017/github-migrations`. |

To open the UI from another machine, browse to `http://<host>:3001`. The UI sends its API calls to its own address, and the UI container forwards `/graphql` and `/api` to the API container. To use an API at a different address, set `VITE_API_URL` for the client, for example `http://mars.example.internal:4000`.

## API

The API server has a GraphQL endpoint at `/graphql`. These queries are the most useful for scripts:

| Query | Returns |
|---|---|
| `allMigrations(states, organizationName, search, page, pageSize, orderBy)` | Synced migrations, with counts per status. |
| `migration(id)` | One migration. |
| `migrationLog(migrationId, refresh)` | The GEI log of a migration, with its warnings, errors, phases, and run time. |
| `enterpriseStats(enterpriseName)` | Totals and the average duration. |

For the full schema, see [`server/src/schema/typeDefs.ts`](server/src/schema/typeDefs.ts).

The REST endpoint `GET /api/migrations/export/csv` returns all migrations as CSV.

## Develop

For local development without Docker, you need Node.js 22.15 or later (24 LTS recommended) and a MongoDB instance.

```bash
# API server on http://localhost:4000
cd server
npm install
npm run dev

# UI on http://localhost:3000 (in a second terminal)
cd client
npm install
npm run dev
```

The server tests run against a real MongoDB:

```bash
docker run -d --name mars-test-mongo -p 27018:27017 mongo:7
cd server
MONGODB_TEST_URI=mongodb://localhost:27018 npm test
```

The stack is React, Vite, Tailwind CSS, and Apollo Client on the UI side, and Express, Apollo Server, and Mongoose on the API side.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), then open an issue or a pull request.

## License

[MIT](LICENSE)
