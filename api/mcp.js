// Remote MCP endpoint (Streamable HTTP, stateless, JSON responses).
// Add https://<your-app>/api/mcp as a custom connector in Claude, or any MCP client.
import { createMcpHandler } from '../lib/mcp.js';
import { getService, json, guarded, preflight, CORS } from '../lib/http.js';

let handler;
const getHandler = () => (handler ||= createMcpHandler(getService()));

export async function POST(request) {
  return guarded(request, async () => {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    const h = getHandler();
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(h))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
    }
    const res = await h(body);
    return res ? json(res) : new Response(null, { status: 202, headers: CORS });
  });
}

// This server does not open server-to-client streams.
export function GET() {
  return new Response('Quote Guard MCP endpoint. Send JSON-RPC with POST.', {
    status: 405,
    headers: { allow: 'POST, OPTIONS', ...CORS },
  });
}
export const DELETE = GET;
export const OPTIONS = preflight;
