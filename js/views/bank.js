/* ---------------------------------------------------------------------------
 * Banka: import ABO výpisů a párování plateb na faktury.
 * ------------------------------------------------------------------------- */
import * as store from '../store.js';
import { esc, sv, fmtCZK, fmtDate, debounce } from '../util.js';
import { confirmDialog, toast, alertDialog, openModal } from '../ui.js';
import { allocatePayment } from '../dialogs.js';
import { icon } from '../icons.js';
import { invoiceTotals } from '../invoice.js';

/** Odpovídá platba filtru stavu a fulltextu (částka, VS, účet, zpráva, číslo faktury)? */
function matches(payment, filters, search) {
    if (filters.state !== 'all' && store.paymentState(payment) !== filters.state) return false;
    if (!search) return true;
    const numbers = (payment.allocations || []).map((a) => {
        const invoice = store.state.invoices.find((i) => i.id === a.invoiceId);
        return invoice ? sv(invoice.number) : '';
    }).join(' ');
    const haystack = [
        sv(payment.vs), sv(payment.ks), sv(payment.ss), sv(payment.docNumber),
        sv(payment.contraAccount), sv(payment.contraBank),
        sv(payment.contraAccount) + '/' + sv(payment.contraBank),
        sv(payment.message), sv(payment.refundName),
        String(payment.amount), fmtCZK(payment.amount), sv(payment.valueDate), fmtDate(payment.valueDate),
        numbers,
    ].join(' ').toLowerCase();
    return haystack.includes(search.toLowerCase());
}

export function renderBank(host) {
    const all = store.companyPayments().filter((p) => p.kind !== 'manual' && p.kind !== 'outgoing');
    const f = store.state.bankFilters;
    const income = all.filter((p) => p.kind === 'invoice');
    const refunds = all.filter((p) => p.kind === 'refund');
    const internals = all.filter((p) => p.kind === 'internal');
    const interests = all.filter((p) => p.kind === 'interest');
    const unmatched = all.filter((p) => store.paymentState(p) === 'unmatched');
    const sum = (list) => list.reduce((s, p) => s + p.amount, 0);
    const matchedSum = all.reduce((s, p) => s + store.allocatedTotal(p), 0);

    host.innerHTML =
        '<div class="view-head"><h2>Banka</h2>' +
        '<div class="view-head-actions">' +
        '<button class="btn" data-action="match-review" title="Faktury vedle přiřazených plateb">' + icon('check-lg') + ' Kontrola párování</button>' +
        '<button class="btn" data-action="auto-match" title="Znovu projde nespárované platby">' + icon('arrow-clockwise') + ' Spárovat automaticky</button>' +
        '<button class="btn primary" data-action="import-abo">' + icon('upload') + ' Importovat výpis (ABO)</button>' +
        '</div></div>' +

        '<div class="stats">' +
        stat('Příchozích plateb', income.length + '×') +
        stat('Příjem na faktury', fmtCZK(sum(income)) + ' Kč') +
        stat('Vratky (mimo příjem)', refunds.length + '× · ' + fmtCZK(sum(refunds)) + ' Kč', refunds.length ? 'warn' : '') +
        stat('Vlastní převody (mimo příjem)', internals.length + '× · ' + fmtCZK(sum(internals)) + ' Kč', internals.length ? 'warn' : '') +
        stat('Úroky (mimo příjem)', interests.length + '× · ' + fmtCZK(sum(interests)) + ' Kč', interests.length ? 'warn' : '') +
        stat('Přiřazeno', fmtCZK(matchedSum) + ' Kč', 'ok') +
        stat('Nezaúčtováno', unmatched.length + '×', unmatched.length ? 'warn' : '') +
        '</div>' +

        '<div class="filters card">' +
        '<label class="field"><span>Stav</span><select data-bank-filter="state">' +
        [['all', 'Vše'], ['unmatched', 'Nezaúčtováno (nespárováno)'], ['partial', 'Částečně spárováno'],
            ['matched', 'Zaúčtováno (spárováno)'], ['refund', 'Vratky (mimo příjem)'], ['internal', 'Vlastní převody'], ['interest', 'Úroky (mimo příjem)']]
            .map(([v, l]) => '<option value="' + v + '"' + (f.state === v ? ' selected' : '') + '>' + l + '</option>').join('') +
        '</select></label>' +
        '<label class="field grow"><span>Hledat</span><input type="search" data-bank-search value="' + esc(store.state.bankSearch) + '"' +
        ' placeholder="částka, VS, protiúčet, zpráva, číslo faktury…"></label>' +
        '<label class="inline"><input type="checkbox" data-toggle="showInternal"' + (store.state.showInternal ? ' checked' : '') + '> Zobrazit i vlastní převody</label>' +
        '<div class="filter-buttons"><button class="btn" data-action="clear-bank-filters">Zrušit filtry</button></div>' +
        '</div>' +

        '<div id="bank-list"></div>' +
        outgoingCard();

    renderBankList(host);
}

