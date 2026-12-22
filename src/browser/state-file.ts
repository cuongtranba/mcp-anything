import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

/** A cookie as CDP reports and accepts it. */
export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  session?: boolean;
  sameSite?: string;
  [k: string]: unknown;
}

export interface StoredItem {
  name: string;
  value: string;
}

export interface OriginStorage {
  origin: string;
  localStorage: StoredItem[];
  sessionStorage?: StoredItem[];
}

export interface StorageState {
  cookies: CdpCookie[];
  origins: OriginStorage[];
}

const NONCE = 12;
const TAG = 16;
const aesKey = (key: string) => createHash("sha256").update(key).digest();

/**
 * A saved login: cookies and storage, encrypted with AES-256-GCM as nonce, ciphertext, tag. This is
 * agent-browser's own format, so a login saved by either browser opens in the other (the probe
 * runs on agent-browser, tools run on Chrome directly).
 */
export async function writeState(path: string, state: StorageState, key: string): Promise<void> {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", aesKey(key), nonce);
  const body = Buffer.concat([c.update(JSON.stringify(state), "utf8"), c.final()]);
  await writeFile(path, Buffer.concat([nonce, body, c.getAuthTag()]), { mode: 0o600 });
}

export async function readState(path: string, key: string): Promise<StorageState> {
  const raw = await readFile(path);
  const d = createDecipheriv("aes-256-gcm", aesKey(key), raw.subarray(0, NONCE));
  d.setAuthTag(raw.subarray(-TAG));
  const text = Buffer.concat([d.update(raw.subarray(NONCE, -TAG)), d.final()]).toString("utf8");
  return JSON.parse(text) as StorageState;
}
