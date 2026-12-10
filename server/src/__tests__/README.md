# Server tests

Characterization tests for the MARS server.

## Running them

Tests need a real MongoDB. The quickest way:

```bash
docker run -d --name mars-test-mongo -p 127.0.0.1:27018:27017 mongo:7
cd server
npm ci
MONGODB_TEST_URI=mongodb://localhost:27018 npm test
npm run typecheck   # typechecks src/ and the tests (tsconfig.test.json)
```

Requires Node.js 22.15+ (see `engines` in `server/package.json`). Tests run on
Vitest 5. Test helpers are excluded from `npm run build`, so nothing under
`__tests__/` ships in `dist/`.

`MONGODB_TEST_URI` defaults to `mongodb://localhost:27018`. Each run uses its
own database (`mars_test_<pid>`) and drops it afterwards, so it will not touch
development data. CI starts an equivalent `mongo:7` service container and runs
the suite on Node 22 and 24.

The tests never call GitHub. `syncMigrations.test.ts` spies on `axios.post`
through `githubMock.ts`, which answers the two GraphQL queries a sync makes
(`getOrganizations`, `getOrgMigrations`) using the public GEI schema's field
shapes.

We deliberately avoid `mongodb-memory-server`: it downloads a `mongod` binary at
run time, which fails on hosts without AVX (5.0+ aborts with `SIGILL`) and on
hosts without OpenSSL 1.1 (4.x cannot resolve `libcrypto.so.1.1`). A container
works anywhere Docker does.

## What "characterization" means here

These tests pin **what MARS does today**, not what it ought to do. Their job is
to make behavioural change *visible* during the V2 work: if a refactor alters an
output, a test fails and we decide, deliberately, whether that change is an
improvement.

Several tests therefore assert behaviour that is arguably wrong. Those are
labelled `CHARACTERIZATION:` with an explanation. Known issues pinned so far:

| Area | Pinned behaviour |
| --- | --- |
| `duration` | Measured as `now - createdAt` *at sync time*, so it records polling lag rather than migration time, and inflates `averageDuration`. |
| `allMigrations` search | The term is interpolated into `$regex` unescaped: metacharacters are interpreted and a malformed pattern such as `(` throws. |
| `allMigrations` pagination | `pageSize: -1` against an empty collection yields `totalPages`/`currentPage` of `NaN`. Through GraphQL, `Int!` cannot serialize `NaN`, so the whole field errors on an empty install. |
| `syncMigrations` duration | A migration first seen as `SUCCEEDED` gets `duration = sync time - createdAt`, so the value grows with the polling interval. The watcher (checks every 60 s) and the migration log's real run time narrow this, but the initial value is still an upper bound. |
| `syncMigrations` errors | An org whose query fails is reported in `progress[].error`, but the `SyncHistory` is still `completed` and the error is not persisted. |
| CSV export | Fields are quoted, so an embedded newline stays inside its quoted field (valid RFC 4180). Line-based parsers such as `split('\n')` still break the record across physical lines. Values starting with `=`, `+`, `-` or `@` are not neutralized (CSV formula injection). |
| `formatDate` | Numeric epoch timestamps are *not* parsed; they are echoed back as strings. ISO-looking strings are returned unnormalised. |

Fixed since: `syncMigrations` re-sync used to refresh `warningsCount` and `failureReason` only when `state` changed (fixed with the watcher; see `syncMigrations.test.ts`).

**Do not "fix" a failing test to make a change pass.** Change it deliberately,
and call the behavioural change out in the pull request.

## Why `src/pubsub.ts` exists

`index.ts` calls `startServer()` at module load, so importing any resolver used
to open a MongoDB connection and an HTTP/WebSocket listener as a side effect —
which made the server tier untestable. The shared `PubSub` instance and its
channel constants now live in `src/pubsub.ts`; `index.ts` re-exports them, so
existing imports keep working.

## Regression guards

`syncMigrations.test.ts` drives both subscription resolvers
(`syncProgressUpdated`, `syncHistoryUpdated`) end to end. They broke silently
before #16 because `graphql-subscriptions` v3 renamed `asyncIterator()` to
`asyncIterableIterator()` and the old calls sat behind `@ts-ignore`. Reverting
that fix makes 3 tests fail with `pubsub.asyncIterator is not a function`.

