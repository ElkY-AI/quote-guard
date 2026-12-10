// Well-known Solana mints, so people (and agents) can type a symbol instead of an address.
// Any other token works too: pass its mint address.
export const KNOWN_TOKENS = {
  SOL: 'So11111111111111111111111111111111111111112',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wjGQRS4E5Z1Ub',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  JTO: 'jtojtomepa8beP8AuQc6eXt34Ff4ZT6pQf4kG6zcYaN',
  PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  RAY: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  JITOSOL: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
  MSOL: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
};

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function resolveMint(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new GuardInputError('Token is missing. Pass a symbol like SOL or a Solana mint address.');
  }
  const s = input.trim();
  const bySymbol = KNOWN_TOKENS[s.toUpperCase()];
  if (bySymbol) return bySymbol;
  if (BASE58.test(s)) return s;
  throw new GuardInputError(
    `"${s}" is not a known symbol or a valid Solana mint address. Known symbols: ${Object.keys(KNOWN_TOKENS).join(', ')}.`
  );
}

export function isValidPubkey(s) {
  return typeof s === 'string' && BASE58.test(s.trim());
}

export class GuardInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardInputError';
    this.status = 400;
  }
}

// Decimal-string <-> raw integer conversions without floating point loss.
export function toRawAmount(amount, decimals) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new GuardInputError(`Amount "${amount}" is not a positive number.`);
  const [whole, frac = ''] = s.split('.');
  const fracPadded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  const raw = BigInt(whole + fracPadded);
  if (raw <= 0n) throw new GuardInputError('Amount must be greater than zero.');
  return raw.toString();
}

export function fromRawAmount(raw, decimals) {
  const s = String(raw).replace(/^0+/, '') || '0';
  if (decimals === 0) return Number(s);
  const padded = s.padStart(decimals + 1, '0');
  return Number(padded.slice(0, -decimals) + '.' + padded.slice(-decimals));
}
