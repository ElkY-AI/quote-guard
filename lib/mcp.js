// A small, dependency-free MCP (Model Context Protocol) server core.
// Used by api/mcp.js (remote, Streamable HTTP) and mcp-stdio.js (local, stdio).
import { usd, fmtNum } from './guard.js';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'quote-guard', title: 'Quote Guard', version: '1.0.0' };

const INSTRUCTIONS =
  'Quote Guard protects Solana swaps. ALWAYS call check_swap before proposing or executing any token swap, ' +
  'and never execute a swap that returns BLOCK. On CAUTION, tell the user each flagged point and ask before going ahead. ' +
  'Quote the numbers exactly as returned, with their sources, and credit "Data by CoinGecko API".';

const tokenProp = (what) => ({
  type: 'string',
  description: `${what}: a symbol (SOL, USDC, USDT, JUP, BONK, WIF, JTO, PYTH, RAY, JITOSOL, MSOL) or any Solana mint address.`,
});

const SWAP_PROPS = {
  input_token: tokenProp('Token to sell'),
  output_token: tokenProp('Token to buy'),
  amount: { type: 'string', description: 'Amount of the input token to sell, in normal units (e.g. "2.5").' },
  slippage_bps: { type: 'integer', description: 'Slippage tolerance in basis points. Default 50 (0.5%).', minimum: 1, maximum: 5000 },
  max_shortfall_pct: { type: 'number', description: 'Optional. CAUTION when the quote is worth this % less than market value. Default 1.' },
  block_shortfall_pct: { type: 'number', description: 'Optional. BLOCK when the quote is worth this % less than market value. Default 3.' },
  max_liquidity_share_pct: { type: 'number', description: 'Optional. CAUTION when the trade is this % of DEX liquidity. Default 2.' },
  block_liquidity_share_pct: { type: 'number', description: 'Optional. BLOCK when the trade is this % of DEX liquidity. Default 10.' },
};

export const TOOLS = [
  {
    name: 'check_swap',
    title: 'Check a Solana swap before signing',
    description:
      'Gets a live Jupiter quote for a Solana token swap and checks it against CoinGecko market and onchain data: ' +
      'quote vs market value, worst case after slippage, trade size vs DEX liquidity, agreement between price sources, ' +
      'and data freshness. Returns ALLOW, CAUTION or BLOCK with every number and its source. Read-only: moves no funds.',
    inputSchema: { type: 'object', properties: SWAP_PROPS, required: ['input_token', 'output_token', 'amount'] },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'build_guarded_swap',
    title: 'Build a swap transaction, only if it passes the guard',
    description:
      'Re-runs check_swap and, only if the verdict is ALLOW (or CAUTION with accept_caution=true), returns an unsigned ' +
      'Solana transaction for the wallet owner to sign. A BLOCK verdict never yields a transaction. Moves no funds by itself.',
    inputSchema: {
      type: 'object',
      properties: {
        ...SWAP_PROPS,
        user_public_key: { type: 'string', description: 'The Solana wallet address that will sign the swap.' },
        accept_caution: { type: 'boolean', description: 'Set true only after the user accepted the CAUTION points.' },
      },
      required: ['input_token', 'output_token', 'amount', 'user_public_key'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

export function createMcpHandler(service) {
  // Returns a JSON-RPC response object, or null for notifications.
  return async function handle(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return rpcError(msg?.id ?? null, -32600, 'Invalid Request');
    }
    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) return null;
    const { id, method, params = {} } = msg;
    try {
      switch (method) {
        case 'initialize': {
          const asked = params.protocolVersion;
          return ok(id, {
            protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          });
        }
        case 'ping':
          return ok(id, {});
        case 'tools/list':
          return ok(id, { tools: TOOLS });
        case 'tools/call':
          return ok(id, await callTool(service, params.name, params.arguments || {}));
        case 'resources/list':
          return ok(id, { resources: [] });
        case 'prompts/list':
          return ok(id, { prompts: [] });
        default:
          return rpcError(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      return rpcError(id, -32603, e?.message || 'Internal error');
    }
  };
}

async function callTool(service, name, args) {
  try {
    if (name === 'check_swap') {
      const report = await service.check(args);
      return { content: [{ type: 'text', text: renderReport(report) }], structuredContent: report, isError: false };
    }
    if (name === 'build_guarded_swap') {
      const res = await service.buildSwap(args);
      const text = res.built
        ? `Transaction built (unsigned, base64). The wallet owner must sign it.\n\n${renderReport(res.report)}\n\nswapTransaction: ${res.swapTransaction}`
        : `${res.reason}\n\n${renderReport(res.report)}`;
      return { content: [{ type: 'text', text }], structuredContent: res, isError: false };
    }
    return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  } catch (e) {
    return { content: [{ type: 'text', text: `Quote Guard could not finish the check: ${e.message}` }], isError: true };
  }
}

export function renderReport(r) {
  const lines = [r.summary, ''];
  if (r.quote) {
    lines.push(
      `Route: ${r.quote.route.map((x) => `${x.dex}${x.percent && x.percent !== 100 ? ` (${x.percent}%)` : ''}`).join(' -> ') || 'n/a'}`,
      `Value in ${usd(r.metrics.valueInUsd)} | value out ${usd(r.metrics.valueOutUsd)} | minimum after slippage ${fmtNum(r.quote.minOutAmount)} ${r.tokens.output.symbol || ''}`,
      ''
    );
  }
  for (const c of r.checks) {
    const mark = { pass: 'PASS', warn: 'CAUTION', fail: 'FAIL', info: 'INFO' }[c.status];
    lines.push(`[${mark}] ${c.title}: ${c.detail}`);
    for (const e of c.evidence) lines.push(`   - ${e.label}: ${e.value} (source: ${e.source}${e.link ? `, ${e.link}` : ''})`);
  }
  lines.push('', `Checked at ${r.checkedAt}. Data by CoinGecko API (https://www.coingecko.com/en/api).`);
  return lines.join('\n');
}

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
