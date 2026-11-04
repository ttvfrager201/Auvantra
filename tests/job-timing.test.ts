import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestTiming } from "../src/lib/jobs/timing";
test("common timing intent proposes a schedule without registering anything", () => {
  assert.equal(suggestTiming("Every morning check emails")?.hour, 9);
  assert.equal(suggestTiming("Every Friday at 2pm check sales")?.weekday, 5);
  assert.equal(suggestTiming("Every Friday at 2pm check sales")?.hour, 14);
  assert.equal(
    suggestTiming("Every time a customer submits an inquiry prepare a reply")
      ?.timing,
    "event",
  );
  assert.equal(suggestTiming("Check my email"), undefined);
  assert.equal(suggestTiming("Daily at 25 check email"), undefined);
  assert.equal(suggestTiming("Daily at 9:30 check email")?.minute, 30);
});
