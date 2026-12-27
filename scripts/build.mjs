import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
await Promise.all(['server/', '.openai/'].map(path => mkdir(new URL(path, dist), { recursive: true })));

const [page, styles, script] = await Promise.all(['Index.html', 'Styles.html', 'JavaScript.html']
  .map(file => readFile(new URL('ui/' + file, root), 'utf8')));
const unwrap = (source, tag) => source.trim().replace(new RegExp('^<' + tag + '>\\s*|\\s*</' + tag + '>$', 'g'), '');
const assets = { page, styles: unwrap(styles, 'style'), script: unwrap(script, 'script') };

await Promise.all([
  cp(new URL('worker/', root), new URL('server/', dist), { recursive: true }),
  cp(new URL('drizzle/', root), new URL('drizzle/', dist), { recursive: true }),
  cp(new URL('.openai/hosting.json', root), new URL('.openai/hosting.json', dist)),
  writeFile(new URL('server/assets.js', dist), Object.entries(assets)
    .map(([name, value]) => 'export const ' + name + ' = ' + JSON.stringify(value) + ';\n').join(''))
]);
