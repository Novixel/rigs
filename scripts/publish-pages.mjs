// Retire the old static copy at https://novixel.ca/rigs/ (GitHub Pages, gh-pages branch):
// replace it with pages-redirect/, which sends people to https://gotorig.ca, brings their saved
// sites along in the link (#import=), and clears the old app's offline copy from their phone.
// GoToRig itself deploys from GitHub to Railway; this only touches the gh-pages branch. The old
// app stays in main's history (public/), so nothing is lost by replacing that branch.
//
// Usage: npm run publish:pages   (once, when GoToRig is ready to take over from novixel.ca/rigs)
import { execFileSync } from 'node:child_process';

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: opts.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' });
const git = (...args) => run('git', args, { capture: true }).trim();

if (git('status', '--porcelain', '--', 'pages-redirect')) {
  console.error('Commit the changes in pages-redirect/ first.');
  process.exit(1);
}
const site = git('subtree', 'split', '--prefix', 'pages-redirect');
run('git', ['push', '--force', 'origin', `${site}:refs/heads/gh-pages`]);
console.log(`\nPublished the redirect (${site.slice(0, 8)}); GitHub Pages updates novixel.ca/rigs/ in about a minute.`);
