import fs from 'node:fs';
import path from 'node:path';
import { findRoot, exists, read, write, readJson, writeJson, removeBlock, isGitRepo, git, log, c, isInteractive, confirm } from '../util.js';
import { CONFIG_PATH, loadConfig } from '../config.js';
import { codesliceEnabled, removeServers } from '../codeslice.js';
import { printActions } from '../scaffold.js';

// Tool-owned files: removed. History and user-owned files (RFCs, change records, STATUS, CHANGELOG, templates) are kept.
const OWN_FILES = [
  '.githooks/pre-commit',
  '.githooks/commit-msg',
  '.githooks/prepare-commit-msg',
  '.github/workflows/devrailsv2.yml',
  'azure-pipelines.devrailsv2.yml',
  'docs/guides/spec-guidelines.md',
  'docs/guides/workflow.md',
  'docs/guides/ticket-format.md',
];
const OWN_PATTERNS = [
  ['.claude/commands', /^rails-.*\.md$/],
  ['.claude/agents', /^rails-.*\.md$/],
  ['.github/prompts', /^rails-.*\.prompt\.md$/],
  ['.github/agents', /^rails-.*\.agent\.md$/],
];
const BLOCK_FILES = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'];
const KEPT = ['docs/rfc', 'docs/specs', 'docs/changes', 'docs/adr', 'docs/analysis', 'docs/migration', 'docs/STATUS.md', 'CHANGELOG.md', '.github/pull_request_template.md', '.github/ISSUE_TEMPLATE'];
// Removed only when empty, children before parents
const PRUNE_DIRS = ['.githooks', '.claude/commands', '.claude/agents', '.claude', '.github/prompts', '.github/agents', '.github/workflows', '.github', 'docs/guides'];

/** Drop the given lines (exact match); delete the file if nothing else is left. */
function removeLines(root, rel, lines, actions, dryRun) {
  const p = path.join(root, rel);
  if (!exists(p)) return;
  const cur = read(p);
  const next = cur.split(/\r?\n/).filter((l) => !lines.includes(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (next === cur.trim()) return;
  if (!dryRun) next ? write(p, next + '\n') : fs.rmSync(p);
  actions.push({ rel, act: next ? 'removed devrailsv2 lines' : 'deleted (only devrailsv2 lines)' });
}

function removeClaudeHooks(root, actions, dryRun) {
  const p = path.join(root, '.claude/settings.json');
  const settings = readJson(p, null);
  if (!settings?.hooks) return;
  const before = JSON.stringify(settings);
  for (const [event, list] of Object.entries(settings.hooks)) {
    if (!Array.isArray(list)) continue;
    const kept = list.filter((e) => !JSON.stringify(e).includes('devrailsv2.js'));
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  if (JSON.stringify(settings) === before) return;
  const empty = !Object.keys(settings).length;
  if (!dryRun) empty ? fs.rmSync(p) : writeJson(p, settings);
  actions.push({ rel: '.claude/settings.json', act: empty ? 'deleted (only devrailsv2 hooks)' : 'removed devrailsv2 hooks' });
}

export function uninstallActions(root, cfg, { dryRun = false } = {}) {
  const actions = [];
  const rm = (rel) => {
    if (!exists(path.join(root, rel))) return;
    if (!dryRun) fs.rmSync(path.join(root, rel), { recursive: true, force: true });
    actions.push({ rel, act: 'deleted' });
  };

  // Enforcement first: git hooks, Claude Code hooks, CI
  if (isGitRepo(root) && git(['config', 'core.hooksPath'], root).stdout === '.githooks') {
    if (!dryRun) git(['config', '--unset', 'core.hooksPath'], root);
    actions.push({ rel: 'git config core.hooksPath', act: 'unset' });
  }
  removeClaudeHooks(root, actions, dryRun);
  for (const rel of OWN_FILES) rm(rel);
  for (const [dir, re] of OWN_PATTERNS) {
    const abs = path.join(root, dir);
    if (exists(abs)) for (const f of fs.readdirSync(abs).filter((f) => re.test(f))) rm(`${dir}/${f}`);
  }
  if (codesliceEnabled(cfg)) actions.push(...removeServers(root, ['codeslice'], { dryRun }));

  // Instruction files: drop the managed block, keep the user's own text
  for (const rel of BLOCK_FILES) {
    const p = path.join(root, rel);
    if (!exists(p)) continue;
    const cur = read(p);
    const next = removeBlock(cur);
    if (next === cur) continue;
    if (!dryRun) next ? write(p, next) : fs.rmSync(p);
    actions.push({ rel, act: next ? 'removed managed block' : 'deleted (only managed block)' });
  }
  removeLines(root, 'CHANGELOG.md', ['<!-- devrailsv2:unreleased -->'], actions, dryRun);
  removeLines(root, '.gitignore', ['# devrailsv2 (local state)', '.rails/state.json', '.rails/runtime/', ...(codesliceEnabled(cfg) ? ['.codecanvas/'] : [])], actions, dryRun);
  removeLines(root, '.gitattributes', ['# devrailsv2', '.githooks/* text eol=lf', '.rails/tool/** text eol=lf'], actions, dryRun);

  // Config, state and the vendored CLI last (this may be the copy that is running)
  rm('.rails');
  if (!dryRun) {
    for (const d of PRUNE_DIRS) {
      const abs = path.join(root, d);
      if (exists(abs) && !fs.readdirSync(abs).length) fs.rmdirSync(abs);
    }
  }
  return actions;
}

export default async function uninstall({ flags }) {
  const root = findRoot();
  if (!exists(path.join(root, CONFIG_PATH))) throw new Error(`devrailsv2 is not installed in ${root} (no ${CONFIG_PATH}).`);
  const cfg = loadConfig(root);
  const dryRun = !!flags['dry-run'];
  if (!dryRun) {
    if (isInteractive(flags)) {
      log.warn('This removes the devrailsv2 hooks, CI gate, prompts, agents, config and vendored CLI from this repository.');
      if (!(await confirm('Uninstall devrailsv2?', false))) {
        log.info('Nothing changed.');
        return 1;
      }
    } else if (!flags.yes) throw new Error('Uninstalling needs confirmation. Run it in a terminal, or pass --yes.');
  }

  printActions(uninstallActions(root, cfg, { dryRun }), log);
  const kept = KEPT.filter((rel) => exists(path.join(root, rel)));
  if (kept.length) log.info(`\nKept (your history and templates; delete what you don't want):\n${kept.map((k) => `  ${k}`).join('\n')}`);
  if (dryRun) {
    log.info(c.dim('\nDry run: nothing was changed.'));
    return 0;
  }
  log.info(`\nCommit the removal:
  git add -A && git commit -m "Remove devrailsv2"
Then remove the server-side settings:
  GitHub       branch protection: drop the required "devrailsv2" status check; delete the "${cfg.approval?.prLabel || 'rfc-approved'}" label if unused
  Azure Repos  remove the build-validation policy that ran azure-pipelines.devrailsv2.yml`);
  return 0;
}
