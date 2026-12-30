/* ---------------------------------------------------------------------------
 * Daně a pojištění – orientační výpočet pro OSVČ s výdajovým paušálem.
 *
 * Příjem = platby přijaté v daném roce a přiřazené k fakturám (daňová evidence
 * je na peněžní bázi: rozhoduje datum připsání, ne datum vystavení).
 * Vratky, vlastní převody a úroky se nepočítají.
 * ------------------------------------------------------------------------- */
import * as store from '../store.js';
import { esc, sv, num, fmtCZK, fmtDate, todayStr } from '../util.js';
import { deadlines } from '../deadlines.js';
import { icon } from '../icons.js';
import { openModal } from '../ui.js';
import { printHtml } from '../print.js';
import { isPausYear, pausBand, pausAmount, pausMonths, pausCheck, MONTHS } from '../pausal.js';

/** Výchozí parametry; průměrná mzda pro rok 2026 (ověřte pro další roky). */
const DEFAULTS = { pct: 60, avgWage: 48967, sleva: 30840 };
/* Průměrná mzda podle nařízení vlády pro daný rok (2027: NV 177/2026 Sb.). */
const WAGE = { 2023: 40324, 2024: 43967, 2025: 46557, 2026: 48967, 2027: 51663 };
/* Minimální vyměřovací základ sociálního pojištění (hlavní činnost) v % průměrné mzdy.
 * 2026: zákon 90/2026 Sb. vrátil 40 % zpět na 35 % zpětně od 1. 1. 2026. */
const SOC_PCT = { 2023: 0.25, 2024: 0.30, 2025: 0.35, 2026: 0.35, 2027: 0.35 };
const lastKey = (o) => Math.max(...Object.keys(o).map(Number));
const wageFor = (y) => WAGE[y] ?? WAGE[lastKey(WAGE)];
const socPctFor = (y) => SOC_PCT[y] ?? 0.35;
const CAP = { 80: 1600000, 60: 1200000, 40: 800000, 30: 600000 };

let selectedYear = null;

/** Parametry pro daný rok: průměrná mzda se bere z tabulky, ručně jen když ji uživatel pro rok přepsal. */
const params = (year = selectedYear || todayStr().slice(0, 4)) => {
    const st = store.state.settings.taxParams || {};
    const byYear = st.avgWageByYear || {};
    return {
        pct: st.pct ?? DEFAULTS.pct,
        sleva: st.sleva ?? DEFAULTS.sleva,
        avgWage: num(byYear[year]) || wageFor(+year),
        socPct: socPctFor(+year),
        year: String(year),
    };
};

/** Výpočet daně a pojistného (hlavní činnost po celý rok). */
export function taxCalc(income, pct, avg, sleva, socPct = 0.35) {
    const V = Math.min(income * pct / 100, CAP[pct] ?? Infinity);
    const Z = Math.max(0, income - V);
    const zb = Math.floor(Z / 100) * 100;            // základ zaokrouhlený na stovky dolů
    const lim = 36 * avg;                            // hranice pro sazbu 23 %
    const dan = Math.max(0, Math.ceil(Math.min(zb, lim) * 0.15 + Math.max(0, zb - lim) * 0.23) - sleva);
    const sMinM = Math.ceil(avg * socPct), hMinM = Math.ceil(avg * 0.5);
    const sVZ = Math.max(Math.ceil(Z * 0.55), sMinM * 12);
    const hVZ = Math.max(Math.ceil(Z * 0.5), hMinM * 12);
    const soc = Math.ceil(sVZ * 0.292), hel = Math.ceil(hVZ * 0.135);
    return {
        income, V, Z, dan, soc, hel, sum: dan + soc + hel,
        sMin: sVZ === sMinM * 12, hMin: hVZ === hMinM * 12,
        zs: Math.ceil(Math.max(Math.ceil(sVZ / 12), sMinM) * 0.292),
        zh: Math.ceil(Math.max(Math.ceil(hVZ / 12), hMinM) * 0.135),
    };
}

