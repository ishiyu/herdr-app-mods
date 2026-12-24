// claude に渡すテレメトリの属性（src/lib/otel.ts）。next-actions を通した値は tests/run.sh の
// test_next_actions_runs_in_project_repo_and_writes_report
import { test } from "node:test";
import assert from "node:assert/strict";
import { otelResourceAttributes } from "../src/lib/otel.ts";

test("project のフォルダの最後の名前と、渡した属性を , でつなぐ", () => {
  assert.equal(
    otelResourceAttributes("/repo/.local/local-projects/demo", "local_projects.role=next-actions"),
    "local_projects.project=demo,local_projects.role=next-actions",
  );
  assert.equal(otelResourceAttributes("demo", "local_projects.thread=t001"), "local_projects.project=demo,local_projects.thread=t001");
});
