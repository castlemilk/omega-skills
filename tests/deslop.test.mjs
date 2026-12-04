import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Package/contract checks plus the two local helpers. They do not measure review quality.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skill = resolve(process.env.DESLOP_TEST_SKILL_DIR || join(root, 'skills', 'deslop'));
const lenses = ['unslop', 'impeccable', 'gpt-taste', 'design-taste-frontend', 'vercel-react-best-practices', 'vercel-composition-patterns'];

async function walk(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    assert(!entry.isSymbolicLink(), `Unexpected symlink: ${entry.name}`);
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else {
      assert(entry.isFile(), `Unexpected non-file: ${path}`);
      files.push(path);
    }
  }
  return files;
}

const contents = new Map(await Promise.all((await walk(skill)).map(async path => [
  relative(skill, path).split(sep).join('/'), await readFile(path, 'utf8'),
])));
const main = contents.get('SKILL.md');

function assertNoPrivatePayload(text) {
  const forbidden = [
    /https?:\/\/chatgpt\.com\/(?:c|space)\//i,
    /\bpage_[a-f0-9]{16,}\b/i,
    /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\/(?:Users|home)\/[^\s/]+\//,
    /\bplanck\b/i,
    /OPENAI_API_KEY|view_image/,
  ];
  for (const pattern of forbidden) assert(!pattern.test(text), `Private payload or host-specific detail: ${pattern}`);
}

test('portable bundle has exactly the intended text files', () => {
  const expected = ['SKILL.md', 'agents/openai.yaml', 'references/setup.md', 'scripts/gallery.mjs', 'scripts/image-prompt.mjs'];
  assert.deepEqual([...contents.keys()].sort(), expected.sort());
  for (const [name, text] of contents) {
    assert(text.trim().length > 0, `${name} is empty`);
    assert(text.endsWith('\n'), `${name} lacks a final newline`);
    assert(!text.includes('\uFFFD'), `${name} has invalid text decoding`);
  }
});

