# Tapboard

Tapboard is a self-hosted taproom display for one homebrewing household. It shows what is on tap, detects pours from keg-scale and flow-meter telemetry, forecasts when each keg runs out, syncs recipes from Brewfather or imports them from recipe files, gives recipe-based flavor guidance, and raises health incidents that can be sent to Home Assistant or any webhook. It can read sensors from an MQTT broker and send its state there. It runs as one Node 24 process with SQLite: `/` is the public dashboard and `/admin` is the PIN-protected Admin. Pages need JavaScript. Home Assistant, Brewfather, an MQTT broker, and every destination are optional.

## Quick start

You need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose 2.24 or later. In a terminal (bash):

1. Make a folder and download the Compose file of the newest release:

   ```bash
   mkdir tapboard && cd tapboard
   curl -fL -o compose.yaml https://github.com/joe-cole1/tapboard/releases/latest/download/compose.production.example.yaml
   ```

2. Create the key that encrypts the passwords of your connections. Keep a copy of `.env` somewhere safe:

   ```bash
   (umask 077 && set -C && printf 'TAPBOARD_SECRET_KEY=%s\n' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n=')" > .env)
   ```

3. Start Tapboard:

   ```bash
   docker compose up -d --wait
   ```

4. Choose the four-digit Admin PIN. Type it and press Enter; it stays hidden:

   ```bash
   IFS= read -r -s TAPBOARD_NEW_PIN; printf '\n'
   printf '%s\n' "$TAPBOARD_NEW_PIN" | docker compose exec -T tapboard node src/operator/reset-pin.ts
   unset TAPBOARD_NEW_PIN
   ```

Open http://127.0.0.1:3005 on the same computer, and sign in at http://127.0.0.1:3005/admin.

**To open it from your phone or a tablet**, add the computer's own network address to `.env` and run `docker compose up -d` again. Then use exactly that address everywhere, or Admin sign-in fails:

```dotenv
TAPBOARD_PUBLISH_ADDRESS=192.168.1.50
TAPBOARD_EXTERNAL_ORIGIN=http://192.168.1.50:3005
```

