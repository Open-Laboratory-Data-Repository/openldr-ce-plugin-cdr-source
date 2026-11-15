# Real-data check results

Each entry is one run of `tools/real-data-check` against a restored source database. It
records counts only. No row value, lab number or name is kept anywhere.

What a clean run proves: for the sampled requests of that one database, the plugin's decode
gives the same values as the toolchain's TypeScript. It does not prove either is right.

## Stage 1, the decoded request

Source: one site's backup from 2019-01-23, restored on the build machine. 2,326,075 requests
in the table. Both runs on 2026-11-15, toolchain at its commit of 2026-11-06, with `TZ=UTC`.
The rows were read with the plugin's own copy statements through a login that can only read.

| | Run 1 | Run 2 |
|---|---|---|
| Plugin commit | 21e62f9 (decode), 4415c41 (tool) | 21e62f9 |
| Requests sampled | 19,881, every 117th | 20,000, spread evenly |
| Decoded by the toolchain | 19,881 | 20,000 |
| Failed in the toolchain | 0 | 0 |
| Errors in the plugin's decode | 0 | 0 |
| Requests identical | 19,881 | 20,000 |
| Requests missing on either side | 0 | 0 |
| Fields compared | 4,509,838 | 4,497,696 |
| Fields different | 0 | 0 |
| Known cases (two birth rows) | 0 | 0 |
| Toolchain time, 6 at once | 572 s | 695 s |
| Plugin decode time | 5.5 s | 3.2 s |

Run 1 used the tool before its sampling was fixed, so it fell 119 short of 20,000. Run 2 used
the fixed tool and took different requests.

Run 2's sample held one request with two birth rows, and both sides took the same one. An
earlier trial on 2026-11-15 saw the toolchain take the other row in two requests of 20,053,
because it reads those rows in no fixed order. 378 requests in this database have two or more
birth rows. The plugin always takes the earliest date.

Also checked on 2026-11-15: a dump killed in the middle left only `.partial` files, and
`compare.py` then exited 1.

Not covered by this stage: the request payload, FHIR, the audit rules, and any site other
than this one.
