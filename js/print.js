/* ---------------------------------------------------------------------------
 * Tisk faktury – rozložení podle vzoru (ABRA Flexi).
 * ------------------------------------------------------------------------- */
import { esc, sv, num, fmtCZK, fmtDate } from './util.js';
import { totals, rowTotal, buildSpd, ibanFromAccount, STATUS_LABEL, statusOf, isHourUnit, isProforma } from './invoice.js';
import { qrSvg } from './qr.js';
import * as store from './store.js';

/** Řádky faktury, které jdou v Nastavení skrýt (klíč → popisek). */
export const INVOICE_FIELDS = [
    ['phone', 'Telefon'], ['email', 'E-mail'], ['web', 'WWW'],
    ['bank', 'Banka'], ['account', 'Bankovní účet'], ['iban', 'IBAN'], ['bic', 'BIC'],
    ['vs', 'Variabilní symbol'], ['ks', 'Konstantní symbol'], ['ss', 'Specifický symbol'], ['qr', 'QR platba'],
    ['contractNo', 'Číslo smlouvy'], ['projectNo', 'Zakázka'], ['orderNo', 'Objednávka'], ['payment', 'Forma úhrady'],
];

/** Má se řádek na faktuře ukázat? (skrytý v Nastavení, nebo prázdný a prázdné se skrývají) */
function shown(key, value) {
    const st = store.state.settings || {};
    if ((st.invoiceHidden || []).includes(key)) return false;
    if (st.invoiceHideEmpty !== false && !String(value ?? '').trim()) return false;
    return true;
}

/** Tabulka jen z řádků, které se mají ukázat: [klíč, popisek, hodnota, html?]. */
function rowsTable(cls, rows) {
    const out = rows.filter(([k, , v]) => shown(k, v))
        .map(([, label, v, html]) => '<tr><th>' + esc(label) + '</th><td>' + (html || esc(v)) + '</td></tr>').join('');
    return out ? '<table class="' + cls + '">' + out + '</table>' : '';
}
import { APP_NAME, APP_CREDIT } from './appinfo.js';

const qty = (v, unit) => {
    const value = sv(v).trim();
    if (isHourUnit(unit) && /^(\d+):([0-5]\d)$/.test(value)) return value;
    const n = num(v);
    return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};

function partyBlock(title, snap) {
    const p = snap || {};
    return '<div class="party">' +
        '<div class="party-label">' + esc(title) + '</div>' +
        '<div class="party-name">' + esc(p.name || '—') + '</div>' +
        (p.address ? '<div>' + esc(p.address) + '</div>' : '') +
        (p.ico ? '<div>IČO: ' + esc(p.ico) + (p.dic ? ', DIČ: ' + esc(p.dic) : '') + '</div>' : (p.dic ? '<div>DIČ: ' + esc(p.dic) + '</div>' : '')) +
        '</div>';
}

/**
 * @param {object} invoice
 * @param {object} company  snapshot dodavatele (uložený u faktury)
 * @param {number} paid     uhrazená částka
 */
