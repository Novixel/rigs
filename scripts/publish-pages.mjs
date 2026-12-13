// Manual publish for when GitHub Actions can't run (e.g. account billing lock):
// rebuild rig data, commit it to main, and push public/ to the gh-pages branch that
// GitHub Pages serves at https://novixel.ca/rigs/ (Pages source: "Deploy from a branch",
// gh-pages, /). Usage: npm run publish:pages
import { execFileSync } from 'node:child_process';

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: opts.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' });
const git = (...args) => run('git', args, { capture: true }).trim();

if (git('status', '--porcelain', '--', '.', ':!public/data/rigs.json')) {
  console.error('Uncommitted changes besides rigs.json — commit or stash them first.');
  process.exit(1);
}

run(process.execPath, ['scripts/build-data.mjs']);

git('add', 'public/data/rigs.json');
if (git('diff', '--cached', '--name-only')) {
  git('commit', '-m', `Update rig data ${new Date().toISOString().slice(0, 10)}`);
}

const site = git('subtree', 'split', '--prefix', 'public');
run('git', ['push', 'origin', 'main', `${site}:refs/heads/gh-pages`]);
console.log(`\nPublished ${site.slice(0, 8)}; GitHub Pages rebuilds novixel.ca/rigs/ in about a minute.`);
