# Node agent migration — revised scope

Since 0.1.0, the Node/Python/Web runtime is the main product development baseline. The legacy Python companion remains a behavioral reference. The current runtime is intentionally local-first and single-user. Python is ONLY a stateless LLM forwarding service; no account, billing, server DB, sync, payments or new growth features in this phase. Never expose the unauthenticated development gateway to the public Internet.

## Run (Python 3.11+, Node 22.13+)

From repository root, terminal 1:

    python -m pip install -e .
    export BECOMING_BASE_URL=https://api.openai.com/v1
    export BECOMING_API_KEY=your-provider-key
    export BECOMING_MODEL=your-model
    python -m uvicorn server.app:app --host 127.0.0.1 --port 8000

Terminal 2:

    npm --prefix agent-runtime start

Open http://127.0.0.1:4310. Configure the provider only in Python. The Node gateway adapter receives text; usage returned by the provider is passed through without storing or calculating fees. Local SQLite defaults to data/agent-local.sqlite3 (new database, not an in-place migration of the Python schema). The AI Friend Web V1 page uses one long conversation; see [AI Friend Web V1](ai-friend-web-v1.md) for UI and API details.

## Migration checkpoint

- Ported: conversation history, companion/self-exploration/guidance system prompts, default lexical long-memory retrieval, optional V1 semantic selection, source-quote validation, credential guard, slot dedupe/revision, exact-slot forget/allow, idempotent receipts, atomic turn+job enqueue, finite background retries and startup recovery.
- Personal understanding migration: original schema/policies, proposal reference validation, evidence, claim versions, revision operations, confirmation handling, retrieval, durable internal jobs, and source-deletion trigger are now wired into the runtime. Complete parity with the original Python evaluation and regression suite is NOT established.
- Not yet ported: complete regression parity. These are existing capabilities, not authorization to add new business functionality. See the later functional acceptance checkpoint and documented qualitative limitations.
- This checkpoint uses single-process/multi-conversation Node; previous prototype's sync code and server DB have been removed from the active runtime. Legacy Python packages/tests remain as behavioral references.
- Tests: npm --prefix agent-runtime test; python -m pip install httpx; python -m unittest server.test_gateway -v; python server/smoke_local.py. HTTP smoke uses a local fake upstream provider, not paid inference.

Existing growth tools are restored in the Node runtime using the original tool prompt and a separate local SQLite DB. Mutations require a session-bound, one-use confirmation; the simple browser page exposes confirm/cancel in the single long conversation, not a new growth management UI. Conversation history is isolated; memory and understanding remain user-level. Pending confirmations do not survive process restart. This is not a migration of existing Python DB files.

Memory retrieval mode is explicit: BECOMING_MEMORY_MODE=lexical (original API default), semantic, historical, or improved. Historical mode includes date-filtered historical evidence and bounded diverse candidate selection. Improved mode includes conservative revision validation and multi-batch ranking; optional embedding forwarding uses BECOMING_ENABLE_EMBEDDINGS=1 on Node and BECOMING_EMBEDDING_MODEL on Python. No vectors are persisted. Python still owns only model forwarding, including optional embeddings; it has no agent or billing logic. 

## Acceptance (separate functional and effect suites)

- Offline: npm --prefix agent-runtime test and npm --prefix agent-runtime run test:effects (fixture validation only). The original Python tests remain the comparison baseline, not proof of Node parity.
- Real-model explicit capability checks: start the Python gateway with real provider configuration, then npm --prefix agent-runtime run test:live. Uses isolated in-memory SQLite, fictional data, max 36 LLM calls, asserts DB writes, all seven growth tools, revisions and actual recalled IDs. Fails nonzero on assertion errors.
- Natural scenarios: BECOMING_EFFECT_MODE=scenarios npm --prefix agent-runtime run evaluate:live. Longitudinal: BECOMING_EFFECT_MODE=longitudinal npm --prefix agent-runtime run evaluate:live. Both reuse original fixtures, report actual turns, jobs, evidence and claims; no automatic quality verdict. Longitudinal uses production async job path drained after each turn and equal zero-turn recent history for the final baseline, simulated fixture dates, max 70 calls (not directly identical to the original Python CLI batching schedule).
- GitHub Actions Node agent real-model acceptance uses existing repository model secrets, explicit suite selection, no secret output, synthetic report artifacts. One exact commit message triggers the initial functional run; future routine pushes do not consume live model quota. The other suites require manual dispatch on the migration branch.