/** Přijaté platby k fakturám aktivní firmy: [{date, number, customer, amount}]. */
export function receipts() {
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
    const thisY = todayStr().slice(0, 4);
    const nextY = String(+thisY + 1);
    const years = [...new Set([thisY, ...(isPausYear(nextY) ? [nextY] : []), ...all.map((r) => r.date.slice(0, 4))])].filter(Boolean).sort().reverse();
    const year = years.includes(selectedYear) ? selectedYear : thisY;
    const rows = all.filter((r) => r.date.startsWith(year));
    const income = rows.reduce((s, r) => s + r.amount, 0);
    if (isPausYear(year)) { host.innerHTML = pausYearHtml(year, years, rows, income); return; }
    const p = params(year);
    const r = taxCalc(income, p.pct, p.avgWage, p.sleva, p.socPct);
    const line = (k, v, note) => '<tr><td>' + k + '</td><td style="text-align:right;white-space:nowrap">' + esc(kc(v)) + '</td><td class="muted small">' + (note || '') + '</td></tr>';

    host.innerHTML =
        '<div class="view-head"><h2>Daně a pojištění</h2>' +
        '<div class="view-head-actions"><button class="btn primary" data-filing>' + icon('printer') + ' Podklady k přiznání ' + esc(year) + '</button>' +
        '<label class="field"><span>Rok</span><select data-tax-year>' +
        years.map((y) => '<option' + (y === year ? ' selected' : '') + '>' + esc(y) + '</option>').join('') +
        '</select></label></div></div>' +

        '<div class="stats">' +
        stat('Příjmy ' + year, kc(r.income)) +
        stat('Celkem odvody za rok', kc(r.sum), 'warn') +
        stat('Průměrně měsíčně', kc(r.sum / 12)) +
        '</div>' +

        pausalniCard(r, p) +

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

        advancesCard(year) +
        settleCard(year, r) +

        '<div class="card"><h3 style="margin-top:0">Termíny na rok dopředu</h3>' +
        '<div class="table-wrap"><table><tbody>' +
        deadlines(todayStr(), 13, store.state.settings.taxRegime, store.advanceDay()).filter((d) => d.kind === 'tax').map((d) => '<tr><td style="white-space:nowrap"><strong>' + esc(fmtDate(d.date)) + '</strong></td><td>' + esc(d.title) +
            '<div class="muted small">' + esc(d.note) + '</div></td></tr>').join('') +
        '</tbody></table></div>' +
        '<p class="muted small">Měsíční zálohy a všechny termíny si můžete propojit s Apple nebo Google kalendářem v Přehledu (karta Nejbližší termíny → Do kalendáře).</p></div>' +

        '<div class="card"><h3 style="margin-top:0">Parametry výpočtu</h3>' +
        '<div class="filters" style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end">' +
        '<label class="field"><span>Výdajový paušál</span><select data-tax-param="pct">' +
        [80, 60, 40, 30].map((x) => '<option value="' + x + '"' + (x === +p.pct ? ' selected' : '') + '>' + x + ' %</option>').join('') + '</select></label>' +
        '<label class="field"><span>Průměrná mzda (Kč)</span><input data-tax-param="avgWage" data-year="' + esc(year) + '" inputmode="numeric" value="' + esc(p.avgWage) + '"></label>' +
        '<label class="field"><span>Sleva na poplatníka (Kč)</span><input data-tax-param="sleva" inputmode="numeric" value="' + esc(p.sleva) + '"></label>' +
        '</div><p class="muted small">Průměrná mzda určuje minimální pojistné. Pro každý rok se doplní sama podle nařízení vlády (2026: 48 967 Kč, 2027: 51 663 Kč).</p></div>' +

        '<div class="card"><div class="view-head" style="margin:0 0 8px"><h3 style="margin:0">Evidence příjmů ' + esc(year) + '</h3>' +
        '<div class="view-head-actions"><button class="btn" data-tax-csv' + (rows.length ? '' : ' disabled') + '>Stáhnout CSV</button></div></div>' +
        (rows.length
            ? '<div class="table-wrap"><table><thead><tr><th>Datum úhrady</th><th>Faktura</th><th>Odběratel</th><th style="text-align:right">Částka</th></tr></thead><tbody>' +
              rows.map((x) => '<tr><td>' + esc(fmtDate(x.date)) + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.customer) + '</td><td style="text-align:right;white-space:nowrap">' + esc(fmtCZK(x.amount)) + '\u00a0Kč</td></tr>').join('') +
              '</tbody></table></div>'
            : '<p class="muted">V tomto roce zatím nejsou žádné přijaté platby přiřazené k fakturám.</p>') +
        '</div>';
}

/**
 * Pásmo paušální daně podle příjmů a výdajového paušálu (předpoklad: všechny
 * příjmy jsou z činnosti s tímto paušálem, tj. podmínka 75 % je splněna).
 */
function pausalBand(income, pct) {
    if (income <= 1000000 || (income <= 1500000 && pct >= 60) || (income <= 2000000 && pct >= 80)) return 1;
    if (income <= 1500000 || (income <= 2000000 && pct >= 60)) return 2;
    if (income <= 2000000) return 3;
    return 0;
}

/** Měsíční částka 1. pásma: 100 Kč daň + min. zdravotní + sociální z minima navýšeného o 15 %. */
function band1Amount(avg) {
    const hel = Math.ceil(Math.ceil(avg * 0.5) * 0.135);
    const soc = Math.ceil(Math.ceil(Math.ceil(avg * 0.35) * 1.15) * 0.292);
    return 100 + hel + soc;
}