test('skill discovery metadata and the three-stage contract are present', () => {
  const frontmatter = main.match(/^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/)?.[1];
  assert(frontmatter, 'SKILL.md needs YAML frontmatter');
  assert.match(frontmatter, /^name: deslop$/m);
  const description = frontmatter.match(/^description: (.+)$/m)?.[1];
  assert(description && description.length <= 1024, 'A concise discovery description is required');
  assert(main.split(/\r?\n/).length < 500, 'Keep the main skill concise');
  assert.match(main, /^# Deslop UI review$/m);
  for (const heading of ['## 1. Critique and count', '## 2. Fix the findings', '## 3. Recheck and decide']) assert(main.includes(heading), heading);
  assert(main.includes('**O ≤ floor(B / 2)**'), 'The stopping rule must be stated');
  assert(main.includes('Unslop by Damir Sokolovsky is used under CC BY 4.0'), 'Keep the Unslop attribution');
  for (const helper of ['scripts/image-prompt.mjs', 'scripts/gallery.mjs']) {
    assert(main.includes(`"<skill-dir>/${helper}`), `The entry point must locate ${helper} relative to the installed skill`);
  }
});

test('agent manifest names this skill', () => {
  const agent = contents.get('agents/openai.yaml');
  assert.match(agent, /^interface:\n/);
  for (const field of ['display_name', 'short_description', 'default_prompt']) {
    assert.match(agent, new RegExp(`^  ${field}: "[^"\\n]+"$`, 'm'));
  }
  assert(agent.includes('$deslop'));
});

test('all relative documentation links resolve inside the installed bundle', async () => {
  let checked = 0;
  for (const [name, text] of contents) {
    if (!name.endsWith('.md')) continue;
    for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const path = resolve(dirname(resolve(skill, name)), target);
      const rel = relative(skill, path);
      assert(rel !== '..' && !rel.startsWith(`..${sep}`), 'Bundled links must not escape the skill');
      await readFile(path, 'utf8');
      checked++;
    }
    assert.equal((text.match(/^```/gm) ?? []).length % 2, 0, `${name} has an unclosed code fence`);
  }
  assert(checked >= 1, 'The entry point must link its setup guide');
});

test('publication contains no known private identifiers or host-specific details', () => {
  for (const [name, text] of contents) {
    assertNoPrivatePayload(text);
    assert(!/(?:^|\/)(?:runtime|state|ledger|node_modules|\.git)(?:\/|\.)/.test(name), name);
  }
  assert.throws(() => assertNoPrivatePayload('https://' + 'chatgpt.com/space/' + 'private-example'));
  assert.throws(() => assertNoPrivatePayload('See /' + 'Users/someone/' + 'project'));
  assert.throws(() => assertNoPrivatePayload('Read the Planck DESIGN.md'));
});

test('the six review lenses agree across the instructions and prompt builder', () => {
  const table = main.slice(main.indexOf('| Skill | Evidence to inspect |'), main.indexOf('Resolve conflicts'));
  const listed = [...table.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map(m => m[1]);
  const builder = contents.get('scripts/image-prompt.mjs').match(/^const skills = \[([^\]]*)\];/m)?.[1].split(', ').map(name => name.replaceAll("'", ''));
  assert.equal(listed.length, 6, 'The instructions must tabulate every lens');
  for (const names of [listed, builder]) assert.deepEqual([...names].sort(), [...lenses].sort());
});

test('repository test and installer entry points include the skill', async () => {
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const smoke = await readFile(resolve(root, 'scripts/smoke-install.mjs'), 'utf8');
  const readme = await readFile(resolve(root, 'README.md'), 'utf8');
  assert(pkg.scripts.test.includes('tests/deslop.test.mjs'));
  assert(smoke.includes("'futurist-research', 'deslop'"));
  assert(readme.includes('skills/deslop/SKILL.md'));
  assert(readme.includes('--skill deslop'));
  for (const invocation of ['$deslop', '/deslop']) assert(readme.includes(invocation));
});

test('build prompts against the target project and pair its screenshot evidence', async t => {
  const project = await mkdtemp(join(tmpdir(), 'deslop project '));
  t.after(() => rm(project, { recursive: true, force: true }));
  const run = (helper, ...args) => execFileSync(process.execPath, [join(skill, 'scripts', helper), ...args], {
    cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const png = () => Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const designRules = { palette: 'Slate canvas', typography: 'Serif headers', layout: 'Two columns', components: 'Shared rows' };
  const brief = {
    surfaceFamily: 'Checkout', screen: 'Order review', decisions: 'Confirm the total',
    evidence: 'Order total $45', encoding: 'Line items', density: 'Three rows', designRules,
    review: Object.fromEntries(lenses.map(lens => [lens, 'Keep line items aligned'])),
    options: [{ name: 'Rows', composition: 'Group by item', checks: 'Total stays visible' }],
  };
  const saveBrief = value => writeFile(join(project, 'brief.json'), JSON.stringify(value));
  await saveBrief(brief);
  const rules = Object.values(designRules).join('\n');
  await writeFile(join(project, 'DESIGN.md'), rules);
  const prompt = run('image-prompt.mjs', 'brief.json', 'Rows');
  for (const text of ['Order total $45', 'Keep line items aligned', 'Group by item', 'Total stays visible', 'Serif headers']) {
    assert(prompt.includes(text), `The prompt must carry: ${text}`);
  }
  await saveBrief({ ...brief, review: { ...brief.review, unslop: 'Implementation only: memoize the rows', impeccable: 'Inapplicable: no form here' } });
  const filtered = run('image-prompt.mjs', 'brief.json', 'Rows');
  assert(!filtered.includes('memoize the rows') && !filtered.includes('no form here'), 'Code-only and inapplicable lenses stay out of the image prompt');
  assert(filtered.includes('Keep line items aligned'));
  assert.throws(() => run('image-prompt.mjs', 'brief.json', 'Columns'), /Unknown design option: Columns/);
  await writeFile(join(project, 'DESIGN.md'), '');
  assert.throws(() => run('image-prompt.mjs', 'brief.json', 'Rows'), /designRules.palette/);
  await writeFile(join(project, 'design notes.md'), rules);
  assert.match(run('image-prompt.mjs', 'brief.json', 'Rows', 'design notes.md'), /Serif headers/);

  for (const stage of ['before', 'after']) {
    const dir = join(project, 'review', stage);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'checkout mobile.png'), png());
  }
  await writeFile(join(project, 'review', 'before', 'checkout desktop.png'), png());
  await mkdir(join(project, 'review', 'directions'), { recursive: true });
  await writeFile(join(project, 'review', 'directions', 'selected-rows.png'), png());
  await writeFile(join(project, 'review', 'directions', 'notes.md'), '# Notes\n');
  await writeFile(join(project, 'review', 'review.json'), JSON.stringify({
    summary: 'Fixed 3 of 4 findings.\nThe <checkout> flow passes.',
    comparisons: { 'checkout mobile.png': 'Moved the total above the actions.' },
  }));
  const gallery = run('gallery.mjs', 'review').trim();
  assert.equal(await realpath(gallery), await realpath(join(project, 'review', 'index.html')));
  const html = await readFile(gallery, 'utf8');
  for (const stage of ['before', 'after']) assert.ok(html.includes('src="' + stage + '/checkout%20mobile.png"'));
  assert.ok(html.includes('src="before/checkout%20desktop.png"'));
  assert.equal(html.match(/Screenshot unavailable/g)?.length, 1, 'Only the missing after capture is flagged');
  assert.ok(html.includes('Fixed 3 of 4 findings.\nThe &lt;checkout&gt; flow passes.'));
  assert.ok(html.includes('href="#comparison-2"') && html.includes('id="comparison-2"'));
  assert.match(html.split('id="comparison-2"')[1], /Moved the total above the actions/);
  for (const text of ['Creative directions', 'Selected · rows', 'src="directions/selected-rows.png"', 'directions/notes.md']) {
    assert(html.includes(text), `The gallery must include: ${text}`);
  }
  const summaryOnly = join(project, 'blocked');
  await mkdir(summaryOnly);
  await writeFile(join(project, 'blocked', 'review.json'), '{"summary":"Browser capture blocked."}');
  assert.match(await readFile(run('gallery.mjs', 'blocked').trim(), 'utf8'), /Browser capture blocked/);
  assert.throws(() => run('gallery.mjs', 'missing'), /No screenshots or creative directions found/);
});
