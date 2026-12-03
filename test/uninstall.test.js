import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cli, sh, git, initRepo, hook, write, read, tmpDir } from './helpers.js';
import { removeBlock } from '../src/util.js';

const has = (dir, rel) => fs.existsSync(path.join(dir, rel));

test('managed block is removed and the user text kept', () => {
  const block = '<!-- devrailsv2:start -->\nRULES\n<!-- devrailsv2:end -->';
  assert.equal(removeBlock(`# Mine\nUse pnpm.\n\n${block}\n`), '# Mine\nUse pnpm.\n');
  assert.equal(removeBlock(`# Top\n\n${block}\n\n## Bottom\n`), '# Top\n\n## Bottom\n');
  assert.equal(removeBlock(`${block}\n`), '');
  assert.equal(removeBlock('# No block\n'), '# No block\n');
});

test('uninstall removes tooling, keeps history and the user\'s own settings and text', () => {
  const dir = tmpDir('uninstall');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'AGENTS.md', '# Team notes\nUse pnpm.\n');
  write(dir, '.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(pnpm test)'] } }));
  write(dir, '.gitignore', 'node_modules/\n');
  write(dir, 'package.json', '{}');
  assert.equal(cli(dir, ['init', '--yes', '--tracker', 'none']).code, 0);

  let r = cli(dir, ['uninstall', '--dry-run']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\.rails\s+deleted/);
  assert.ok(has(dir, '.rails/config.json'), 'dry run changed files');

  r = cli(dir, ['uninstall']);
  assert.equal(r.code, 1);
  assert.match(r.out, /needs confirmation/);

  r = cli(dir, ['uninstall', '--yes']);
  assert.equal(r.code, 0, r.out);
  for (const f of ['.rails', '.githooks', 'CLAUDE.md', '.github/copilot-instructions.md', '.github/workflows', '.github/prompts', '.github/agents', '.claude/commands', '.claude/agents', 'docs/guides']) {
    assert.ok(!has(dir, f), `${f} still there`);
  }
  for (const f of ['docs/rfc', 'docs/STATUS.md', 'CHANGELOG.md', '.github/pull_request_template.md']) assert.ok(has(dir, f), `${f} removed`);
  assert.equal(read(dir, 'AGENTS.md'), '# Team notes\nUse pnpm.\n');
  assert.deepEqual(JSON.parse(read(dir, '.claude/settings.json')), { permissions: { allow: ['Bash(pnpm test)'] } });
  assert.equal(read(dir, '.gitignore'), 'node_modules/\n');
  assert.ok(!has(dir, '.gitattributes'));
  assert.doesNotMatch(read(dir, 'CHANGELOG.md'), /devrailsv2:unreleased/);
  assert.equal(git(dir, 'config', 'core.hooksPath').out.trim(), '');

  // plain commits work again
  write(dir, 'src/a.js', 'x');
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-q', '-m', 'no RFC needed').code, 0);
});

test('uninstall runs from the vendored copy and is blocked for agents', () => {
  const dir = initRepo('uninstall-vendored');
  assert.equal(hook(dir, { tool_name: 'Bash', tool_input: { command: 'node .rails/tool/bin/devrailsv2.js uninstall --yes' } }).code, 2);
  assert.equal(hook(dir, { tool_name: 'Bash', tool_input: { command: 'npx devrailsv2 uninstall' } }).code, 2);

  const r = sh(dir, process.execPath, ['.rails/tool/bin/devrailsv2.js', 'uninstall', '--yes']);
  assert.equal(r.code, 0, r.out);
  assert.ok(!has(dir, '.rails'));
  assert.ok(!has(dir, '.claude/settings.json'), 'settings with only devrailsv2 hooks should be deleted');
  assert.equal(cli(dir, ['uninstall', '--yes']).code, 1, 'second run should report not installed');
});