function pausalniCard(r, p) {
    const band = pausalBand(r.income, +p.pct);
    const st = store.state.settings;
    const regime = st.taxRegime || 'pausal';
    const nextY = new Date().getFullYear() + 1;
    const switchY = regime.startsWith('pausalni-dan-') ? regime.slice(-4) : String(nextY);
    // částky pásem pro rok přechodu; ruční přepis se ukládá zvlášť pro každý rok
    const own = st.pausalAmounts || {};
    const amounts = { 1: band1Amount(wageFor(+switchY)), 2: 16745, 3: 27139 };
    for (const b of [1, 2, 3]) if (num(own[switchY + '-' + b])) amounts[b] = num(own[switchY + '-' + b]);
    const monthly = band ? num(amounts[band]) : 0;
    const yearly = monthly * 12;
    const diff = r.sum - yearly;
    const decided = regime.startsWith('pausalni-dan');
    return '<div class="card">' + (decided
        ? '<h3 style="margin-top:0">Paušální daň ' + (regime === 'pausalni-dan' ? '' : 'od ledna ' + esc(switchY)) + ' ✓</h3><details class="nx-more"><summary>Porovnání s výdajovým paušálem</summary>'
        : '<h3 style="margin-top:0">Vyplatí se paušální daň?</h3>') +
        (band
            ? '<p>Podle příjmů <strong>' + esc(kc(r.income)) + '</strong> a paušálu ' + esc(p.pct) + ' % byste spadal do <strong>' + band + '. pásma</strong>.</p>' +
              '<div class="table-wrap"><table><tbody>' +
              '<tr><td>Současný režim (daň + sociální + zdravotní za rok)</td><td style="text-align:right;white-space:nowrap">' + esc(kc(r.sum)) + '</td></tr>' +
              '<tr><td>Paušální daň ' + esc(switchY) + ', ' + band + '. pásmo: <input data-pausal-amount="' + esc(switchY) + '-' + band + '" inputmode="numeric" style="max-width:110px;text-align:right" value="' + esc(monthly) + '"> Kč × 12</td>' +
              '<td style="text-align:right;white-space:nowrap">' + esc(kc(yearly)) + '</td></tr>' +
              '<tr><td><strong>' + (diff > 0 ? 'Paušální daň by vyšla levněji o' : 'Současný režim vychází levněji o') + '</strong></td>' +
              '<td style="text-align:right;white-space:nowrap"><strong style="color:' + (diff > 0 ? 'var(--success)' : 'var(--text)') + '">' + esc(kc(Math.abs(diff))) + '</strong></td></tr>' +
              '</tbody></table></div>' +
              '<p class="muted small">Výhoda paušální daně: žádné přiznání ani přehledy, jedna platba do 20. dne v měsíci. Nevýhoda: nižší budoucí důchod a nemáte nárok na slevy (např. na děti). ' +
              'Přihláška se podává finančnímu úřadu <strong>do 10. ledna</strong> (posouvá se na nejbližší pracovní den). Měsíční částku pásma ' +
              (band === 1 ? 'jsem dopočítal z průměrné mzdy pro rok ' + esc(switchY) + ' (100 Kč daň + minimální zdravotní + sociální z minima navýšeného o 15 %)' : 'jsem předvyplnil podle zákona (2. a 3. pásmo se pro rok 2027 nemění)') + ' – <strong>ověřte ji na financnisprava.cz</strong> a případně přepište.</p>'
            : '<p>S příjmy nad 2 mil. Kč se paušální daň použít nedá.</p>') +
        (decided ? '</details>' : '') +
        '<label class="field" style="max-width:440px;margin-top:8px"><span>Jak teď platíte (podle toho se počítají termíny)</span><select data-tax-regime>' +
        '<option value="pausal"' + (regime === 'pausal' ? ' selected' : '') + '>Výdajový paušál – přiznání, přehledy, zálohy</option>' +
        '<option value="pausalni-dan-' + switchY + '"' + (regime === 'pausalni-dan-' + switchY ? ' selected' : '') + '>Výdajový paušál, od ledna ' + switchY + ' přecházím na paušální daň</option>' +
        '<option value="pausalni-dan"' + (regime === 'pausalni-dan' ? ' selected' : '') + '>Paušální daň – už ji platím (jedna měsíční platba)</option>' +
        '</select></label>' +
        (regime.startsWith('pausalni-dan-') ? switchChecklist(+switchY) : '') + '</div>';
}

function switchChecklist(y) {
    const last = deadlines((y - 1) + '-12-01', 2, 'pausalni-dan-' + y, 0).find((d) => d.title.startsWith('POSLEDNÍ DEN'));
    const tax = deadlines(y + '-01-01', 13, 'pausalni-dan-' + y, 0).filter((d) => d.kind === 'tax' && /za rok \d+/.test(d.title));
    return '<div class="switch-box"><h4 style="margin:12px 0 6px">Přechod na paušální daň od 1. 1. ' + y + ' – co udělat</h4><ol>' +
        '<li><strong>Do ' + esc(fmtDate(last ? last.date : y + '-01-10')) + '</strong> podejte finančnímu úřadu <strong>oznámení o vstupu do paušálního režimu</strong> ' +
        '(přes MOJE daně nebo datovou schránku) a zvolte pásmo – při příjmech do 1,5 mil. Kč a 60% paušálu je to <strong>1. pásmo</strong>. Po termínu už to na rok ' + y + ' nejde.</li>' +
        '<li>Zálohy za <strong>prosinec ' + (y - 1) + '</strong> ještě zaplaťte postaru (sociální do konce prosince, zdravotní do 8. ledna).</li>' +
        '<li>Po prosincové platbě <strong>zrušte trvalé příkazy na OSSZ a zdravotní pojišťovnu</strong> – od ledna se zálohy zvlášť neplatí.</li>' +
        '<li>Nastavte <strong>trvalý příkaz na paušální daň</strong> finančnímu úřadu, splatný <strong>nejpozději 20. dne</strong> v měsíci (první platba do 20. 1. ' + y + '). ' +
        'Číslo účtu a variabilní symbol pro paušální daň najdete na financnisprava.cz nebo v MOJE daně – ověřte je tam.</li>' +
        '<li>Za rok ' + (y - 1) + ' se ještě vše vyřizuje postaru: ' + tax.map((d) => esc(d.title.replace(/ za rok \d+.*$/, '')) + ' do ' + esc(fmtDate(d.date))).join(', ') + '.</li>' +
        '<li>Po celý rok ' + y + ' nesmíte být plátce DPH a příjmy musí zůstat v limitu pásma – hlídač obratu v Přehledu to ukazuje.</li>' +
        '</ol><p class="muted small">Postup je orientační, podmínky si ověřte na financnisprava.cz (Paušální daň).</p></div>';
}

