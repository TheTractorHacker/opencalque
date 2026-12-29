# HomeOS server (optional, self-hosted)

Accounts, one workspace per property, project files with version history, and the web editor behind a
login. The server is one file (`packages/homeos/src/node/server.ts`) that uses Node built-ins only.

**The editor does not open or save on the server by itself.** Download a file from the list page, open
it in the editor, save, and upload it again.

## Run

With Docker, from the repository's root:

```sh
export HOMEOS_ADMIN_USER=owner
read -rs HOMEOS_ADMIN_PASSWORD && export HOMEOS_ADMIN_PASSWORD   # 12 characters or more
docker compose -f deploy/homeos/compose.yaml up -d --build
```

Open http://localhost:8787. Once the first account exists, `unset HOMEOS_ADMIN_PASSWORD` and run
`up -d` again so that it does not stay in the container's environment.

Without Docker (Node 22.6 or later): `pnpm build:web`, then from the repository's root

```sh
HOMEOS_ADMIN_USER=owner HOMEOS_ADMIN_PASSWORD=... node --experimental-strip-types packages/homeos/src/node/server.ts
```

It listens on 127.0.0.1:8787 and keeps its data in `./homeos-data`.

| Variable | Meaning | Default |
| --- | --- | --- |
| `HOMEOS_HOST`, `HOMEOS_PORT` | where it listens | `127.0.0.1`, `8787` |
| `HOMEOS_DATA` | data directory | `homeos-data` |
| `HOMEOS_WEB` | built editor | `apps/web/dist` |
| `HOMEOS_ORIGIN` | the addresses people use, comma separated | the `Host` asked |
| `HOMEOS_SECURE` | `1` behind TLS: `Secure` cookies, HSTS | `0` |
| `HOMEOS_TRUST_PROXY` | `1`: client address from `X-Forwarded-For` | `0` |
| `HOMEOS_ADMIN_USER`, `HOMEOS_ADMIN_PASSWORD` | first account, only when there is none | |

## Beyond this machine

The server speaks plain HTTP. Put a TLS reverse proxy in front, set `HOMEOS_ORIGIN=https://your.name`
and `HOMEOS_SECURE=1`, and have the proxy pass `Host` unchanged and allow bodies as large as a backup.
Set `HOMEOS_TRUST_PROXY=1` only if the proxy sets `X-Forwarded-For` and nothing else can reach the port,
otherwise all clients share one login limit: behind a proxy, or Docker's port forwarding, twenty wrong
passwords from anyone then keep everyone out for a quarter of an hour.

## Accounts and roles

The first account is the server owner: the only one who creates accounts and workspaces, and admin of
the workspaces it creates (`home` is made at first start). Roles per workspace: `viewer` reads,
`editor` also saves and deletes, `admin` also manages members, backup and restore. There is no
self-registration and no password recovery.

The list page signs in, lists, uploads, downloads and backs up. Everything else is the JSON API, which
needs the session cookie and, for writes, an `Origin` header naming the server:

```
POST   /login {username,password}            POST /logout
GET    /api/me                               POST /api/password {current,password}
POST   /api/users {username,password}        DELETE /api/users/:user
POST   /api/workspaces {name}
GET    /api/workspaces/:ws/members           PUT|DELETE /api/workspaces/:ws/members/:user {role}
GET    /api/workspaces/:ws/files             GET|PUT|DELETE /api/workspaces/:ws/files/:name
GET    .../files/:name/versions[/:id]        POST .../files/:name/versions/:id/restore
GET    /api/workspaces/:ws/backup            POST /api/workspaces/:ws/restore  (body: a backup)
```

```sh
H='Origin: http://localhost:8787'
curl -c jar -H "$H" -H 'Content-Type: application/json' -d '{"username":"owner","password":"..."}' http://localhost:8787/login
curl -b jar -H "$H" -T plan.opencalque http://localhost:8787/api/workspaces/home/files/plan.opencalque
```

Files are `.opencalque` (or the former `.opencad`), `.json` or `.csv`. Send `If-Match: <ETag>` with a save to refuse overwriting a
newer one. A file is checked for its shape only, not fully validated as a drawing.

## Limits and data

- 50 MB a file, 50 versions of each (oldest dropped), 1000 files and 256 MB a workspace, 384 MB a backup.
- A restore replaces the workspace's files. What it replaced, and deleted files, are in `trash/` under
  the data directory (the last 20 of each kind per workspace); getting one back is done by hand (a deleted
  file is at `trash/<time>-<id>-file-<workspace>/<name>/`, its versions numbered inside). Trash
  does not count against the workspace's limit.
- A workspace backup holds files and their versions, not accounts. To back up everything, stop the
  server and copy the data directory (`docker compose -f deploy/homeos/compose.yaml cp homeos:/data ./backup`).
- A backup keeps when each version was saved, and a restore puts those dates back.
- The editor keeps unsaved work and its settings in the browser, not on the server: signing out does
  not clear them, so do not share one browser profile between accounts.
- Data is not encrypted on disk. Sessions are in memory: a restart signs everyone out. They end after
  8 hours unused or 7 days.
- Run one server process per data directory.
