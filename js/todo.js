/* ---------------------------------------------------------------------------
 * „Na co nezapomenout“ – roční kontrolní seznam OSVČ v Přehledu.
 * Část úkolů se odškrtne sama (aplikace to pozná z dat), zbytek ručně.
 * Seznam patří k přelomu roku: v prosinci už se ukazuje ten na další rok.
 * ------------------------------------------------------------------------- */
import * as store from './store.js';
import { backupAgeDays } from './backup.js';
import { deadlines } from './deadlines.js';
import { esc, fmtDate } from './util.js';

const today = () => new Date().toISOString().slice(0, 10);

/** Rok, ke kterému se seznam vztahuje (od prosince už ten následující). */
export function todoYear() {
    const d = new Date();
    return d.getMonth() === 11 ? d.getFullYear() + 1 : d.getFullYear();
}

export function todoItems() {
    const y = todoYear();
    const prev = y - 1;
    const st = store.state.settings;
    const regime = st.taxRegime || 'pausal';
    const switching = regime === 'pausalni-dan-' + y;
    const prevPausal = regime === 'pausal' || switching;
    const dl = deadlines(prev + '-12-01', 14, regime, store.advanceDay());
    const find = (re) => (dl.find((d) => re.test(d.title)) || {}).date;
    const payments = store.companyPayments();
    const lastPay = payments.reduce((m, p) => (String(p.valueDate || '') > m ? String(p.valueDate) : m), '');
    const backupDays = backupAgeDays();

    const items = [
        { id: 'regime', text: 'Nastavit ve Fakturkách, jak platíte daň a pojištění (stránka Daně)', auto: !!st.taxRegime, go: 'taxes' },
    ];
    if (switching) {
        items.push(
            { id: 'pd-notice', text: 'Podat finančnímu úřadu oznámení o vstupu do paušálního režimu (1. pásmo)', due: find(/^POSLEDNÍ DEN/) },
            { id: 'pd-orders', text: 'Po prosincové platbě zrušit trvalé příkazy na OSSZ a zdravotní pojišťovnu', due: y + '-01-15' },
            { id: 'pd-new-order', text: 'Nastavit trvalý příkaz na paušální daň (nejpozději na 20. den v měsíci)', due: find(/^Paušální daň za leden/) },
            { id: 'sick', text: 'Rozhodnout o dobrovolném nemocenském pojištění (paušální daň ho neobsahuje) – přihláška na OSSZ', due: y + '-01-31' },
        );
    }
    items.push(
        { id: 'statements', text: 'Nahrát výpisy z banky za prosinec ' + prev + ' a zkontrolovat zaplacené faktury',
            auto: lastPay >= prev + '-12-20', go: 'bank', due: y + '-01-31' },
        { id: 'archive', text: 'Uložit Archiv PDF faktur za rok ' + prev + ' (tlačítko Archiv PDF, rok ' + prev + ')',
            auto: (st.archivedYears || []).includes(String(prev)), due: y + '-01-31' },
        { id: 'databox', text: 'Zapnout v datové schránce e-mailové upozornění na nové zprávy' },
    );
    if (prevPausal) {
        items.push(
            { id: 'deductions', text: 'Vyžádat potvrzení k odpočtům za rok ' + prev + ' (penzijní spoření, životní pojištění, hypotéka, dary)', due: y + '-02-28' },
            { id: 'tax-return', text: 'Podat daňové přiznání za rok ' + prev + ' a zaplatit doplatek daně', due: find(/^Daňové přiznání/), go: 'taxes' },
            { id: 'overviews', text: 'Podat přehledy pro ČSSZ a zdravotní pojišťovnu za rok ' + prev, due: find(/^Přehledy/) },
            { id: 'arrears', text: 'Zaplatit doplatky sociálního a zdravotního pojištění za rok ' + prev, due: find(/^Doplatky/), go: 'taxes' },
        );
    }
    items.push({ id: 'backup', text: 'Stáhnout zálohu dat (aspoň jednou za měsíc)', auto: backupDays !== null && backupDays <= 30, repeat: true, action: 'backup-now' });

    const done = ((st.todoDone || {})[y]) || {};
    for (const it of items) it.done = it.auto === true || (!it.repeat && !!done[it.id]);
    return { year: y, items };
}

export function todoHtml() {
    const { year, items } = todoItems();
    const open = items.filter((i) => !i.done);
    if (!open.length || store.state.settings.todoHidden === year) return '';
    const t = today();
    const sorted = items.slice().sort((a, b) => (a.done - b.done) || String(a.due || '9999').localeCompare(String(b.due || '9999')));
    return '<section class="ov-card ov-todo"><div class="ov-card-head"><h2 class="ov-card-title">Na co nezapomenout · ' + (year - 1) + '/' + year +
        ' <span class="muted small">' + (items.length - open.length) + ' z ' + items.length + ' hotovo</span></h2>' +
        '<button class="btn small" data-todo-hide="' + year + '" title="Skrýt seznam (vrátíte ho v Nastavení)">Skrýt</button></div>' +
        '<ul class="todo-list">' + sorted.map((i) => {
            const late = !i.done && i.due && i.due < t;
            const soon = !i.done && i.due && !late && (new Date(i.due) - new Date(t)) / 86400000 <= 14;
            return '<li class="' + (i.done ? 'done' : '') + '"><label><input type="checkbox" data-todo="' + esc(i.id) + '"' + (i.done ? ' checked' : '') +
                (i.auto !== undefined ? ' disabled title="Odškrtne se samo, až to aplikace pozná z dat"' : '') + '> <span>' + esc(i.text) + '</span></label>' +
                (i.due ? '<span class="todo-due' + (late ? ' late' : soon ? ' soon' : '') + '">' + (late ? 'po termínu ' : 'do ') + esc(fmtDate(i.due)) + '</span>' : '') +
                (!i.done && i.go ? '<button class="link-btn" data-action="go" data-view="' + i.go + '">otevřít</button>' : '') +
                (!i.done && i.action ? '<button class="link-btn" data-action="' + i.action + '">zálohovat</button>' : '') +
                '</li>';
        }).join('') + '</ul></section>';
}

export async function toggleTodo(id, checked) {
    const y = todoYear();
    const all = { ...(store.state.settings.todoDone || {}) };
    all[y] = { ...(all[y] || {}), [id]: checked };
    await store.setSetting('todoDone', all);
}
