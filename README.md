# cdr-source

People who use the plugin: see `docs/GUIDE.md`, or the Guide tab on the plugin's page. This file is for developers.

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

## Role and kind

`role` is `source` or `reference`. Left out, it is `source`. Any other value is refused with
`role must be source, reference or left out`.

`kind` says what the connector holds: `lab-system` or `openldr-v1`. Any other value is refused
with `kind must be lab-system or openldr-v1`. A lab-system source and a reference keep their
statements, whatever the kind says.

- A source is `lab-system`, the default, or `openldr-v1`. An OpenLDR v1 source reads one set,
  `requests`, keyed by request id, with whole rows of `Requests` and `LabResults`. Its options
  are `database` (letters, digits and `_`, default `OpenLDRData`), `hasPatients` and `hasAst`
  (true or false, default true). `Patients` and `ASTResults` are read only when their switch is
  on. The decode for this kind takes `options.kind` = `openldr-v1` and `options.tz`, and reads
  only `keys` and `rows`. It maps each request with CE's own v1 mapping, holds a request whose
  dates are out of order (class `dates_out_of_order`), and compares nothing.
- A reference is `openldr-v1`, the default. `lab-system` is refused with
  `a reference must be OpenLDR v1`.

With no `role` and no `kind`, the output is the source read above, byte for byte.

## The reference

With the option `role` set to `reference`, the read takes the v1 rows the check needs instead.
Without that role the two options below are not read.

| Option | Default | Meaning |
|--------|---------|---------|
| `v1Db` | `OpenLDRData` | The v1 database. A name as above. |
| `requestIdPrefix` | empty | Up to 32 letters or digits. Anything else is refused, so the prefix needs no escape in SQL. Empty, for a v1 that stored the bare lab numbers, reads every v1 request. |

It gives one set, `twins`. Its keys are the distinct `RequestID` of v1 `Requests` that start with
the prefix (all of them when it is empty), in key order. Its two details are `requests` (`Requests`) and `results` (`LabResults`).
Each selects `RequestID` as `__key`, then only the columns the check reads:

- `requests`: `RequestID`, `OBRSetID`, `LIMSPanelCode`, `LIMSPointOfCareDesc`,
  `RequestingFacilityCode`, `LIMSSpecimenSourceCode`, `SpecimenDateTime`, `ReceivedDateTime`,
  `HL7PriorityCode`, `HL7SexCode`, `ICD10ClinicalInfoCodes`, `Therapy`, `ClinicalInfo`
- `results`: `RequestID`, `OBRSetID`, `OBXSetID`, `OBXSubID`, `LIMSObservationCode`,
  `LIMSObservationDesc`, `LIMSRptResult`, `LIMSCodedValue`, `HL7ResultTypeCode`,
  `HL7AbnormalFlagCodes`, `LIMSRptRange`, `SIValue`, `SIUnits`

## Decoding

`source_decode` turns copied rows into findings and FHIR resources.
The manifest names it, and `source_twin_keys`, in `importSource.entrypoints` as `decode` and
`twinKeys`.

### Options

| Option | Required | Meaning |
|--------|----------|---------|
| `site` | yes | The site profile. An unknown name is refused. |
| `labCode` | yes | The laboratory's code, 1 to 64 characters. |
| `labName` | no | The laboratory's name. |
| `tz` | yes | `Z` or an offset such as `+03:00`. Source dates carry no zone. |
| `requestIdPrefix` | no | Up to 32 printable ASCII characters put before each request id. Left out, it is empty. Then `source_twin_keys` returns the bare lab numbers, the host finds no v1 row for them, and every request is saved as unchecked. |
| `poc_format` | no | How v1's point-of-care text splits into facility and ward: `facility_ward` (the default) or `district_facility_ward`. Any other value is refused. |

### Input

```json
{
  "options": { "site": "...", "labCode": "...", "tz": "+03:00" },
  "now": "2026-01-01T00:00:00.000Z",
  "dictionaries": { "parameters": [], "panels": [], "locations": [], "users": [], "comments": [], "wards": [] },
  "keys": ["..."],
  "rows": { "registration": [], "tests": [], "texts": [], "audit": [], "births": [], "taken": [] },
  "twins": { "requests": [], "results": [] }
}
```

