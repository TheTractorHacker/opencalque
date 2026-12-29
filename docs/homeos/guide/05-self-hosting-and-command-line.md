# Self-hosting and the command line

You do not need anything on this page to use HomeOS Planner. It is for people who are comfortable
typing commands and want one of these:

- a small server at home that keeps your project files, with accounts and old versions, and serves the
  editor in a browser;
- a copy of your Home Assistant history in a CSV file;
- to check, export or convert drawings without opening the app.

These tools are **not part of the Windows or Linux download**. They run from a copy of the source code.

What was tried: everything below was run on Linux with Node 24. Nothing on this page was tried on
Windows or macOS, and the Docker setup has not been run at all. The commands use a Linux shell (bash).

## Get the source code (once)

1. Install [Node](https://nodejs.org) (version 24 is what was tried), Git and pnpm 9.
2. Download the source and install what it needs:

   ```bash
   git clone https://github.com/TheTractorHacker/opencalque.git
   cd opencalque
   pnpm install
   ```

3. If you want the server to offer the editor in the browser, build it:

   ```bash
   pnpm build:web
   ```

The download step was tried. `pnpm install` and `pnpm build:web` were not run while writing this guide:
the tests below used a source folder that was already installed and built.

Run every command below from the `opencalque` folder.

## Start the server

1. Choose a password of at least 12 characters for the first account. A user name may hold lower-case
   letters, digits, `.`, `_` and `-`.
2. Start the server. Enter the lines **one at a time**, and type the password when the second line waits
   for it (nothing is shown):

   ```bash
   export HOMEOS_ADMIN_USER=owner
   read -rs HOMEOS_ADMIN_PASSWORD && export HOMEOS_ADMIN_PASSWORD
   HOMEOS_DATA="$HOME/homeos-data" node --experimental-strip-types packages/homeos/src/node/server.ts
   ```

3. It prints `HomeOS server on http://127.0.0.1:8787, data in ...`. Leave the terminal open. **Ctrl+C**
   stops the server.
4. The next time, the account already exists, so only the last line is needed.
   Run `unset HOMEOS_ADMIN_PASSWORD` to remove the password from your shell.

Without an account and without the two variables, the server refuses to start and says so.

## Sign in

1. Open `http://localhost:8787` in a browser on the same computer.
2. Type the **User name** and **Password**, then click **Sign in**.

![The HomeOS sign in page with User name, Password and a Sign in button](images/server/sign-in.png)

A wrong name or password gives the same message, so it does not tell which one was wrong. After five
failures for one name you are told to wait ("Too many attempts"); the wait is 15 minutes according to
the server's settings.

![The sign in page showing Wrong user name or password](images/server/sign-in-wrong.png)

The first account is the **server owner** and is admin of the first workspace, `home`. A workspace is a
separate set of files, for example one per property.

![The HomeOS files page of a new server, with no files in the home workspace](images/server/file-list-empty.png)

## Upload, download and old versions

1. Under the workspace, click **Choose File** (your browser may word it differently) and pick a file.
2. Click **Upload**.

![The files page listing lake-house.opencalque with its size, date and 2 versions](images/server/file-list.png)

- Click the file name to download the newest version.
- Uploading a changed file with the same name adds a version. The newest 50 are kept.
- Click **version(s)** to see the list of versions. It is shown as raw data (numbers such as `000001`,
  sizes and dates), not as a page. To get an old one, add its number to the address:
  `http://localhost:8787/api/workspaces/home/files/lake-house.opencalque/versions/000001`.
- There are no buttons to delete, rename or restore a file. See [the commands below](#jobs-that-need-commands).

Accepted files end in `.opencalque`, `.opencad`, `.json` or `.csv`. The name may hold only plain
letters, digits, spaces, `.`, `_` and `-`. A copy your computer named `house (2).opencalque` is
refused until you rename it, and so is a name with accented letters.

![An upload refused because the file name has parentheses](images/server/upload-refused.png)

## Use the editor from the server

The editor **does not open or save files on the server**. The round trip is:

1. On the files page, click the file name to download it.
2. Click **Open the editor**.
3. In the editor, close the welcome window, then choose **File > Open…** (**Ctrl+O**) and pick the
   downloaded file.

   ![The editor served by the server with the downloaded house plan open](images/server/editor-opened.png)

4. Work on it, then choose **File > Save** or **File > Save as…**. The file is saved on your computer.

   ![The File menu with Open, Save and Save as](images/server/editor-file-menu.png)

5. Go back to `http://localhost:8787` and upload the saved file under the same name.

Your browser decides where a saved file goes and whether it asks first. The editor cannot be opened
without signing in. The server does not provide the offline copy of the editor.

The editor keeps unsaved work and settings in the browser, not on the server, and signing out does not
clear them (from the server's own notes; not tested here). Do not share one browser profile between
people.

## Back up

- **One workspace:** click **Download a backup** on the files page (admins only). You get
  `home-backup.json`, holding the files and their versions, not the accounts.
- **Everything:** stop the server and copy the data folder:

  ```bash
  cp -a "$HOME/homeos-data" "$HOME/homeos-data-backup"
  ```

  Use a folder name that does not exist yet; otherwise the copy lands inside the old one.

  A server started on such a copy accepted the same account and password.

Putting a workspace backup back needs a command (below). It **replaces** all the workspace's files.

## Jobs that need commands

Adding people, workspaces, deleting and restoring have no web page. Use `curl` while the server runs.

1. Sign in and keep the session in a file. Enter the lines **one at a time**, and type the password when
   `read -rs PW` waits for it (nothing is shown). The answer is `{"user":"owner"}`. This simple form does not work for a password containing `"` or `\`.

   ```bash
   H='Origin: http://localhost:8787'
   URL=http://localhost:8787
   read -rs PW
   printf '{"username":"owner","password":"%s"}' "$PW" | curl -c cookies.txt -H "$H" -H 'Content-Type: application/json' -d @- $URL/login
   J='Content-Type: application/json'
   ```

2. Run what you need. Commands that change something must send the `Origin` line (`-H "$H"`), with the
   same address you use for the server.

   Upload a file (here the example house that comes with the source):

   ```bash
   curl -b cookies.txt -H "$H" -T examples/house.opencalque $URL/api/workspaces/home/files/house.opencalque
   ```

   List files and versions:

   ```bash
   curl -b cookies.txt $URL/api/workspaces/home/files
   curl -b cookies.txt $URL/api/workspaces/home/files/house.opencalque/versions
   ```

   Make an old version the current one again:

   ```bash
   curl -b cookies.txt -H "$H" -X POST $URL/api/workspaces/home/files/house.opencalque/versions/000001/restore
   ```

   Delete a file:

   ```bash
   curl -b cookies.txt -H "$H" -X DELETE $URL/api/workspaces/home/files/house.opencalque
   ```

   Create an account (server owner only) and give it access. Roles are `viewer` (read), `editor` (also
   save and delete) and `admin` (also members, backup and restore):

   ```bash
   curl -b cookies.txt -H "$H" -H "$J" -d '{"username":"sam","password":"change-me-please-now"}' $URL/api/users
   curl -b cookies.txt -H "$H" -H "$J" -X PUT -d '{"role":"viewer"}' $URL/api/workspaces/home/members/sam
   ```

   Remove an account (the owner cannot be removed):

   ```bash
   curl -b cookies.txt -H "$H" -X DELETE $URL/api/users/sam
   ```

   Add a workspace:

   ```bash
   curl -b cookies.txt -H "$H" -H "$J" -d '{"name":"cabin"}' $URL/api/workspaces
   ```

   Back up and restore a workspace:

   ```bash
   curl -b cookies.txt -o home-backup.json $URL/api/workspaces/home/backup
   curl -b cookies.txt -H "$H" -H "$J" --data-binary @home-backup.json $URL/api/workspaces/home/restore
   ```

When you are done, remove the file that holds your session: `rm cookies.txt`.

To change your own password, send `{"current":"...","password":"..."}` to `$URL/api/password` in the
same way. There is no password recovery and no self-registration.

**Getting back a deleted file** is done by hand. It is in the data folder under `trash/`, in a folder
ending in `-file-home`. Copy the folder inside it (named after the file) into `workspaces/home/`; it
then shows in the list again. The same `trash/` folder holds what a restore replaced.

## Settings

Set these before the start command.

| Variable | What it does | Default |
| --- | --- | --- |
| `HOMEOS_HOST`, `HOMEOS_PORT` | where it listens | `127.0.0.1`, `8787` |
| `HOMEOS_DATA` | data folder | `homeos-data` in the current folder |
| `HOMEOS_WEB` | built editor | `apps/web/dist` |
| `HOMEOS_ORIGIN` | the addresses people use, comma separated | the address asked for |
| `HOMEOS_SECURE` | `1` when behind HTTPS | `0` |
| `HOMEOS_TRUST_PROXY` | `1` to take the visitor's address from your proxy | `0` |

**Using it from other devices:** the server speaks plain HTTP and by default answers only the computer
it runs on. To reach it from elsewhere, put an HTTPS reverse proxy in front, set
`HOMEOS_ORIGIN=https://your.name` and `HOMEOS_SECURE=1`, have the proxy pass the `Host` header unchanged
and allow large uploads. With those settings the server refused other names and marked its cookie
secure, but **no real proxy or certificate was tried**. Do not expose the server to the internet on the
strength of this guide.

## Docker (not tried)

Docker was not available, so these commands have **not been run**. They come from `deploy/homeos`:

```bash
export HOMEOS_ADMIN_USER=owner
read -rs HOMEOS_ADMIN_PASSWORD && export HOMEOS_ADMIN_PASSWORD
docker compose -f deploy/homeos/compose.yaml up -d --build
```

The compose file publishes `http://localhost:8787` and keeps data in a Docker volume. After the first
start, `unset HOMEOS_ADMIN_PASSWORD` and run the `up` command again. More in
[deploy/homeos/README.md](../../../deploy/homeos/README.md).

## Copy Home Assistant history to a CSV file

This command only reads from Home Assistant. It was tried **only against a stand-in server that imitates
Home Assistant, never a real one**. Check the first results against what Home Assistant shows.

1. In Home Assistant, make a long-lived access token, preferably for an account with as few rights as
   possible.
2. Put it in the `HA_TOKEN` variable (it is refused on the command line):

   ```bash
   read -rs HA_TOKEN && export HA_TOKEN
   ```

3. Test the connection, then list what you can copy:

   ```bash
   pnpm exec tsx packages/homeos/src/node/ha-sync.ts --url http://homeassistant.local:8123 --test
   pnpm exec tsx packages/homeos/src/node/ha-sync.ts --url http://homeassistant.local:8123 --list
   ```

4. Copy the history of one or more entities:

   ```bash
   pnpm exec tsx packages/homeos/src/node/ha-sync.ts --url http://homeassistant.local:8123 --entity sensor.example_power --out "$HOME/history.csv"
   ```

The file has the columns `entity_id,timestamp,value,unit,data_kind,source`. Running the same command
again adds only new records; it remembers where it stopped in `history.csv.state.json`. The first run
reads the last 10 days; `--since` sets another start for a new entity. Plain `http` is accepted for home
network addresses; for a public address use `https`. Add `--help` to see every option.

It does not run on a schedule by itself.

## EnergyPlus and OpenFOAM

There is **no command for these**. The files `energyplus-run.ts` and `openfoam-run.ts` in the source are
building blocks for programmers: running them does nothing. EnergyPlus is run from the desktop app
(HomeOS planner, **Simulation** tab). For OpenFOAM, the Simulation tab gives you a case to download and
run yourself. Neither was tried for this page.

## Work on drawings from the command line

Give file names from the `opencalque` folder, or full paths. A name relative to a subfolder is not found.

| Command | What it does |
| --- | --- |
| `pnpm opencalque --help` | lists every command |
| `pnpm opencalque --version` | prints the version |
| `pnpm opencalque new plan.opencalque "Lake house"` | creates an empty drawing; will not replace one unless you add `--force` |
| `pnpm opencalque validate examples/house.opencalque` | checks the file can be read |
| `pnpm opencalque describe examples/house.opencalque` | summary of pages, layers and objects |
| `pnpm opencalque check examples/house.opencalque` | lists drawing mistakes (`[]` means none found) |
| `pnpm opencalque quantities examples/house.opencalque` | room areas, walls, doors, objects |
| `pnpm opencalque svg examples/house.opencalque --out house.svg` | picture as SVG |
| `pnpm opencalque png examples/house.opencalque --size 1400 --out house.png` | picture as PNG |
| `pnpm opencalque pdf examples/house.opencalque --out house.pdf` | the sheets as PDF |
| `pnpm opencalque dxf examples/house.opencalque --out house.dxf` | for other CAD programs |
| `pnpm opencalque import from-dxf.opencalque house.dxf` | brings a DXF in as a page |
| `pnpm opencalque sheet electrical plan.opencalque` | adds a sheet for a trade **to that file**, and may move objects to other layers |
| `pnpm opencalque apply plan.opencalque changes.json` | applies a list of edits and saves |

To try `sheet` and `apply` safely, work on a copy:

```bash
cp examples/house.opencalque plan.opencalque
pnpm opencalque sheet electrical plan.opencalque
pnpm opencalque new studio.opencalque
pnpm opencalque apply studio.opencalque examples/studio.ops.json
```

This is the PNG made from the example house:

![PNG export of the example house plan with rooms, areas and a title block](images/server/cli-png-export.png)

There are also `schema` and `guide`, which describe the file format, and `mcp`, which lets an AI agent
work on a drawing. For `mcp`, only the first connection message was tried.

## Limits

- The editor does not open or save on the server. You download and upload by hand.
- The web page only signs in, uploads, downloads, lists versions, backs up and signs out. It cannot
  delete, restore, rename, or manage people or workspaces.
- A workspace cannot be deleted or renamed, and there is no password recovery.
- File names with parentheses or accented letters are refused.
- An uploaded drawing is only checked for its general shape, not that it opens correctly.
- Per the server's settings (not tested): 50 MB a file, 1000 files and 256 MB a workspace.
- Files on the server's disk are not encrypted. Restarting the server signs everyone out.
- Run only one server on a data folder.
- Docker, a reverse proxy with HTTPS, Windows, macOS and a real Home Assistant were not tried.
- The command line draws and checks plans; it has no commands for HomeOS cable schedules, device lists
  or estimates.