### Real-model acceptance diagnostics
The first two runs intentionally used synthetic databases, but incorrectly described positive memory/understanding statements as fictional inside the simulated user message. The model appropriately returned empty proposals. Positive fixtures now present ordinary first-person facts; the test harness, not the user message, marks all inputs as synthetic. The runtime's privacy and hypothetical-statement policy is unchanged. The legacy growth preview parser accepts only a recognized preview label and known snapshot fields; it discards model-generated snapshots, builds a fresh DB preview, and still requires one-time user confirmation. Regression tests cover forged snapshots and invalid approval fields.

Third live functional run (45949840033): memory and understanding passed; growth failed on a short sentence before the legacy preview header. The parser now recognizes either exact header after a bounded explanatory prefix; strict envelope validation, authoritative previews and user confirmation remain. The next one-shot acceptance workflow gates both original effect suites on functional success, runs in sequence, and writes separate synthetic reports (maximum 36 + 80 + 70 model calls). Routine pushes do not trigger model calls. Effect workflow completion is not a semantic quality verdict.

Fourth live run (45950118279): memory and understanding both passed again; growth update returned a differently named snapshot ("current"). The next revision avoids a field-by-field allowlist for legacy snapshot names. Only the known tool and schema-validated args are used; bounded structured snapshot metadata is discarded, approval/control fields are rejected, and previews are freshly reconstructed. Historical local previews are summarized only in model-facing context to avoid teaching the model to echo the presentation format; raw transcript and committed results remain unchanged. The one-shot full acceptance gate is retained.

Fifth live run (45950709911): memory passed; get_goal was answered from history without an actual read; SUPERSEDE repeatedly attempted to attach prior counter evidence and was rejected. Explicit named tool requests now require the requested tool, with one bounded retry for a missing protocol; ordinary dialogue is unchanged. Understanding retains strict validation and old version evidence, clarifies relation rules before generation, and uses a bounded sanitized validation feedback code on retry. The acceptance gate remains unchanged.

## Functional acceptance achieved (2026-11-27)

See [acceptance checkpoint and qualitative review](node-agent-acceptance-2026-11-27.md). The sixth real-model run passed all functional groups, all nine scenarios executed and all 30 longitudinal turns completed. Functional baseline accepted; remaining qualitative limitations are documented, not hidden. No automatic merge or new paid evaluation is triggered by this documentation-only checkpoint.


## Data lifecycle and request contracts (2026-12-09)

- Generated image assets are staged by a per-turn batch ID, then attached to the committed turn in the transcript database. Conversation deletion marks owned assets for deletion; startup recovery completes pending file cleanup. Legacy image references are backfilled to their owning turns before orphan cleanup.
- Goal-to-life-compass dimension links are stored in the growth database beside `growth_items`, with a foreign key and `ON DELETE CASCADE`. On startup, legacy links are imported from the transcript database idempotently; orphaned links are reported and discarded, and the legacy table is dropped only after the import commits.
- Background jobs use `pending`, `running`, `done`, `failed`, and `paused`. Jobs for disabled capabilities remain paused and resume when the capability is enabled. Unconfigured active job kinds fail startup rather than remaining indefinitely pending. Failed jobs are available from `GET /api/jobs/failed`; `POST /api/jobs/:id/retry` with an empty JSON object requests a retry.
- `POST /api/learning`, `POST /api/practice`, and `POST /api/fragments` require a UUID `Idempotency-Key` header. Replaying the same key, operation, and JSON payload returns the original result; reusing the key for a different operation or payload returns HTTP 409. The client should reuse the same key while retrying an uncertain request.
- Product API errors are classified at the HTTP boundary: malformed input 400, missing records 404, state/idempotency conflicts 409, oversized requests 413, and unexpected internal failures 500 with server-side error logging.