export function invoiceHtml(invoice, company, paid) {
    const co = company || {};
    const cust = invoice.customerSnapshot || {};
    const t = totals(invoice.rows, invoice.rounding);
    const paidAmount = Math.round((Number(paid) || 0) * 100) / 100;
    const remaining = Math.round((t.payable - paidAmount) * 100) / 100;
    const hasDiscount = (invoice.rows || []).some((r) => num(r.discount) > 0);
    const hasQty = (invoice.rows || []).some((r) => sv(r.quantity).trim() !== '' && num(r.quantity) !== 1);
    const spd = buildSpd(co, invoice, t.payable);
    const iban = ibanFromAccount(co.account);
    const number = sv(invoice.number) || sv(invoice.numberDraft);
    const ks = sv(invoice.ks) || sv(co.constantSymbol) || '';
    const ss = sv(invoice.ss) || '';
    const status = statusOf(invoice, paidAmount);

    const rows = (invoice.rows || []).filter((r) => sv(r.name).trim() !== '' || num(r.price) !== 0);

    return '' +
        '<div class="invoice' + (invoice.test ? ' is-test' : '') + '">' +
        (invoice.test ? '<div class="test-mark">ZKUŠEBNÍ</div>' : '') +
        '<div class="inv-head">' +
        '<div class="inv-title">' + (isProforma(invoice) ? 'Zálohová faktura – není daňovým dokladem' : co.platceDPH ? 'Faktura – daňový doklad' : 'Faktura') + '</div>' +
        '<div class="inv-number">' + esc(number) + '</div>' +
        '</div>' +

        '<div class="inv-grid">' +
        '<div class="col-left">' +
        partyBlock('Dodavatel:', co) +
        (() => {
            const contact = rowsTable('contact-table', [
                ['phone', 'Telefon:', co.phone], ['email', 'E-mail:', co.email], ['web', 'WWW:', co.web]]);
            const bank = rowsTable('bank-table', [
                ['bank', 'Banka:', co.bank],
                ['account', 'Bankovní účet:', co.account, co.account ? '<span class="boxed">' + esc(co.account) + '</span>' : ''],
                ['iban', 'IBAN:', iban], ['bic', 'BIC:', co.bic || ''],
                ['vs', 'Var. sym.:', sv(invoice.vs)], ['ks', 'Konst. sym.:', ks], ['ss', 'Spec. sym.:', ss]]);
            const qr = spd && shown('qr', 'x') ? '<div class="inv-qr">' + qrSvg(spd, 132) + '<div class="qr-caption">QR platba</div></div>' : '';
            return (contact ? '<div class="contact-block">' + contact + '</div>' : '') +
                (bank || qr ? '<div class="bank-block">' + bank + qr + '</div>' : '');
        })() +
        '</div>' +

        '<div class="col-right">' +
        partyBlock('Odběratel – sídlo:', cust) +
        rowsTable('meta-table', [
            ['contractNo', 'Číslo smlouvy:', invoice.contractNo || ''], ['projectNo', 'Zakázka:', invoice.projectNo || ''],
            ['orderNo', 'Objednávka:', invoice.orderNo || '']]) +
        '<table class="meta-table">' +
        (shown('payment', 'x') ? '<tr><th>Forma úhrady:</th><td>Převodem</td></tr>' : '') +
        '<tr><th>Vystaveno:</th><td>' + esc(fmtDate(invoice.issueDate)) + '</td></tr>' +
        '<tr><th>Datum splatnosti:</th><td><span class="boxed">' + esc(fmtDate(invoice.dueDate)) + '</span></td></tr>' +
        '</table>' +
        '</div>' +
        '</div>' +

        '<table class="items">' +
        '<thead><tr>' +
        '<th>Označení dodávky</th>' + (hasQty ? '<th class="num">Množství</th>' : '') + '<th class="c">MJ</th><th class="num">Cena za MJ</th>' +
        (hasDiscount ? '<th class="num">Sleva</th>' : '') +
        '<th class="num">Celkem [Kč]</th>' +
        '</tr></thead><tbody>' +
        (rows.length
            ? rows.map((r) => '<tr>' +
                '<td>' + esc(r.name) + '</td>' +
                (hasQty ? '<td class="num">' + esc(qty(r.quantity, r.unit)) + '</td>' : '') +
                '<td class="c">' + esc(sv(r.unit)) + '</td>' +
                '<td class="num">' + (num(r.price) ? fmtCZK(r.price) : '') + '</td>' +
                (hasDiscount ? '<td class="num">' + (num(r.discount) ? qty(r.discount) + ' %' : '') + '</td>' : '') +
                '<td class="num">' + fmtCZK(rowTotal(r)) + '</td>' +
                '</tr>').join('')
            : '<tr><td colspan="' + (4 + (hasDiscount ? 1 : 0) + (hasQty ? 1 : 0)) + '" class="muted">Faktura neobsahuje žádné položky.</td></tr>') +
        '</tbody></table>' +

        '<div class="inv-bottom">' +
        '<div class="inv-note">' +
        (co.platceDPH ? '' : '<div class="vat-note">Neplátce DPH</div>') +
        (sv(invoice.note) ? '<div class="note">' + esc(invoice.note) + '</div>' : '') +
        '</div>' +
        '<div class="inv-totals">' +
        (co.platceDPH
            ? '<div class="trow"><span>Základ daně</span><span>' + fmtCZK(t.base) + '</span></div>' +
            [0, 12, 21].filter((r) => t.byRate[r]).map((r) =>
                '<div class="trow"><span>DPH ' + r + ' %</span><span>' + fmtCZK(t.byRate[r]) + '</span></div>').join('')
            : '') +
        (t.diff ? '<div class="trow"><span>Zaokrouhlení</span><span>' + fmtCZK(t.diff) + '</span></div>' : '') +
        '<div class="trow strong"><span>Celkem k úhradě</span><span>' + fmtCZK(t.payable) + '</span></div>' +
        '<div class="trow"><span>Zálohy</span><span>' + fmtCZK(paidAmount) + '</span></div>' +
        '<div class="trow big"><span>Zbývá uhradit [Kč]</span><span>' + fmtCZK(remaining) + '</span></div>' +
        '</div>' +
        '</div>' +

        '<div class="inv-foot">' +
        '<div class="sign">Razítko a podpis</div>' +
        '<div class="footer-note">' + esc(co.invoiceFooter || '') + '</div>' +
        '</div>' +
        '<div class="inv-credit">' + esc(APP_CREDIT) + '</div>' +
        '</div>';
}