/** Zálohy zaplacené za daný rok (zadává uživatel) → doplatky po podání. */
const paidFor = (year) => ({ dan: 0, soc: '', hel: '', ...((store.state.settings.taxPaid || {})[year] || {}) });

const MONTH_NAMES = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

/** Měsíční zálohy OSSZ / zdravotní: ruční hodnota má přednost, jinak platba z výpisu. */
function advanceMonths(year) {
    const manual = (store.state.settings.levyManual || {})[year] || {};
    const out = {};
    for (const [k, levy] of [['soc', 'social'], ['hel', 'health']]) {
        const bank = store.levyMonths(year, levy);
        out[k] = bank.map((b, i) => {
            const m = (manual[k] || {})[i + 1];
            const has = m !== undefined && m !== '';
            return { bank: b.sum, bankCount: b.count, manual: has ? num(m) : null, value: has ? num(m) : b.sum };
        });
        out[k].total = out[k].reduce((s, x) => s + x.value, 0);
        out[k].filled = out[k].some((x) => x.manual !== null || x.bankCount);
    }
    return out;
}

function advancesCard(year) {
    const a = advanceMonths(year);
    const cell = (k, i) => {
        const x = a[k][i];
        return '<td style="text-align:right"><input data-adv="' + k + '" data-adv-month="' + (i + 1) + '" inputmode="decimal" style="max-width:120px;text-align:right' +
            (x.manual === null && x.bankCount ? ';color:var(--success)' : '') + '" value="' + (x.value ? esc(String(x.value)) : '') + '" placeholder="—"' +
            ' title="' + (x.manual !== null ? 'Zadáno ručně' + (x.bankCount ? ' (ve výpisu ' + kc(x.bank) + ')' : '') + ' – smažte pro hodnotu z výpisu' : x.bankCount ? 'Z výpisu z banky' : 'Doplňte zaplacenou částku') + '">' +
            (x.manual === null && x.bankCount > 1 ? '<div class="small" style="color:var(--warn)">' + x.bankCount + ' platby – není mezi nimi doplatek za minulý rok?</div>' : '') + '</td>';
    };
    return '<div class="card"><h3 style="margin-top:0">Zaplacené zálohy ' + esc(year) + ' – OSSZ a zdravotní pojišťovna</h3>' +
        '<label class="field" style="max-width:360px;margin-bottom:8px"><span>Kdy zálohy platíte (podle toho se počítají připomínky v kalendáři)</span><select data-adv-day>' +
        '<option value="0"' + (store.advanceDay() === 0 ? ' selected' : '') + '>V zákonných termínech (sociální do konce měsíce, zdravotní do 8.)</option>' +
        Array.from({ length: 28 }, (_, i) => i + 1).map((d) => '<option value="' + d + '"' + (store.advanceDay() === d ? ' selected' : '') + '>Vždy ' + d + '. den v měsíci (trvalý příkaz)</option>').join('') +
        '</select></label>' +
        (!a.soc.filled && !a.hel.filled
            ? '<p class="small" style="background:var(--warn-weak);color:var(--warn);padding:8px 10px;border-radius:10px">Ve výpisech jsem zatím žádné platby na OSSZ ani zdravotní pojišťovnu nenašel. ' +
              'Naimportujte výpisy (i znovu – nic se nezdvojí) a v <button class="link-btn" data-action="go" data-view="bank">Bance</button> u „Odchozí platby: pojištění a daně“ označte, které platby to jsou. Nebo částky napište sem ručně.</p>'
            : '') +
        '<p class="muted small">Zelené částky se načetly z výpisů z banky, ostatní doplňte ručně. Zdravotní záloha zaplacená do 8. dne a sociální zaplacená 1.–7. dne (trvalý příkaz posunutý kvůli víkendu) se počítají k předchozímu měsíci. Když jsou v měsíci 2 platby, zkontrolujte, jestli jedna z nich není doplatek za minulý rok – ten do záloh nepatří, částku pak přepište. Součty se propíšou do doplatků níže.</p>' +
        '<div class="table-wrap"><table class="adv-table"><thead><tr><th>Měsíc</th><th style="text-align:right">Sociální (OSSZ)</th><th style="text-align:right">Zdravotní (VZP)</th></tr></thead><tbody>' +
        MONTH_NAMES.map((n, i) => '<tr><td>' + n + '</td>' + cell('soc', i) + cell('hel', i) + '</tr>').join('') +
        '<tr><td><strong>Celkem</strong></td><td style="text-align:right"><strong>' + esc(kc(a.soc.total)) + '</strong></td><td style="text-align:right"><strong>' + esc(kc(a.hel.total)) + '</strong></td></tr>' +
        '</tbody></table></div></div>';
}

