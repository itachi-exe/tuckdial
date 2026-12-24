const MAX = 1_000_000n * 1_000_000n;

/** Up to 2 decimal places, returned in 6 decimal token units. */
export function parseAmount(input: string): bigint | null {
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const units = BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  return units > 0n && units <= MAX ? units : null;
}

export function formatAmount(units: bigint): string {
  const fraction = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${units / 1_000_000n}.${fraction}`;
}
