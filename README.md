# Chubby Club status

The service behind [status.chubbyclub.com](https://status.chubbyclub.com). It checks every Chubby Club service each minute and shows what is working, 90 days of history and past outages.

- **Post planned work or a notice** (staff): open an issue from one of the [two forms](https://github.com/Chubby-Club/status/issues/new/choose).
- **Report a problem**: open a blank issue. Issues here are public, so leave out personal details.
- **Change or run the service**: [service/README.md](./service/README.md).
- **Why it is built this way**: [CLUB-12204](./docs/design/CLUB-12204.md). It replaced Upptime on 2026-12-24.

The [Maintenance guard](./.github/workflows/maintenance-guard.yml) workflow closes any issue that has the `maintenance` or `notice` label but whose author cannot write to this repository.

## Where things live

| Path                      | What it is                                                        |
| ------------------------- | ----------------------------------------------------------------- |
| `service/`                | The Cloudflare Worker: checks, storage, pages, tests              |
| `.github/ISSUE_TEMPLATE/` | The two staff forms                                               |
| `.github/workflows/`      | `service.yml` tests and deploys, `notices.yml` sends the notices  |
| `governance/`, `scripts/` | Shared Chubby Club tooling, installed from the hub: do not edit   |