/** Zaplacené zálohy za rok: ručně → z výpisů / tabulky záloh → 12 × minimum. */
function paidAdvances(year) {
    const paid = paidFor(year);
    const p = params(year);
    const sMinZ = Math.ceil(Math.ceil(p.avgWage * p.socPct) * 0.292);
    const hMinZ = Math.ceil(Math.ceil(p.avgWage * 0.5) * 0.135);
    const adv = advanceMonths(year);
    const bankDan = store.levyPaid(year, 'tax');
    return {
        soc: paid.soc !== '' ? num(paid.soc) : adv.soc.filled ? adv.soc.total : sMinZ * 12,
        hel: paid.hel !== '' ? num(paid.hel) : adv.hel.filled ? adv.hel.total : hMinZ * 12,
        dan: paid.dan !== 0 && paid.dan !== '' ? num(paid.dan) : bankDan.sum,
        socGuess: paid.soc === '' && !adv.soc.filled, helGuess: paid.hel === '' && !adv.hel.filled,
    };
}

/** Podklady k přiznání a přehledům za rok (HTML pro náhled i tisk). */
function filingHtml(year) {
    const rows = receipts().filter((r) => r.date.startsWith(year));
    const income = rows.reduce((s, r) => s + r.amount, 0);
    const p = params(year);
    const r = taxCalc(income, p.pct, p.avgWage, p.sleva, p.socPct);
    const pa = paidAdvances(year);
    const co = store.activeCompany() || {};
    const zb = Math.floor(r.Z / 100) * 100;
    const danPred = r.dan + Math.min(p.sleva, Math.ceil(zb * 0.15));
    const sMinM = Math.ceil(p.avgWage * p.socPct), hMinM = Math.ceil(p.avgWage * 0.5);
    const sVZ = Math.max(Math.ceil(r.Z * 0.55), sMinM * 12), hVZ = Math.max(Math.ceil(r.Z * 0.5), hMinM * 12);
    const switching = /^pausalni-dan-/.test(store.state.settings.taxRegime || '') && +String(store.state.settings.taxRegime).slice(-4) === +year + 1;
    const tr = (k, v, note, strong) => '<tr><td>' + k + (note ? '<div class="fl-note">' + note + '</div>' : '') + '</td><td class="fl-num">' +
        (strong ? '<strong>' + esc(kc(v)) + '</strong>' : esc(kc(v))) + '</td></tr>';
    const diff = (due, paid) => due - paid >= 0 ? ['Doplatek', due - paid] : ['Přeplatek', paid - due];
    const [dl, dv] = diff(r.dan, pa.dan), [sl, svv] = diff(r.soc, pa.soc), [hl, hv] = diff(r.hel, pa.hel);
    return '<div class="filing">' +
        '<h1>Podklady k daňovému přiznání a přehledům za rok ' + esc(year) + '</h1>' +
        '<p class="fl-sub">' + esc(sv(co.name)) + (co.ico ? ' · IČO ' + esc(sv(co.ico)) : '') + ' · výdajový paušál ' + esc(p.pct) + ' % · hlavní činnost celý rok · vytvořeno ' + esc(fmtDate(todayStr())) + '</p>' +

        '<h2>1. Daňové přiznání k dani z příjmů fyzických osob</h2>' +
        '<table>' +
        tr('Příjmy ze samostatné činnosti (§ 7) – příloha č. 1, ř. 101', r.income, 'Součet přijatých plateb k fakturám v roce ' + esc(year) + ' (' + rows.length + ' plateb, seznam níže).') +
        tr('Výdaje paušálem ' + esc(p.pct) + ' % – příloha č. 1, ř. 102', r.V, 'V příloze č. 1 zvolte uplatnění výdajů procentem z příjmů.') +
        tr('Dílčí základ daně z podnikání (§ 7)', r.Z) +
        tr('Základ daně zaokrouhlený na celé stovky dolů – ř. 56', zb) +
        tr('Daň 15 % – ř. 57', danPred) +
        tr('Sleva na poplatníka – ř. 64', Math.min(p.sleva, danPred), 'Další slevy a odpočty (penzijní spoření, životní pojištění, hypotéka, dary, děti) doplňte podle potvrzení.') +
        tr('Daň po slevách', r.dan, '', true) +
        tr('Zaplacené zálohy na daň', pa.dan) +
        tr(dl + ' daně', dv, 'Zaplatit do termínu podání přiznání.', true) +
        '</table>' +

        '<h2>2. Přehled o příjmech a výdajích OSVČ – ČSSZ (OSSZ)</h2>' +
        '<table>' +
        tr('Příjmy', r.income) + tr('Výdaje', r.V) + tr('Rozdíl příjmů a výdajů', r.Z) +
        tr('Vyměřovací základ', sVZ, '55 % rozdílu, nejméně minimum ' + esc(kc(sMinM * 12)) + ' za rok.') +
        tr('Pojistné 29,2 %', r.soc, '', true) +
        tr('Zaplacené zálohy', pa.soc, pa.socGuess ? 'Odhad 12 × minimální záloha – doplňte skutečně zaplacené.' : '') +
        tr(sl + ' pojistného', svv, 'Doplatek do 8 dnů po podání přehledu.', true) +
        (switching ? '' : tr('Nová měsíční záloha (od měsíce po podání přehledu)', r.zs)) +
        '</table>' +

        '<h2>3. Přehled o příjmech a výdajích OSVČ – zdravotní pojišťovna</h2>' +
        '<table>' +
        tr('Příjmy', r.income) + tr('Výdaje', r.V) + tr('Rozdíl příjmů a výdajů', r.Z) +
        tr('Vyměřovací základ', hVZ, '50 % rozdílu, nejméně minimum ' + esc(kc(hMinM * 12)) + ' za rok.') +
        tr('Pojistné 13,5 %', r.hel, '', true) +
        tr('Zaplacené zálohy', pa.hel, pa.helGuess ? 'Odhad 12 × minimální záloha – doplňte skutečně zaplacené.' : '') +
        tr(hl + ' pojistného', hv, 'Doplatek do 8 dnů po podání přehledu.', true) +
        (switching ? '' : tr('Nová měsíční záloha', r.zh)) +
        '</table>' +
        (switching ? '<p class="fl-note">Od ledna ' + (+year + 1) + ' platíte paušální daň, nové zálohy na pojištění se proto neplatí.</p>' : '') +

        '<h2>4. Seznam přijatých plateb ' + esc(year) + '</h2>' +
        '<table class="fl-list"><thead><tr><th>Datum</th><th>Faktura</th><th>Odběratel</th><th class="fl-num">Částka</th></tr></thead><tbody>' +
        rows.map((x) => '<tr><td>' + esc(fmtDate(x.date)) + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.customer) + '</td><td class="fl-num">' + esc(kc(x.amount)) + '</td></tr>').join('') +
        '<tr><td colspan="3"><strong>Celkem</strong></td><td class="fl-num"><strong>' + esc(kc(r.income)) + '</strong></td></tr></tbody></table>' +

        '<p class="fl-note">Výpočet z aplikace Fakturky podle zadaných parametrů (průměrná mzda ' + esc(kc(p.avgWage)) + ', sleva ' + esc(kc(p.sleva)) + '). ' +
        'Čísla řádků odpovídají tiskopisu přiznání – před podáním je ověřte v aktuálním tiskopisu. Příjmy jsou platby, které přišly na účet v daném roce.</p>' +
        '</div>';
}

