# Telemetry clients and bridges

[ADR-0010](adr/0010-open-connectors.md) defines the Open Connectors migration for
`v3.0.0`. Its Transport → Mapping → Binding model feeds canonical readings while preserving
the existing device-facing contracts described here. The [roadmap](v3-preact-roadmap.md)
schedules the backend changes in PR 1 and the unified Admin editor in PR 4.6.

Any device that can make an HTTPS (or LAN HTTP) request can report to Tapboard: a keg scale, a
temperature probe, an ESP32 sketch, Home Assistant, or a small script. Tapboard loads no device
code. There are five ways in:

- **The device posts its own JSON.** Add a **JSON webhook** and choose in Admin what each field
  means; see [JSON webhooks](#json-webhooks). The contract is
  [`openapi/json-webhook-v1.json`](../openapi/json-webhook-v1.json).
- **The device answers with JSON at an address.** Add a **JSON address** and Tapboard reads it on a
  schedule; see [JSON addresses](#json-addresses).
- **The device is already in Home Assistant.** Choose its sensors on your Home Assistant connection; see
  [Home Assistant sensors](#home-assistant-sensors).
- **The device sends to an MQTT broker you run.** Choose its topics on an MQTT connection; see
  [MQTT topics](#mqtt-topics).
- **You choose what the device sends.** Post registered metrics to the telemetry API, which the rest
  of this guide describes. The contract is
  [`openapi/telemetry-v1.json`](../openapi/telemetry-v1.json).

## JSON webhooks

1. In Admin, open **Connections**, choose **Add connection**, then **JSON webhook**. Give it a name and
   choose where the device puts its key. The next page shows the address and the key **once**, with a
   `curl` and an ESPHome example.
2. Point the device at the address and let it send one message.
3. On the connection's page choose **Edit mapping**. **Last message** lists its fields with
   their type, number and time. Choose **Map** beside one, then what it is, and the Tap or
   [Equipment](#equipment) it belongs to. The preview follows what you choose and shows what the last
   message becomes. Saving also makes this connection the Tap's sensor for those readings. When
   another connection has that job, you choose between adding this one as second choice and using it
   instead.

```sh
curl --fail-with-body -X POST "$TAPBOARD_URL/api/v1/webhooks/<connection ID>" \
  -H "Authorization: Bearer $TAPBOARD_KEY" -H "Content-Type: application/json" \
  -d '{"weight": 12.4, "temp": 4.1}'
```

**The key** works only at its own connection's address, and in one place only: the
`Authorization` header or, when you choose that, the end of the address
(`/api/v1/webhooks/<connection ID>/<key>`). Use the address only for a device that can't send headers,
because the key can then show up in a proxy's logs. **Replace key** can change the place.

**A field** is written as `weight`, `sensors.keg1.temp`, `readings[0].value`, or `["my.field"]` for a
name with unusual characters. Its value becomes field × **scale** + **offset**, in the unit you choose.
Besides the [registered metrics](#4-registered-metrics), a mapping knows two that only flow meters send:

- **Pulses counted so far**: a count that keeps rising. The scale is the volume of one pulse.
- **Flow rate**: Tapboard adds up the previous rate over the time since. A gap of more than three
  usual intervals adds nothing.

A Tap takes one level, one temperature, one pressure and one flow input from a mapping. Two rows may
use the same field.

**The time** a message arrives is used unless you name a **time field**: ISO time with an offset, or Unix
seconds or milliseconds. Name one when the device stores readings while it is offline and sends
them later, one message for each moment and in order.

| A message with                                        | Does this                                                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| a mapped field missing                                | Skips that field and keeps the others                                                                          |
| a value that isn't a number (`unknown`, `true`, `""`) | Skips it; the connection needs attention after three in a row. A number written as text, `"12.4"`, is a number |
| a value outside the metric's bounds                   | Skips it, and the connection needs attention until a good one arrives                                          |
| a time that can't be read                             | Refuses the whole message with 422                                                                             |
| none of the mapped fields                             | Refuses it with 422; the connection's page lists the message's field names and types                           |
| no mapping yet                                        | Answers 202 and offers its fields for mapping                                                                  |

Messages are limited to 16 KiB, 8 levels and 200 fields. Tapboard never stores a message: the last
one's field names, types and numbers stay in memory until it restarts, and text values are never kept.

**The mapping as JSON** is under **Advanced** on the same page, to copy, edit, import or export. It is
loaded into the form, where you check and save it:

```json
{
  "tapboard_mapping": 1,
  "time_field": "ts",
  "rows": [
    {
      "field": "scale.weight",
      "metric": "total_weight",
      "unit": "kg",
      "scale": 1,
      "offset": 0,
      "tap": 1
    },
    { "field": "sensors[0].temp", "metric": "temperature", "unit": "c", "tap": 1 },
    {
      "field": "tank.kg",
      "metric": "total_weight",
      "unit": "kg",
      "offset": -4.6,
      "equipment": "CO₂ tank"
    }
  ]
}
```

Choose one target per row. Use `tap` for a Tap number, `line` for temperature or pressure at that
Tap's serving line, `equipment` for a name that exists in Admin, or `unbound: true` to keep the
converted reading available for discovery. Unmapped and unbound channels retain only their
latest in-memory snapshots within a per-source and total limit. They don't write telemetry
history or affect pours.

`time_field`, `scale` and `offset` are optional. Use `pulses` for a cumulative count or
`pulses_delta` for pulses since the previous packet. Set `scale` to the volume per pulse and
choose the volume unit. Give delta packets a device timestamp so retries can be recognized,
and start the stream with a zero baseline. `flow_rate` accepts `l_min`, `ml_min`, `ml_s`,
`us_gal_min` or `us_fl_oz_s`. A mapping file never holds keys, formulas or conditions.

## JSON addresses

Many devices can't post, but show their readings as JSON at an address on your network, such as
`http://192.168.1.50/status`.

1. In Admin, open **Connections**, choose **Add connection**, then **JSON address**. Enter the address and
   how often to read it: every 5, 10 or 30 seconds, or every 1 or 2 minutes. Turn on **Allow private
   network address** for a device on your home network or VPN.
2. Tapboard reads the address once. If that works, the mapping opens with its fields listed, and you
   choose what each one is, as for a [JSON webhook](#json-webhooks). If not, the connection's page says why.

- Tapboard sends a plain `GET` and expects status 200 to 299 and JSON of at most 16 KiB, within 10
  seconds. It doesn't follow redirects, and it checks `https` certificates.
- A device that needs a password or key gets it in the one **secret header**, such as `Authorization`
  or `X-API-Key`. Tapboard stores the value encrypted, never shows it again, and discards it when the
  address gets another scheme, host or port. Don't put it in the address, which Admin shows.
- For a flow meter, read every 10 seconds or faster; see [Flow meters](#flow-meters).

## Home Assistant sensors

A sensor that is already in Home Assistant needs no key, automation or YAML. The connection that sends
events to Home Assistant also reads from it.

1. In Admin, open **Connections** and your Home Assistant connection, or add one with its address and a
   long-lived access token. A user who isn't an administrator is enough for reading; sending events needs
   an administrator's token. A connection can have every event switched off and only read.
2. Under **What it gives**, choose **Choose sensors**. Type part of a sensor's name and pick it, choose what
   it is and its unit, and the Tap or Equipment. The preview shows its value now, and says so when Home Assistant's unit
   is another one.

- Tapboard asks Home Assistant for the chosen entities only and changes nothing there. It reads an
  entity's state, not its attributes.
- Home Assistant reports a value only when it changes, so Tapboard repeats what Home Assistant still shows:
  every 5 seconds, or once a minute for a counter. A flow meter's changes count at once, and a flow rate
  counts every second while beer flows.
- `unavailable` and `unknown` are skipped, and nothing is repeated while Home Assistant can't be reached. A
  device that dies while Home Assistant keeps showing its last value looks current to Tapboard; ESPHome and
  most integrations say `unavailable` instead. A second choice can't take over for such a device.
- Detecting pours is only as good as the sensor's updates. In ESPHome, update a scale every 1 or 2 seconds
  and a flow meter every 10 seconds or faster, and don't let a filter hold small changes back.

## MQTT topics

A device that sends to an MQTT broker needs no key or script. Tapboard has no broker of its own; it
signs in to one you already run, such as Mosquitto.

1. In Admin, open **Connections**, choose **Add connection**, then **MQTT broker**. Enter its address
   (`mqtts://broker.lan:8883`, or `mqtt://broker.lan:1883` without encryption) and, if it needs them, a
   user name and password. Turn on **Allow private network address** for a broker on your home network
   or VPN.
2. Under **What it gives**, choose **Choose topics**. Enter a topic under **Find topics**, such as `scale/#`,
   and Tapboard listens for 10 seconds and lists what arrived with its numbers. Choose what each one
   is, as for a [JSON webhook](#json-webhooks). You can also type a topic yourself: `scale/keg-1` when the
   device sends only a number, or `scale/keg-1.weight` for a field of its JSON.

- **Stored messages don't count.** Many devices let the broker store their last message (_retain_), and
  the broker hands it out to everyone who connects. Nobody can tell how old it is, so Tapboard shows it
  as "stored by the broker, not counted" and waits for the next one.
- **The device must keep sending**, at least every few minutes, also when nothing changed. Otherwise its
  readings count as old, and a second choice takes over. For pours, a scale should send every 1 or 2 seconds and
  a flow meter every 10 seconds or faster.
- A topic has to be exact: `+` and `#` work under **Find topics** only. Messages are limited to 16 KiB.
- Tapboard refuses the topics it sends live state to. It can't recognize a value another program
  calculates from them, so don't choose such a topic for a Tap.
- `mqtt://` sends the password and every message unencrypted. Use it only on a network you trust, such as
  your own or a VPN.

## Equipment

A sensor that belongs to no Tap, such as a CO₂ tank's scale or a keezer thermometer, belongs to
**Equipment**. Add it in Admin under **Equipment**, then choose it as **Belongs to** in the mapping of a
JSON webhook, a JSON address or Home Assistant's sensors.

- Equipment takes a weight, a percentage, a temperature and a pressure, each from one connection.
  `/api/v1/telemetry` sends for Taps only.
- To see only the gas in a tank, enter the empty tank's weight as a negative **offset**. A little below
  zero counts as empty.
- Each reading can have a low limit, a high limit or both, and how long it must last, ten minutes unless
  you change it. A warning shows in Admin and goes to every destination that gets health events. Readings
  that stop for half an hour are a warning too.

## 1. Create a source and select it for a Tap

1. In Admin, open **Connections**, choose **Add connection**, then **Scale or sensor**. Give it a name (for
   example `Keg scale 1`); its key is labelled with that name. The machine key (`tbk_…`) is shown
   **once**; store it in the device or bridge configuration, not in a shared document.
2. Open the Tap in Admin (**Taps → the Tap → Sensors**), choose a **Scale**
   (the level role: keg level, and pours unless the Tap has a flow meter), a source for
   **Temperature and pressure** (the condition role) and a **Flow meter** (the flow role: pours). Each role is
   optional. One device can hold several roles; a separate probe can hold the condition role for
   a Tap whose scale is another device. Changing the level or flow source needs a fresh baseline;
   changing the condition source does not.
   - Each job can have a **second and a third choice**. When the one in use goes quiet, the next
     one that reports takes over, and a higher choice returns after five steady minutes. A pour is
     never interrupted by a switch. "Quiet" is three of the device's usual intervals, at least a
     minute and at most the time after which a reading is old (five minutes by default), so a
     backup should send its value at least every minute, also when nothing changes.
   - Tapboard keeps only the readings whose role the sending source holds on that Tap and
     ignores the rest, so a scale that also reports temperature keeps working after you give the
     condition role to a probe.
   - A sample with no reading of a role the source holds is rejected as
     `telemetry.not_authoritative`.
3. Replacing the key (its page under **Connections** → **Replace key**) issues a new secret and revokes the old one.
   The source, its Tap assignments, and its idempotency history are kept.

The examples below read the base URL and key from the environment:

```sh
export TAPBOARD_URL=http://localhost:3000
export TAPBOARD_KEY=tbk_your_key_here
```

## 2. Endpoints and authentication

| Endpoint                                  | Body                                                 |
| ----------------------------------------- | ---------------------------------------------------- |
| `POST /api/v1/telemetry/taps/{tapNumber}` | One sample, at most 16 KiB                           |
| `POST /api/v1/telemetry/batch`            | `{"samples": [...]}`, 1–100 samples, at most 256 KiB |

Every request sends `Authorization: Bearer <machine key>` and `Content-Type: application/json`.
Cookies, query-string keys, and the Admin PIN are not accepted.

## 3. Payload

Every sample has a strict RFC3339 `measured_at` with an uppercase `T` and an explicit `Z` or
`+HH:MM` or `-HH:MM` offset (`2026-11-19T10:00:00Z`, `2026-11-19T11:00:00.250+01:00`,
`2026-11-19T05:00:00-05:00`), and an optional
`client_sample_id` (1–128 characters from `A–Z a–z 0–9 _ . : / -`). Then use **one** of two forms.

**Measurement form**: one keg-level reading, with optional temperature:

```json
{
  "client_sample_id": "scale1-000123",
  "measured_at": "2026-11-19T10:00:00Z",
  "measurement": { "kind": "total_weight", "value": 21.4, "unit": "kg" },
  "temperature": { "value": 3.8, "unit": "c" }
}
```

**Readings form**: any registered readings, each at most once and at most one keg-level reading.
A sample may have no keg-level reading at all, such as a probe reporting temperature alone:

```json
{
  "client_sample_id": "probe1-000045",
  "measured_at": "2026-11-19T10:00:00Z",
  "readings": [{ "metric": "temperature", "value": 38.9, "unit": "f" }]
}
```

A body that has both `readings` and `measurement` or `temperature` is rejected. Batch samples add
`tap_number` and otherwise use either form. The two forms of the same values are the same sample:
retrying `{"measurement": {"kind": "total_weight", "value": 21.4, "unit": "kg"}}` as
`{"readings": [{"metric": "total_weight", "value": 21.4, "unit": "kg"}]}` with the same
`client_sample_id` is a duplicate, not a conflict.

A sample with a keg-level reading feeds the scale's pour detection, forecasts, and keg-level
health. A `dispensed_volume` reading feeds flow pour detection (see
[Flow meters](#flow-meters)). A sample with neither is stored, updates the latest readings,
health (serving temperature), and the tap card's temperature, and leaves pour detection
untouched.

## 4. Registered metrics

Tapboard accepts only these metrics. Bounds apply to the value as sent, before unit conversion.

| Metric             | Role                                                                             | Units                           | Bounds       | Stored as   |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------- | ------------ | ----------- |
| `total_weight`     | keg level: keg plus beer, interpreted with the keg's tare and the beer's density | `g`, `kg`, `oz`, `lb`           | ≥ 0          | grams       |
| `remaining_volume` | keg level                                                                        | `ml`, `l`, `us_fl_oz`, `us_gal` | ≥ 0          | millilitres |
| `fill_percentage`  | keg level                                                                        | `percent`                       | 0–100        | percent     |
| `temperature`      | condition: serving-temperature health and the tap card                           | `c`, `f`                        | −100 to 150  | Celsius     |
| `pressure`         | condition: gauge serving pressure, shown on the Admin Tap page                   | `kpa`, `psi`, `bar`             | −100 to 1000 | kPa         |
| `dispensed_volume` | flow: a flow meter's cumulative, calibrated counter; feeds flow pour detection   | `ml`, `l`, `us_fl_oz`, `us_gal` | ≥ 0          | millilitres |

Pressure bounds apply in whichever unit is sent, so the range is loose for `psi` and `bar`.
Values are rounded to six decimal places after conversion. An unregistered metric or a unit the
metric does not accept is a 400 whose `details.reason` names the metric.

### Scales

Send readings on a fixed schedule, whether or not the weight has changed. Tapboard measures how
often the scale reports and how noisy it is, and fits pour detection to both, so there is nothing
to tune. Pours are recorded at any interval from 100 ms to 60 s.

| Reports every | What to expect                                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 100 ms to 2 s | Best. Pours about 8 seconds or more apart are recorded separately.                                                                                          |
| 2 to 60 s     | Every pour's beer is counted, but pours less than about three readings apart can be recorded as one: 30 seconds on a 10 s scale, 3 minutes on a 60 s scale. |
| Over 60 s     | Not recommended, and the Tap's **Sensors** tab says so. Pours are still recorded where possible.                                                            |

- A new keg needs five settled readings before its first pour can be recorded, and more on a
  noisy fast scale. On a very noisy scale, small pours can be missed during the first 30 readings.
- A pour is recorded once the level settles, however long the pour lasted.
- The smallest pour recorded is 1 US fl oz (30 ml) on a steady scale and grows with noise. The
  **Sensors** tab shows the measured interval and that smallest pour, and warns when the scale is
  too slow or too noisy.
- Send at least 10 g (0.02 lb) resolution. Weights rounded to about 50 g can record a rare pour
  that did not happen.
- If the device was offline during a pour, sending the stored readings afterwards records it.
  Without them, a lower level still counts as a pour after a silence of up to 3 minutes (or five
  readings, if that is longer). After that, or if the level fell by more than 30 US fl oz (887 ml;
  more on a scale slower than 12 s), it is a new starting level.
- The suspected-leak check needs a scale that reports at least every 10 seconds. On a slower one a
  steady loss can look like a pour.
- When you change kegs, assign the new one in Tapboard. On a scale that reports every 60 s, an
  unannounced swap to a keg with up to 4.5 L less looks like a pour.
- Values typed under **Advanced settings** on the **Sensors** tab stay fixed until you clear them.

### Flow meters

A flow meter sends `dispensed_volume`: the total volume it has dispensed since it last reset,
already calibrated. Calibration (pulses to volume) happens on the device or bridge, as Kegtron,
Kegboard and Keg Cop do; Tapboard stores no K-factor. With ESPHome, for example, send the
`total` of a `pulse_meter` sensor after a `multiply` filter that converts pulses to ml.

- Post on change, at most once a second while beer flows, and a heartbeat every 60 s when idle.
  On a Tap with no scale, the heartbeat is what keeps the Tap's availability health green.
- The first reading after the flow source is assigned (or the Tap gets a new Fill) is the
  baseline. An increase opens or extends a pour; the detector's quiet period with no increase
  closes it, and its hard timeout bounds it (10 minutes unless you change it; flow that continues
  opens the next pour). A pour below the minimum pour is discarded. The detector settings are the Tap's usual ones.
- A meter that reports slowly gets a longer quiet period: 2.5 times its usual interval, up to 60
  seconds. At 10 seconds between readings, two pours less than about 25 seconds apart can count as
  one. At a minute or more between readings, a long pour can still be split.
- A decrease is a reset (reboot or keg reset): an open pour closes at the last value, and the
  new value is the baseline. An increase that would make one pour larger than the keg's
  capacity (a corrupt reading) is handled the same way, so it records no pour.
- **Flow pours, scale truth.** When a Tap has a flow source, pours come only from the flow
  meter. A scale, if the Tap also has a level source, still gives remaining volume and keeps
  low-keg and leak evidence, but records no pours. Without a scale, remaining volume is the
  keg's capacity minus the Fill's recorded pours.

## 5. Responses

| Status | Meaning                                                                                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | Accepted, or an exact duplicate of an earlier sample (`"duplicate": true`)                                                                                                                                                         |
| 400    | Structural error: invalid JSON, an unknown field, both forms, an unregistered metric or unit, a repeated metric, two keg-level readings, a value out of bounds, or a bad timestamp. `error.details` names the `field` and `reason` |
| 401    | Missing, invalid, or revoked machine key                                                                                                                                                                                           |
| 404    | No Tap with that number                                                                                                                                                                                                            |
| 409    | Durable rejection with a `code` (below), or `telemetry.idempotency_conflict`                                                                                                                                                       |
| 413    | Body over 16 KiB (single) or 256 KiB (batch)                                                                                                                                                                                       |
| 429    | `telemetry.rate_limited`: retry later with the same `client_sample_id`                                                                                                                                                             |

The batch endpoint returns 200 with one result per sample once the batch is structurally valid;
each result carries its own `outcome` and `code`.

| Code                             | Cause                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `telemetry.standby`              | Heard but not stored: this source is a second or third choice, and another one is used now                         |
| `telemetry.accepted`             | Stored                                                                                                             |
| `telemetry.not_authoritative`    | This source is no choice on the Tap for any reading in the sample                                                  |
| `telemetry.tap_retired`          | The Tap is retired                                                                                                 |
| `telemetry.future_timestamp`     | `measured_at` is more than 300 s ahead of Tapboard's clock (default)                                               |
| `telemetry.stale_timestamp`      | `measured_at` is older than the 6 h reconnect horizon (default)                                                    |
| `telemetry.out_of_order`         | `measured_at` is not newer than this source's latest accepted sample for the Tap, whatever readings either carried |
| `telemetry.idempotency_conflict` | The same `client_sample_id` (or, without one, the same Tap and `measured_at`) was sent with different values       |

Retries are safe: an identical sample with the same identity returns the original outcome with
`"duplicate": true`. By default each source may send 1,200 samples per
minute for each Tap, with a burst of 600, so one device can report several Taps every 200 ms.

## 6. Examples

### curl

A weight with temperature, in the measurement form:

```sh
curl -sS -X POST "$TAPBOARD_URL/api/v1/telemetry/taps/1" \
  -H "Authorization: Bearer $TAPBOARD_KEY" -H "Content-Type: application/json" \
  -d "{\"client_sample_id\":\"curl-$(date -u +%s)-w\",\"measured_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"measurement\":{\"kind\":\"total_weight\",\"value\":21.4,\"unit\":\"kg\"},\"temperature\":{\"value\":3.8,\"unit\":\"c\"}}"
```

Temperature alone, in the readings form (wait a second after the previous command, because each
sample must be newer than the last):

```sh
curl -sS -X POST "$TAPBOARD_URL/api/v1/telemetry/taps/1" \
  -H "Authorization: Bearer $TAPBOARD_KEY" -H "Content-Type: application/json" \
  -d "{\"client_sample_id\":\"curl-$(date -u +%s)-t\",\"measured_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"readings\":[{\"metric\":\"temperature\",\"value\":38.9,\"unit\":\"f\"}]}"
```

Two Taps in one batch:

```sh
curl -sS -X POST "$TAPBOARD_URL/api/v1/telemetry/batch" \
  -H "Authorization: Bearer $TAPBOARD_KEY" -H "Content-Type: application/json" \
  -d "{\"samples\":[{\"tap_number\":1,\"client_sample_id\":\"curl-$(date -u +%s)-b1\",\"measured_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"readings\":[{\"metric\":\"remaining_volume\",\"value\":12.5,\"unit\":\"l\"}]},{\"tap_number\":2,\"client_sample_id\":\"curl-$(date -u +%s)-b2\",\"measured_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"readings\":[{\"metric\":\"fill_percentage\",\"value\":64,\"unit\":\"percent\"},{\"metric\":\"temperature\",\"value\":4.1,\"unit\":\"c\"}]}]}"
```

The batch needs the source to hold a role on both Taps. A sample for a Tap where it holds no
role for any of the sample's readings comes back as `telemetry.not_authoritative` in its result.

### ESP32 (Arduino) posting directly

The ESP32 needs the time from NTP for `measured_at`. A `client_sample_id` that counts up and is
saved across restarts (or the epoch seconds) makes retries safe.

```cpp
#include <HTTPClient.h>
#include <WiFi.h>
#include <time.h>

const char* kUrl = "http://tapboard.local:3000/api/v1/telemetry/taps/1";
const char* kKey = "Bearer tbk_your_key_here";  // keep out of source control

void setup() {
  WiFi.begin("ssid", "password");
  while (WiFi.status() != WL_CONNECTED) delay(500);
  configTime(0, 0, "pool.ntp.org");  // UTC
}

bool postSample(float weightKg, float temperatureC) {
  time_t now = time(nullptr);
  if (now < 1700000000) return false;  // clock not set yet
  char measuredAt[25];
  strftime(measuredAt, sizeof measuredAt, "%Y-%m-%dT%H:%M:%SZ", gmtime(&now));
  char body[256];
  snprintf(body, sizeof body,
           "{\"client_sample_id\":\"esp32-%ld\",\"measured_at\":\"%s\","
           "\"readings\":[{\"metric\":\"total_weight\",\"value\":%.3f,\"unit\":\"kg\"},"
           "{\"metric\":\"temperature\",\"value\":%.2f,\"unit\":\"c\"}]}",
           (long)now, measuredAt, weightKg, temperatureC);
  HTTPClient http;
  http.begin(kUrl);
  http.addHeader("Authorization", kKey);
  http.addHeader("Content-Type", "application/json");
  int status = http.POST(body);
  http.end();
  return status == 200 || status == 409;  // 409 is a durable answer; don't retry it
}

void loop() {
  postSample(readScaleKg(), readProbeC());  // your sensor code
  delay(2000);  // every 1 or 2 seconds is best for a scale
}
```

Retry on network errors, 429, and 5xx with the same body. Don't retry 400, 401, 404, or 409.

### ESP32 → Home Assistant → Tapboard

If the ESP32 already reports to Home Assistant (for example through ESPHome), Tapboard reads its sensors
from there; see [Home Assistant sensors](#home-assistant-sensors). An automation that posts to Tapboard
with a `rest_command` keeps working, and is still the way to combine or filter values first.

## 7. Bridging an off-the-shelf device

Most devices that can post JSON need no code: add a [JSON webhook](#json-webhooks) in Admin and map
its fields. One that shows JSON at an address needs a [JSON address](#json-addresses). Any other is connected by something outside Tapboard that reads it and posts
readings:

- **Home Assistant**: if Home Assistant already has an integration for the device, choose its
  [sensors](#home-assistant-sensors) in Admin. This is the usual route.
- **A small script** on any always-on machine: read the device with its own library or API, map
  the values to registered metrics and units, and post them. For example, in Python using only
  the standard library:

```python
import datetime, json, os, time, urllib.error, urllib.request

URL = os.environ["TAPBOARD_URL"] + "/api/v1/telemetry/taps/1"
KEY = os.environ["TAPBOARD_KEY"]

def read_device():
    """Replace with the device's own library or API call."""
    return {"weight_lb": 47.2, "temp_f": 38.5}

while True:
    values = read_device()
    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    body = {
        "client_sample_id": f"bridge-{int(now.timestamp())}",
        "measured_at": now.isoformat().replace("+00:00", "Z"),
        "readings": [
            {"metric": "total_weight", "value": values["weight_lb"], "unit": "lb"},
            {"metric": "temperature", "value": values["temp_f"], "unit": "f"},
        ],
    }
    request = urllib.request.Request(
        URL,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            print(response.status, response.read().decode())
    except urllib.error.HTTPError as error:
        print(error.code, error.read().decode())
    time.sleep(5)
```

A reading that has no registered metric (humidity, CO₂) can't be sent yet. Registering a
condition or recorded metric is a code change to `src/features/telemetry/metrics.ts`, with no
migration; see [the architecture guide](architecture.md#telemetry).

## 8. Troubleshooting

| Symptom                                               | Check                                                                                                                   |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 401                                                   | The header is `Authorization: Bearer tbk_…` with the whole key; the key wasn't replaced; the source isn't removed       |
| 404                                                   | The URL's tap number matches a Tap in Admin                                                                             |
| 409 `telemetry.not_authoritative`                     | The Tap's **Level**, **Condition** or **Flow source** is this source, matching the readings it sends                    |
| 409 `telemetry.future_timestamp` or `stale_timestamp` | The device clock (NTP) and that `measured_at` is UTC or carries its offset                                              |
| 409 `telemetry.out_of_order`                          | Each sample's `measured_at` is newer than the last one from this source for the Tap, including temperature-only samples |
| 409 `telemetry.idempotency_conflict`                  | `client_sample_id` is unique per sample, not reused for new values                                                      |
| 400 naming a metric or unit                           | The metric and unit are in the table above, spelled exactly (lowercase)                                                 |
| 400 "must use either 'measurement' … or 'readings'"   | The body uses one form only                                                                                             |
| Pours are missing or merged                           | The Tap's **Sensors** tab shows how often the scale reports, the smallest pour it can record, and any warning           |
| Accepted but the volume doesn't move                  | The Tap has a Fill assigned, and the sample carries a keg-level reading; temperature-only samples never move the volume |

## 9. Log a cleaning from Home Assistant

A button in your kegerator can log that you cleaned a line. In Tapboard, add a **Maintenance key** under **Admin → Connections**; it can log maintenance and nothing else. In Home Assistant's `secrets.yaml`, save the whole header value:

```yaml
tapboard_maintenance: "Bearer tbk_…"
```

In `configuration.yaml`, add the command, and restart Home Assistant:

```yaml
rest_command:
  tapboard_line_cleaned:
    url: "https://tapboard.example.com/api/v1/maintenance"
    method: post
    content_type: "application/json"
    headers:
      authorization: !secret tapboard_maintenance
    payload: '{"type":"line_cleaned","tap":{{ tap | tojson }}}'
```

Then call it from an automation, with a Tap's number or `all`:

```yaml
actions:
  - action: rest_command.tapboard_line_cleaned
    data:
      tap: 2
```

Pressing twice within 10 minutes logs one cleaning. A keg is `{"type":"keg_cleaned","keg":3}`. The time is when the message arrives, so log an earlier day in Admin. The contract is [`openapi/maintenance-v1.json`](../openapi/maintenance-v1.json).

With a read key or live state, a Tap's `line_cleaned_at` and `line_cleaning_due_at` say when its line was cleaned and is due. The due date is empty while that Tap's reminder is off.
