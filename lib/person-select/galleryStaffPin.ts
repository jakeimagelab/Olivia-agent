import { randomBytes, randomInt, scrypt as nodeScrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(nodeScrypt);
const PIN_HASH_VERSION = "scrypt-v1";
const PIN_KEY_BYTES = 32;

export function createGalleryStaffPin() {
  return String(randomInt(0, 10_000)).padStart(4, "0");
}

export async function hashGalleryStaffPin(pin: string, salt = randomBytes(16).toString("base64url")) {
  if (!/^\d{4}$/.test(pin)) throw new Error("직원 PIN은 숫자 4자리여야 합니다.");
  const derived = await scrypt(pin, salt, PIN_KEY_BYTES) as Buffer;
  return `${PIN_HASH_VERSION}$${salt}$${derived.toString("base64url")}`;
}

export async function verifyGalleryStaffPin(pin: string, encoded: string | null | undefined) {
  if (!/^\d{4}$/.test(pin) || !encoded) return false;
  const [version, salt, expectedValue] = encoded.split("$");
  if (version !== PIN_HASH_VERSION || !salt || !expectedValue) return false;
  const actual = await scrypt(pin, salt, PIN_KEY_BYTES) as Buffer;
  const expected = Buffer.from(expectedValue, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function createGalleryStaffPinCredential() {
  const pin = createGalleryStaffPin();
  return { pin, pinHash: await hashGalleryStaffPin(pin) };
}