/**
 * Název souboru pro „Uložit jako PDF“. Prohlížeč ho předvyplní z `document.title`
 * a jinak nastavit nelze, proto titulek na dobu tisku přepneme na číslo faktury.
 */
function printTitle(invoice) {
    const number = sv(invoice.number) || sv(invoice.numberDraft);
    // znaky, které v názvu souboru nejdou (diakritiku naopak necháváme)
    return number.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim() || APP_NAME;
}

/** Vykreslí fakturu do tiskové vrstvy a spustí tisk. */
/** Vytiskne libovolné HTML (např. podklady k přiznání). */
export function printHtml(html, title) {
    let host = document.getElementById('print-area');
    if (!host) { host = document.createElement('div'); host.id = 'print-area'; document.body.appendChild(host); }
    host.innerHTML = html;
    const prevTitle = document.title;
    document.title = title || prevTitle;
    const done = () => { document.title = prevTitle; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 60);
}

/** Vytiskne víc faktur najednou (každá na nové stránce) – „archiv“ do jednoho PDF. */
export function printInvoices(list, title) {
    let host = document.getElementById('print-area');
    if (!host) { host = document.createElement('div'); host.id = 'print-area'; document.body.appendChild(host); }
    host.innerHTML = list.map((inv) => '<div class="print-page">' +
        invoiceHtml(inv, store.companyForInvoice(inv), store.paidAmount(inv.id)) + '</div>').join('');
    document.body.classList.add('printing');
    const prevTitle = document.title;
    document.title = title || 'faktury';
    let restored = false;
    const cleanup = () => {
        if (restored) return;
        restored = true;
        document.body.classList.remove('printing');
        document.title = prevTitle;
        window.removeEventListener('afterprint', cleanup);
        window.removeEventListener('focus', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.addEventListener('focus', cleanup);
    setTimeout(() => window.print(), 60);
}

export function printInvoice(invoice, company, paid) {
    let host = document.getElementById('print-area');
    if (!host) {
        host = document.createElement('div');
        host.id = 'print-area';
        document.body.appendChild(host);
    }
    host.innerHTML = invoiceHtml(invoice, company, paid);
    document.body.classList.add('printing');

    // Titulek stránky určuje název souboru v tiskovém dialogu.
    const prevTitle = document.title;
    document.title = printTitle(invoice);

    let restored = false;
    const cleanup = () => {
        if (restored) return;
        restored = true;
        document.body.classList.remove('printing');
        document.title = prevTitle;
        window.removeEventListener('afterprint', cleanup);
        window.removeEventListener('focus', cleanup);
    };
    // `afterprint` stačí v Chromiu/Firefoxu; `focus` je pojistka pro prohlížeče,
    // kde se titulek po zavření dialogu musí vrátit ručně.
    window.addEventListener('afterprint', cleanup);
    window.addEventListener('focus', cleanup);
    setTimeout(() => window.print(), 60);
}
