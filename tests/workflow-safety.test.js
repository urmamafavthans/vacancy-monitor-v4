import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/expansion-scan.yml', import.meta.url), 'utf8');

test('pull-request integration runs only for same-repository branches', () => {
  assert.match(workflow, /pull_request:\n\s+branches:\n\s+- main/);
  assert.match(workflow, /if: github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
});

test('pull-request integration forces every Sheet-aware step into dry-run mode', () => {
  const dryRunExpression = "DRY_RUN: ${{ github.event_name == 'pull_request' || (github.event_name == 'workflow_dispatch' && inputs.dry_run == true) }}";
  assert.equal(workflow.split(dryRunExpression).length - 1, 3);
  assert.match(workflow, /FORCE_DUE: \$\{\{ github\.event_name == 'pull_request' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.force_due == true\) \}\}/);
});
