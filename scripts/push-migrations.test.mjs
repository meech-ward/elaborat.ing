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
  const live = ['20261209100836', '20261209101418', '20261209102521', '20261211003132'].map(id => [id, '']);
  assert.deepEqual(backfillFlags(history(...live, ['20261223072116','20261223072116'], ['20261225190000',''])), ['--include-all']);
  assert.throws(() => backfillFlags(history(['20261209100837',''], ['20261223072116','20261223072116'])), /Unexpected historical/);
  assert.throws(() => backfillFlags(history(['20260101000000',''], ['20261117180717','20261117180717'])), /Unexpected historical/);
});
test('changes older than the two membership migrations can be published before or after them', () => {
  const waiting = ['20261228043111', '20261228084023', '20261229131746', '20261230145435', '20261230150029', '20261230154200'];
  const membership = ['20261231002014', '20261231032222'];
  const applied = id => [id, id];
  const pending = id => [id, ''];
  const production = [...waiting.map(pending), ...membership.map(applied)];
  assert.deepEqual(backfillFlags(history(...production)), ['--include-all']);
  assert.deepEqual(backfillFlags(history(...waiting.map(applied), ...membership.map(pending))), []);
  assert.throws(() => backfillFlags(history(pending('20261230154201'), ...production)), /Unexpected historical/);
});
test('rejects remote-only versions and unrecognized history', () => {
  assert.throws(() => backfillFlags(history(['','20261117180717'])), /missing locally/);
  assert.throws(() => backfillFlags('{}'), /Unrecognized/);
  assert.throws(() => backfillFlags(history(['malformed',''])), /Unrecognized/);
});
