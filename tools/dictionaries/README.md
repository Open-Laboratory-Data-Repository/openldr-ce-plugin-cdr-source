# Dictionary exports to FHIR

`to-codesystem.mjs` turns a lab's dictionary export into a FHIR CodeSystem that OpenLDR CE imports.
CE used to read these exports itself. Since 2026-11-18 it takes only the FHIR CodeSystem.

| Dictionary | Export rows | CodeSystem url | Property |
| --- | --- | --- | --- |
| `results` | `PARMDICT`: `code`, `description`, `result_role`, `units`, `context`, `reference` | `urn:openldr:default_result` | `result_role`, `parm_units`, `parm_context`, `reference_citation` |
| `organisms` | `COMMDICT` CONTEXT=50: `code`, `description`, `category` | `urn:openldr:default_org` | `organism_type` |

`result_role` is one of `result`, `specimen`, `metadata` or `admin`. `category` is one of
`bacteria`, `fungus`, `parasite` or `none`. Any other value stops the run. A row with no code is
skipped and counted.

## Use

```bash
node tools/dictionaries/to-codesystem.mjs results result-parameters.json result-codes.fhir.json
openldr terminology import resource result-codes.fhir.json
```

Importing the result codes fills CE's Result fields page and re-expands the three result-role
ValueSets. The CLI then rebuilds `test_map`.

## Test

```bash
node --test tools/dictionaries/to-codesystem.test.mjs
```
