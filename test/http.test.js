import { test } from 'node:test';
import assert from 'node:assert/strict';

test('MCP HTTP endpoint answers initialize without touching any API', async () => {
  const { POST, GET } = await import('../api/mcp.js');
  const res = await POST(new Request('http://x/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.serverInfo.name, 'quote-guard');
  const note = await POST(new Request('http://x/api/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }));
  assert.equal(note.status, 202);
  assert.equal(GET().status, 405);
});

test('check endpoint without a key returns a clear error, not a crash', async () => {
  delete process.env.COINGECKO_API_KEY;
  const { GET } = await import('../api/check.js');
  const res = await GET(new Request('http://x/api/check?in=SOL&out=USDC&amount=1'));
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /COINGECKO_API_KEY/);
});
