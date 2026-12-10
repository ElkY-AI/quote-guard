// POST /api/swap-tx  ->  re-checks the swap on the server, then returns an unsigned
// transaction only if the guard allows it. The user's wallet signs it in the browser.
import { getService, json, guarded, readParams, preflight } from '../lib/http.js';

export async function POST(request) {
  return guarded(request, async () => json(await getService().buildSwap(await readParams(request))));
}
export const OPTIONS = preflight;
