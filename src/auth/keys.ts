import { randomBytes } from "node:crypto";
import { McpaError } from "../errors.ts";

const SERVICE = "mcp-anything";
const NAME = "state-key";
const HEX64 = /^[0-9a-f]{64}$/i;

export type KeySource = "env" | "keychain";

/**
 * The AES-256-GCM key for browser state. MCPA_STATE_KEY wins when set (headless Linux, CI);
 * otherwise the OS keychain holds it, created on first use. Never written to disk or logged.
 */
export async function getStateKey(): Promise<{ key: string; source: KeySource }> {
  const fromEnv = process.env.MCPA_STATE_KEY;
  if (fromEnv) {
    if (!HEX64.test(fromEnv))
      throw new McpaError("KEY_UNAVAILABLE", "MCPA_STATE_KEY must be 64 hex characters");
    return { key: fromEnv.toLowerCase(), source: "env" };
  }
  // macOS asks the user before a program it has not seen (each new compiled site package) may read
  // the key, and the read waits for the answer.
  const waiting = setTimeout(
    () =>
      console.error(
        'mcp-anything: waiting for your computer\'s keychain. If it asks for access to "mcp-anything", choose Always Allow.',
      ),
    2000,
  );
  try {
    const existing = await Bun.secrets.get({ service: SERVICE, name: NAME });
    if (existing && HEX64.test(existing)) return { key: existing, source: "keychain" };
    const key = randomBytes(32).toString("hex");
    await Bun.secrets.set({ service: SERVICE, name: NAME, value: key });
    return { key, source: "keychain" };
  } catch (e) {
    throw new McpaError(
      "KEY_UNAVAILABLE",
      `OS keychain unavailable (${(e as Error).message}). Set MCPA_STATE_KEY to a 64-hex-character key instead.`,
    );
  } finally {
    clearTimeout(waiting);
  }
}
