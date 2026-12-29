/* ---------------------------------------------------------------------------
 * Zámek aplikace: obrazovka s heslem při spuštění, zapnutí/změna/vypnutí
 * v Nastavení, automatické zamčení po nečinnosti a šifrované zálohy.
 * ------------------------------------------------------------------------- */
import * as db from './db.js';
import * as store from './store.js';
import { hasKey, setKey, getKey, makeLockRecord, unlockWith, deriveKey, encryptJSON, decryptJSON } from './crypto.js';
import { formDialog, confirmDialog, toast, promptDialog } from './ui.js';
import { esc } from './util.js';
import { icon } from './icons.js';

const MIN_LENGTH = 8;
export const BACKUP_FORMAT = 'faktfree-encrypted-backup';

/* ------------------------- obrazovka zámku ------------------------------ */

/** Pokud je zapnutý zámek, počká na správné heslo (do té doby se nic nenačte). */
export async function unlockIfNeeded() {
    const record = await db.getLock();
    if (!record || hasKey()) return;

    await new Promise((resolve) => {
        const el = document.createElement('div');
        el.className = 'modal-backdrop lock-screen';
        el.innerHTML =
            '<form class="modal" role="dialog" aria-modal="true" aria-labelledby="lock-title" style="max-width:420px">' +
            '<div class="modal-head"><h3 id="lock-title">' + icon('receipt') + ' Aplikace je zamčená</h3></div>' +
            '<div class="modal-body">' +
            '<p class="muted">Data jsou zašifrovaná. Zadejte heslo.</p>' +
            '<label class="field"><span>Heslo</span><input type="password" id="lock-pass" autocomplete="current-password" required></label>' +
            '<div class="dialog-error hidden" data-error></div>' +
            '<details style="margin-top:12px"><summary class="muted small">Zapomněli jste heslo?</summary>' +
            '<p class="muted small">Heslo nejde obnovit – bez něj data nikdo nerozšifruje, ani autor aplikace. ' +
            'Můžete smazat data v tomto prohlížeči a obnovit je ze zálohy.</p>' +
            '<button type="button" class="btn danger small" data-reset>Smazat data v tomto prohlížeči</button></details>' +
            '</div>' +
            '<div class="modal-foot"><button type="submit" class="btn primary">Odemknout</button></div></form>';
        document.body.appendChild(el);
        const form = el.querySelector('form');
        const input = el.querySelector('#lock-pass');
        const err = el.querySelector('[data-error]');
        const btn = form.querySelector('[type=submit]');
        setTimeout(() => input.focus(), 30);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            btn.disabled = true;
            btn.textContent = 'Ověřuji…';
            const key = await unlockWith(record, input.value);
            btn.disabled = false;
            btn.textContent = 'Odemknout';
            if (!key) {
                err.textContent = 'Nesprávné heslo.';
                err.classList.remove('hidden');
                input.select();
                return;
            }
            setKey(key);
            el.remove();
            resolve();
        });

        el.querySelector('[data-reset]').addEventListener('click', async () => {
            const typed = await promptDialog({
                title: 'Smazat všechna data?',
                label: 'Pro potvrzení napište SMAZAT',
                hint: 'Smažou se faktury, odběratelé, platby i nastavení v tomto prohlížeči. Nejde to vrátit.',
            });
            if (typed !== 'SMAZAT') return;
            await new Promise((res) => {
                const req = indexedDB.deleteDatabase('fakturace');
                req.onsuccess = req.onerror = req.onblocked = () => res();
            });
            location.reload();
        });
    });
}

/** Zamkne aplikaci (uloží rozepsanou fakturu a zahodí klíč obnovením stránky). */
export async function lockNow() {
    try { await store.flushEditing(); } catch (e) { /* nic */ }
    location.reload();
}

/* ------------------- automatické zamčení po nečinnosti ------------------ */

export function installAutoLock() {
    let last = Date.now();
    const touch = () => { last = Date.now(); };
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
        document.addEventListener(ev, touch, { passive: true, capture: true });
    }
    setInterval(() => {
        if (!hasKey()) return;
        const minutes = Number(store.state.settings.autoLockMinutes ?? 15);
        if (minutes > 0 && Date.now() - last > minutes * 60000) lockNow();
    }, 30000);
}

/** Dotaz na heslo bez ořezávání mezer. @returns {Promise<string|null>} */
async function askPassword(title, label, hint) {
    const v = await formDialog({ title, fields: [{ key: 'p', label, type: 'password', hint }], okLabel: 'Pokračovat',
        validate: (x) => (x.p ? null : 'Zadejte heslo.') });
    return v ? v.p : null;
}

/* --------------------------- Nastavení ---------------------------------- */