- `now` is required. It is `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 9 digits, and `Z`.
  The plugin never reads the clock. The caller gives the time.
- `dictionaries` and `rows` are the sets and details CE copied. `dictionaries` must hold all six
  sets and `rows` all six details, each a list, even when it is empty. A missing one fails the call.
- `keys` lists the requests to decode. It must be a list of texts.
- `twins` holds the rows of the v1 copy for the page: `requests` and `results`, both lists. Each row
  has the `RequestID` it belongs to. A call without both lists fails with
  `twins must hold requests and results`. With two empty lists every request is unchecked.
- Each twin row must be an object with a text `RequestID`, or with no `RequestID` and a text
  `__key`. Otherwise the call fails with `twins rows must each be an object with a text RequestID`.
- `OBRSetID` in either list, and `OBXSetID` and `OBXSubID` in `results`, must each be a number or
  null. A missing column reads as null. Otherwise the call fails with
  `twins rows must hold numbers in their order columns`. A host that turns a `bigint` into text
  must turn these three back into numbers.

### Output

```json
{ "groups": [{ "key": "...", "held": false, "findings": [], "check": { "status": "unchecked" }, "resources": [], "label": "unchecked" }] }
```

There is one group per key, in the order of `keys`.

- `laboratory` is `{ "code": "..." }`: the first characters of the lab number, as many as the
  site profile's `lab_code_len` (3 for `tanzania`), trimmed. It is there only when that gives 1 to
  32 letters, digits, `.`, `_` or `-`. A group with `error` carries it too, since it comes from the
  key alone. CE counts by it. It changes nothing in `findings`, `check` or `resources`: a request
  is still filed under `labCode`.

- `label` lets the host count groups without reading `findings` or `check`. A group with `error`
  has no label. A held group is `held_check` (the check failed, no finding is an error),
  `held_rules` (a finding is an error, the check did not fail) or `held_both`. A group that is not
  held is `passed` or `unchecked`, as its check.

- `findings` are the audit's anomalies. They can hold values from the request.
- `held` is true when the worst finding is an error or the check failed.
- A request whose dates are out of order carries one `dates_out_of_order` warning. It lists each
  pair: the two steps, both dates, and the test code when an order row is one of the two. It
  never holds the request. Two steps that both have a time are out of order only when the later
  is more than 10 minutes before the earlier. A step with no time is compared by day. An order row
  on a form panel or a collection information panel gives no pair.
- A request whose birth rows give two or more dates, none of which the stored age confirms,
  carries one `birth_dates_disagree` warning, after every other finding. It lists the dates,
  `YYYY-MM-DD`, earliest first, and the stored age in days, or null when none is stored. The
  request takes the earliest date. It never holds the request. Where the collected day less the
  stored days is one of the dates, that date is taken and there is no warning.
- A request whose text results hold the format marks `^B`, `^S` or `^I` carries one
  `result_text_format_marks` info finding, after the result findings. It gives `lines`, the count
  of text results that hold a mark, and `marks`, the marks seen, sorted. It names no value. The
  stored text keeps its marks. It never holds the request.
- A held request carries its findings and no `resources`. No FHIR is built for it.
- A request that is not held carries `resources`.
- A request that cannot be decoded, or that gives no FHIR, carries `error` and no `resources`.
  A request that cannot be decoded has no `check`. A request that gives no FHIR still carries its
  `check`, because the check runs before the FHIR step.

### The check

Each request is compared with its twin, the v1 request with the same id. The twin is found by the
v1 key: the `requestIdPrefix` and the lab number, unless the lab number already starts with the
prefix in any letter case. A request with no twin row in `twins` is unchecked.

`check.status` is `unchecked`, `passed` or `failed`. A request with no twin has only the status.
With a twin, both levels always run and `check` also holds:

- `fields`: the 13 request fields. Each is `{ field, status, source, v1 }`, and `reason` when
  there is one.
- `results`: `{ total, match, mismatch, only_source, only_v1, rows }`. `rows` lists only the
  observations that are not a match. Each is `{ panel_code, param_code, status, fields }`.

A row's `status` is `match`, `mismatch`, `only_source` or `only_v1`. At the request level any row
that is not a match fails the check. At the result level a mismatch or a row only in v1 fails it.
A row only in the source does not.

Five rules differ from the old check:

- The rows of one test and parameter are paired in up to three attempts, in order. The first
  that makes every row holding a v1 row a match wins:
  1. Main's pairing, as the old check pairs them: each source row, in order, takes the first
     unused v1 row whose `result` matches on the stored text, else the first unused v1 row.
  2. The latest rows, only where the source keeps more rows than v1 holds and v1 holds at least
     one: v1's rows meet the source's last rows, and each earlier source row stands alone, only in
     the source, with the reason `earlier row of this test; v1 holds fewer rows`.
  3. Main's pairing again, with the format marks set aside in its match test: a text line meets
     the first unused v1 row that its `result` matches once its marks are set aside, on the source
     side only.

  A later attempt runs only where the ones before it leave a row of v1 whose status is not match.
  If none wins, main's pairing stands. Where the old check and this one keep the same rows, this
  rule can turn a failing group into a passing one, never the reverse. Where the runs fix keeps
  more rows of a group than the old check had, a request can still fail for the pairing, and it
  fails closed: it goes to the operator. A row kept as "Information missing" (catalogue A22) can
  also give the check a row the old check lacked, and that fails closed the same way. No real row
  has that shape.
- In a text result, `result` and `text_value` are compared on the stored text first. Only where
  that fails are the source's format marks set aside, and the reason then says so. The printed
  values keep their marks.
- Where registration frame 11 holds clinical text, `clinical_info` also takes the frame 11 text
  and the frame 12 text, each as its own candidate, after the old four. A match on one of them is
  noted as a `registration text` fallback.
- `panel_code` compares the first ordered panel with every panel code v1 holds, as the old check
  does. Only where none matches are the other ordered panels tried, in the request's order, and
  the first that matches a v1 code is the field's source. Where none of them matches either, the
  field shows the first panel, as before. So the field can go from a mismatch to a match, never
  the reverse.
- Where a result's `result` or `text_value`, or `clinical_info`, still matches no v1 text, the
  check tries once more with v1's yen sign (U+00A5) read as a backslash and each run of two or
  more spaces read as one, on both sides. In a text result this comes after the format marks are
  set aside, on that text; in any other result it reads the stored text. `clinical_info` tries its
  candidates again in their order and keeps the first that matches. Only a match is taken, and
  the reason then says so. The source's yen sign stays a yen sign, and the printed values are as
  stored. The pairing's match test does not read the yen sign or the spaces, but an attempt of
  the pairing is judged on rows that do, so an earlier attempt can win where a later one won
  before. The verdict is the same.

A failed check holds the request, so it has no `resources`. The audit still runs, and `findings`
still holds every finding.

### The mark

A request that is saved has one request attribute on its ServiceRequest. It is the extension
`urn:openldr:ext:request-attribute` with the code `v1-check`, in the code system
`urn:openldr:cs:request-attribute`, and a text value: `passed` or `unchecked`.

### The findings of a saved request

A saved request can still have findings: a warning or an info finding does not hold it. When it has
any, each ServiceRequest also carries two request attributes, just before the `v1-check` mark:

- `v1-flags`: the classes of its findings, each once, sorted, joined by commas, such as
  `dates_out_of_order,dob_future_dated`. An analyst filters on this one.
- `v1-findings`: the findings in full as JSON text: class, severity, message, the panel and
  observation fields when set, and details. It is the `anomalies` list the old tool sent in its
  `data_quality` block.

A request with no finding has neither. A held request keeps its findings in CE's held list instead.

### A date of birth worked out from the age

Where no birth row gives a date of birth, the plugin works one out from the stored age: the
collected date less the stored days, or less the years when only years are stored. Such a date is
an estimate, and the request says so. Each lab request's `request_facts.attributes` ends with
`{ "code": "birth-date-estimated", "valueBoolean": true }`, and each ServiceRequest has the same
attribute as a request-attribute extension, in the code system `urn:openldr:cs:request-attribute`,
after the other request attributes and before the `v1-check` mark. It is sent only when set, as
`newborn` is. A date of birth from a birth row, or no date of birth, has no such attribute. It is
set whether the age looks typed (a round number of years) or exact. The old tool has no such
attribute, so the request stage does not print it.

### Twin keys

`source_twin_keys` tells the host which v1 requests to fetch, so the host never learns the prefix
rule. The input is `{ options, keys }`, with the same options as `source_decode`. The output is
`{ "keys": [...] }`: one v1 key for each input key, in order, and null where the input key is empty.

The host must fetch every v1 `Requests` row whose `RequestID` equals one of these keys with letter
case and trailing spaces ignored, as SQL Server compares them, and every `LabResults` row of those
requests. The plugin matches that way too. A host whose own lookup is exact never sends a row that
differs in case or trailing spaces, and that request is saved as unchecked.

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

A marketplace bundle needs a publisher in the manifest. Set both variables to add one:
`PUBLISHER_ID=openldr-ref PUBLISHER_NAME="OpenLDR Reference Publisher" pnpm build`.
The fingerprint in `dist/manifest.json` is 64 zeros until `openldr artifact pack` signs the bundle.
With neither variable set the manifest has no publisher. With only one set the build stops.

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
