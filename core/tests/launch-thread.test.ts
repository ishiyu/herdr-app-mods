// thread の claude を起動するときの決まり（src/lib/launch-thread.ts）。message の再開での使われ方は tests/run.sh の
// test_message_resumes_with_effort_of_model
import { test } from "node:test";
import assert from "node:assert/strict";
import { threadEffort } from "../src/lib/launch-thread.ts";

test("threadEffort は opus・sonnet に high を返し、ほかの model では投げる", () => {
  assert.equal(threadEffort("opus"), "high");
  assert.equal(threadEffort("sonnet"), "high");
  assert.throws(() => threadEffort("haiku"), { message: "thread の effort を決められない model です: haiku" });
  assert.throws(() => threadEffort(""), { message: "thread の effort を決められない model です: " });
});
