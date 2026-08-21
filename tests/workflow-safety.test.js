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
  assert.equal(workflow.split("if: github.event_name == 'pull_request' || steps.gate.outputs.should_scan == 'true'").length - 1, 3);
});

test('pull-request integration selects the complete semicolon-delimited second repair batch', () => {
  const expected = 'Gielissen;eXpo eXpert;Next Nature;Museum Boijmans Van Beuningen | Depot;V2_ Lab for the Unstable Media';
  assert.match(workflow, new RegExp(`REPAIR_SOURCES: .*${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.doesNotMatch(expected, /Museum Boijmans Van Beuningen \| Depot,V2_/);
  assert.match(workflow, /EXPANSION_BATCH_SIZE: .*'5'/);
});

test('Chromium setup avoids operating-system package installation and has a bounded timeout', () => {
  assert.match(workflow, /name: Install Chromium for browser fallback[\s\S]*?timeout-minutes: 10[\s\S]*?run: npx playwright install chromium/);
  assert.doesNotMatch(workflow, /playwright install --with-deps/);
  assert.match(workflow, /PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: '120000'/);
});