function filingDialog(year) {
    const html = filingHtml(year);
    openModal({
        title: 'Podklady k přiznání a přehledům ' + year,
        size: 'wide',
        bodyHtml: html,
        buttons: [
            { label: 'Tisk / uložit PDF', variant: 'primary', onClick: () => { printHtml(html, 'podklady-priznani-' + year); return false; } },
            { label: 'Zavřít', value: null },
        ],
    });
}

function settleCard(year, r) {
    const paid = paidFor(year);
    const p = params(year);
    // Výchozí odhad = minimální zálohy za 12 měsíců (pokud uživatel nezadal nic)
    const sMinZ = Math.ceil(Math.ceil(p.avgWage * p.socPct) * 0.292);
    const hMinZ = Math.ceil(Math.ceil(p.avgWage * 0.5) * 0.135);
    // Pořadí: ručně zadaná částka → odchozí platby z výpisů → 12 × minimální záloha.
    const adv = advanceMonths(year);
    const fromBank = { soc: { sum: adv.soc.total, count: adv.soc.filled ? 1 : 0 }, hel: { sum: adv.hel.total, count: adv.hel.filled ? 1 : 0 }, dan: store.levyPaid(year, 'tax') };
    const soc = paid.soc !== '' ? num(paid.soc) : fromBank.soc.count ? fromBank.soc.sum : sMinZ * 12;
    const hel = paid.hel !== '' ? num(paid.hel) : fromBank.hel.count ? fromBank.hel.sum : hMinZ * 12;
    const dan = paid.dan !== 0 && paid.dan !== '' ? num(paid.dan) : fromBank.dan.sum;
    const bankNote = (k, minZ) => paid[k] !== '' && paid[k] !== 0
        ? 'Zadáno ručně' + (fromBank[k].count ? ' (podle tabulky záloh ' + kc(fromBank[k].sum) + ' – smažte pole pro její použití)' : '') + '.'
        : k === 'dan' && fromBank.dan.count ? 'Podle výpisů z banky: ' + fromBank.dan.count + ' plateb.'
            : fromBank[k].count ? 'Součet z tabulky zaplacených záloh výše. Zkontrolujte, že tam není doplatek za minulý rok.'
            : minZ ? 'Předvyplněno 12 × minimální záloha ' + kc(minZ) + ' – vyplňte tabulku zaplacených záloh výše.' : '';
    const rowsD = [
        ['Daň z příjmů', 'finančnímu úřadu', r.dan, dan, 'dan', fromBank.dan.count ? bankNote('dan', 0) : 'Zálohy na daň OSVČ obvykle neplatí (jen když daň za předchozí rok přesáhla 30 000 Kč).'],
        ['Sociální pojištění', 'ČSSZ (OSSZ)', r.soc, soc, 'soc', bankNote('soc', sMinZ)],
        ['Zdravotní pojištění', 'zdravotní pojišťovně', r.hel, hel, 'hel', bankNote('hel', hMinZ)],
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
        '<p class="muted small">Zaplacené zálohy se berou z odchozích plateb ve výpisech (Banka → Odchozí platby: pojištění a daně). Zdravotní za prosinec se počítá i s platbou do 8. ledna. ' +
        'Přeplatek na pojistném se odečte od dalších záloh nebo si o vrácení požádáte. Odhad – přesná čísla dá přiznání a přehledy.</p></div>';
}

/** Stránka Daně pro rok s paušální daní: jedna měsíční platba a její kontrola. */
function pausYearHtml(year, years, rows, income) {
    const p = params(year);
    const band = pausBand(year);
    const amount = pausAmount(year, band);
    const months = pausMonths(year);
    const paid = months.reduce((s, x) => s + x.paid, 0);
    const chk = pausCheck();
    const problems = chk.problems.filter((x) => String(x.y) === String(year));
    const limit = band === 1 ? (+p.pct >= 60 ? 1500000 : 1000000) : band === 2 ? (+p.pct >= 60 ? 2000000 : 1500000) : 2000000;
    const pctL = Math.min(100, income / limit * 100);
    const lvl = pctL >= 90 ? 'danger' : pctL >= 75 ? 'warn' : 'ok';
    const ST = {
        paid: ['Zaplaceno', 'var(--success)'], over: ['Zaplaceno (víc)', 'var(--success)'],
        short: ['Chybí část', 'var(--danger)'], late: ['Nezaplaceno!', 'var(--danger)'],
        wait: ['Čeká', 'var(--muted)'], unknown: ['Nahrajte výpis', 'var(--warn)'],
    };
    const prev = String(+year - 1);
    const prevHas = years.includes(prev) && !isPausYear(prev);
    return '<div class="view-head"><h2>Daně ' + esc(year) + ' – paušální daň</h2>' +
        '<div class="view-head-actions"><label class="field"><span>Rok</span><select data-tax-year>' +
        years.map((y) => '<option' + (y === year ? ' selected' : '') + '>' + esc(y) + '</option>').join('') +
        '</select></label></div></div>' +
        (prevHas ? '<p class="small" style="background:var(--primary-weak);padding:8px 12px;border-radius:10px">Za rok ' + esc(prev) + ' ještě podáváte přiznání (do 4. 5.) a přehledy (do 3. 6.) – přepněte rok nahoře na <strong>' + esc(prev) + '</strong>.</p>' : '') +
        (problems.length
            ? '<div class="pd-alert"><strong>Kontrola plateb našla problém:</strong><ul>' + problems.slice(0, 5).map((x) => '<li>' + esc(x.text) + '</li>').join('') + (problems.length > 5 ? '<li>… a další ' + (problems.length - 5) + '</li>' : '') + '</ul>' +
              '<span class="small">Pokud jste zaplatil, nahrajte výpis v Bance, nebo částku zapište do tabulky ručně.</span></div>'
            : '') +
        '<div class="stats">' +
        stat('Měsíčně (' + band + '. pásmo)', kc(amount)) +
        stat('Zaplaceno ' + year, kc(paid)) +
        stat('Zbývá za rok', kc(Math.max(0, amount * 12 - paid)), amount * 12 - paid > 0 ? 'warn' : '') +
        stat('Příjmy ' + year, kc(income)) +
        '</div>' +
        '<div class="card"><h3 style="margin-top:0">Platby paušální daně ' + esc(year) + '</h3>' +
        '<div class="form-grid" style="max-width:520px;margin-bottom:8px">' +
        '<label class="field"><span>Pásmo</span><select data-paus-band>' + [1, 2, 3].map((b) => '<option value="' + b + '"' + (b === band ? ' selected' : '') + '>' + b + '. pásmo</option>').join('') + '</select></label>' +
        '<label class="field"><span>Měsíční částka (Kč)</span><input data-pausal-amount="' + esc(year) + '-' + band + '" inputmode="numeric" value="' + esc(amount) + '"></label></div>' +
        '<p class="muted small">Jedna platba za měsíc na účet finančního úřadu, <strong>připsaná do 20. dne</strong> (jinak nejbližší pracovní den). Číslo účtu a variabilní symbol najdete v MOJE daně. ' +
        'Aplikace platby kontroluje sama podle nahraných výpisů – platbu pozná podle částky nebo textu „paušální daň“; když ne, v Bance u ní vyberte typ „Paušální daň“.</p>' +
        '<div class="table-wrap"><table class="adv-table"><thead><tr><th>Měsíc</th><th>Termín</th><th style="text-align:right">Má být</th><th style="text-align:right">Zaplaceno</th><th>Stav</th></tr></thead><tbody>' +
        months.map((x) => '<tr><td>' + MONTHS[x.m - 1] + '</td><td>' + esc(fmtDate(x.due)) + '</td><td style="text-align:right;white-space:nowrap">' + esc(kc(x.amount)) + '</td>' +
            '<td style="text-align:right"><input data-paus-paid="' + x.m + '" inputmode="decimal" style="max-width:120px;text-align:right' + (x.manual === null && x.bankCount ? ';color:var(--success)' : '') + '" value="' + (x.paid ? esc(String(x.paid)) : '') + '" placeholder="—"' +
            ' title="' + (x.manual !== null ? 'Zadáno ručně – smažte pro hodnotu z výpisu' : x.bankCount ? 'Z výpisu: ' + x.dates.map(fmtDate).join(', ') : 'Zatím žádná platba') + '"></td>' +
            '<td style="color:' + ST[x.state][1] + ';font-weight:600;white-space:nowrap">' + ST[x.state][0] + (x.state === 'short' ? ' (' + esc(kc(x.amount - x.paid)) + ')' : '') + '</td></tr>').join('') +
        '<tr><td colspan="2"><strong>Celkem</strong></td><td style="text-align:right"><strong>' + esc(kc(amount * 12)) + '</strong></td><td style="text-align:right"><strong>' + esc(kc(paid)) + '</strong></td><td></td></tr>' +
        '</tbody></table></div></div>' +
        '<div class="card"><h3 style="margin-top:0">Hlídání limitu ' + band + '. pásma</h3>' +
        '<div class="meter ' + lvl + '"><div class="meter-top"><span>Příjmy ' + esc(year) + ' (přijaté platby)</span><strong>' + esc(kc(income)) + '</strong></div>' +
        '<div class="meter-track"><div class="meter-fill" style="width:' + pctL.toFixed(1) + '%"></div></div>' +
        '<div class="meter-sub muted small">limit ' + esc(kc(limit)) + ' · ' + Math.round(pctL) + ' %</div></div>' +
        '<p class="muted small">Když příjmy za rok limit pásma přesáhnou, paušální režim za ten rok končí: podáte přiznání a přehledy a zaplacené platby se započtou. ' +
        'Zůstanete-li do 2 mil. Kč, stačí jen přejít do vyššího pásma (oznámení do 10. 1.). Paušální daň také nesmíte kombinovat s plátcovstvím DPH.</p></div>' +
        '<div class="card"><h3 style="margin-top:0">Co v roce ' + esc(year) + ' odpadá</h3>' +
        '<p class="small" style="margin:0">Když zůstanete v limitu: <strong>žádné daňové přiznání, žádné přehledy pro ČSSZ a pojišťovnu, žádné zálohy OSSZ a VZP</strong>. ' +
        'Evidujte jen příjmy (to dělají Fakturky – seznam přijatých plateb níže) a zálohy na pojištění zrušte, aby neodcházely dál.</p></div>' +
        '<div class="card"><h3 style="margin-top:0">Přijaté platby ' + esc(year) + ' <button class="btn small" data-tax-csv>Export CSV</button></h3>' +
        (rows.length
            ? '<div class="table-wrap"><table><thead><tr><th>Datum</th><th>Faktura</th><th>Odběratel</th><th style="text-align:right">Částka</th></tr></thead><tbody>' +
              rows.map((x) => '<tr><td>' + esc(fmtDate(x.date)) + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.customer) + '</td><td style="text-align:right;white-space:nowrap">' + esc(fmtCZK(x.amount)) + '\u00a0Kč</td></tr>').join('') +
              '</tbody></table></div>'
            : '<p class="muted">V tomto roce zatím nejsou žádné přijaté platby přiřazené k fakturám.</p>') +
        '</div>';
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
        if (t.matches('[data-paus-band]')) {
            const year = host.querySelector('[data-tax-year]').value;
            await store.setSetting('pausalBandByYear', { ...(store.state.settings.pausalBandByYear || {}), [year]: +t.value });
            renderTaxes(host);
            return;
        }
        if (t.matches('[data-paus-paid]')) {
            const year = host.querySelector('[data-tax-year]').value;
            const all = { ...(store.state.settings.pausManual || {}) };
            const y = { ...(all[year] || {}) };
            const raw = t.value.replace(/\s/g, '').replace(',', '.').replace(/kč$/i, '');
            const x = pausMonths(year)[t.dataset.pausPaid - 1];
            if (raw === '' || (x.bankCount && num(raw) === x.bank)) delete y[t.dataset.pausPaid];
            else y[t.dataset.pausPaid] = num(raw);
            all[year] = y;
            await store.setSetting('pausManual', all);
            renderTaxes(host);
            return;
        }
        if (t.matches('[data-adv-day]')) { await store.setSetting('advanceDay', +t.value); renderTaxes(host); return; }
        if (t.matches('[data-adv]')) {
            const year = host.querySelector('[data-tax-year]').value;
            const all = { ...(store.state.settings.levyManual || {}) };
            const y = { ...(all[year] || {}) };
            const k = t.dataset.adv;
            const m = { ...(y[k] || {}) };
            const raw = t.value.replace(/\s/g, '').replace(',', '.').replace(/kč$/i, '');
            const bank = store.levyMonths(year, k === 'soc' ? 'social' : 'health')[t.dataset.advMonth - 1];
            if (raw === '' || (bank.count && num(raw) === bank.sum)) delete m[t.dataset.advMonth];
            else m[t.dataset.advMonth] = num(raw);
            y[k] = m; all[year] = y;
            await store.setSetting('levyManual', all);
            renderTaxes(host);
            return;
        }
        if (t.matches('[data-tax-regime]')) { await store.setSetting('taxRegime', t.value); renderTaxes(host); return; }
        if (t.matches('[data-pausal-amount]')) {
            const all = { ...(store.state.settings.pausalAmounts || {}), [t.dataset.pausalAmount]: num(t.value.replace(/\s/g, '')) };
            await store.setSetting('pausalAmounts', all);
            renderTaxes(host);
            return;
        }
        if (t.matches('[data-tax-param]')) {
            const cur = store.state.settings.taxParams || {};
            const k = t.dataset.taxParam, v = num(String(t.value).replace(/\s/g, ''));
            const next = k === 'avgWage'
                ? { ...cur, avgWageByYear: { ...(cur.avgWageByYear || {}), [t.dataset.year]: v && v !== wageFor(+t.dataset.year) ? v : undefined } }
                : { ...cur, [k]: v || DEFAULTS[k] };
            delete next.avgWage;
            await store.setSetting('taxParams', next);
            renderTaxes(host);
        }
    });
    host.addEventListener('click', (e) => {
        if (store.state.view === 'taxes' && e.target.closest('[data-filing]')) { filingDialog(host.querySelector('[data-tax-year]').value); return; }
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
