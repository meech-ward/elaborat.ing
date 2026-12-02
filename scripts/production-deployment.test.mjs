import { expect, test } from 'bun:test';
import { checkProductionRelease, recordProductionRelease } from './production-deployment.mjs';

const previous = 'a'.repeat(40);
const candidate = 'b'.repeat(40);
function fixture(latest, relation) {
  const writes = [];
  const api = (path, body) => {
    if (body) { writes.push({ path, body }); return { id: 10 }; }
    if (path.includes('?')) return latest ? [{ id: 5, sha: latest }] : [];
    return { status: relation };
  };
  return { api, writes };
}

test('first release, new descendant and same-release retry pass preflight', () => {
  for (const [latest, relation] of [[null], [previous, 'ahead'], [candidate]]) {
    const { api, writes } = fixture(latest, relation);
    checkProductionRelease(api, 'org/repo', candidate);
    expect(writes).toEqual([]);
  }
});

test('large comparisons request only the ancestry verdict from gh', () => {
  const api = (path, body, select) => {
    if (path.includes('/deployments?')) return [{ sha: previous }];
    expect(path).toBe(`repos/org/repo/compare/${previous}...${candidate}`);
    expect(body).toBeUndefined();
    expect(select).toBe('{status}');
    return { status: 'ahead' };
  };
  expect(checkProductionRelease(api, 'org/repo', candidate)).toEqual({ sha: previous });
});

test('an older green build or divergent manual candidate cannot replace production', () => {
  for (const status of ['behind', 'diverged']) {
    const { api, writes } = fixture(previous, status);
    expect(() => recordProductionRelease(api, 'org/repo', candidate, 'url')).toThrow('Refusing');
    expect(writes).toEqual([]);
  }
});

test('record the exact shipped SHA and reuse its receipt after a status-write failure', () => {
  const first = fixture(previous, 'ahead');
  recordProductionRelease(first.api, 'org/repo', candidate, 'url');
  expect(first.writes[0].body).toMatchObject({ ref: candidate, environment: 'production', auto_merge: false });
  expect(first.writes[1].path).toEndWith('/10/statuses');
  const retry = fixture(candidate);
  recordProductionRelease(retry.api, 'org/repo', candidate, 'url');
  expect(retry.writes).toHaveLength(1);
  expect(retry.writes[0].path).toEndWith('/5/statuses');
});
