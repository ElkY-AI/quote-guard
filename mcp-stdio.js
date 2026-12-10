#!/usr/bin/env node
// Local MCP server over stdio, for Claude Desktop, Claude Code, Cursor or any agent framework.
// Config: { "command": "node", "args": ["/path/to/quote-guard/mcp-stdio.js"],
//           "env": { "COINGECKO_API_KEY": "...", "COINGECKO_PLAN": "pro" } }
import { createInterface } from 'node:readline';
import { createMcpHandler } from './lib/mcp.js';
import { createService } from './lib/service.js';

const handle = createMcpHandler(createService());
const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    return;
  }
  const res = await handle(msg);
  if (res) process.stdout.write(JSON.stringify(res) + '\n');
});
