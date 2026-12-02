import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillFlags } from './push-migrations.mjs';

const history = (...rows) => JSON.stringify({ migrations: rows.map(([local, remote]) => ({ local, remote })) });
test('new and normally ordered installs use the default migration behavior', () => {
  assert.deepEqual(backfillFlags(history()), []);
  assert.deepEqual(backfillFlags(history(['20261116011558','20261116011558'], ['20261202004659',''])), []);
});
test('only reviewed gaps in the published histories can use include-all', () => {
  for (const id of ['20261110211124', '20261116005912']) {
    assert.deepEqual(backfillFlags(history([id,''], ['20261117180717','20261117180717'])), ['--include-all']);
  }
  assert.throws(() => backfillFlags(history(['20260101000000',''], ['20261117180717','20261117180717'])), /Unexpected historical/);
});
test('rejects remote-only versions and unrecognized history', () => {
  assert.throws(() => backfillFlags(history(['','20261117180717'])), /missing locally/);
  assert.throws(() => backfillFlags('{}'), /Unrecognized/);
  assert.throws(() => backfillFlags(history(['malformed',''])), /Unrecognized/);
});
