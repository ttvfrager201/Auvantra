/** Opt-in real end-to-end test. Requires a signed-in owner cookie and a running web/worker pair. */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
async function main() {
  const base = process.env.APP_URL || "http://localhost:3000";
  const cookie = process.env.WORKFLOW_TEST_COOKIE;
  if (!cookie) {
    console.info(
      "SKIPPED: Set WORKFLOW_TEST_COOKIE to a signed-in owner session and start the workflow worker. No external app actions were performed.",
    );
  } else {
    async function request(path: string, body?: unknown) {
      const response = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: cookie!,
          Origin: new URL(base).origin,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || `HTTP ${response.status}`);
      return result;
    }
    const snapshot = await request("/api/workflows");
    const integrations = await request("/api/integrations?statusOnly=1");
    assert.ok(
      integrations.connected.includes("github"),
      "Connect GitHub before running this opt-in test.",
    );
    assert.ok(
      integrations.connected.includes("googledrive"),
      "Connect Google Drive before running this opt-in test.",
    );
    const employee = snapshot.agents.find(
      (a: { status: string; toolLimit: number }) =>
        a.status === "active" && a.toolLimit >= 2,
    );
    assert.ok(
      employee,
      "An active employee with a tool budget of at least two is required.",
    );
    const definition = {
      name: "Read-only end-to-end verification",
      purpose:
        "Retrieve up to 5 GitHub repositories and Google Drive files. Do not modify any external application.",
      employeeId: employee.id,
      trigger: "manual",
      retries: 1,
      steps: [
        {
          name: "GitHub repositories",
          employeeId: employee.id,
          toolkit: "github",
          instruction:
            "List up to 5 repositories accessible to the current connected account. Read only; never create or modify a record.",
          arguments: {},
          approval: false,
        },
        {
          name: "Google Drive files",
          employeeId: employee.id,
          toolkit: "googledrive",
          instruction:
            "List up to 5 files accessible to the current connected Google Drive account. Read only; never create or modify a record.",
          arguments: {},
          approval: false,
        },
      ],
    };
    const workflow = await request("/api/workflows", {
      action: "save",
      definition,
    });
    let runId: string | undefined;
    try {
      await request("/api/workflows", { action: "activate", id: workflow.id });
      const run = await request("/api/workflows", {
        action: "test",
        id: workflow.id,
        key: crypto.randomUUID(),
      });
      runId = run.id;
      let finished = false;
      for (let attempt = 0; attempt < 90; attempt++) {
        const state = await request("/api/workflows");
        const current = state.runs.find((r: { id: string }) => r.id === run.id);
        if (current?.status === "completed") {
          const outputs = state.steps.filter(
            (s: { run_id: string }) => s.run_id === run.id,
          );
          assert.equal(outputs.length, 2);
          assert.ok(
            outputs.every(
              (s: { output: string }) =>
                JSON.parse(s.output).successful === true,
            ),
          );
          console.info(
            "PASS: Real GitHub and Google Drive read operations completed through the durable worker. Results retained in workflow history.",
          );
          finished = true;
          break;
        }
        if (
          ["failed", "cancelled", "waiting_approval"].includes(current?.status)
        )
          throw new Error(
            `Read-only verification stopped with status ${current.status}. Inspect workflow history.`,
          );
        await delay(2000);
      }
      assert.ok(
        finished,
        "Timed out waiting for the worker. Verify its service-role key and shared storage.",
      );
    } finally {
      if (runId)
        await request("/api/workflows", { action: "cancel", id: runId });
      await request("/api/workflows", { action: "pause", id: workflow.id });
    }
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Read-only workflow verification failed.",
  );
  process.exitCode = 1;
});