let showAllOutgoing = false;

/** Odchozí platby: zálohy na pojištění a daň (ostatní odchozí jen na požádání). */
function outgoingCard() {
    const out = store.companyPayments().filter((p) => p.kind === 'outgoing')
        .sort((a, b) => sv(b.valueDate).localeCompare(sv(a.valueDate)));
    const levies = out.filter((p) => p.levy && p.levy !== 'own');
    const ownCount = out.filter((p) => p.levy === 'own').length;
    const shown = showAllOutgoing ? out : levies;
    const opt = (p) => '<select data-levy="' + esc(p.id) + '" aria-label="Typ platby">' +
        [['', 'Jiná platba'], ['social', store.LEVY_LABEL.social], ['health', store.LEVY_LABEL.health], ['tax', store.LEVY_LABEL.tax], ['paus', store.LEVY_LABEL.paus], ['own', store.LEVY_LABEL.own]]
            .map(([v, l]) => '<option value="' + v + '"' + ((p.levy || '') === v ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
    const rec = store.recurringOutgoing();
    const recHtml = rec.length
        ? '<div class="rec-box"><strong>Pravidelné odchozí platby – co to je?</strong>' +
          '<p class="muted small" style="margin:4px 0 8px">Tyhle platby chodí každý měsíc na stejný účet, ale z výpisu nejde poznat, komu. Vyberte typ – aplikace si účet zapamatuje a označí všechny jeho platby.</p>' +
          '<div class="table-wrap"><table><thead><tr><th>Účet příjemce</th><th>VS</th><th>Text</th><th style="text-align:right">Poslední platba</th><th>Počet</th><th>Typ</th></tr></thead><tbody>' +
          rec.map((g) => '<tr><td>' + esc(g.account) + '</td><td>' + esc(g.vs) + '</td><td>' + esc(g.text) + '</td>' +
              '<td style="text-align:right;white-space:nowrap">' + fmtCZK(g.last) + ' Kč<div class="muted small">' + esc(fmtDate(g.lastDate)) + '</div></td><td>' + g.count + '×</td>' +
              '<td>' + opt({ id: g.id, levy: '' }) + '</td></tr>').join('') +
          '</tbody></table></div></div>'
        : '';
    const personalHtml = '<details class="personal-box"' + (store.personalAccounts().length ? '' : ' open') + '><summary><strong>Moje osobní účty</strong> ' +
        '<span class="muted small">' + (store.personalAccounts().length ? store.personalAccounts().length + ' účty · převody na ně se nepočítají (' + ownCount + ' plateb)' : 'domácnost, osobní spotřeba – převody na ně se vyřadí') + '</span></summary>' +
        '<p class="muted small" style="margin:6px 0">Zadejte čísla účtů ve tvaru <code>číslo/kód banky</code>, každé na nový řádek. Platby na tyto účty i z nich se neukážou mezi pojištěním a nebudou se brát jako příjem. Uloží se jen v tomto prohlížeči.</p>' +
        '<textarea data-personal-accounts rows="3" placeholder="123456789/5500">' + esc((store.state.settings.personalAccounts || []).join('\n')) + '</textarea>' +
        '<div class="dialog-toolbar" style="margin-top:6px"><button class="btn primary small" data-personal-save>Uložit a přetřídit platby</button></div></details>';
    return '<div class="card" style="margin-top:16px"><div class="view-head" style="margin:0 0 8px"><h3 style="margin:0">Odchozí platby: pojištění a daně</h3>' +
        '<div class="view-head-actions"><label class="inline"><input type="checkbox" data-out-all' + (showAllOutgoing ? ' checked' : '') + '> Zobrazit všechny odchozí (' + out.length + ')</label></div></div>' +
        (out.length
            ? personalHtml + recHtml + '<p class="muted small">Platby ČSSZ, zdravotní pojišťovně a finančnímu úřadu se poznají podle zprávy pro příjemce. Když se trefí špatně, změňte typ – ' +
              'aplikace si protiúčet zapamatuje a podle něj označí i další platby. Součty se propíšou do „zaplacených záloh“ na stránce Daně.</p>' +
              (shown.length
                ? '<div class="table-wrap"><table><thead><tr><th>Datum</th><th style="text-align:right">Částka</th><th>Protiúčet</th><th>VS</th><th>Zpráva</th><th>Typ</th></tr></thead><tbody>' +
                  shown.map((p) => '<tr><td>' + esc(fmtDate(p.valueDate)) + '</td><td style="text-align:right;white-space:nowrap">−' + fmtCZK(p.amount) + ' Kč</td>' +
                      '<td>' + esc(sv(p.contraAccount).replace(/^0+(?=\d)/, '') + '/' + sv(p.contraBank)) + '</td><td>' + esc(sv(p.vs)) + '</td><td>' + esc(sv(p.message)) + '</td><td>' + opt(p) + '</td></tr>').join('') +
                  '</tbody></table></div>'
                : '<p class="muted">Mezi odchozími platbami se nenašla žádná na pojištění ani daň. Zaškrtněte „Zobrazit všechny odchozí“ a typ nastavte ručně.</p>')
            : '<p class="muted">Zatím žádné odchozí platby. Naimportujte výpisy znovu – starší import odchozí platby přeskakoval, příchozí se nezdvojí.</p>') +
        '</div>';
}

/** Překreslí jen seznam plateb (filtry a fulltext pak neztrácí fokus). */
/** Vybrané platby pro hromadné smazání (id), jen v paměti. */
const selected = new Set();

function bulkBar() {
    if (!selected.size) return '';
    const n = selected.size;
    return '<div class="card bulk-bar" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;position:sticky;top:0;z-index:5">' +
        '<strong>Vybráno: ' + n + ' ' + (n === 1 ? 'platba' : n < 5 ? 'platby' : 'plateb') + '</strong>' +
        '<span style="flex:1"></span>' +
        '<button class="btn" data-bulk="clear">Zrušit výběr</button>' +
        '<button class="btn danger" data-bulk="delete">' + icon('trash') + ' Smazat vybrané</button></div>';
}

export function renderBankList(host) {
    const listHost = host.querySelector('#bank-list');
    if (!listHost) return;

    const all = store.companyPayments().filter((p) => p.kind !== 'manual' && p.kind !== 'outgoing');
    const f = store.state.bankFilters;
    const search = sv(store.state.bankSearch).trim();
    const visible = all
        .filter((p) => p.kind !== 'internal' || store.state.showInternal || f.state === 'internal')
        .filter((p) => matches(p, f, search))
        .sort((a, b) => sv(b.valueDate).localeCompare(sv(a.valueDate)));

    const byYear = new Map();
    for (const payment of visible) {
        const year = sv(payment.valueDate).slice(0, 4);
        if (!byYear.has(year)) byYear.set(year, []);
        byYear.get(year).push(payment);
    }
    const years = [...byYear.keys()].sort().reverse();
    // undefined = první ročník otevřený, null = vše sbaleno
    const openYear = store.state.selectedYear === undefined ? (years[0] || null) : store.state.selectedYear;

    if (!years.length) {
        listHost.innerHTML = '<div class="empty card">' + (all.length
            ? 'Žádné platby neodpovídají filtru.'
            : 'Zatím žádné platby. Naimportujte výpis ve formátu ABO (GPC).') + '</div>';
        return;
    }

    const existing = new Set(all.map((p) => p.id));
    for (const id of [...selected]) if (!existing.has(id)) selected.delete(id);

    listHost.innerHTML = bulkBar() + years.map((year) => {
        const list = byYear.get(year);
        const sum = list.reduce((s, p) => s + p.amount, 0);
        const isOpen = year === openYear;
        return '<div class="acc-year">' +
            '<button class="acc-head' + (isOpen ? ' open' : '') + '" data-action="toggle-year" data-year="' + esc(year) + '"' +
            (isOpen ? ' data-open="1"' : '') + '>' +
            '<span class="chev">' + (isOpen ? '▾' : '▸') + '</span>' +
            '<span class="year">' + esc(year) + '</span>' +
            '<span class="muted">' + list.length + '× · ' + fmtCZK(sum) + ' Kč</span>' +
            '</button>' +
            (isOpen ? paymentTable(list) : '') +
            '</div>';
    }).join('');
}

function stat(label, value, kind) {
    return '<div class="stat ' + (kind || '') + '"><div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + '</div></div>';
}

function paymentTable(list) {
    const allOn = list.length > 0 && list.every((p) => selected.has(p.id));
    return '<div class="table-wrap card"><table><thead><tr>' +
        '<th style="width:28px"><input type="checkbox" data-select-all="' + esc(list.map((p) => p.id).join(',')) + '"' +
        (allOn ? ' checked' : '') + ' title="Vybrat všechny v tomto roce" aria-label="Vybrat všechny"></th>' +
        '<th>Datum</th><th class="num">Částka</th><th>VS</th><th>Protiúčet</th><th>Zpráva</th>' +
        '<th class="num">Přiřazeno</th><th>Stav</th><th></th>' +
        '</tr></thead><tbody>' +
        list.map((payment) => {
            const allocated = store.allocatedTotal(payment);
            const pstate = store.paymentState(payment);
            const label = pstate === 'refund'
                ? 'Vratka' + (payment.refundName && payment.refundName !== 'Vratka' ? ' – ' + payment.refundName : '')
                : store.PAYMENT_STATE_LABEL[pstate];
            const badgeClass = { matched: 'paid', partial: 'partial', unmatched: 'overdue', refund: 'refund', internal: 'internal', interest: 'interest' }[pstate];

            const allocations = payment.allocations || [];
            const numbers = allocations.map((a) => {
                const invoice = store.state.invoices.find((i) => i.id === a.invoiceId);
                return invoice ? sv(invoice.number) : '(smazaná faktura)';
            });
            const title = numbers.length ? store.PAYMENT_STATE_LABEL[pstate] + ': ' + numbers.join(', ') : '';
            // spárováno → odznak je odkaz na fakturu (s číslem v tooltipu)
            const badge = allocations.length
                ? '<button class="badge ' + badgeClass + ' badge-link" data-action="open-invoice" data-id="' + esc(allocations[0].invoiceId) + '"' +
                  ' title="' + esc(title) + '">' + esc(label) + '</button>'
                : '<span class="badge ' + badgeClass + '">' + esc(label) + '</span>';

            // Akce držíme v pevných sloupcích (textová akce + 3 ikony), aby tlačítka
            // v různých řádcích neujížděla – prázdný sloupec místo prostě zůstane prázdný.
            let mainAction = '';
            if (pstate === 'unmatched') {
                mainAction = '<button class="btn small" data-action="match-payment" data-id="' + esc(payment.id) + '" title="Přiřadit k faktuře">Párovat</button>';
            } else if (pstate === 'partial') {
                mainAction = '<button class="btn small" data-action="match-payment" data-id="' + esc(payment.id) + '" title="Část platby zatím není přiřazená">Párovat</button>';
            } else if (pstate === 'matched') {
                mainAction = '<button class="btn small danger ghost" data-action="unmatch-payment" data-id="' + esc(payment.id) + '"' +
                    ' title="Zrušit vazbu na fakturu">Zrušit vazbu</button>';
            }

            let refundAction = '';
            if (payment.kind === 'invoice') {
                refundAction = '<button class="btn small ghost" data-action="mark-refund" data-id="' + esc(payment.id) + '"' +
                    ' title="Označit jako vratku (pojistné, daň) – není zdanitelný příjem">' + icon('arrow-return-left') + '</button>';
            } else if (payment.kind === 'refund') {
                refundAction = '<button class="btn small ghost" data-action="unmark-refund" data-id="' + esc(payment.id) + '"' +
                    ' title="Není vratka – jde o běžný příjem">' + icon('x-lg') + '</button>';
            }

            // Vlastní převod mezi účty (není zdanitelný příjem) – ruční označení.
            let transferAction = '';
            if (payment.kind === 'invoice') {
                transferAction = '<button class="btn small ghost" data-action="mark-internal" data-id="' + esc(payment.id) + '"' +
                    ' title="Označit jako vlastní převod mezi účty – není zdanitelný příjem">' + icon('arrow-left-right') + '</button>';
            } else if (payment.kind === 'internal') {
                transferAction = '<button class="btn small ghost" data-action="unmark-internal" data-id="' + esc(payment.id) + '"' +
                    ' title="Není vlastní převod – jde o běžný příjem">' + icon('x-lg') + '</button>';
            }

            // Připsání úroků (úrok už zdanila banka) – není zdanitelný příjem.
            let interestAction = '';
            if (payment.kind === 'invoice') {
                interestAction = '<button class="btn small ghost" data-action="mark-interest" data-id="' + esc(payment.id) + '"' +
                    ' title="Označit jako připsání úroků (daní banka) – není zdanitelný příjem">' + icon('percent') + '</button>';
            } else if (payment.kind === 'interest') {
                interestAction = '<button class="btn small ghost" data-action="unmark-interest" data-id="' + esc(payment.id) + '"' +
                    ' title="Není úrok – jde o běžný příjem">' + icon('x-lg') + '</button>';
            }
            const deleteAction = '<button class="btn small danger ghost" data-action="delete-payment" data-id="' + esc(payment.id) + '" title="Smazat platbu">' + icon('x-lg') + '</button>';

            return '<tr' + (selected.has(payment.id) ? ' class="selected"' : '') + '>' +
                '<td><input type="checkbox" data-select="' + esc(payment.id) + '"' + (selected.has(payment.id) ? ' checked' : '') + ' aria-label="Vybrat platbu"></td>' +
                '<td>' + esc(fmtDate(payment.valueDate)) + '</td>' +
                '<td class="num">' + fmtCZK(payment.amount) + ' Kč</td>' +
                '<td>' + esc(payment.vs || '—') + '</td>' +
                '<td>' + esc(sv(payment.contraAccount) + '/' + sv(payment.contraBank)) + '</td>' +
                '<td>' + esc(payment.message || '') + '</td>' +
                '<td class="num">' + fmtCZK(allocated) + ' Kč</td>' +
                '<td>' + badge + '</td>' +
                '<td class="row-actions">' +
                '<span class="act act-label">' + mainAction + '</span>' +
                '<span class="act act-icon">' + transferAction + '</span>' +
                '<span class="act act-icon">' + refundAction + '</span>' +
                '<span class="act act-icon">' + interestAction + '</span>' +
                '<span class="act act-icon">' + deleteAction + '</span>' +
                '</td></tr>';
        }).join('') + '</tbody></table></div>';
}

/* --------------------------- obsluha ------------------------------------ */

/** Druhy plateb „mimo zdanitelný příjem" a jejich texty v dialogu. */
const MARK_KINDS = {
    refund: { title: 'Označit jako vratku?', ok: 'Označit jako vratku', noun: 'vratka' },
    internal: { title: 'Označit jako vlastní převod?', ok: 'Označit jako vlastní převod', noun: 'vlastní převod' },
    interest: { title: 'Označit jako připsání úroků?', ok: 'Označit jako úrok', noun: 'úrok' },
};

/**
 * Dialog pro označení platby jako vratka / vlastní převod / úrok. Pokud existují další
 * nespárované platby ze stejného účtu, nabídne (předzaškrtnuté) i jejich hromadné
 * označení stejným způsobem. Vrací `{ all }` (all = označit i ostatní) nebo `null`.
 */
async function markKindDialog(payment, kind) {
    const meta = MARK_KINDS[kind];
    const accLabel = sv(payment.contraAccount) + '/' + sv(payment.contraBank);
    const hasAllocations = (payment.allocations || []).length > 0;
    const others = store.unmatchedSameAccount(payment);

    let bodyHtml = '<p class="muted">Platba ' + esc(fmtCZK(payment.amount)) + ' Kč se přestane počítat jako zdanitelný příjem' +
        (hasAllocations ? ' a její vazba na fakturu se zruší' : '') + '.</p>';
    if (kind === 'refund') {
        bodyHtml += '<p class="muted">Účet ' + esc(accLabel) + ' si zapamatujeme, takže další vratky z něj poznáme samy.</p>';
    } else if (kind === 'interest') {
        bodyHtml += '<p class="muted">Úrok už zdanila banka (srážková daň), proto se do příjmů nepočítá.</p>';
    }
    if (others.length) {
        const sum = others.reduce((s, p) => s + p.amount, 0);
        bodyHtml += '<label class="inline" style="margin-top:10px"><input type="checkbox" data-bulk checked> ' +
            'Označit stejně i ' + others.length + ' nespárovaných plateb z účtu ' + esc(accLabel) +
            ' (' + esc(fmtCZK(sum)) + ' Kč)</label>';
    }

    const { promise, body } = openModal({
        title: meta.title,
        bodyHtml,
        buttons: [
            { label: 'Zrušit', value: null },
            { label: meta.ok, variant: 'primary', value: 'ok' },
        ],
    });
    if ((await promise) !== 'ok') return null;
    const checkbox = body.querySelector('[data-bulk]');
    return { all: !!(checkbox && checkbox.checked) };
}

/** Označí platbu (a volitelně všechny nespárované ze stejného účtu) daným druhem. */
async function markKind(payment, kind) {
    const choice = await markKindDialog(payment, kind);
    if (!choice) return;
    const ids = [payment.id];
    if (choice.all) ids.push(...store.unmatchedSameAccount(payment).map((p) => p.id));
    // Ať označené platby v seznamu nezmizí (vlastní převody jsou ve výchozím stavu skryté).
    if (kind === 'internal') store.state.showInternal = true;
    await store.setPaymentsKind(ids, kind);
    const noun = MARK_KINDS[kind].noun;
    toast(ids.length > 1
        ? 'Označeno jako ' + noun + ' – ' + ids.length + ' plateb (mimo zdanitelný příjem).'
        : 'Označeno jako ' + noun + ' (mimo zdanitelný příjem).', 'ok');
}

/* ------------------------- kontrola párování ---------------------------- */

const HOW_LABEL = { vs: 'VS', message: 'zpráva', amount: 'jen částka', manual: 'ručně' };

/** Seznam všech přiřazení platba → faktura, podezřelé nahoře. */
async function matchReview() {
    const invById = new Map(store.state.invoices.map((i) => [i.id, i]));
    const rows = [];
    for (const p of store.companyPayments()) {
        if (p.kind !== 'invoice') continue;
        for (const a of p.allocations || []) {
            const inv = invById.get(a.invoiceId);
            if (!inv) continue;
            const vsOk = !!p.vs && store.normVsPublic(p.vs) === store.normVsPublic(inv.vs);
            const amountOk = Math.abs(a.amount - invoiceTotals(inv).payable) < 0.005 && Math.abs(a.amount - p.amount) < 0.005;
            const how = a.how || (vsOk ? 'vs' : 'manual');
            const suspicious = !vsOk || !amountOk || how === 'amount';
            rows.push({ p, a, inv, vsOk, amountOk, how, suspicious });
        }
    }
    rows.sort((x, y) => (y.suspicious - x.suspicious) || sv(y.p.valueDate).localeCompare(sv(x.p.valueDate)));
    const sus = rows.filter((r) => r.suspicious).length;
    const cell = (ok, html) => '<td' + (ok ? '' : ' style="color:var(--danger,#dc2626);font-weight:600"') + '>' + html + '</td>';

    const html = '<p class="muted small">Každý řádek je jedna platba přiřazená k faktuře. ' +
        '<strong>Červeně</strong> je to, co nesedí (VS nebo částka) – takové páry zkontrolujte s fakturou. ' +
        'Spárování podle VS a přesné částky je spolehlivé.</p>' +
        '<p><strong>Spárováno: ' + rows.length + '</strong>' + (sus ? ' · ke kontrole: <strong>' + sus + '</strong>' : ' · vše sedí na VS i částku') + '</p>' +
        (rows.length ? '<div class="table-wrap"><table><thead><tr>' +
        '<th>Faktura</th><th>Odběratel</th><th>VS faktury</th><th class="num">Částka faktury</th>' +
        '<th>Platba ze dne</th><th>VS platby</th><th class="num">Částka platby</th><th>Zpráva</th><th>Spárováno</th><th></th>' +
        '</tr></thead><tbody>' +
        rows.map((r) => '<tr' + (r.suspicious ? ' style="background:color-mix(in srgb, #f59e0b 12%, transparent)"' : '') + '>' +
            '<td>' + esc(r.inv.number) + '</td>' +
            '<td>' + esc(sv(r.inv.customerSnapshot && r.inv.customerSnapshot.name)) + '</td>' +
            '<td>' + esc(r.inv.vs || '—') + '</td>' +
            '<td class="num">' + fmtCZK(invoiceTotals(r.inv).payable) + ' Kč</td>' +
            '<td>' + esc(fmtDate(r.p.valueDate)) + '</td>' +
            cell(r.vsOk, esc(r.p.vs || '—')) +
            cell(r.amountOk, fmtCZK(r.a.amount) + (Math.abs(r.a.amount - r.p.amount) > 0.005 ? ' z ' + fmtCZK(r.p.amount) : '') + ' Kč') +
            '<td class="small">' + esc(r.p.message || '') + '</td>' +
            '<td>' + esc(HOW_LABEL[r.how] || r.how) + '</td>' +
            '<td><button class="btn small danger ghost" data-unpair="' + esc(r.p.id) + '|' + esc(r.inv.id) + '" title="Zrušit toto spárování">Zrušit</button></td>' +
            '</tr>').join('') + '</tbody></table></div>' : '<p class="empty">Zatím není nic spárováno.</p>');

    const { promise } = openModal({
        title: 'Kontrola párování', size: 'wide', bodyHtml: html,
        buttons: [{ label: 'Zavřít', variant: 'primary', value: true }],
        onMount: ({ body }) => body.addEventListener('click', async (e) => {
            const b = e.target.closest('[data-unpair]');
            if (!b) return;
            const [pid, iid] = b.dataset.unpair.split('|');
            await store.deallocate(pid, iid);
            b.closest('tr').remove();
            toast('Spárování zrušeno – platba je zase volná.', 'ok');
        }),
    });
    await promise;
}

function matchedByText(by) {
    if (!by) return '';
    const parts = [];
    if (by.vs) parts.push(by.vs + '× podle VS');
    if (by.message) parts.push(by.message + '× podle zprávy');
    if (by.amount) parts.push(by.amount + '× jen podle částky – zkontrolujte');
    return parts.length ? ' (' + parts.join(', ') + ')' : '';
}

export function bindBank(host) {
    if (host.dataset.bankBound) return;
    host.dataset.bankBound = '1';

    host.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.levy !== undefined) { store.setLevy(t.dataset.levy, t.value); return; }
        if (t.dataset.outAll !== undefined) { showAllOutgoing = t.checked; renderBank(host); return; }
        if (t.dataset.select !== undefined || t.dataset.selectAll !== undefined) {
            const ids = t.dataset.select !== undefined ? [t.dataset.select] : t.dataset.selectAll.split(',').filter(Boolean);
            for (const id of ids) { if (t.checked) selected.add(id); else selected.delete(id); }
            renderBankList(host);
            return;
        }
        if (e.target.dataset.toggle === 'showInternal') {
            store.state.showInternal = e.target.checked;
            renderBankList(host);
            return;
        }
        if (e.target.dataset.bankFilter) {
            store.state.bankFilters[e.target.dataset.bankFilter] = e.target.value;
            renderBankList(host);
        }
    });

    // fulltext – překreslujeme jen seznam, aby vstup neztrácel fokus
    const search = debounce(() => renderBankList(host), 250);
    host.addEventListener('input', (e) => {
        if (e.target.dataset.bankSearch === undefined) return;
        store.state.bankSearch = e.target.value;
        search();
    });

    host.addEventListener('click', async (e) => {
        if (e.target.closest('[data-personal-save]')) {
            const r = await store.setPersonalAccounts(host.querySelector('[data-personal-accounts]').value);
            toast('Osobní účty uloženy, přetříděno plateb: ' + r.n + (r.bad.length ? '. Nerozpoznáno: ' + r.bad.join(', ') + ' (zadejte jako číslo/kód banky)' : '.'), r.bad.length ? 'info' : 'ok');
            renderBank(host);
            return;
        }
        const el = e.target.closest('[data-action], [data-bulk]');
        if (!el) return;
        const action = el.dataset.action || '';

        if (action === 'match-review') { await matchReview(); renderBank(host); return; }

        if (action === 'auto-match') {
            const r = await store.autoMatchAll();
            const left = store.companyPayments().filter((p) => store.paymentState(p) === 'unmatched').length;
            await alertDialog('Automatické párování',
                (r.matched ? 'Spárováno plateb: ' + r.matched + matchedByText(r.by) : 'Nic dalšího se nepodařilo spárovat jednoznačně.') +
                '\nZbývá nespárovaných: ' + left +
                (left ? '\n\nZbylé spárujete tlačítkem „Párovat“ u platby – nabídne faktury s podobnou částkou.' : ''));
            renderBank(host);
            return;
        }

        if (action === 'import-abo') {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.gpc,.abo,.txt,text/plain';
            input.onchange = async () => {
                const file = input.files && input.files[0];
                if (!file) return;
                try {
                    const text = await readFileSmart(file);
                    const result = await store.importAbo(text, file.name);
                    const s = result.stats;
                    await alertDialog('Import dokončen',
                        'Načteno položek: ' + s.total + '\n' +
                        'Nových plateb: ' + s.imported + '\n' +
                        'Automaticky spárováno: ' + s.matched + matchedByText(s.matchedBy) + '\n' +
                        'Nespárováno: ' + s.unmatched + '\n' +
                        'Interní převody: ' + s.internal + '\n' +
                        'Odchozí (pro pojištění a daně): ' + s.outgoing + (s.levies ? ', z toho poznaných plateb pojištění/daně: ' + s.levies : '') + '\n' +
                        'Duplicity: ' + s.duplicates);
                    store.emit();
                } catch (err) {
                    toast(err.message || 'Import selhal.', 'err');
                }
            };
            input.click();
            return;
        }

        if (action === 'match-payment') {
            const payment = store.state.payments.find((p) => p.id === el.dataset.id);
            if (!payment) return;
            await allocatePayment(payment);
            renderBankList(host);
            return;
        }

        if (action === 'unmatch-payment') {
            const payment = store.state.payments.find((p) => p.id === el.dataset.id);
            if (!payment) return;
            const numbers = (payment.allocations || []).map((a) => {
                const invoice = store.state.invoices.find((i) => i.id === a.invoiceId);
                return invoice ? sv(invoice.number) : '(smazaná faktura)';
            });
            if (!numbers.length) return;
            if (await confirmDialog({
                title: 'Zrušit vazbu?',
                body: 'Platba ' + fmtCZK(payment.amount) + ' Kč se odpojí od faktury ' + numbers.join(', ') +
                    '. Platba zůstane v přehledu jako nezaúčtovaná a faktura bude zase nezaplacená.',
                okLabel: 'Zrušit vazbu', danger: true,
            })) {
                for (const allocation of (payment.allocations || []).slice()) {
                    await store.deallocate(payment.id, allocation.invoiceId);
                }
                toast('Vazba zrušena.', 'ok');
            }
            return;
        }

        if (action === 'mark-refund' || action === 'mark-internal' || action === 'mark-interest') {
            const payment = store.state.payments.find((p) => p.id === el.dataset.id);
            if (!payment) return;
            await markKind(payment, action.slice(5)); // 'refund' | 'internal' | 'interest'
            return;
        }

        if (action === 'unmark-refund' || action === 'unmark-internal' || action === 'unmark-interest') {
            const payment = store.state.payments.find((p) => p.id === el.dataset.id);
            if (!payment) return;
            const kind = action.slice(7); // 'refund' | 'internal' | 'interest'
            await store.setPaymentsKind([payment.id], 'invoice');
            toast('Označení ' + (kind === 'refund' ? 'vratky' : kind === 'internal' ? 'vlastního převodu' : 'úroku') +
                ' zrušeno – platba se počítá jako příjem.', 'ok');
            return;
        }

        if (action === 'clear-bank-filters') {
            store.state.bankFilters = { state: 'all' };
            store.state.bankSearch = '';
            store.state.showInternal = false;
            store.state.selectedYear = undefined;
            renderBank(host);
            return;
        }

        if (el.dataset.bulk === 'clear') { selected.clear(); renderBankList(host); return; }
        if (el.dataset.bulk === 'delete') {
            const list = store.state.payments.filter((p) => selected.has(p.id));
            if (!list.length) return;
            const paired = list.filter((p) => store.allocatedTotal(p) > 0).length;
            const n = list.length;
            if (!await confirmDialog({
                title: n === 1 ? 'Smazat vybranou platbu?' : 'Smazat vybrané platby (' + n + ')?',
                body: 'Odstraní se ' + n + ' ' + (n === 1 ? 'platba' : n < 5 ? 'platby' : 'plateb') +
                    ' v celkové výši ' + fmtCZK(list.reduce((s, p) => s + p.amount, 0)) + ' Kč.' +
                    (paired ? ' ' + paired + ' z nich je přiřazeno k fakturám – ty pak budou vedené jako nezaplacené.' : '') +
                    ' Platby můžete kdykoli znovu nahrát z výpisu.',
                okLabel: 'Smazat ' + n, danger: true,
            })) return;
            await store.removePayments(list.map((p) => p.id));
            selected.clear();
            toast('Smazáno plateb: ' + n + '.', 'ok');
            return;
        }

        if (action === 'delete-payment') {
            const payment = store.state.payments.find((p) => p.id === el.dataset.id);
            if (!payment) return;
            if (await confirmDialog({
                title: 'Smazat platbu?',
                body: 'Platba ' + fmtCZK(payment.amount) + ' Kč ze ' + fmtDate(payment.valueDate) + ' bude odstraněna i s přiřazením k fakturám.',
                okLabel: 'Smazat', danger: true,
            })) {
                await store.removePayment(payment.id);
            }
            return;
        }
    });
}

/** Přečte soubor – ABO bývá cp1250, takže dekódujeme ručně. */
async function readFileSmart(file) {
    const buffer = await file.arrayBuffer();
    const { decodeAbo } = await import('../abo.js');
    return decodeAbo(buffer).text;
}
