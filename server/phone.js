// Phone number handling: normalise to E.164 and enforce the allowlist.

// Accepts "+1 (902) 555-0123", "9025550123", "1-902-555-0123". Returns "+19025550123" or null.
export function normalizeNumber(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

// ALLOWED_NUMBERS is one comma-separated line. Invalid entries are dropped.
export function parseAllowlist(raw) {
  if (!raw) return [];
  const seen = new Set();
  for (const part of String(raw).split(',')) {
    const n = normalizeNumber(part);
    if (n) seen.add(n);
  }
  return [...seen];
}

// What the page shows on a projector: only the last four digits.
export function maskNumber(e164) {
  const last4 = e164.slice(-4);
  return `••• ••• ${last4}`;
}
