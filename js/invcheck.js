/**
 * Kontrola faktury před tiskem / PDF: co chybí nebo nesedí.
 */
import * as store from './store.js';
import { invoiceTotals, rowTotal } from './invoice.js';
import { openModal, toast } from './ui.js';
import { esc, sv, num, todayStr, digitsOnly } from './util.js';

const dm = (d) => +d.slice(8, 10) + '. ' + +d.slice(5, 7) + '. ' + d.slice(0, 4);

/** Kontrolní součet českého IČO (8 číslic, modulo 11). */
export function icoValid(ico) {
    const d = digitsOnly(ico).padStart(8, '0');
    if (d.length !== 8) return false;
    let s = 0;
    for (let i = 0; i < 7; i++) s += +d[i] * (8 - i);
    const c = (11 - (s % 11)) % 10;
    return c === +d[7];
}

/** Seznam problémů: { level: 'err' | 'warn', text }. */
export function invoiceIssues(inv, company) {
    const out = [];
    const err = (text) => out.push({ level: 'err', text });
    const warn = (text) => out.push({ level: 'warn', text });
    const c = inv.customerSnapshot || {};
    const co = company || {};

    // Dodavatel (vy)
    if (!sv(co.name).trim()) err('Chybí vaše jméno / název v Nastavení.');
    if (!sv(co.ico).trim()) err('Chybí vaše IČO v Nastavení.');
    if (!sv(co.address).trim()) err('Chybí vaše adresa v Nastavení.');
    if (!sv(co.account).trim() && !sv(co.iban).trim()) err('Chybí číslo vašeho bankovního účtu – klient nebude vědět, kam zaplatit (ani QR platba nebude fungovat).');

    // Odběratel
    if (!sv(c.name).trim()) err('Chybí odběratel (jméno nebo název firmy).');
    if (!sv(c.address).trim()) err('Chybí adresa odběratele.');
    if (!sv(c.ico).trim()) warn('Odběratel nemá IČO. V pořádku jen u soukromé osoby – u firmy ho doplňte.');
    else if (!icoValid(c.ico)) err('IČO odběratele ' + c.ico + ' není platné (nesedí kontrolní číslice) – nejspíš je v něm překlep.');

    // Položky a částky
    const rows = (inv.rows || []).filter((r) => sv(r.name).trim() || num(r.price));
    if (!rows.length) err('Faktura nemá žádnou položku.');
    rows.forEach((r, i) => {
        const n = 'Položka ' + (i + 1) + (sv(r.name).trim() ? ' („' + sv(r.name).trim().slice(0, 40) + '“)' : '');
        if (!sv(r.name).trim()) err(n + ' nemá popis.');
        if (!num(r.price)) err(n + ' má nulovou cenu.');
        else if (!rowTotal(r)) err(n + ' má nulové množství.');
        if (num(r.price) < 0 && inv.kind !== 'credit') warn(n + ' má zápornou cenu – je to záměr (sleva)?');
    });
    const t = invoiceTotals(inv);
    if (rows.length && t.payable <= 0) err('Celková částka k úhradě je ' + t.payable + ' Kč.');
    if (!co.platceDPH && rows.some((r) => num(r.vat) > 0)) err('Nejste plátce DPH, ale některá položka má DPH. Nastavte u ní 0 %.');

    // Data
    const today = todayStr();
    if (!sv(inv.issueDate)) err('Chybí datum vystavení.');
    if (!sv(inv.dueDate)) err('Chybí datum splatnosti.');
    else if (sv(inv.issueDate) && inv.dueDate < inv.issueDate) err('Splatnost je dřív než datum vystavení.');
    else if (inv.dueDate < today && !(store.paidAmount(inv.id) >= t.payable - 0.005)) warn('Splatnost (' + dm(inv.dueDate) + ') už uplynula – klient by fakturu dostal po splatnosti.');
    if (sv(inv.issueDate) > today) warn('Datum vystavení je v budoucnosti.');
    if (sv(inv.issueDate) && sv(inv.issueDate).slice(0, 4) !== today.slice(0, 4) && sv(inv.issueDate) < today.slice(0, 4)) warn('Datum vystavení je z loňského roku – zkontrolujte ho.');

    // Číslo a VS
    if (!sv(inv.number).trim()) warn('Faktura zatím nemá číslo.');
    if (!digitsOnly(inv.vs || inv.number)) warn('Chybí variabilní symbol – platbu pak nepůjde automaticky spárovat.');

    // Možný duplikát
    const dup = store.state.invoices.find((o) => o.id !== inv.id && o.companyId === inv.companyId && o.kind === inv.kind &&
        sv(o.customerSnapshot && o.customerSnapshot.name).trim().toLowerCase() === sv(c.name).trim().toLowerCase() &&
        Math.abs(invoiceTotals(o).payable - t.payable) < 0.01 && Math.abs((Date.parse(o.issueDate) - Date.parse(inv.issueDate)) / 86400000) <= 7);
    if (dup) warn('Stejnému odběrateli jste na stejnou částku fakturoval už ' + dm(sv(dup.issueDate)) + ' (' + sv(dup.number) + '). Není to omylem podruhé?');

    // E-mail pro odeslání
    if (!sv(c.email).trim()) warn('Odběratel nemá e-mail – fakturu mu budete posílat jinak.');
    return out;
}

/**
 * Před tiskem: když je vše v pořádku, jen to oznámí a pokračuje.
 * Jinak ukáže seznam a nechá vybrat „Opravit“ nebo „Přesto vytisknout“.
 */
export async function checkBeforePrint(inv, company, okLabel = 'Přesto vytisknout') {
    const issues = invoiceIssues(inv, company);
    if (!issues.length) { toast('Faktura zkontrolována – vše v pořádku.', 'ok'); return true; }
    const errs = issues.filter((x) => x.level === 'err'), warns = issues.filter((x) => x.level === 'warn');
    const li = (x) => '<li class="ic-' + x.level + '">' + esc(x.text) + '</li>';
    const { promise } = openModal({
        title: errs.length ? 'Faktura má chyby' : 'Zkontrolujte fakturu',
        bodyHtml: (errs.length ? '<p><strong>Tohle je potřeba opravit:</strong></p><ul class="ic-list">' + errs.map(li).join('') + '</ul>' : '') +
            (warns.length ? '<p><strong>Zkontrolujte:</strong></p><ul class="ic-list">' + warns.map(li).join('') + '</ul>' : '') +
            '<p class="muted small">Opravit můžete tlačítkem Upravit u faktury, údaje o sobě v Nastavení.</p>',
        buttons: [
            { label: 'Opravit', value: false, variant: 'primary' },
            { label: okLabel, value: true },
        ],
    });
    return (await promise) === true;
}
