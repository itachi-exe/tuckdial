import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

/** +1 NXX 555 01XX is reserved for fiction, so a simulated phone can never be a real person's. */
export const isSim = (e164: string) => /^\+1[2-9]\d{2}55501\d{2}$/.test(e164);

export function parsePhone(input: string, region: string): string | null {
  const n = parsePhoneNumberFromString(input.trim(), region as CountryCode);
  if (!n) return null;
  return isSim(n.number) || n.isValid() ? n.number : null;
}

export const mask = (e164: string) => `..${e164.slice(-4)}`;
