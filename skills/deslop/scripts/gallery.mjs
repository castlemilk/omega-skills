import { readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const run = process.argv[2];
if (!run) throw new Error('Usage: node gallery.mjs <review-directory>');

async function filenames(stage) {
  try {
    const entries = await readdir(join(run, stage), { withFileTypes: true });
    return entries.filter(entry => entry.isFile()).map(entry => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function screenshots(stage) {
  return new Set((await filenames(stage)).filter(name => /\.png$/i.test(name)));
}

async function reviewSummary() {
  try {
    return JSON.parse(await readFile(join(run, 'review.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

const [before, after, directions, review] = await Promise.all([
  screenshots('before'), screenshots('after'), filenames('directions'), reviewSummary(),
]);
const names = [...new Set([...before, ...after])].sort();
const concepts = directions.filter(name => /\.(png|jpe?g|webp)$/i.test(name)).sort();
const hasNotes = directions.includes('notes.md');
const summary = typeof review?.summary === 'string' ? review.summary.trim() : '';
if (!names.length && !concepts.length && !hasNotes && !summary) throw new Error('No screenshots or creative directions found');

function escapeText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function titleFor(name) {
  return escapeText(name.slice(0, -extname(name).length).replace(/[-_]/g, ' '));
}

function frame(stage, files, name) {
  const label = stage === 'before' ? 'Before' : 'After';
  const url = stage + '/' + encodeURIComponent(name);
  const content = files.has(name)
    ? `<a href="${url}"><img src="${url}" alt="${label} screenshot, open full size" loading="lazy"></a>`
    : '<p class="missing">Screenshot unavailable</p>';
  return `<figure><figcaption>${label}</figcaption>${content}</figure>`;
}

const navigation = [];
const sections = names.map((name, index) => {
  const title = titleFor(name);
  const id = `comparison-${index + 1}`;
  const note = review?.comparisons?.[name];
  navigation.push(`<li><a href="#${id}">${title}</a></li>`);
  return `<section id="${id}"><h2>${title}</h2>
${typeof note === 'string' ? `<p>${escapeText(note)}</p>` : ''}
<div class="pair">${frame('before', before, name)}${frame('after', after, name)}</div></section>`;
});
if (concepts.length || hasNotes) {
  const previews = concepts.map(name => {
    const label = name.startsWith('selected-') ? 'Selected · ' + titleFor(name.slice(9)) : titleFor(name);
    const url = 'directions/' + encodeURIComponent(name);
    return `<figure><figcaption>${label}</figcaption><a href="${url}"><img src="${url}" alt="Generated concept, open full size" loading="lazy"></a></figure>`;
  });
  const notes = hasNotes ? '<p><a href="directions/notes.md">Prompts and direction decision</a></p>' : '';
  navigation.push('<li><a href="#directions">Creative directions</a></li>');
  sections.push(`<section id="directions"><h2>Creative directions</h2><div class="pair">${previews.join('')}</div>${notes}</section>`);
}
const output = resolve(run, 'index.html');
await writeFile(output, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>Deslop screenshot review</title>
<style>
* { box-sizing: border-box; }
body { margin: 0 auto; padding: clamp(16px, 3vw, 40px); max-width: 1680px; font: 16px/1.5 system-ui, sans-serif; color: #202824; background: #f6f7f4; }
h1, h2 { margin: 0; line-height: 1.2; }
p { margin: 0; }
a { color: #165747; text-underline-offset: .2em; }
:focus-visible { outline: 2px solid #165747; outline-offset: 4px; }
main { overflow-wrap: anywhere; }
nav ul { display: flex; flex-wrap: wrap; gap: 6px 20px; padding: 0; list-style: none; }
header, section { display: grid; gap: 12px; }
section { margin-top: 32px; padding-top: 20px; border-top: 1px solid #cbd4ce; }
.summary { max-width: 80ch; white-space: pre-line; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; }
figure { margin: 0; }
figcaption { margin-bottom: 6px; font-weight: 600; }
img { display: block; max-width: 100%; height: auto; border: 1px solid #cbd4ce; }
.missing { padding: 12px; border: 1px dashed #8b9790; }
@media (max-width: 640px) { .pair { grid-template-columns: 1fr; } }
</style>
</head>
<body><main>
<header><h1>Deslop screenshot review</h1>${summary ? `<p class="summary">${escapeText(summary)}</p>` : ''}</header>
${navigation.length ? `<nav aria-label="Review sections"><ul>${navigation.join('')}</ul></nav>` : ''}
${sections.join('\n')}
</main></body></html>\n`);
console.log(output);
