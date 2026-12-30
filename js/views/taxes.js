/* ---------------------------------------------------------------------------
 * Daně a pojištění – orientační výpočet pro OSVČ s výdajovým paušálem.
 *
 * Příjem = platby přijaté v daném roce a přiřazené k fakturám (daňová evidence
 * je na peněžní bázi: rozhoduje datum připsání, ne datum vystavení).
 * Vratky, vlastní převody a úroky se nepočítají.
 * ------------------------------------------------------------------------- */
import * as store from '../store.js';
import { esc, sv, num, fmtCZK, fmtDate, todayStr } from '../util.js';

/** Výchozí parametry; průměrná mzda pro rok 2026 (ověřte pro další roky). */
const DEFAULTS = { pct: 60, avgWage: 48967, sleva: 30840 };
const CAP = { 80: 1600000, 60: 1200000, 40: 800000, 30: 600000 };

let selectedYear = null;

const params = () => ({ ...DEFAULTS, ...(store.state.settings.taxParams || {}) });

/** Výpočet daně a pojistného (hlavní činnost po celý rok). */
export function taxCalc(income, pct, avg, sleva) {
    const V = Math.min(income * pct / 100, CAP[pct] ?? Infinity);
    const Z = Math.max(0, income - V);
    const zb = Math.floor(Z / 100) * 100;            // základ zaokrouhlený na stovky dolů
    const lim = 36 * avg;                            // hranice pro sazbu 23 %
    const dan = Math.max(0, Math.ceil(Math.min(zb, lim) * 0.15 + Math.max(0, zb - lim) * 0.23) - sleva);
    const sMinM = Math.ceil(avg * 0.35), hMinM = Math.ceil(avg * 0.5);
    const sVZ = Math.max(Math.ceil(Z * 0.55), sMinM * 12);
    const hVZ = Math.max(Math.ceil(Z * 0.5), hMinM * 12);
    const soc = Math.ceil(sVZ * 0.292), hel = Math.ceil(hVZ * 0.135);
    return {
        income, V, Z, dan, soc, hel, sum: dan + soc + hel,
        sMin: sVZ === sMinM * 12, hMin: hVZ === hMinM * 12,
        zs: Math.ceil(Math.max(sVZ / 12, sMinM) * 0.292),
        zh: Math.ceil(Math.max(hVZ / 12, hMinM) * 0.135),
    };
}

