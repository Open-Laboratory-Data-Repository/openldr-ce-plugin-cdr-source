# cdr-source

A plugin that lets OpenLDR CE copy a laboratory source database.
It supplies SELECT statements and decodes the rows CE copies back.

## Options

The copy takes three options. Each names one source database.

| Option | Default | Supplies |
|--------|---------|----------|
| `dataDb` | `DisalabData` | `REGDAT4`, `TESTDATA`, `TXT1DATA`, `AUDTDATA`, `RDOBIDX4`, `RTKNIDX5` |
| `globalDb` | `DisaGlobal` | `PARMDICT`, `TESTDICT`, `LOCNDIC4`, `COMMDICT`, `WARDDICT` |
| `dictDb` | `DisalabDict` | `USERDIC6` |

A name is 1 to 64 letters, digits or underscores. Anything else is refused.
The connector's login must be able to read all three databases.

## What the copy reads

The plugin gives CE seven sets, in this order. The six dictionaries come first.

1. `parameters`: `PARMDICT`
2. `panels`: `TESTDICT`
3. `locations`: `LOCNDIC4`
4. `users`: `USERDIC6`
5. `comments`: `COMMDICT`
6. `wards`: `WARDDICT`
7. `requests`: `REGDAT4`, with six detail queries in this order: `registration` (`REGDAT4`), `tests` (`TESTDATA`), `texts` (`TXT1DATA`), `audit` (`AUDTDATA`), `births` (`RDOBIDX4`), `taken` (`RTKNIDX5`)

A dictionary row whose code is null or blank is not copied.
So the count in CE can be lower than the count in the table.
Two dictionary rows with one key stop the copy.

## Decoding

`source_decode` turns copied rows into findings and FHIR resources.
Nothing in OpenLDR CE calls it yet.
It is listed in the manifest's `payload.entrypoints` and nowhere else.

### Options

| Option | Required | Meaning |
|--------|----------|---------|
| `site` | yes | The site profile. An unknown name is refused. |
| `labCode` | yes | The laboratory's code, 1 to 64 characters. |
| `labName` | no | The laboratory's name. |
| `tz` | yes | `Z` or an offset such as `+03:00`. Source dates carry no zone. |
| `requestIdPrefix` | no | Up to 32 printable ASCII characters put before each request id. |

### Input

```json
{
  "options": { "site": "...", "labCode": "...", "tz": "+03:00" },
  "now": "2026-01-01T00:00:00.000Z",
  "dictionaries": { "parameters": [], "panels": [], "locations": [], "users": [], "comments": [], "wards": [] },
  "keys": ["..."],
  "rows": { "registration": [], "tests": [], "texts": [], "audit": [], "births": [], "taken": [] }
}
```

- `now` is required. It is `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 9 digits, and `Z`.
  The plugin never reads the clock. The caller gives the time.
- `dictionaries` and `rows` are the sets and details CE copied. `dictionaries` must hold all six
  sets and `rows` all six details, each a list, even when it is empty. A missing one fails the call.
- `keys` lists the requests to decode. It must be a list of texts.

### Output

```json
{ "groups": [{ "key": "...", "held": false, "findings": [], "resources": [] }] }
```

There is one group per key, in the order of `keys`.

- `findings` are the audit's anomalies. They can hold values from the request.
- `held` is true when the worst finding is an error.
- A held request carries its findings and no `resources`. No FHIR is built for it.
- A request that is not held carries `resources`.
- A request that cannot be decoded, or that gives no FHIR, carries `error` and no `resources`.

### Errors

An `error` is a short code. It never holds a row value.

- `NO_REGISTRATION`: no registration row has the key.
- `NO_LAB_REQUESTS`: the payload has no lab request, so no FHIR is built. A request with no
  ordered panel ends here.
- `EMPTY_REQUEST_ID`: the first lab request has no usable id.
- `DUPLICATE_ISOLATE`: two isolates of one request share an id.
- `BAD_TZ_OFFSET`: the `tz` option is not one the FHIR stage can use.

A bad option, a missing or bad dictionary set, a missing detail, a missing or unreadable `now`, or a
`keys` that is not a list of texts fails the whole call with a fixed message. It does not name a row
value.

## Tests

- `cargo test` in the root.
- `pnpm test` and `pnpm typecheck` in `ui/`.
- `node --test tests/fixture-guard.test.mts` in the root.

`ui/` needs the `openldr_ce` repository checked out beside this one.
The page's tests take the plugin UI SDK from it by path.

## Build and install

Run `pnpm install` in `ui/` and in the root once, then `pnpm build` in the root.
It writes three files to `dist/`: `plugin.wasm`, `ui.html` and `manifest.json`.
Install with the CE API running: `openldr plugin install dist/plugin.wasm`.

## What a copy costs

Measured on 2026-11-15 on one site's database of 2,326,075 requests, with the source and
OpenLDR CE on the same machine. A real link between two servers will be slower.

- The six dictionaries copy first and finish in seconds: 16,644 rows in all.
- Requests copied at about 190 a second, which was about 7,800 rows a second. The requests measured were heavy ones, with 41 rows each. The whole database averages 21.
- A full copy of that database therefore takes between 1.7 hours (48.6 million rows at 7,800 a second) and 3.4 hours (2,326,075 requests at 190 a second).
- It works out to about 31 GB of disk.
- For the first 19,500 requests, the row counts in the copy equalled the row counts at the
  source for every table read.

Two things to know when you run one:

- If you install a new build of the plugin under the same version number, restart the
  OpenLDR CE server. A running server keeps the plugin code it loaded first.
- Deleting a copy removes about 1,550 rows a second. Deleting a full copy takes hours.
