import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// These generated migrations were developed on branches with different
// published histories. Both upgrade paths run in CI before deployment.
const historical = new Set([
  '20261110211124', '20261110211158', '20261110211627',
  '20261116005912', '20261116010733', '20261116011558',
  '20261209100836', '20261209101418', '20261209102521', '20261211003132',
  // Dated before the two membership migrations, which production got first.
  '20261228043111', '20261228084023', '20261229131746',
  '20261230145435', '20261230150029', '20261230154200',
]);

export function backfillFlags(list) {
  const { migrations } = JSON.parse(list);
  if (!Array.isArray(migrations)) throw new Error('Unrecognized Supabase migration history.');
  const pending = [];
  let latest = '';
  for (const { local, remote } of migrations) {
    if (![local, remote].every(id => typeof id === 'string' && /^(?:\d{14})?$/.test(id)) || (!local && !remote)) {
      throw new Error('Unrecognized migration history row.');
    }
    if (remote && remote !== local) throw new Error(`Remote migration ${remote} is missing locally.`);
    if (remote && remote > latest) latest = remote;
    if (!remote) pending.push(local);
  }
  const earlier = pending.filter(id => id < latest);
  const unexpected = earlier.filter(id => !historical.has(id));
  if (unexpected.length) throw new Error(`Unexpected historical migrations: ${unexpected.join(', ')}.`);
  return earlier.length ? ['--include-all'] : [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const cli = ['x', 'supabase@3.6.0'];
  const history = execFileSync('bun', [...cli, 'migration', 'list', '--output-format', 'json', ...args.filter(arg => arg !== '--skip-vault')], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  const push = [...cli, 'db', 'push', ...backfillFlags(history), ...args];
  execFileSync('bun', [...push, '--dry-run'], { stdio: 'inherit' });
  execFileSync('bun', [...push, '--yes'], { stdio: 'inherit' });
}