export function lockCardHtml() {
    const on = hasKey();
    const minutes = Number(store.state.settings.autoLockMinutes ?? 15);
    return '<div class="card"><h3>Zámek a šifrování</h3>' +
        (on
            ? '<p class="muted">Zámek je <strong>zapnutý</strong>. Data v tomto prohlížeči jsou zašifrovaná a bez hesla je nikdo nepřečte. ' +
              'Zálohy se stahují zašifrované stejným heslem.</p>' +
              '<label class="field" style="max-width:260px"><span>Zamknout po nečinnosti</span><select data-autolock>' +
              [[5, '5 minut'], [15, '15 minut'], [30, '30 minut'], [60, '1 hodině'], [0, 'nikdy']]
                  .map(([v, l]) => '<option value="' + v + '"' + (v === minutes ? ' selected' : '') + '>' + esc(l) + '</option>').join('') +
              '</select></label>' +
              '<div class="input-row" style="margin-top:10px;flex-wrap:wrap;gap:8px">' +
              '<button class="btn" data-action="lock-now">Zamknout teď</button>' +
              '<button class="btn" data-action="lock-change">Změnit heslo</button>' +
              '<button class="btn danger ghost" data-action="lock-disable">Vypnout zámek</button></div>'
            : '<p class="muted">Zámek je <strong>vypnutý</strong>. Kdokoli, kdo otevře tento prohlížeč, uvidí vaše data. ' +
              'Po zapnutí se data zašifrují heslem a při každém spuštění se aplikace zeptá na heslo.</p>' +
              '<p class="muted small"><strong>Heslo si dobře zapamatujte.</strong> Zapomenuté heslo nejde obnovit a data by byla ztracená – ' +
              'proto si po zapnutí stáhněte zálohu.</p>' +
              '<button class="btn primary" data-action="lock-enable">Zapnout zámek heslem</button>') +
        '</div>';
}

const passFields = (withOld) => [
    ...(withOld ? [{ key: 'old', label: 'Současné heslo', type: 'password' }] : []),
    { key: 'pass', label: withOld ? 'Nové heslo' : 'Heslo', type: 'password', hint: 'Alespoň ' + MIN_LENGTH + ' znaků. Delší heslo nebo věta je bezpečnější.' },
    { key: 'again', label: 'Heslo znovu', type: 'password' },
];

const validatePass = (v) => {
    if ((v.pass || '').length < MIN_LENGTH) return 'Heslo musí mít alespoň ' + MIN_LENGTH + ' znaků.';
    if (v.pass !== v.again) return 'Hesla se neshodují.';
    return null;
};

async function busy(label, fn) {
    toast(label, 'info', 2000);
    await store.flushEditing();
    await fn();
    store.emit('all');
}

document.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-autolock]')) return;
    await store.setSetting('autoLockMinutes', Number(e.target.value));
    toast('Uloženo.', 'ok');
});

document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action^="lock-"]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'lock-now') { await lockNow(); return; }

    if (action === 'lock-enable') {
        const v = await formDialog({ title: 'Zapnout zámek', fields: passFields(false), okLabel: 'Zapnout', validate: validatePass });
        if (!v) return;
        await busy('Šifruji data…', async () => {
            const { record, key } = await makeLockRecord(v.pass);
            await db.rewriteAll(key, record);
        });
        toast('Zámek zapnut, data jsou zašifrovaná. Stáhněte si teď novou zálohu.', 'ok', 6000);
        return;
    }

    if (action === 'lock-change') {
        const v = await formDialog({
            title: 'Změnit heslo', fields: passFields(true), okLabel: 'Změnit',
            validate: (x) => validatePass(x),
        });
        if (!v) return;
        const record = await db.getLock();
        if (!record || !(await unlockWith(record, v.old))) { toast('Současné heslo nesouhlasí.', 'err'); return; }
        await busy('Přešifrovávám data…', async () => {
            const next = await makeLockRecord(v.pass);
            await db.rewriteAll(next.key, next.record);
        });
        toast('Heslo změněno. Starší zálohy se otevírají starým heslem.', 'ok', 6000);
        return;
    }

    if (action === 'lock-disable') {
        const old = await askPassword('Vypnout zámek', 'Současné heslo');
        if (old == null) return;
        const record = await db.getLock();
        if (!record || !(await unlockWith(record, old))) { toast('Heslo nesouhlasí.', 'err'); return; }
        if (!await confirmDialog({
            title: 'Opravdu vypnout zámek?',
            body: 'Data se odšifrují a kdokoli s přístupem k tomuto prohlížeči je uvidí.',
            okLabel: 'Vypnout', danger: true,
        })) return;
        await busy('Odšifrovávám data…', () => db.rewriteAll(null, null));
        toast('Zámek vypnut.', 'ok');
    }
});

/* ------------------------- šifrované zálohy ----------------------------- */

/** Při zapnutém zámku zabalí zálohu do šifrované obálky (stejné heslo jako aplikace). */
export async function protectBackup(data) {
    if (!hasKey()) return data;
    const record = await db.getLock();
    return { format: BACKUP_FORMAT, v: 1, salt: record.salt, iter: record.iter, box: await encryptJSON(data, getKey()) };
}

/** Rozbalí šifrovanou zálohu (zeptá se na heslo). Nešifrovanou vrátí beze změny. */
export async function openBackup(parsed) {
    if (!parsed || parsed.format !== BACKUP_FORMAT) return parsed;
    const pass = await askPassword('Zašifrovaná záloha', 'Heslo k záloze',
        'Heslo, které bylo nastavené v aplikaci, když se záloha stahovala.');
    if (pass == null) return null;
    try {
        const key = await deriveKey(pass, parsed.salt, parsed.iter);
        return await decryptJSON(parsed.box, key);
    } catch (e) {
        throw new Error('Nesprávné heslo k záloze.');
    }
}
