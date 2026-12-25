# Status service

Checks every Chubby Club service each minute and serves [status.chubbyclub.com](https://status.chubbyclub.com). It is one Cloudflare Worker, so it stays up when Vercel, where most of our sites run, does not. The design and the reasons are in [CLUB-12204](../docs/design/CLUB-12204.md).

## How it works

- `src/services.ts` lists the services, their addresses and their order on the page.
- Every minute `src/check.ts` asks each one for its address and expects a 200 within ten seconds. A failed check is tried once more. If half the services fail at once, it also asks two unrelated networks, so a fault in our own connection is never shown as an outage.
- `src/engine.ts` decides what that means: down after two bad runs in a row, back after two good ones, slow after three runs over five seconds.
- `src/keeper.ts` stores it in one Durable Object. `src/view.ts` and `src/page.ts` turn it into the pages, which are whole HTML and work without a script. `public/status.js` keeps an open page current.

| Address            | What it is                                                                     |
| ------------------ | ------------------------------------------------------------------------------ |
| `/`                | The answer now, each service with 90 days of history, recent outages           |
| `/services/<id>`   | One service: response times, day by day, its outages                           |
| `/history`         | Past outages and notices                                                       |
| `/incidents/<n>`   | One outage from start to finish                                                |
| `/api/status.json` | The same as data, for any site to read                                         |
| `/api/health`      | 200 while checks are running, 503 when none has run for five minutes: watch it |
| `/feed.xml`        | An Atom feed of outages                                                        |

## Telling people something (staff)

Open an issue from one of the [two forms](https://github.com/Chubby-Club/status/issues/new/choose):

- **Planned work**: a start and an end in Pacific time and the services it touches. It shows on the page in advance, and problems with those services in that time do not count as outages.
- **Notice**: a message about a problem. Its title becomes the page's headline until you close the issue.

It is usually on the page in a minute or two. GitHub runs the workflow that sends it, so it takes longer when GitHub's queue is busy: check the page. Outages themselves never wait for GitHub. Comments become updates; closing the issue ends it. If something needs correcting, a comment on the issue says what. Only people who can write to this repository can post. The forms need the labels `maintenance` and `notice` to exist; without them the `Status notices` workflow fails and says so.

## Adding or changing a service

Edit `src/services.ts`, and the list in both forms in `.github/ISSUE_TEMPLATE` (a test compares them). An `id` is part of public addresses and of the stored history, so never change one.

## Working on it

Needs Node 26.

```bash
npm install
npm run preview     # every state of the page with made-up data, at http://localhost:4321/?scene=down
npm run dev         # the real Worker, locally
npm run typecheck
npm test
npm run test:pages  # real browsers; the setup is at the top of scripts/page-check.mjs
```

## Deploying

A merge to `master` deploys through the `Status service` workflow and then waits for a check to run. It needs, in the repository's settings:

- the secret `CLOUDFLARE_API_TOKEN` in the `cloudflare` environment, which only `master` can use. Create it under [Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens) with the scope **Specified Workers**, only `chubby-status`, and the role **Editor**. It can then change nothing else in the account. That is why the page's address is not in `wrangler.jsonc`: it is attached to the Worker in Cloudflare (Workers, `chubby-status`, Domains), and moving it is done there, signed in;
- the variables `CLOUDFLARE_ACCOUNT_ID` and `DEPLOY_STATUS_SERVICE` (`true` turns the deploy on).

Without them, someone signed in to Cloudflare runs `npx wrangler login` once and then `npm run deploy` from `master`.

To go back to the version before, run `npx wrangler rollback`. The results live in the Durable Object and survive a deploy or a rollback.

## When something is wrong

- **"We can't confirm right now"**: no check has run for five minutes. Look at the Worker's logs in Cloudflare (Workers & Pages, `chubby-status`, Observability): each run logs one `checked` line with what failed.
- **A service shows as down but opens for you**: the same log line gives the reason (`timeout`, `network` or `http-<code>`). A 403 or 429 usually means the site's bot protection is stopping our check, which calls itself `ChubbyClubStatus`.
