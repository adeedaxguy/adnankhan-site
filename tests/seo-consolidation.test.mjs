import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import worker from '../cloudflare-recovery-worker.js';

const root = resolve(import.meta.dirname, '..');
const read = path => readFile(resolve(root, path), 'utf8');
const redirectPairs = [...(await read('cloudflare-recovery-worker.js')).matchAll(
  /\["(\/blog\/[^"]+\.html)",\s*"([^"]+)"\]/g,
)].map(([, source, destination]) => [source, destination]);

test('retired blog URLs lead to live replacements and stay out of discovery surfaces', async () => {
  const [sitemap, posts, archive] = await Promise.all([
    read('sitemap.xml'),
    read('blog/posts.json'),
    read('blog/index.html'),
  ]);
  const postSlugs = new Set(JSON.parse(posts).posts.map(post => post.slug));

  for (const [source, destination] of redirectPairs) {
    const slug = source.split('/').pop().replace(/\.html$/, '');
    assert.ok(!sitemap.includes(`<loc>https://lofts.studio${source}</loc>`), source);
    assert.ok(!postSlugs.has(slug), source);
    assert.ok(!archive.includes(`href="${source}"`), source);

    const file = resolve(root, destination.replace(/^\//, ''));
    const candidates = [file, `${file}.html`, resolve(file, 'index.html')];
    let found = false;
    for (const candidate of candidates) {
      try { found = (await stat(candidate)).isFile(); } catch {}
      if (found) break;
    }
    assert.ok(found, `missing replacement for ${source}: ${destination}`);

    const response = await worker.fetch(
      new Request(`https://lofts.studio${source}`),
      { ASSETS: { fetch: async () => new Response('unexpected asset lookup') } },
      {},
    );
    assert.equal(response.status, 308, source);
    assert.equal(response.headers.get('location'), `https://lofts.studio${destination}`, source);
  }
});
