import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const task = 'elaborating-release';

/** Receipts are created only after every deployment job succeeds. */
export function checkProductionRelease(api, repository, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full release SHA.');
  const path = `repos/${repository}`;
  const [last] = api(`${path}/deployments?environment=production&task=${task}&per_page=1`);
  if (!last || last.sha === sha) return last;
  // The comparison can contain megabytes of file patches. Ask gh to emit only
  // the ancestry verdict before its output reaches Node's subprocess buffer.
  const { status } = api(`${path}/compare/${last.sha}...${sha}`, undefined, '{status}');
  if (status !== 'ahead') throw new Error(`Refusing to replace production ${last.sha} with ${sha} (${status}).`);
  return last;
}

export function recordProductionRelease(api, repository, sha, runUrl) {
  const last = checkProductionRelease(api, repository, sha);
  const base = `repos/${repository}/deployments`;
  const receipt = last?.sha === sha ? last : api(base, {
    ref: sha, task, environment: 'production', auto_merge: false, required_contexts: [],
    production_environment: true, description: 'Verified production deployment',
  });
  api(`${base}/${receipt.id}/statuses`, {
    state: 'success', auto_inactive: false, log_url: runUrl,
    description: 'All production deployment jobs completed',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, sha] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error('Expected GITHUB_REPOSITORY.');
  const api = (endpoint, body, select) => JSON.parse(execFileSync('gh', [
    'api', endpoint, ...(body ? ['--method', 'POST', '--input', '-'] : []),
    ...(select ? ['--jq', select] : []),
  ], { encoding: 'utf8', input: body ? JSON.stringify(body) : undefined }));
  if (mode === 'check') checkProductionRelease(api, repository, sha);
  else if (mode === 'record') {
    if (!process.env.GITHUB_RUN_ID) throw new Error('Expected GITHUB_RUN_ID.');
    recordProductionRelease(api, repository, sha, `${process.env.GITHUB_SERVER_URL}/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`);
  } else throw new Error('Expected check or record.');
}
