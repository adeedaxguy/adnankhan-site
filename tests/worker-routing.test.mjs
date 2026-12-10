import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare-recovery-worker.js';

const env = {
  ASSETS: {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/404.html') return new Response('Article not found', { headers: { 'content-type': 'text/html' } });
      if (path === '/blog/post/index.html') return new Response('Article viewer');
      if (path === '/blog/') return new Response('Article archive');
      return new Response('Missing', { status: 404 });
    },
  },
};

test('empty article URLs return a real noindex 404', async () => {
  for (const path of ['/blog/post', '/blog/post?slug=', '/blog/post/?slug=%20', '/blog/post/index.html']) {
    const response = await worker.fetch(new Request(`https://lofts.studio${path}`), env, {});
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex', path);
    assert.equal(await response.text(), 'Article not found');
  }
});

test('article URLs with a slug and the archive remain accessible', async () => {
  const article = await worker.fetch(new Request('https://lofts.studio/blog/post?slug=store-review'), env, {});
  assert.equal(article.status, 200);
  assert.equal(await article.text(), 'Article viewer');
  const archive = await worker.fetch(new Request('https://lofts.studio/blog/'), env, {});
  assert.equal(archive.status, 200);
});

test('HTTP requests keep their path and query while redirecting to canonical HTTPS', async () => {
  const response = await worker.fetch(
    new Request('http://lofts.studio/services/shopify-plus-migration.html?source=search'),
    env,
    {},
  );
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('location'), 'https://lofts.studio/services/shopify-plus-migration.html?source=search');

  const www = await worker.fetch(new Request('http://www.lofts.studio/free-audit?source=guide'), env, {});
  assert.equal(www.status, 308);
  assert.equal(www.headers.get('location'), 'https://lofts.studio/free-audit?source=guide');
});