To try Tapboard without hardware, sign in, open **Admin → Sandbox**, and turn on **Enable simulation** (see [Simulation](docs/operations.md#built-in-simulation)). The dashboard's **Settings** link always leads to Admin, even with no taps or with integrations offline.

[Operations](docs/operations.md#deploy-with-compose) shows how to update, back up, go back, and use HTTPS. To run Tapboard from its source code instead, see [Development](docs/development.md).

## Configuration

Tapboard reads environment variables only:

| Variable                         | Default                                                 | Purpose                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `TAPBOARD_HOST`                  | `127.0.0.1`                                             | Listen address                                                                                                                           |
| `TAPBOARD_PORT`                  | `3000`                                                  | Listen port                                                                                                                              |
| `TAPBOARD_DATABASE_PATH`         | `data/tapboard-v2.sqlite3` (from the working directory) | SQLite file; its directory is created when needed                                                                                        |
| `TAPBOARD_EXTERNAL_ORIGIN`       | unset                                                   | The exact `http`/`https` origin browsers use. Admin sign-in and changes are accepted only from this origin.                              |
| `TAPBOARD_TRUSTED_PROXIES`       | unset                                                   | Comma-separated exact addresses of reverse proxies whose `X-Forwarded-For` names the visitor, so wrong PINs are counted for each visitor |
| `TAPBOARD_SECRET_KEY`            | unset                                                   | Canonical 32-byte base64url key that encrypts integration credentials                                                                    |
| `TAPBOARD_SESSION_INACTIVITY_MS` | `2592000000` (30 days)                                  | Admin session inactivity limit, until a policy is saved in System                                                                        |
| `TAPBOARD_SESSION_ABSOLUTE_MS`   | `31536000000` (365 days)                                | Admin session absolute limit, until a policy is saved in System                                                                          |
| `TAPBOARD_SHUTDOWN_GRACE_MS`     | `5000`                                                  | How long shutdown waits for open requests                                                                                                |

With Compose, put them in `.env`; [`.env.example`](.env.example) shows which are required, recommended and optional. The Compose file sets the listen address, port and database path itself, requires `TAPBOARD_SECRET_KEY`, and adds `TAPBOARD_PUBLISH_ADDRESS` and `TAPBOARD_PUBLISH_PORT` for the address and port on your computer. [Operations](docs/operations.md) also lists a few older names it accepts.

The Admin PIN is exactly four ASCII digits; there is no default PIN and no browser reset. `TAPBOARD_SECRET_KEY` is independent of the PIN. Without it, or with the wrong key, stored integration credentials are unavailable but Tapboard keeps working and keeps the encrypted rows. Never put the PIN or key in a command argument, log, or browser field.

## Operator commands

Each command reads secrets only from stdin and prints only safe metadata. In a container, run it with `docker compose exec -T tapboard`; restoring needs Tapboard stopped.

| Command                                                         | Purpose                                                                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node src/operator/reset-pin.ts`                                | Set or reset the Admin PIN from one stdin line; revokes every session                                                                                      |
| `node src/operator/rotate-secret-key.ts`                        | Re-encrypt every stored credential, reading the old key and then the new key from stdin                                                                    |
| `node src/operator/backup.ts [--keep count] [target-directory]` | Write integrity-checked online copies of the database (and the saved Simulation) to `<database directory>/backups` by default; `--keep` deletes older ones |
| `node src/operator/restore.ts [--simulation]`                   | Replace the database with a backup from stdin, after checking it                                                                                           |

[Operations](docs/operations.md) covers each in detail, including copying backups off the host and restoring.

## Features

- **Telemetry devices.** Scales, temperature and pressure probes, flow meters, and bridges post readings to `/api/v1/telemetry` with a per-source key. Each Tap has optional level (scale), condition (temperature, pressure), and flow (flow meter) sources; with a flow source, pours come from the meter and a scale gives remaining volume. [Telemetry clients](docs/telemetry-clients.md) has `curl` and ESP32 examples and covers Home Assistant sensors; the contract is [`openapi/telemetry-v1.json`](openapi/telemetry-v1.json).
- **JSON webhooks.** A device that posts its own JSON needs no script: point it at its connection's address and choose in Admin what each field means, with a live preview. Weight, volume, percentage, temperature, pressure, pulses and flow rate are understood, and mappings can be exported and imported.
- **JSON addresses.** A device that can't post but answers with JSON at an address on your network works too: Tapboard reads that address every 5 seconds to 2 minutes and uses the same mapping.
- **Home Assistant sensors.** A scale, probe or flow meter that is already in Home Assistant can feed a Tap: pick its sensors by name in Admin, with no automation or YAML.
- **MQTT sensors.** A device that only speaks MQTT can feed a Tap through a broker you already run: Tapboard finds the topics and you choose what each one says, a plain number or a field of its JSON.
- **A second choice for every sensor.** Each of a Tap's jobs can have up to three sensors in order. When one goes quiet, the next takes over by itself, and the first returns after five steady minutes, without a false or double pour.
- **Equipment.** A sensor that belongs to no Tap, such as a CO₂ tank's scale or a keezer thermometer, gets a name, its latest readings, and a low or high limit that warns in Admin and at your destinations.
- **Flavor and tastings.** Open a Beverage’s Flavor tab or scan a Tap tag to taste a drink. You can taste a Beverage off tap. The latest public tasting updates its guest Stories whenever it’s on tap and Flavor is visible. Turn off **Public result** to keep the result in Admin. Notes and the green beer flag stay private. See [the flavor model](docs/flavor-model.md) and [catalog sources](docs/flavor-catalog-sources.md).
- **Events and judging.** Open **Events → Tastings** to taste alone or with a group, and **Events → BJCP Judging** for solo scoresheets, judging sessions, history and printable evaluations. Guests scan one QR code for a tasting of up to 12 beverages and answer on their phones without an account, while a big screen shows the group live. BJCP judging supports beer, mead, cider and perry, with blind judging, independent result publication and optional public Stories. See [operations](docs/operations.md#tasting-parties).
- **Brewing.** The line under the Tap cards can show more than On Deck: batches that are conditioning, cold crashing or fermenting, with the days left or the days so far. Brewfather supplies the stage and the planned days, and a beverage without Brewfather takes a stage and a date by hand. Any batch can be hidden or kept a mystery. See [operations](docs/operations.md#show-what-is-brewing).
- **Recipe file import.** **Add from a file** turns each recipe in a file into a beverage. A Custom beverage can also take one recipe file: a Brewfather batch or recipe JSON export, BeerJSON, or BeerXML (BeerSmith, Brewer's Friend, Grainfather and others export it). It feeds the recipe sheet and flavor guidance with no Brewfather account; see [operations](docs/operations.md#import-a-recipe-file).
- **Mystery Tap and Tap Wars.** A keg can hide its beer's identity from the moment it is assigned, or earlier, and reveal chosen fields, and two Taps can compete in an anonymous public vote.
- **How long a keg lasts.** A card says "About 10 days" once a keg has been on for a week, from how much was poured lately, and "New!" before that. During a real pour it shows the beer running.
- **Guest ratings.** Guests can press "Not for me", "Good" or "Love it" on a beer's Story, also for a mystery beer. Story shows how many likes the keg has. The full counts, also of "Not for me", are only in Admin, per keg and per beverage.
- **Connections.** One list shows every scale, JSON webhook, JSON address, Brewfather, Home Assistant, MQTT, webhook, read key and maintenance key connection, whether it works, and a readable history of its last 200 results. A Test button checks a connection without waiting for a pour.
- **Outbound events.** Pours, keg changes, low kegs, kegs that will soon be empty, health transitions, and integration status changes can go to Home Assistant (`tapboard_event`) or webhooks (public addresses, or LAN and VPN receivers such as n8n over Tailscale when **Allow private network address** is on), each marked Required or optional for Admin's connectivity status.
- **Live state.** Home Assistant, a webhook or an MQTT broker can also get what is on each Tap and how much is left, when it changes and on a schedule, for example to show your Taps on a Home Assistant dashboard or in Brewfather's Custom Stream. Over MQTT, Home Assistant can add the Taps as devices by itself.
- **Read API.** Your own program or device can ask `GET /api/v1/state` for the same state, with a key that can only read and only what you choose. The contract is [`openapi/state-v1.json`](openapi/state-v1.json).
- **Weighing and checking scales.** Any scale that already reports to Tapboard can weigh an empty keg, on a free Tap or on the keg's own. A guided check with a known weight finds what a scale gets wrong and corrects it, also while a keg is on the Tap.
- **Phone tags.** Put an NFC tag on a Tap or a keg. Your phone then opens a page with what makes sense now: swap the keg in one step, log a cleaning, weigh a keg, or fill it. Guests who scan a Tap see its Story. See [operations](docs/operations.md#phone-tags).
- **Maintenance API.** A button or Home Assistant can log that a line or a keg was cleaned at `POST /api/v1/maintenance`, with a key that can do nothing else. The contract is [`openapi/maintenance-v1.json`](openapi/maintenance-v1.json).
- **Filters and message formats.** Each connection chooses which Taps, Equipment, events and warnings it gets. A webhook gets Tapboard's standard JSON, the same with names, a Discord message, or JSON you write yourself, with ready-made templates for ntfy, Gotify and Brewfather.
- **Messages for your phone.** Each event is one plain sentence with an icon, such as "Tap 2 (Galaxy Pale) is low: 19% left.", and a keg is announced as low, almost empty or empty soon only once. Each connection can have quiet hours, in which only real problems arrive.
- **Slow leaks.** A warning when a keg loses a small glass of beer two nights in a row and nobody poured.
- **System administration.** **System** has readiness, storage and delivery counts, default values, units, and sign-in; **Activity log** has what happened, Admin sessions, and retention. Both are under **Admin → Hardware & Settings**; see [operations](docs/operations.md#system-administration).
- **Built-in Simulation.** A saved sample taproom with simulated scales and flow meters, kept apart from real data; see [operations](docs/operations.md#built-in-simulation).

Admin error messages carry a reference that matches one sanitized event in the server log; [operations](docs/operations.md#diagnose-failures) explains the connectivity indicator and diagnostics.

## Documentation

- [Operations](docs/operations.md): production Compose, reverse proxy, PIN and key, backup and restore, Simulation, System and the Activity log, diagnostics.
- [Development](docs/development.md): running from source, tests, the development container, and pull requests.
- [Architecture](docs/architecture.md): the current design.
- [Telemetry clients](docs/telemetry-clients.md) and the contracts [`openapi/telemetry-v1.json`](openapi/telemetry-v1.json) and [`openapi/json-webhook-v1.json`](openapi/json-webhook-v1.json): sending readings; and [`openapi/state-v1.json`](openapi/state-v1.json): reading the current state; and [`openapi/maintenance-v1.json`](openapi/maintenance-v1.json): logging a cleaning.
- [Flavor model](docs/flavor-model.md) and [flavor catalog sources](docs/flavor-catalog-sources.md).
- [`docs/adr/`](docs/adr/) and [`docs/history/rebuild/`](docs/history/rebuild/): the decisions and records behind the v2 rebuild. They are background, not requirements.

The code and its executable configuration are the source of truth. When a document disagrees with the code, trust the code and fix the document.

## License

[MIT](LICENSE). The fonts in `public/fonts/` have their own licenses, which are next to them.
