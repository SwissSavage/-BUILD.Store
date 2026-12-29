/**
 * A bare number on a card is dollars.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * Jamar typed "$60,000" on one candidate card and "77000" on the
 * next, and the client saw both exactly as typed. Nothing about the
 * field asked for a currency symbol and nothing should: amounts on a
 * deck are USD unless somebody writes another currency.
 *
 * So a value that is only digits and separators gets formatted.
 * Anything carrying a symbol, a currency code or words is left as
 * written, because "60k base", "$60,000" and "EUR 70,000" are the
 * author's choice and none of our business.
 * ─────────────────────────────────────────────────────────────
 */
export function asMoney(raw: string): string {
  const value = raw.trim();
  if (!/^[0-9][0-9,.\s]*$/.test(value)) return value;
  const n = Number(value.replace(/[,\s]/g, ""));
  if (!Number.isFinite(n)) return value;
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n % 1 === 0 ? 0 : 2,
  });
}
