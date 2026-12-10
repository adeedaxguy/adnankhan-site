import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare-recovery-worker.js';

const page = '<!doctype html><html><head><title>Shopify Development and Mobile Store Review | Lofts Studio</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="A focused review of the mobile product page, variant selection, cart, and checkout before Shopify development begins."><link rel="canonical" href="https://lofts.studio/services/shopify-development.html"></head><body><h1>Shopify mobile store review</h1><p>Review the mobile buying path.</p></body></html>';

function environment() {
  return {
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/services/shopify-development.html') return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response('Missing', { status: 404, headers: { 'content-type': 'text/html' } });
      },
    },
  };
}

test('the audit reads a Lofts page from the active Worker assets', async () => {
  const response = await worker.fetch(new Request('https://lofts.studio/api/audit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://lofts.studio/services/shopify-development.html' }),
  }), environment(), {});
  assert.equal(response.status, 200);
  const audit = await response.json();
  assert.equal(audit.results.status.pass, true);
  assert.equal(audit.results.status.value, 'HTTP 200');
  assert.equal(audit.results.viewport.pass, true);
  assert.equal(audit.results.secHeaders.pass, true);
  assert.match(audit.results.secHeaders.value, /HSTS/);
  assert.match(audit.report.summary, /does not measure Core Web Vitals/);
  assert.match(audit.results.title.value, /Shopify Development/);
});

test('the audit does not grade a 404 error document as a website', async () => {
  const response = await worker.fetch(new Request('https://lofts.studio/api/audit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://lofts.studio/non-existent-page.html' }),
  }), environment(), {});
  assert.equal(response.status, 422);
  const result = await response.json();
  assert.match(result.error, /HTTP 404/);
  assert.equal(result.score, undefined);
});
