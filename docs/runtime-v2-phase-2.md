# Runtime v2 Phase 2

The library entry points are `admitPlan(db, lease, input, services)` and `tick(db, lease, services)`. Admission returns structured validation errors or freezes the plan and creates its steps. A tick runs one bounded wave and returns the persisted run status. Callers own Phase 1 claim and heartbeat scheduling. A replacement worker supplies its new lease to the same tick. This phase adds no application entry point.

## Plans and bindings

The Zod schemas in `src/lib/runtime/plan.ts` define the serialized format. Node IDs are unique and references can read transitive dependencies. A map has a call template, a bounded collection and a scalar identity expression. Duplicate identities fail before a map dispatches. Branches choose a typed value in the fixed DAG. Waits accept a UTC timestamp or a named `runtime_signal` event on the run. A waiting timer or event yields the lease for a subsequent poll.

Paths use named fields and `[*]` array projection. Bindings accept a single `$ref` or `$tpl` key. Expressions are JSON trees, for example:

```json
{"op":"and","args":[
  {"op":"exists","arg":{"path":"item.account"}},
  {"op":"in","left":{"path":"item.currency"},"right":{"literal":["USD","EUR"]}}
]}
```

Bound parameter types come from the producer's declared output schema or an inferred transform shape. Literal arguments go through the existing AJV tool contract. The executor validates the resolved arguments again at dispatch. Tool outputs are data, including objects containing keys that resemble bindings or plan instructions.

## Authority and recovery

The host supplies current organization grants, account bindings and ceilings independently of the plan. The identifier resolver port matches `resolveAndBindAccountIdentifiers`. Its server-only implementation is exercised with a registered fake account in the tests. The AI port accepts an explicitly supplied, zero-cost fake for an LLM node or receipt-backed judge.

The catalog is tenant-scoped. `rt_tool_catalog.schema` holds the input schema, and Phase 2 adds `output_schema`, `scope` and the maximum cost per attempt in `cost_micros`. Existing rows need an explicit scope before admission. `rt_tool_policy.rate_limits.concurrency` supplies toolkit capacity. The smallest applicable per-tool cap wins across the toolkit, with a default of one. Catalog hints determine READ, WRITE or UNKNOWN. The last two use Phase 1's lowercase `write` mode and require an unexpired approval.

Approvals bind the exact toolkit, tool, version, account and resolved arguments within an organization, run and target node. An approval can be requested by the target itself or by an explicit predecessor. The deciding subject must match the requested member. Reconnection uses Phase 1's `resumeAfterReconnect`.

The executor reserves dispatch capacity and charges the declared cost bound in the same transaction that marks the effect dispatched. Tool calls count provider attempts, including retries. External actions count write attempts. The step ceiling counts DAG nodes. Runtime is elapsed database time since admission. Writes with the same resource key serialize across runs unless both declare independence. Uncertain writes retain a review barrier for conflicting writes.

The store keeps small outputs inline and puts outputs over 4 KiB in `rt_artifacts`. A step stores a projection and `output_ref`. Bindings fetch the specified subtree. Map items and pages resume from immutable receipts. A capped page collection persists an explicit partial flag, even when its count criterion passes.

Phase 1 calls the concurrency function `rt_claim_run` and its store helpers `claim`, `lockLease`, `release` and `resumeAfterReconnect`. Steps use `node_id` and `depends_on`. There is a `blocked` run status and a distinct `waiting_reconnection` status. Verification failures are recorded by criterion and reason in `rt_runs.verification`. A database guard also prevents direct completion of an admitted plan without successful verification.
