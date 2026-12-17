/**
 * Web Push with the standard Web Crypto API (workerd has no Node `crypto`/`https`, so the
 * `web-push` npm package does not run here):
 *
 * - Payload encryption: RFC 8291 (Message Encryption for Web Push) with the `aes128gcm`
 *   content coding of RFC 8188, which every current browser push service accepts.
 * - Sender identification: RFC 8292 (VAPID), an ES256 JWT signed with our private key.
 */

const encoder = new TextEncoder();
/** UTF-8 bytes backed by a plain ArrayBuffer (what Web Crypto's types ask for). */
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(encoder.encode(text));
/** Record size advertised in the aes128gcm header; our payloads are one record. */
const RECORD_SIZE = 4096;
const VAPID_TOKEN_TTL_SECONDS = 12 * 60 * 60;

export type WebPushSubscription = {
  endpoint: string;
  /** Browser's ECDH P-256 public key, base64url (65-byte uncompressed point). */
  p256dh: string;
  /** Browser's 16-byte auth secret, base64url. */
  auth: string;
};

export type WebPushOptions = {
  /** VAPID private key as a JWK JSON string (EC P-256 with `d`). */
  vapidPrivateJwk: string;
  /** `mailto:` or `https:` contact the push service can reach us at. */
  subject: string;
  ttlSeconds: number;
  urgency?: "very-low" | "low" | "normal" | "high";
  /** Replaces a not-yet-delivered message with the same topic (max 32 base64url chars). */
  topic?: string;
};

export function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of array) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

/**
 * The aes128gcm key schedule shared by sender and receiver (RFC 8291 §3.4, RFC 8188 §2.2).
 * Exported so tests can decrypt exactly as a browser does.
 */
export async function deriveContentKeys(input: {
  ecdhSecret: Uint8Array<ArrayBuffer>;
  authSecret: Uint8Array<ArrayBuffer>;
  uaPublic: Uint8Array<ArrayBuffer>;
  asPublic: Uint8Array<ArrayBuffer>;
  salt: Uint8Array<ArrayBuffer>;
}): Promise<{ cek: Uint8Array<ArrayBuffer>; nonce: Uint8Array<ArrayBuffer> }> {
  const keyInfo = concat(utf8("WebPush: info\0"), input.uaPublic, input.asPublic);
  const ikm = await hkdf(input.authSecret, input.ecdhSecret, keyInfo, 32);
  const cek = await hkdf(input.salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(input.salt, ikm, utf8("Content-Encoding: nonce\0"), 12);
  return { cek, nonce };
}

/** Encrypts `payload` for one subscription; returns the aes128gcm request body. */
export async function encryptPayload(
  subscription: Pick<WebPushSubscription, "p256dh" | "auth">,
  payload: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = base64UrlDecode(subscription.p256dh);
  const authSecret = base64UrlDecode(subscription.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid p256dh key");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid auth secret");
  }

  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const asKeys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", asKeys.publicKey)) as ArrayBuffer);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      // The standard name is `public`; workerd's types spell it `$public`.
      { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      asKeys.privateKey,
      256
    )
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const { cek, nonce } = await deriveContentKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt });

  // A single record: the payload followed by the 0x02 "last record" delimiter (no extra padding).
  const plaintext = concat(payload, new Uint8Array([0x02]));
  if (plaintext.length + 16 > RECORD_SIZE) {
    throw new Error("Web Push payload too large");
  }
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, plaintext)
  );

  // Header: salt (16) | record size (uint32 BE) | key id length (1) | key id (our public key).
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

type VapidKey = { privateKey: CryptoKey; publicKey: string };
const vapidKeyCache = new Map<string, Promise<VapidKey>>();

function importVapidKey(privateJwk: string): Promise<VapidKey> {
  let cached = vapidKeyCache.get(privateJwk);
  if (!cached) {
    cached = (async () => {
      const jwk = JSON.parse(privateJwk) as JsonWebKey;
      if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y || !jwk.d) {
        throw new Error("VAPID_PRIVATE_KEY must be an EC P-256 private JWK");
      }
      const privateKey = await crypto.subtle.importKey(
        "jwk",
        { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      // The `k` parameter is the uncompressed public point, derived from the same JWK so it
      // always matches the signature.
      const publicKey = base64UrlEncode(
        concat(new Uint8Array([0x04]), base64UrlDecode(jwk.x), base64UrlDecode(jwk.y))
      );
      return { privateKey, publicKey };
    })();
    vapidKeyCache.set(privateJwk, cached);
  }
  return cached;
}

/** `Authorization: vapid t=<jwt>, k=<public key>` for the endpoint's origin (RFC 8292 §3). */
export async function vapidAuthorization(
  endpoint: string,
  privateJwk: string,
  subject: string,
  now = Date.now()
): Promise<string> {
  const { privateKey, publicKey } = await importVapidKey(privateJwk);
  const header = base64UrlEncode(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(
    utf8(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(now / 1000) + VAPID_TOKEN_TTL_SECONDS,
        sub: subject,
      })
    )
  );
  const signingInput = `${header}.${claims}`;
  // Web Crypto returns the raw r||s signature, which is exactly the JWS ES256 format.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    utf8(signingInput)
  );
  return `vapid t=${signingInput}.${base64UrlEncode(signature)}, k=${publicKey}`;
}

/** Builds the POST to the subscription's push service. */
export async function buildWebPushRequest(
  subscription: WebPushSubscription,
  payload: unknown,
  options: WebPushOptions
): Promise<Request> {
  const body = await encryptPayload(subscription, utf8(JSON.stringify(payload)));
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Encoding": "aes128gcm",
    TTL: String(options.ttlSeconds),
    Authorization: await vapidAuthorization(
      subscription.endpoint,
      options.vapidPrivateJwk,
      options.subject
    ),
  });
  if (options.urgency) headers.set("Urgency", options.urgency);
  if (options.topic) headers.set("Topic", options.topic);
  return new Request(subscription.endpoint, { method: "POST", headers, body });
}
