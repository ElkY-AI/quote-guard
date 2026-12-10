// GET or POST /api/check  ->  Quote Guard report for a swap (read-only).
import { getService, json, guarded, readParams, preflight } from '../lib/http.js';

async function handle(request) {
  return guarded(request, async () => json(await getService().check(await readParams(request))));
}
export const GET = handle;
export const POST = handle;
export const OPTIONS = preflight;
