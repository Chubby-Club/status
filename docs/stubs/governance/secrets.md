# Secrets — Doppler System of Record (stub)

> **This is a stub.** The hub mirrors every critical secret into a recoverable
> system-of-record (Doppler) alongside the runtime consumer, and
> uses dedicated rotation scripts for coupled secrets. The specific project/config, secret
> names, and scripts are hub-specific and are NOT copied here. Read the
> authoritative version live from the hub integration docs (the `docs_url` field of the hub's integration manifest).

## The transferable principle

- When you create or rotate a critical secret, land the value in BOTH the runtime
  consumer (your hosting platform's env store) AND a recoverable
  Doppler project/config, in the same authorized operation. Many platforms store env vars
  write-only — if the only copy is there, recovery means rotation.
- Never pass a secret via argv when stdin works (argv leaks via the process
  table).
- Require an exact consumer project/config/variable mapping; unknown inputs block.
- No password-manager fallback, sign-in prompt, `op` loader or private env mount.
- Stored copies are not runtime acceptance; existing rollout holds remain binding.
- A satellite NEVER receives the hub's own secrets, service-role key, or DB
  credentials. It authenticates as a first-party client through the documented
  token-issuance flow and holds only its own short-lived, scoped credential.
- Always redeploy the affected runtime after rotating (env changes apply on the
  next deployment), then verify with a smoke test.

## Using secrets (read path)

- **Identity:** each person signs in once per machine with `doppler login --scope /`.
  Agents act through their person's login; an agent never signs in itself and never
  uses a shared token.
- **Run with Doppler:** `doppler run --no-fallback -p <project> -c <dev|stg|prd> -- <command>`.
  Values go only into that process; `--no-fallback` stops the CLI from saving an
  encrypted snapshot on disk. Name the project and config explicitly in scripts.
- **Names, not values:** list with `doppler secrets --only-names -p <project> -c <config>`.
  Never print values (`doppler secrets` without `--only-names`, `doppler secrets get`,
  `doppler secrets download`, `doppler configure get token`) or write them to files.
  Keep no `.env` copy of a secret unless the repo documents a temporary exception.
- **Visibility:** values people and agents read are Masked. A personal login can't read
  Restricted values, so `doppler run` fails for everyone on a config that has one.
  Restricted belongs only in configs read solely by a sync or service token.
- **Access follows Doppler roles.** If Doppler has no login or denies a read, stop and ask
  your person: the person signs in, and an Owner grants access. Do not fall back to a
  password manager, `op` or an env file.
- **Authority is unchanged:** Doppler changes who can read credentials, not who may
  deploy, migrate or rotate. Follow the repo's normal process; coordinator holds apply.

## Templated baseline — fill in YOUR secrets

```md
- Doppler project/config: <explicit consumer scope, never an implicit Hub default>
- Critical secrets list: <fill in>
- Rotation script(s): <fill in>
```
