# Local API contracts

The JSON schemas, example fixtures and generated types describe the image API. Run `npm run contracts:check` to check the fixtures and definitions. After an intentional change to an input, run `node tools/contracts/revision.mjs --write` and review the resulting hashes.

## Input and parameter rules

Every submission includes immutable accession/runtime/preset identifiers, the selected model, parameters and a nullable seed. A null seed is assigned once by the future admission service and persisted before worker dispatch. Do not randomize again on an HTTP retry.

`input.kind=text` carries a prompt; `input.kind=image` carries an approved source-image ID for DeepDream. URLs/uploads cannot enter the worker request. DeepDream's recipe also records the source-image SHA256; the registry must resolve it before dispatch. Seeded jitter is part of its runtime recipe.

Text prompts have a 500-Unicode-code-point limit, must contain non-whitespace, and are not rewritten. Token limits need the actual selected tokenizer and are enforced server-side before GPU work. Null tokenizer metadata means unmeasured, not unlimited. Never infer a token budget from character length.

`common.schema.json#/$defs/Parameters` is the single source for numeric bounds and allowed fixed values. In 0.1.0 these bounds apply uniformly to every registered preset of that model. The preset supplies default values; the server revalidates all overrides. Any narrower runtime-specific bounds require a contract/registry revision rather than an invisible frontend rule. Mini temperature/ranking are not exposed yet; its immutable runtime/preset must pin them before public inference.

Comparison accepts two or three distinct text models with identical prompt bytes. DeepDream stays outside same-prompt comparison because its input is an image. Schema validation does not enforce cross-record identity or prompt equality; the admission service must do so.

## States, privacy and retries

The run states are `validating`, `queued`, `starting`, `running`, `reviewing`, `succeeded`, `rejected`, `failed`, `cancelled`, `expired`. `cancel_requested=true` is not proof the worker stopped. Deleted records become unavailable through the owner API and must fence late completion. Attempts and deletion tombstones stay private to the service.

Only successful runs expose final artifacts and recipes. Optional progress previews must have passed output checks. `progress=null` means unknown: never synthesize a percentage. An adapter/event validator can check a progress denominator, but database state transitions, policy checks and expiry must still be enforced by C1.

The worker receives attempt ID, lease token, deadline and a service-derived private output prefix. Completion returns private object keys, not public URLs or moderation clearance. The service checks active attempt ownership, deadline, current run state, object identity and output policy before settlement/publication. Contract helpers do not replace those transactional checks.

The browser sends same-origin credentials, a session-bound CSRF token for mutations and a caller-retained idempotency key for job creation. Tokens never go in URLs. Sessions/accounts and the token bootstrap are C1/C3 work. The client does not retry automatically or turn an unavailable API into a fixture result.

## Archive and benchmark semantics

Accession manifests record locally computed SHA256s and sizes for actual files. Their presence does not constitute rights clearance. A validator must resolve paths beneath the provided root, reject traversal and escaping symlinks, stream hashes and never deserialize model files. The synthetic manifest intentionally has an all-zero digest and no real file; create tiny temporary files for validator tests.

Benchmarks record actual attempts, including failures and cold/warm classification. Use null for unavailable timings/costs. Timing stages are non-overlapping when reported; distinguish wall time from billed GPU time. `measurement_kind=fixture` can never support a performance claim. A benchmark runner requires an assigned runtime, execution environment and resource limit.
