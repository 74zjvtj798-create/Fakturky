/* ---------------------------------------------------------------------------
 * Automatická záloha do složky (File System Access API – Chrome, Edge).
 *
 * Uživatel jednou vybere složku (ideálně synchronizovanou: Google Disk,
 * iCloud Drive, OneDrive). Po každé změně dat aplikace do ní za pár sekund
 * uloží zálohu – stejný soubor jako ruční záloha, při zapnutém zámku
 * zašifrovaný. Ukládají se dva soubory:
 *   fakturky-zaloha.json            … vždy nejnovější stav
 *   fakturky-zaloha-RRRR-MM.json    … stav ke konci každého měsíce (historie)
 *
 * Odkaz na složku se drží ve vlastní malé databázi (nešifrovaně – je to jen
 * odkaz, ne data). Prohlížeč po znovuotevření někdy chce oprávnění potvrdit
 * kliknutím; pak se v horní liště objeví tlačítko „Povolit zálohu“.
 * ------------------------------------------------------------------------- */
import * as store from './store.js';
import * as db from './db.js';
import { protectBackup, BACKUP_FORMAT } from './lock.js';

const DB_NAME = 'fakturky-autobackup';
let handle = null;
let permission = 'none';      // 'none' | 'granted' | 'prompt' | 'denied'
let timer = 0;
let writing = false;
let suppress = false;
let lastError = '';

export const supported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

function idb(mode, fn) {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const tx = req.result.transaction('kv', mode);
            const r = fn(tx.objectStore('kv'));
            tx.oncomplete = () => { resolve(r && r.result); req.result.close(); };
            tx.onerror = () => reject(tx.error);
        };
    });
}

export function status() {
    return { supported: supported(), active: !!handle, folder: handle ? handle.name : '', permission, lastError };
}

export const needsPermission = () => !!handle && permission !== 'granted';

/** Při startu: načte uloženou složku a zjistí oprávnění (bez dotazu na uživatele). */
export async function initAutoBackup() {
    if (!supported()) return;
    try { handle = (await idb('readonly', (s) => s.get('dir'))) || null; } catch (e) { handle = null; }
    if (handle) {
        try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch (e) { permission = 'prompt'; }
        store.emit('sidebar');
    }
    db.onWrite(() => {
        if (!handle || suppress) return;
        clearTimeout(timer);
        timer = setTimeout(writeNow, 4000);
    });
}

/** Výběr složky (musí být vyvolán kliknutím). */
export async function chooseFolder() {
    const dir = await window.showDirectoryPicker({ id: 'fakturky-zaloha', mode: 'readwrite', startIn: 'documents' });
    handle = dir;
    await idb('readwrite', (s) => s.put(dir, 'dir'));
    permission = 'granted';
    return writeNow();
}

/** Znovu povolí zápis do složky (po restartu prohlížeče; musí být vyvoláno kliknutím). */
export async function reconnect() {
    if (!handle) return false;
    permission = await handle.requestPermission({ mode: 'readwrite' });
    store.emit('sidebar');
    return permission === 'granted' ? writeNow() : false;
}

export async function disable() {
    handle = null;
    permission = 'none';
    await idb('readwrite', (s) => s.delete('dir'));
    store.emit('sidebar');
}

async function writeFile(name, text) {
    const fh = await handle.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
}

/** Uloží zálohu hned. Vrací true při úspěchu. */
export async function writeNow() {
    if (!handle || writing) return false;
    if (store.state.settings.demo) return false;   // ukázková data se nezálohují
    try {
        permission = await handle.queryPermission({ mode: 'readwrite' });
        if (permission !== 'granted') { store.emit('sidebar'); return false; }
        writing = true;
        const data = await protectBackup(await store.exportData());
        const text = JSON.stringify(data, null, data && data.format === BACKUP_FORMAT ? 0 : 2);
        await writeFile('fakturky-zaloha.json', text);
        await writeFile('fakturky-zaloha-' + new Date().toISOString().slice(0, 7) + '.json', text);
        lastError = '';
        suppress = true;
        try { await store.markBackupDone(); } finally { setTimeout(() => { suppress = false; }, 0); }
        return true;
    } catch (e) {
        lastError = (e && e.message) || String(e);
        store.emit('sidebar');
        return false;
    } finally {
        writing = false;
    }
}
