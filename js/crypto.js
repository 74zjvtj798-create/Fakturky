/* ---------------------------------------------------------------------------
 * Šifrování dat heslem (Web Crypto: PBKDF2-SHA256 → AES-GCM 256 bitů).
 *
 * Klíč se odvodí z hesla a drží se JEN v paměti otevřené stránky – heslo ani
 * klíč se nikam neukládají. Zamknutí = zahození klíče (obnovení stránky).
 * Zapomenuté heslo nejde obnovit: data bez něj nikdo nerozšifruje.
 * ------------------------------------------------------------------------- */

export const PBKDF2_ITERATIONS = 600000;
const CHECK_TEXT = 'faktfree-lock-ok';

let currentKey = null;

export const hasKey = () => !!currentKey;
export const getKey = () => currentKey;
export const setKey = (key) => { currentKey = key; };
export const clearKey = () => { currentKey = null; };

const te = new TextEncoder();
const td = new TextDecoder();

function toB64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
}

function fromB64(b64) {
    const s = atob(b64);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
}

export const newSalt = () => toB64(crypto.getRandomValues(new Uint8Array(16)));

/** Odvodí AES klíč z hesla (záměrně pomalé – ztěžuje hádání hesla). */
export async function deriveKey(password, saltB64, iterations = PBKDF2_ITERATIONS) {
    const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(saltB64), iterations },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptJSON(value, key = currentKey) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(value)));
    return { iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJSON(box, key = currentKey) {
    if (!key) throw new Error('Aplikace je zamčená.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
    return JSON.parse(td.decode(pt));
}

/** Záznam zámku (ukládá se nešifrovaně: sůl + kontrolní hodnota, žádné heslo). */
export async function makeLockRecord(password) {
    const salt = newSalt();
    const key = await deriveKey(password, salt);
    const check = await encryptJSON(CHECK_TEXT, key);
    return { record: { key: 'lock', v: 1, salt, iter: PBKDF2_ITERATIONS, check }, key };
}

/** Ověří heslo proti záznamu zámku. @returns {Promise<CryptoKey|null>} */
export async function unlockWith(record, password) {
    try {
        const key = await deriveKey(password, record.salt, record.iter || PBKDF2_ITERATIONS);
        const value = await decryptJSON(record.check, key);
        return value === CHECK_TEXT ? key : null;
    } catch (e) {
        return null;
    }
}
