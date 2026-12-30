/* ---------------------------------------------------------------------------
 * IndexedDB úložiště. Vše držíme v paměti (data jsou malá) a ukládáme
 * po jednotlivých záznamech – to stačí a je to rychlé.
 * ------------------------------------------------------------------------- */

// Název databáze se záměrně NEMĚNÍ při rebrandu – je na něm navázaná všechna
// uživatelská data (IndexedDB je vázaná na původ + název DB).
import { hasKey, encryptJSON, decryptJSON, setKey, clearKey } from './crypto.js';

const DB_NAME = 'fakturace';
const DB_VERSION = 1;

export const STORES = ['meta', 'companies', 'customers', 'items', 'units', 'invoices', 'payments'];

let dbPromise = null;

function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
            if (!db.objectStoreNames.contains('companies')) db.createObjectStore('companies', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('customers')) db.createObjectStore('customers', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('units')) db.createObjectStore('units', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('invoices')) {
                const s = db.createObjectStore('invoices', { keyPath: 'id' });
                s.createIndex('companyId', 'companyId');
                s.createIndex('number', 'number');
                s.createIndex('issueDate', 'issueDate');
            }
            if (!db.objectStoreNames.contains('payments')) {
                const s = db.createObjectStore('payments', { keyPath: 'id' });
                s.createIndex('companyId', 'companyId');
                s.createIndex('fingerprint', 'fingerprint');
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return dbPromise;
}

/* Posluchači zápisu (automatická záloha do složky). */
const writeListeners = new Set();
export const onWrite = (fn) => writeListeners.add(fn);
const notifyWrite = () => { for (const fn of writeListeners) { try { fn(); } catch (e) { /* ignorovat */ } } };

function run(store, mode, fn) {
    if (mode === 'readwrite') queueMicrotask(notifyWrite);
    return openDB().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    }));
}

/* ------------------------------ šifrování ---------------------------------
 * Když je zapnutý zámek (v paměti je klíč), ukládá se každý záznam jako
 * { id, __enc: {iv, ct} } – čitelný zůstává jen klíč záznamu. Záznam zámku
 * (meta 'lock') je vždy nešifrovaný. Čtení zvládne šifrované i nešifrované
 * záznamy, takže přerušené přešifrování nic nerozbije.
 * ------------------------------------------------------------------------- */
const LOCK_KEY = 'lock';
const keyPathOf = (store) => (store === 'meta' ? 'key' : 'id');
const isLockRec = (store, v) => store === 'meta' && v && v.key === LOCK_KEY;

async function wrap(store, value) {
    if (!hasKey() || !value || isLockRec(store, value)) return value;
    const kp = keyPathOf(store);
    return { [kp]: value[kp], __enc: await encryptJSON(value) };
}

async function unwrap(value) {
    if (!value || !value.__enc) return value;
    return decryptJSON(value.__enc);
}

const rawGetAll = (store) => run(store, 'readonly', (s) => s.getAll());
const rawGet = (store, key) => run(store, 'readonly', (s) => s.get(key));
const rawPut = (store, value) => run(store, 'readwrite', (s) => s.put(value));

export const getAll = async (store) => Promise.all(((await rawGetAll(store)) || []).map(unwrap));
export const get = async (store, key) => unwrap(await rawGet(store, key));
export const put = async (store, value) => rawPut(store, await wrap(store, value));
export const del = (store, key) => run(store, 'readwrite', (s) => s.delete(key));

/** Záznam zámku (null = aplikace není chráněná heslem). */
export const getLock = async () => (await rawGet('meta', LOCK_KEY)) || null;

/**
 * Přepíše všechna data novým klíčem (nebo bez šifrování, když nextKey = null).
 * Pořadí kroků je zvolené tak, aby přerušení nezpůsobilo ztrátu dat:
 * při zapínání se nejdřív uloží záznam zámku, při vypínání se maže až nakonec.
 */
export async function rewriteAll(nextKey, lockRecord) {
    const all = {};
    for (const name of STORES) {
        all[name] = (await getAll(name)).filter((v) => !isLockRec(name, v));
    }
    if (lockRecord) await rawPut('meta', lockRecord);
    if (nextKey) setKey(nextKey); else clearKey();
    for (const name of STORES) await putMany(name, all[name]);
    if (!lockRecord) await del('meta', LOCK_KEY);
}

export async function putMany(store, plainValues) {
    const values = [];
    queueMicrotask(notifyWrite);
    for (const v of plainValues) values.push(await wrap(store, v));
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        const s = tx.objectStore(store);
        for (const v of values) s.put(v);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

export async function clearAll() {
    const lock = await getLock();   // zámek se mazáním dat nevypíná
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES, 'readwrite');
        for (const name of STORES) tx.objectStore(name).clear();
        if (lock) tx.objectStore('meta').put(lock);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

export async function getMeta(key, fallback) {
    const rec = await get('meta', key);
    return rec ? rec.value : fallback;
}

export const setMeta = (key, value) => put('meta', { key, value });

/** Načte celý stav aplikace do jednoho objektu. */
export async function loadAll() {
    const [companies, customers, items, units, invoices, payments] = await Promise.all([
        getAll('companies'), getAll('customers'), getAll('items'),
        getAll('units'), getAll('invoices'), getAll('payments'),
    ]);
    const settings = await getMeta('settings', {});
    return {
        companies: companies || [],
        customers: customers || [],
        items: items || [],
        units: units || [],
        invoices: invoices || [],
        payments: payments || [],
        settings: settings || {},
    };
}

/** Odhad využití úložiště (pokud to prohlížeč umí). */
export async function storageEstimate() {
    if (!navigator.storage || !navigator.storage.estimate) return null;
    try {
        const { usage, quota } = await navigator.storage.estimate();
        return { usage, quota };
    } catch (e) {
        return null;
    }
}

/** Požádá o trvalé úložiště (aby prohlížeč data sám nemazal). */
export async function requestPersistence() {
    if (!navigator.storage || !navigator.storage.persist) return false;
    try {
        if (await navigator.storage.persisted()) return true;
        return await navigator.storage.persist();
    } catch (e) {
        return false;
    }
}

export const isPersisted = async () => {
    try {
        return !!(navigator.storage && navigator.storage.persisted && await navigator.storage.persisted());
    } catch (e) { return false; }
};