/** Přijaté platby k fakturám aktivní firmy: [{date, number, customer, amount}]. */
function receipts() {
    const invoices = new Map(store.companyInvoices().map((i) => [i.id, i]));
    const out = [];
    for (const p of store.companyPayments()) {
        if (p.kind === 'refund' || p.kind === 'internal' || p.kind === 'interest') continue;
        for (const a of p.allocations || []) {
            const inv = invoices.get(a.invoiceId);
            if (!inv) continue;
            out.push({
                date: sv(p.valueDate).slice(0, 10),
                number: sv(inv.number),
                customer: sv(inv.customerSnapshot && inv.customerSnapshot.name),
                ico: sv(inv.customerSnapshot && inv.customerSnapshot.ico),
                amount: num(a.amount),
            });
        }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
}

const kc = (v) => fmtCZK(Math.round(v || 0)).replace(/,00$/, '') + '\u00a0Kč';

export function renderTaxes(host) {
    const all = receipts();
    const years = [...new Set([todayStr().slice(0, 4), ...all.map((r) => r.date.slice(0, 4))])].filter(Boolean).sort().reverse();
    const year = years.includes(selectedYear) ? selectedYear : years[0];
    const rows = all.filter((r) => r.date.startsWith(year));
    const income = rows.reduce((s, r) => s + r.amount, 0);
    const p = params();
    const r = taxCalc(income, p.pct, p.avgWage, p.sleva);
    const line = (k, v, note) => '<tr><td>' + k + '</td><td style="text-align:right;white-space:nowrap">' + esc(kc(v)) + '</td><td class="muted small">' + (note || '') + '</td></tr>';

    host.innerHTML =
        '<div class="view-head"><h2>Daně a pojištění</h2>' +
        '<div class="view-head-actions"><label class="field"><span>Rok</span><select data-tax-year>' +
        years.map((y) => '<option' + (y === year ? ' selected' : '') + '>' + esc(y) + '</option>').join('') +
        '</select></label></div></div>' +

        '<div class="stats">' +
        stat('Příjmy ' + year, kc(r.income)) +
        stat('Celkem odvody za rok', kc(r.sum), 'warn') +
        stat('Průměrně měsíčně', kc(r.sum / 12)) +
        stat('Paušální daň, 2. pásmo', '16 745 Kč měsíčně') +
        '</div>' +

        '<div class="card"><h3 style="margin-top:0">Výpočet pro výdajový paušál ' + esc(p.pct) + ' %</h3>' +
        '<div class="table-wrap"><table><tbody>' +
        line('Příjmy (přijaté platby k fakturám)', r.income) +
        line('Výdaje paušálem ' + esc(p.pct) + ' %', r.V) +
        line('Základ daně', r.Z) +
        line('Daň z příjmů', r.dan, '15 % ze základu, minus sleva na poplatníka ' + esc(kc(p.sleva))) +
        line('Sociální pojištění', r.soc, r.sMin ? 'minimum' : '29,2 % z 55 % zisku') +
        line('Zdravotní pojištění', r.hel, r.hMin ? 'minimum' : '13,5 % z 50 % zisku') +
        '<tr><td><strong>Celkem</strong></td><td style="text-align:right;white-space:nowrap"><strong>' + esc(kc(r.sum)) + '</strong></td><td></td></tr>' +
        '</tbody></table></div>' +
        '<p class="muted small">Zálohy zaplacené během roku se od výsledku odečtou. Nové měsíční zálohy po podání přehledů: ' +
        'sociální asi ' + esc(kc(r.zs)) + ', zdravotní asi ' + esc(kc(r.zh)) + '. Jde o odhad pro hlavní činnost po celý rok, nenahrazuje daňové přiznání.</p></div>' +

        settleCard(year, r) +

        '<div class="card"><h3 style="margin-top:0">Co a kdy podat</h3><ul>' +
        '<li><strong>Daňové přiznání</strong> za rok ' + esc(year) + ': do 1. dubna na papíře, do začátku května elektronicky.</li>' +
        '<li><strong>Přehled pro ČSSZ</strong> a <strong>přehled pro zdravotní pojišťovnu</strong>: do měsíce po termínu přiznání.</li>' +
        '<li>Doplatky daně i pojištění zaplaťte ve stejných termínech.</li></ul></div>' +

        '<div class="card"><h3 style="margin-top:0">Parametry výpočtu</h3>' +
        '<div class="filters" style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end">' +
        '<label class="field"><span>Výdajový paušál</span><select data-tax-param="pct">' +
        [80, 60, 40, 30].map((x) => '<option value="' + x + '"' + (x === +p.pct ? ' selected' : '') + '>' + x + ' %</option>').join('') + '</select></label>' +
        '<label class="field"><span>Průměrná mzda (Kč)</span><input data-tax-param="avgWage" inputmode="numeric" value="' + esc(p.avgWage) + '"></label>' +
        '<label class="field"><span>Sleva na poplatníka (Kč)</span><input data-tax-param="sleva" inputmode="numeric" value="' + esc(p.sleva) + '"></label>' +
        '</div><p class="muted small">Průměrná mzda určuje minimální pojistné. Pro rok 2026 je 48 967 Kč, pro další roky ji ověřte na webu ČSSZ.</p></div>' +

        '<div class="card"><div class="view-head" style="margin:0 0 8px"><h3 style="margin:0">Evidence příjmů ' + esc(year) + '</h3>' +
        '<div class="view-head-actions"><button class="btn" data-tax-csv' + (rows.length ? '' : ' disabled') + '>Stáhnout CSV</button></div></div>' +
        (rows.length
            ? '<div class="table-wrap"><table><thead><tr><th>Datum úhrady</th><th>Faktura</th><th>Odběratel</th><th style="text-align:right">Částka</th></tr></thead><tbody>' +
              rows.map((x) => '<tr><td>' + esc(fmtDate(x.date)) + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.customer) + '</td><td style="text-align:right;white-space:nowrap">' + esc(fmtCZK(x.amount)) + '\u00a0Kč</td></tr>').join('') +
              '</tbody></table></div>'
            : '<p class="muted">V tomto roce zatím nejsou žádné přijaté platby přiřazené k fakturám.</p>') +
        '</div>';
}

/** Zálohy zaplacené za daný rok (zadává uživatel) → doplatky po podání. */
const paidFor = (year) => ({ dan: 0, soc: '', hel: '', ...((store.state.settings.taxPaid || {})[year] || {}) });

