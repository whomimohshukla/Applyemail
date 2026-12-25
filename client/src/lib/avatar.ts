const AVATAR_EVENT = "applyemail:avatar-changed";
const AVATAR_KEY_PREFIX = "applyemail:avatar:";

export type AvatarUser = {
  id: string;
  name: string;
  email: string;
};

function storageKey(userId: string) {
  return `${AVATAR_KEY_PREFIX}${userId}`;
}

export function getStoredAvatar(userId: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

export function setStoredAvatar(userId: string, dataUrl: string) {
  try {
    window.localStorage.setItem(storageKey(userId), dataUrl);
  } catch {
    // A large data URL can exceed the storage quota. The upload handler
    // already resizes aggressively; failing here simply falls back to the
    // email avatar instead of breaking the page.
  }
  window.dispatchEvent(new CustomEvent(AVATAR_EVENT, { detail: { userId } }));
}

export function clearStoredAvatar(userId: string) {
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // Ignore storage failures — there is nothing else to clean up.
  }
  window.dispatchEvent(new CustomEvent(AVATAR_EVENT, { detail: { userId } }));
}

export function onAvatarChange(callback: () => void) {
  const listener = () => callback();
  window.addEventListener(AVATAR_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(AVATAR_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function initialsFor(name: string, email = "") {
  const source = name.trim() || email.trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (!parts.length) return "A";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const avatarPalettes = [
  { bg: "#dff5e9", fg: "#1e855b", ring: "#b1eecd" },
  { bg: "#fdf0e8", fg: "#9f2b19", ring: "#f9ccc4" },
  { bg: "#f8edd1", fg: "#83600d", ring: "#efce7a" },
  { bg: "#e3f4e9", fg: "#1d904e", ring: "#beeed2" },
  { bg: "#f6e9e3", fg: "#922618", ring: "#f1b2a7" },
  { bg: "#f1ede4", fg: "#5d5443", ring: "#ded5c5" }
];

export function avatarPalette(seed: string) {
  let hash = 0;
  const value = seed.trim().toLowerCase();
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return avatarPalettes[hash % avatarPalettes.length];
}

/**
 * Gravatar accepts an MD5 hash of the lower-cased email. `d=blank` returns a
 * transparent image when the address has no public photo, so our warm portrait
 * stays visible without a noisy 404 request.
 */
export function gravatarUrl(email: string, size = 160) {
  const hash = md5(email.trim().toLowerCase());
  return `https://www.gravatar.com/avatar/${hash}?s=${Math.round(size)}&d=blank&r=g`;
}

function wordToHex(word: number) {
  let output = "";
  for (let index = 0; index < 4; index += 1) {
    output += ((word >>> (index * 8)) & 0xff).toString(16).padStart(2, "0");
  }
  return output;
}

/** Small dependency-free MD5, used only to build the Gravatar hash. */
function md5(value: string) {
  const bytes = new TextEncoder().encode(value);
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;

  const view = new DataView(buffer.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];

  const constants = new Uint32Array(64);
  for (let index = 0; index < 64; index += 1) {
    constants[index] = Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0;
  }

  for (let offset = 0; offset < paddedLength; offset += 64) {
    const words = new Uint32Array(16);
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let index = 0; index < 64; index += 1) {
      let mix: number;
      let wordIndex: number;

      if (index < 16) {
        mix = (b & c) | (~b & d);
        wordIndex = index;
      } else if (index < 32) {
        mix = (d & b) | (~d & c);
        wordIndex = (5 * index + 1) % 16;
      } else if (index < 48) {
        mix = b ^ c ^ d;
        wordIndex = (3 * index + 5) % 16;
      } else {
        mix = c ^ (b | ~d);
        wordIndex = (7 * index) % 16;
      }

      mix = (mix + a + constants[index] + words[wordIndex]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((mix << shifts[index]) | (mix >>> (32 - shifts[index])))) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return [a0, b0, c0, d0].map(wordToHex).join("");
}
