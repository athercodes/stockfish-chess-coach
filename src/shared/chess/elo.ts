/** A player's Elo from a PGN header value ("963", "?", "-"), or null when it is not a usable number. */
export function parseElo(h: string | undefined): number | null {
  if (!h) return null
  const n = Number.parseInt(h, 10)
  return Number.isFinite(n) && n >= 100 && n <= 3500 ? n : null
}