function settleCard(year, r) {
    const paid = paidFor(year);
    const p = params();
    // Výchozí odhad = minimální zálohy za 12 měsíců (pokud uživatel nezadal nic)
    const sMinZ = Math.ceil(Math.ceil(p.avgWage * 0.35) * 0.292);
    const hMinZ = Math.ceil(Math.ceil(p.avgWage * 0.5) * 0.135);
    const soc = paid.soc === '' ? sMinZ * 12 : num(paid.soc);
    const hel = paid.hel === '' ? hMinZ * 12 : num(paid.hel);
    const dan = num(paid.dan);
    const rowsD = [
        ['Daň z příjmů', 'finančnímu úřadu', r.dan, dan, 'dan', 'Zálohy na daň OSVČ obvykle neplatí (jen když daň za předchozí rok přesáhla 30 000 Kč).'],
        ['Sociální pojištění', 'ČSSZ (OSSZ)', r.soc, soc, 'soc', paid.soc === '' ? 'Předvyplněno 12 × minimální záloha ' + kc(sMinZ) + ' – přepište skutečně zaplacenou částku.' : ''],
        ['Zdravotní pojištění', 'zdravotní pojišťovně', r.hel, hel, 'hel', paid.hel === '' ? 'Předvyplněno 12 × minimální záloha ' + kc(hMinZ) + ' – přepište skutečně zaplacenou částku.' : ''],
    ];
    let total = 0;
    const body = rowsD.map(([name, to, due, adv, key, note]) => {
        const diff = due - adv;
        total += diff;
        return '<tr><td><strong>' + name + '</strong><div class="muted small">' + to + '</div></td>' +
            '<td style="text-align:right;white-space:nowrap">' + esc(kc(due)) + '</td>' +
            '<td><input data-tax-paid="' + key + '" inputmode="numeric" style="max-width:130px;text-align:right" value="' + esc(adv) + '"></td>' +
            '<td style="text-align:right;white-space:nowrap"><strong' + (diff < 0 ? ' style="color:var(--ok,#16a34a)"' : '') + '>' +
            esc(diff < 0 ? 'přeplatek ' + kc(-diff) : kc(diff)) + '</strong></td>' +
            '<td class="muted small">' + esc(note) + '</td></tr>';
    }).join('');
    return '<div class="card"><h3 style="margin-top:0">Doplatky po podání přiznání za rok ' + esc(year) + '</h3>' +
        '<div class="table-wrap"><table><thead><tr><th></th><th style="text-align:right">Za celý rok</th>' +
        '<th>Zaplacené zálohy ' + esc(year) + ' (Kč)</th><th style="text-align:right">Doplatit</th><th></th></tr></thead><tbody>' + body +
        '<tr><td><strong>Celkem doplatit</strong></td><td></td><td></td><td style="text-align:right;white-space:nowrap"><strong>' +
        esc(total < 0 ? 'přeplatek ' + kc(-total) : kc(total)) + '</strong></td><td></td></tr>' +
        '</tbody></table></div>' +
        '<p class="muted small">Zaplacené zálohy najdete ve výpisech z Monety (platby ČSSZ a pojišťovně za leden až prosinec ' + esc(year) + '). ' +
        'Přeplatek na pojistném se odečte od dalších záloh nebo si o vrácení požádáte. Odhad – přesná čísla dá přiznání a přehledy.</p></div>';
}

function stat(label, value, kind) {
    return '<div class="stat ' + (kind || '') + '"><div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + '</div></div>';
}

export function bindTaxes(host) {
    host.addEventListener('change', async (e) => {
        if (store.state.view !== 'taxes') return;
        const t = e.target;
        if (t.matches('[data-tax-year]')) { selectedYear = t.value; renderTaxes(host); return; }
        if (t.matches('[data-tax-paid]')) {
            const year = host.querySelector('[data-tax-year]').value;
            const all = { ...(store.state.settings.taxPaid || {}) };
            all[year] = { ...paidFor(year), [t.dataset.taxPaid]: t.value.trim() === '' ? '' : num(t.value.replace(/\s/g, '').replace(',', '.')) };
            await store.setSetting('taxPaid', all);
            renderTaxes(host);
            return;
        }
        if (t.matches('[data-tax-param]')) {
            const next = { ...params(), [t.dataset.taxParam]: num(t.value) || DEFAULTS[t.dataset.taxParam] };
            await store.setSetting('taxParams', next);
            renderTaxes(host);
        }
    });
    host.addEventListener('click', (e) => {
        if (store.state.view !== 'taxes' || !e.target.closest('[data-tax-csv]')) return;
        const year = host.querySelector('[data-tax-year]').value;
        const q = (v) => '"' + sv(v).replace(/"/g, '""') + '"';
        const rows = receipts().filter((r) => r.date.startsWith(year));
        const csv = '\uFEFF' + ['Datum úhrady;Číslo faktury;Odběratel;IČO odběratele;Částka',
            ...rows.map((r) => [r.date, r.number, r.customer, r.ico, String(r.amount).replace('.', ',')].map(q).join(';'))].join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = 'evidence-prijmu-' + year + '.csv';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
}
