// Helpers for Web-standard request handlers (Vercel Functions and the local server).
import { createService, errorBody } from './service.js';
import { allow } from './ratelimit.js';

let service;
export const getService = () => (service ||= createService());

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, mcp-protocol-version, mcp-session-id, authorization',
  'access-control-expose-headers': 'mcp-session-id',
};

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra },
  });
}

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export async function guarded(request, fn) {
  if (!allow(request)) return json({ error: 'Too many requests. Try again in a minute.' }, 429);
  try {
    return await fn();
  } catch (e) {
    const { status, body } = errorBody(e);
    return json(body, status);
  }
}

export async function readParams(request) {
  if (request.method === 'GET') return Object.fromEntries(new URL(request.url).searchParams);
  try {
    return await request.json();
  } catch {
    return {};
  }
}
