/* ---------------------------------------------------------------------------
 * Aplikační stav + veškeré mutace (nad IndexedDB).
 * Data držíme v paměti, ukládáme po jednotlivých záznamech.
 * ------------------------------------------------------------------------- */
import * as db from './db.js';
import { buildDemo, DEMO_ICOS, DEMO_ITEMS } from './seed.js';
import { uid, sv, num, debounce, clamp, digitsOnly } from './util.js';
import {
    DEFAULT_UNITS, formatNumber, vsFromNumber, previewNumber, counterFor,
    totals, statusOf, invoiceTotals, isProforma, formatProforma } from './invoice.js';
import { parseAbo, fingerprintOf, classify, accountBankCode, accountDigits, normAccount, normVs } from './abo.js';

export const state = {
    companies: [],
    customers: [],
    items: [],
    units: [],
    invoices: [],
    payments: [],
    settings: {},

    activeCompanyId: null,
    view: 'overview',
    editing: null,          // faktura v editoru (může být neuložený koncept)
    editingSaved: false,
    selectedYear: undefined,   // undefined = první ročník otevřený, null = vše sbaleno
    search: '',
    filters: { year: 'all', month: 'all', status: 'all' },
    bankFilters: { state: 'all' },
    bankSearch: '',
    showInternal: false,
    dirty: false,
    toastQueue: [],
};

/* --------------------------- pub/sub ------------------------------------- */

/** Firmy držíme vždy seřazené podle kódu (IndexedDB je vrací podle id). */
function sortCompanies() {
    state.companies.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
}

const listeners = new Set();
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
/** @param {'all'|'sidebar'|'main'} [kind] */
export function emit(kind = 'all') { for (const fn of listeners) fn(kind); }

/* --------------------------- výběry ------------------------------------- */

export const activeCompany = () => state.companies.find((c) => c.id === state.activeCompanyId) || state.companies[0] || null;

export const companyInvoices = (companyId = state.activeCompanyId) =>
    state.invoices.filter((i) => i.companyId === companyId);

export const companyPayments = (companyId = state.activeCompanyId) =>
    state.payments.filter((p) => p.companyId === companyId);

/** Uhrazená částka faktury (součet alokací plateb). */
export function paidAmount(invoiceId) {
    let paid = 0;
    for (const p of state.payments) {
        for (const a of p.allocations || []) if (a.invoiceId === invoiceId) paid += num(a.amount);
    }
    return Math.round(paid * 100) / 100;
}

export const remainingOf = (invoice) => Math.max(0, Math.round((invoiceTotals(invoice).payable - paidAmount(invoice.id)) * 100) / 100);

export const invoiceStatus = (invoice) => statusOf(invoice, paidAmount(invoice.id));

export const isMeaningful = (invoice) =>
    (invoice.rows || []).some((r) => sv(r.name).trim() !== '' || num(r.price) !== 0) ||
    sv(invoice.note).trim() !== '';

/* --------------------------- start -------------------------------------- */

export async function init() {
    const data = await db.loadAll();
    state.companies = data.companies;
    state.customers = data.customers;
    state.items = data.items;
    state.units = data.units;
    state.invoices = data.invoices;
    state.payments = data.payments;
    state.settings = data.settings || {};

    if (!state.companies.length) await seedDemo();
    if (!state.units.length) {
        state.units = DEFAULT_UNITS.map((name) => ({ id: 'unit-' + name, name }));
        await db.putMany('units', state.units);
    }
    sortCompanies();
    if (!state.companies.some((c) => c.id === state.settings.activeCompanyId)) {
        state.settings.activeCompanyId = state.companies[0] ? state.companies[0].id : null;
        await db.setMeta('settings', state.settings);
    }
    state.activeCompanyId = state.settings.activeCompanyId;
}

export async function seedDemo() {
    const demo = buildDemo();
    await db.putMany('companies', demo.companies);
    await db.putMany('customers', demo.customers);
    await db.putMany('items', demo.items);
    await db.putMany('units', demo.units);
    await db.putMany('invoices', demo.invoices);
    await db.putMany('payments', demo.payments);
    await db.setMeta('lastCompanyCode', demo.lastCompanyCode);
    await db.setMeta('settings', demo.settings);

    state.companies = demo.companies;
    sortCompanies();
    state.customers = demo.customers;
    state.items = demo.items;
    state.units = demo.units;
    state.invoices = demo.invoices;
    state.payments = demo.payments;
    state.settings = demo.settings;
    state.activeCompanyId = demo.settings.activeCompanyId;
}

/** Smaže vše a nahraje demo data. */
export async function resetToDemo() {
    await db.clearAll();
    state.companies = []; state.customers = []; state.items = [];
    state.units = []; state.invoices = []; state.payments = []; state.settings = {};
    state.editing = null;
    await seedDemo();
    emit();
}

/**
 * Smaže úplně všechna data a ponechá jednu prázdnou firmu,
 * aby se aplikace dala rovnou naplnit vlastními údaji.
 */
export async function clearAllData() {
    await db.clearAll();

    const now = new Date().toISOString();
    const company = {
        id: uid('co'), code: '01', prefix: 'FA',
        name: '', ico: '', dic: '', address: '', account: '', bank: '',
        email: '', phone: '', web: '', platceDPH: false, dueDays: 14,
        paymentMessage: 'Faktura', invoiceFooter: '', counters: {}, createdAt: now,
    };
    const units = DEFAULT_UNITS.map((name) => ({ id: 'unit-' + name, name }));
    const settings = {
        activeCompanyId: company.id,
        theme: state.settings.theme || 'auto',
        demo: false,
    };

    await db.put('companies', company);
    await db.putMany('units', units);
    await db.setMeta('settings', settings);
    await db.setMeta('lastCompanyCode', 1);

    state.companies = [company];
    state.customers = [];
    state.items = [];
    state.units = units;
    state.invoices = [];
    state.payments = [];
    state.settings = settings;
    state.editing = null;
    state.editingSaved = false;
    state.activeCompanyId = company.id;
    state.selectedYear = null;
    state.view = 'settings';
    emit('all');
    return company;
}

/* --------------------------- firmy -------------------------------------- */

export async function setActiveCompany(id, options = {}) {
    if (state.editing) {
        try { await flushEditing(); } catch (e) { /* koncept se případně zahodí */ }
    }
    state.activeCompanyId = id;
    state.settings.activeCompanyId = id;
    state.editing = null;
    state.selectedYear = null;
    if (!options.keepView) {
        state.view = 'overview';
    }
    await db.setMeta('settings', state.settings);
    emit();
}

export async function allocCompanyCode() {
    const last = Number(await db.getMeta('lastCompanyCode', 0)) || 0;
    const next = clamp(last + 1, 1, 99);
    await db.setMeta('lastCompanyCode', next);
    return String(next).padStart(2, '0');
}

export async function addCompany(data) {
    const code = await allocCompanyCode();
    const company = Object.assign({
        id: uid('co'), code, prefix: 'FA',
        name: '', ico: '', dic: '', address: '', account: '', bank: '',
        email: '', phone: '', web: '', platceDPH: false, dueDays: 14,
        paymentMessage: 'Faktura', invoiceFooter: '', counters: {},
        createdAt: new Date().toISOString(),
    }, data || {});
    await db.put('companies', company);
    state.companies.push(company);
    sortCompanies();
    state.settings.activeCompanyId = company.id;
    await db.setMeta('settings', state.settings);
    state.activeCompanyId = company.id;
    emit();
    return company;
}

export async function saveCompany(company) {
    await db.put('companies', company);
    emit('sidebar');
}

export async function removeCompany(companyId) {
    if (state.companies.length <= 1) throw new Error('Nelze smazat poslední firmu.');
    const count = companyInvoices(companyId).length;
    if (count > 0) {
        throw new Error('Firma má ' + count + ' vydaných faktur. Nejdřív je smažte (nebo firmu jen přejmenujte).');
    }
    state.companies = state.companies.filter((c) => c.id !== companyId);
    await db.del('companies', companyId);
    if (state.activeCompanyId === companyId) {
        state.activeCompanyId = state.companies[0].id;
        state.settings.activeCompanyId = state.activeCompanyId;
        await db.setMeta('settings', state.settings);
    }
    emit();
}

/* ------------------------- číselníky ------------------------------------ */

export async function saveCustomer(customer) {
    if (!customer.id) customer.id = uid('cu');
    await db.put('customers', customer);
    if (!state.customers.some((c) => c.id === customer.id)) state.customers.push(customer);
    emit('sidebar');
    return customer;
}

export function findOrCreateCustomerByName(name) {
    const clean = sv(name).trim();
    if (!clean) return null;
    let found = state.customers.find((c) => c.name.toLowerCase() === clean.toLowerCase());
    if (found) return found;
    found = { id: uid('cu'), name: clean, ico: '', dic: '', address: '', account: '', email: '', phone: '' };
    state.customers.push(found);
    db.put('customers', found);
    return found;
}

/**
 * Najde odběratele podle IČO (případně názvu) a doplní data z ARES.
 * Když takový odběratel neexistuje, založí nového.
 */
export async function upsertCustomerFromAres(data) {
    const ico = digitsOnly(data && data.ico);
    const name = sv(data && data.name).trim();

    let customer = null;
    if (ico) customer = state.customers.find((c) => digitsOnly(c.ico) === ico) || null;
    if (!customer && name) {
        customer = state.customers.find((c) => c.name.toLowerCase() === name.toLowerCase()) || null;
    }
    if (!customer) {
        customer = { id: uid('cu'), name: '', ico: '', dic: '', address: '', account: '', email: '', phone: '' };
    }

    if (name) customer.name = name;
    if (ico) customer.ico = ico;
    if (data && data.dic) customer.dic = data.dic;
    if (data && data.address) customer.address = data.address;

    return await saveCustomer(customer);
}

export async function removeCustomer(id) {
    state.customers = state.customers.filter((c) => c.id !== id);
    await db.del('customers', id);
    emit('sidebar');
}

export async function removeCustomers(ids) {
    const gone = new Set(ids);
    state.customers = state.customers.filter((c) => !gone.has(c.id));
    for (const id of gone) await db.del('customers', id);
    emit('sidebar');
}

export async function saveItem(item) {
    if (!item.id) item.id = uid('it');
    await db.put('items', item);
    if (!state.items.some((i) => i.id === item.id)) state.items.push(item);
    emit('sidebar');
    return item;
}

/** Pokud název položky v číselníku není, založí ho (dle zadání automaticky). */
export async function ensureItemByName(name, unit, vat) {
    const clean = sv(name).trim();
    if (!clean) return;
    const found = state.items.find((i) => i.name.toLowerCase() === clean.toLowerCase());
    if (found) return;
    await saveItem({ id: null, name: clean, unit: unit || 'ks', vat: num(vat) || 0, price: 0 });
}

export async function removeItems(ids) {
    const gone = new Set(ids);
    state.items = state.items.filter((i) => !gone.has(i.id));
    for (const id of gone) await db.del('items', id);
    emit('sidebar');
}

export async function removeItem(id) {
    state.items = state.items.filter((i) => i.id !== id);
    await db.del('items', id);
    emit('sidebar');
}

export async function saveUnit(unit) {
    if (!unit.id) unit.id = uid('unit');
    await db.put('units', unit);
    if (!state.units.some((u) => u.id === unit.id)) state.units.push(unit);
    emit('sidebar');
    return unit;
}

export async function removeUnit(id) {
    state.units = state.units.filter((u) => u.id !== id);
    await db.del('units', id);
    emit('sidebar');
}

/* --------------------------- faktury ------------------------------------ */

export function createDraft(kind) {
    const company = activeCompany();
    const today = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const issueDate = today.getFullYear() + '-' + p(today.getMonth() + 1) + '-' + p(today.getDate());
    const firstCustomer = state.customers[0] || null;
    return {
        id: uid('inv'),
        companyId: company ? company.id : null,
        number: '',
        numberCommitted: false,
        vs: '',
        ks: '', ss: '',
        issueDate,
        dueDate: addDaysLocal(issueDate, company ? company.dueDays : 14),
        customerId: firstCustomer ? firstCustomer.id : '',
        customerSnapshot: firstCustomer ? snapshotCustomer(firstCustomer) : emptyCustomerSnapshot(),
        companySnapshot: snapshotCompany(company),
        rows: [emptyRow(company ? company.platceDPH : true)],
        note: '', contractNo: '', projectNo: '', orderNo: '', actionName: '', parcelNo: '', cadastre: '', cadastreCode: '', test: !!state.settings.testMode,
        rounding: false,
        kind: kind === 'proforma' ? 'proforma' : undefined,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
}

function addDaysLocal(iso, days) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + (Number(days) || 0));
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

export const emptyRow = (platce = true) => ({ name: '', unit: 'ks', quantity: '1', price: '', discount: '0', vat: platce ? '21' : '0' });

export const snapshotCustomer = (c) => ({
    name: sv(c && c.name), ico: sv(c && c.ico), dic: sv(c && c.dic),
    address: sv(c && c.address), account: sv(c && c.account),
    email: sv(c && c.email), phone: sv(c && c.phone),
});

export const emptyCustomerSnapshot = () => ({ name: '', ico: '', dic: '', address: '', account: '', email: '', phone: '' });

export const snapshotCompany = (c) => ({
    name: sv(c && c.name), ico: sv(c && c.ico), dic: sv(c && c.dic), address: sv(c && c.address),
    account: sv(c && c.account), bank: sv(c && c.bank), email: sv(c && c.email),
    phone: sv(c && c.phone), web: sv(c && c.web), platceDPH: !!(c && c.platceDPH),
    paymentMessage: sv(c && c.paymentMessage), invoiceFooter: sv(c && c.invoiceFooter),
});

/**
 * Údaje dodavatele pro tisk a QR platbu: bere se snapshot z faktury, ale
 * **prázdná** pole doplní z aktuálních údajů firmy. Bez toho by u faktur
 * vzniklých importem (kdy firma ještě neměla vyplněný účet) chyběl QR kód
 * a v hlavičce by bylo „—“.
 */
export function companyForInvoice(invoice) {
    const live = state.companies.find((c) => c.id === invoice.companyId);
    const result = snapshotCompany(live || {});
    const stored = invoice.companySnapshot || {};
    for (const key of Object.keys(result)) {
        if (key === 'platceDPH') { result.platceDPH = !!stored.platceDPH; continue; }
        const value = sv(stored[key]);
        if (value) result[key] = stored[key];
    }
    return result;
}

/** Zahodí neuložený koncept (číslo se nevyplýtvá). */
export function discardDraft() {
    state.editing = null;
    state.editingSaved = false;
    state.view = 'overview';
    emit('all');
}

/** Převede koncept na skutečné číslo a zvýší počítadlo firmy. */
export async function commitNumber(invoice) {
    if (invoice.numberCommitted) return invoice.number;
    const company = state.companies.find((c) => c.id === invoice.companyId);
    if (!company) throw new Error('Faktura nemá firmu.');
    const year = sv(invoice.issueDate).slice(0, 4);
    const zf = isProforma(invoice);
    const key = zf ? 'Z' + year : year;
    const counter = counterFor(company, key) + 1;
    if (counter > (zf ? 999 : 9999)) throw new Error('Číselná řada pro rok ' + year + ' je vyčerpaná.');
    company.counters = Object.assign({}, company.counters, { [key]: counter });
    invoice.number = zf ? formatProforma(company, year, counter) : formatNumber(company, year, counter);
    invoice.vs = vsFromNumber(invoice.number);
    invoice.numberCommitted = true;
    await db.put('companies', company);
    return invoice.number;
}

const persistEditing = debounce(async () => {
    const invoice = state.editing;
    if (!invoice) return;
    let committed = false;
    if (!state.editingSaved) {
        if (!isMeaningful(invoice)) return;
        try {
            await commitNumber(invoice);
        } catch (err) {
            console.error(err);
            return;
        }
        state.editingSaved = true;
        state.invoices.push(invoice);
        committed = true;
        await linkAdvance(invoice);
    }
    invoice.updatedAt = new Date().toISOString();
    await db.put('invoices', invoice);
    emit('sidebar');
    if (committed) emit('editor');
}, 500);

/** Zavolá se po každé změně v editoru (nevykresluje znovu – kvůli fokusu). */
export function touchInvoice() {
    state.dirty = true;
    persistEditing();
}

/** Okamžité uložení (při opuštění editoru). */
export async function flushEditing() {
    const invoice = state.editing;
    if (!invoice) return;
    if (!state.editingSaved) {
        if (!isMeaningful(invoice)) { state.editing = null; return; }
        await commitNumber(invoice);
        state.editingSaved = true;
        state.invoices.push(invoice);
        await linkAdvance(invoice);
    }
    invoice.updatedAt = new Date().toISOString();
    await db.put('invoices', invoice);
    await ensureInvoiceItems(invoice);
    const company = state.companies.find((c) => c.id === invoice.companyId);
    if (company) await db.put('companies', company);
}

/** Dopíše nové názvy položek do číselníku (jen jednou). */
async function ensureInvoiceItems(invoice) {
    for (const row of invoice.rows || []) {
        const name = sv(row.name).trim();
        if (!name) continue;
        if (!state.items.some((i) => i.name.toLowerCase() === name.toLowerCase())) {
            await saveItem({ id: null, name, unit: row.unit || 'ks', vat: num(row.vat) || 0, price: 0 });
        }
    }
}

export function openInvoice(invoiceId) {
    const invoice = state.invoices.find((i) => i.id === invoiceId);
    if (!invoice) return;
    state.editing = invoice;
    state.editingSaved = true;
    state.view = 'invoice';
    state.dirty = false;
    emit();
}

/** Vyúčtovací faktura si u zálohové faktury poznamená, že je vyúčtovaná. */
async function linkAdvance(invoice) {
    if (!invoice.advanceOf) return;
    const proforma = state.invoices.find((i) => i.id === invoice.advanceOf);
    if (!proforma || proforma.settledBy === invoice.id) return;
    proforma.settledBy = invoice.id;
    await db.put('invoices', proforma);
}

/** Koncept vyúčtovací faktury k zaplacené zálohové faktuře (záloha se odečte řádkem). */
export function createSettlement(proforma) {
    const draft = createDraft();
    const paid = paidAmount(proforma.id);
    draft.companyId = proforma.companyId;
    draft.customerId = proforma.customerId;
    draft.customerSnapshot = JSON.parse(JSON.stringify(proforma.customerSnapshot || emptyCustomerSnapshot()));
    draft.rows = JSON.parse(JSON.stringify(proforma.rows || []));
    draft.rows.push({ name: 'Odečet zaplacené zálohy (' + sv(proforma.number) + ')', unit: 'ks', quantity: '1',
        price: String(-paid), discount: '0', vat: '0' });
    draft.advanceOf = proforma.id;
    draft.note = 'Vyúčtování zálohové faktury ' + sv(proforma.number) + '.';
    state.editing = draft;
    state.editingSaved = false;
    state.view = 'invoice';
    state.dirty = true;
    emit();
    return draft;
}

export async function deleteInvoice(invoiceId) {
    await removeInvoice(invoiceId);
    emit();
}

/** Zkušební režim: faktury vystavené na zkoušku (označené, nebo vytvořené v aplikaci od zapnutí režimu). */
export function testCandidates() {
    return state.invoices.filter((i) => i.test).sort((a, b) => sv(a.createdAt).localeCompare(sv(b.createdAt)));
}

/** Zapne zkušební režim; faktury vytvořené v aplikaci za posledních `days` dní označí jako zkušební. */
export async function startTestMode(days = 7) {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    for (const i of state.invoices) {
        if (!i.test && !i.importedFrom && sv(i.createdAt) >= since) { i.test = true; await db.put('invoices', i); }
    }
    if (state.editing && !state.editing.importedFrom) state.editing.test = true;
    state.settings.testMode = true;
    await db.setMeta('settings', state.settings);
    emit();
}

/** Ručně zrušit / nastavit označení zkušební u jedné faktury. */
export async function setInvoiceTest(id, on) {
    const i = state.invoices.find((x) => x.id === id);
    if (!i) return;
    i.test = !!on;
    await db.put('invoices', i);
}

/** Přechod naostro: smaže zkušební faktury a vrátí číselnou řadu tam, kde byla před nimi. */
export async function goLive(ids) {
    const gone = state.invoices.filter((i) => ids.includes(i.id));
    for (const inv of gone) {
        if (!inv.numberCommitted) continue;
        const company = state.companies.find((c) => c.id === inv.companyId);
        if (!company) continue;
        const year = sv(inv.issueDate).slice(0, 4);
        const key = isProforma(inv) ? 'Z' + year : year;
        const cur = counterFor(company, key);
        company.counters = Object.assign({}, company.counters, { [key]: Math.max(0, cur - 1) });
    }
    for (const id of ids) await removeInvoice(id);
    for (const c of state.companies) await db.put('companies', c);
    state.settings.testMode = false;
    await db.setMeta('settings', state.settings);
    emit();
}

/** Hromadné smazání faktur (překreslí se jen jednou na konci). */
export async function deleteInvoices(invoiceIds) {
    for (const id of invoiceIds) await removeInvoice(id);
    emit();
}

async function removeInvoice(invoiceId) {
    const gone = state.invoices.find((i) => i.id === invoiceId);
    const proforma = gone && gone.advanceOf && state.invoices.find((i) => i.id === gone.advanceOf);
    if (proforma && proforma.settledBy === invoiceId) { delete proforma.settledBy; await db.put('invoices', proforma); }
    state.invoices = state.invoices.filter((i) => i.id !== invoiceId);
    await db.del('invoices', invoiceId);
    for (const payment of state.payments) {
        if ((payment.allocations || []).some((a) => a.invoiceId === invoiceId)) {
            payment.allocations = payment.allocations.filter((a) => a.invoiceId !== invoiceId);
            await db.put('payments', payment);
        }
    }
    if (state.editing && state.editing.id === invoiceId) { state.editing = null; state.view = 'overview'; }
}

export async function duplicateInvoice(invoice) {
    const company = activeCompany();
    const draft = JSON.parse(JSON.stringify(invoice));
    draft.id = uid('inv');
    draft.number = '';
    draft.numberCommitted = false;
    draft.vs = '';
    draft.rows = draft.rows.map((r) => Object.assign({}, r, { vat: company && company.platceDPH ? num(r.vat) : 0 }));
    draft.companyId = company ? company.id : invoice.companyId;
    draft.companySnapshot = snapshotCompany(company);
    draft.createdAt = draft.updatedAt = new Date().toISOString();
    draft.contractNo = draft.projectNo = draft.orderNo = '';
    draft.note = '';
    draft.rounding = !!invoice.rounding;
    delete draft.settledBy;
    delete draft.advanceOf;
    state.editing = draft;
    state.editingSaved = false;
    state.view = 'invoice';
    state.dirty = true;
    emit();
    return draft;
}

/** Náhled čísla pro editor (nezvyšuje počítadlo). */
export function editorNumberPreview(invoice) {
    if (invoice.number) return invoice.number;
    const company = state.companies.find((c) => c.id === invoice.companyId);
    if (!company) return '';
    const year = sv(invoice.issueDate).slice(0, 4);
    if (isProforma(invoice)) return formatProforma(company, year, counterFor(company, 'Z' + year) + 1);
    return previewNumber(company, year);
}

/* --------------------------- platby ------------------------------------- */

export async function savePayment(payment) {
    await db.put('payments', payment);
    if (!state.payments.some((p) => p.id === payment.id)) state.payments.push(payment);
    emit();
    return payment;
}

export async function removePayments(ids) {
    const gone = new Set(ids);
    state.payments = state.payments.filter((p) => !gone.has(p.id));
    for (const id of gone) await db.del('payments', id);
    emit();
}

export async function removePayment(id) {
    state.payments = state.payments.filter((p) => p.id !== id);
    await db.del('payments', id);
    emit();
}

export async function allocate(paymentId, invoiceId, amount) {
    const payment = state.payments.find((p) => p.id === paymentId);
    if (!payment) throw new Error('Platba nenalezena.');
    const value = Math.round((Number(amount) || 0) * 100) / 100;
    if (value <= 0) throw new Error('Částka musí být větší než 0.');
    const free = Math.round((payment.amount - allocatedTotal(payment)) * 100) / 100;
    if (value > free + 0.005) throw new Error('Platba už je rozdělena – volná částka je ' + free.toFixed(2) + ' Kč.');
    payment.allocations = payment.allocations || [];
    const existing = payment.allocations.find((a) => a.invoiceId === invoiceId);
    if (existing) existing.amount = Math.round((existing.amount + value) * 100) / 100;
    else payment.allocations.push({ invoiceId, amount: value, at: new Date().toISOString() });
    await db.put('payments', payment);
    emit();
}

export async function deallocate(paymentId, invoiceId) {
    const payment = state.payments.find((p) => p.id === paymentId);
    if (!payment) return;
    payment.allocations = (payment.allocations || []).filter((a) => a.invoiceId !== invoiceId);
    await db.put('payments', payment);
    emit();
}

export const allocatedTotal = (payment) =>
    Math.round((payment.allocations || []).reduce((s, a) => s + num(a.amount), 0) * 100) / 100;

/** Ruční označení faktury jako zaplacené (vytvoří „ruční“ úhradu). */
/** Navržené datum ruční úhrady: splatnost, pokud už proběhla, jinak dnešek. */
export function suggestedPaidDate(invoice) {
    const today = new Date().toISOString().slice(0, 10);
    const due = sv(invoice && invoice.dueDate);
    return due && due < today ? due : today;
}

/**
 * Ruční úhrada. Datum úhrady rozhoduje o tom, do kterého roku se příjem
 * započítá (daně) – proto ho lze zadat; výchozí je suggestedPaidDate().
 */
export async function markInvoicePaid(invoiceId, paidDate, options = {}) {
    const invoice = state.invoices.find((i) => i.id === invoiceId);
    if (!invoice) return;
    const remaining = remainingOf(invoice);
    if (remaining <= 0.005) return;
    const now = new Date().toISOString();
    const valueDate = /^\d{4}-\d{2}-\d{2}$/.test(sv(paidDate)) ? paidDate : suggestedPaidDate(invoice);
    await savePayment({
        id: uid('pay'),
        companyId: invoice.companyId,
        account: '', docNumber: 'ruční',
        valueDate,
        amount: remaining,
        vs: sv(invoice.vs), ks: '', ss: '',
        contraAccount: '', contraBank: '',
        message: 'Ruční označení úhrady', dueDate: '',
        kind: 'manual',
        allocations: [{ invoiceId, amount: remaining, at: now }],
        fingerprint: 'manual|' + invoiceId + '|' + now,
        importedAt: now, sourceFile: '',
    });
}

/** Odebere vazby faktury na platby. Bankovní platby jen na vyžádání. */
export async function clearInvoicePayments(invoiceId, options = {}) {
    let manual = 0;
    let bank = 0;
    for (const payment of state.payments.slice()) {
        const allocation = (payment.allocations || []).find((a) => a.invoiceId === invoiceId);
        if (!allocation) continue;
        if (payment.kind === 'manual') { await removePayment(payment.id); manual++; }
        else if (options.includeBank) { await deallocate(payment.id, invoiceId); bank++; }
    }
    emit('all');
    return { manual, bank };
}

export const freeAmount = (payment) => Math.round((payment.amount - allocatedTotal(payment)) * 100) / 100;

/** Stav platby – používá se pro filtr i pro odznak v přehledu plateb. */
export function paymentState(payment) {
    if (payment.kind === 'internal') return 'internal';
    if (payment.kind === 'refund') return 'refund';
    if (payment.kind === 'interest') return 'interest';
    if (payment.kind === 'manual') return 'matched';
    if (payment.kind === 'outgoing') return 'outgoing';
    if (freeAmount(payment) <= 0.005) return 'matched';
    return allocatedTotal(payment) > 0 ? 'partial' : 'unmatched';
}

export const PAYMENT_STATE_LABEL = {
    matched: 'Zaúčtováno', partial: 'Částečně', unmatched: 'Nezaúčtováno',
    refund: 'Vratka', internal: 'Vlastní převod', interest: 'Úrok',
};

/**
 * Účty, ze kterých chodí vratky pojistného a daně – nejsou zdanitelný příjem.
 * Seznam je uživatelský (regionální OSSZ mají každá vlastní účet); stačí jednou
 * označit platbu jako vratku a účet se sem doplní sám.
 */
export const refundAccounts = () => state.settings.refundAccounts || [];

export function refundAccountFor(payment) {
    const account = normAccount(payment.contraAccount);
    const bank = digitsOnly(payment.contraBank);
    return refundAccounts().find((r) =>
        normAccount(r.account) === account && (!digitsOnly(r.bank) || digitsOnly(r.bank) === bank)) || null;
}

export async function addRefundAccount(account, bank, name) {
    const clean = accountDigits(account);
    if (!clean) return null;
    const list = refundAccounts().slice();
    const exists = list.find((r) => normAccount(r.account) === normAccount(clean) && digitsOnly(r.bank) === digitsOnly(bank));
    if (exists) { exists.name = name || exists.name; }
    else list.push({ account: clean, bank: digitsOnly(bank), name: sv(name) });
    state.settings.refundAccounts = list;
    await db.setMeta('settings', state.settings);
    emit('all');
    return list;
}

export async function removeRefundAccount(index) {
    const list = refundAccounts().slice();
    list.splice(Number(index), 1);
    state.settings.refundAccounts = list;
    await db.setMeta('settings', state.settings);
    emit('all');
}

/** Uloží seznam účtů pro vratky (z Nastavení). */
export async function saveRefundAccounts(list) {
    state.settings.refundAccounts = (list || []).map((r) => ({
        account: accountDigits(r.account) || sv(r.account).trim(),
        bank: digitsOnly(r.bank),
        name: sv(r.name).trim() || 'Vratka',
    }));
    await db.setMeta('settings', state.settings);
    emit('sidebar');
}

/**
 * Nespárované (dosud nikam nepřiřazené) příchozí platby ze stejného protiúčtu jako
 * daná platba – používá se pro hromadné označení vratky / vlastního převodu.
 */
export function unmatchedSameAccount(payment) {
    const account = normAccount(payment.contraAccount);
    const bank = digitsOnly(payment.contraBank);
    return state.payments.filter((p) =>
        p.id !== payment.id &&
        p.kind === 'invoice' &&
        paymentState(p) === 'unmatched' &&
        normAccount(p.contraAccount) === account &&
        (!bank || digitsOnly(p.contraBank) === bank));
}

/**
 * Přepne platbu (nebo více plateb) na daný druh: `'refund'` (vratka), `'internal'`
 * (vlastní převod), `'interest'` (připsání úroků) nebo `'invoice'` (běžný příjem).
 * U vratky si navíc zapamatuje účet pro budoucí importy. Uloží najednou a překreslí jen jednou.
 */
export async function setPaymentsKind(ids, kind) {
    const list = Array.isArray(ids) ? ids : [ids];
    for (const id of list) {
        const payment = state.payments.find((p) => p.id === id);
        if (!payment) continue;
        if (kind === 'refund') {
            const known = refundAccountFor(payment);
            payment.kind = 'refund';
            payment.refundName = known ? known.name : 'Vratka';
            payment.allocations = [];
            await addRefundAccount(payment.contraAccount, payment.contraBank, payment.refundName);
        } else if (kind === 'internal' || kind === 'interest') {
            payment.kind = kind;
            delete payment.refundName;
            payment.allocations = [];
        } else {
            payment.kind = 'invoice';
            delete payment.refundName;
        }
        await db.put('payments', payment);
    }
    emit('all');
}

/** Přepne platbu na vratku (a účet si zapamatuje) nebo zpět na běžný příjem. */
export const setPaymentRefund = (paymentId, isRefund) =>
    setPaymentsKind([paymentId], isRefund ? 'refund' : 'invoice');

/** Přepne platbu na vlastní převod (převod mezi vlastními účty) nebo zpět na běžný příjem. */
export const setPaymentInternal = (paymentId, isInternal) =>
    setPaymentsKind([paymentId], isInternal ? 'internal' : 'invoice');

export function invoicesForPayment(payment) {
    const companyId = payment.companyId;
    return state.invoices
        .filter((i) => i.companyId === companyId)
        .sort((a, b) => sv(b.issueDate).localeCompare(sv(a.issueDate)));
}

/* ------------------------ import ABO výpisu ----------------------------- */

export async function importAbo(text, fileName) {
    const { header, items } = parseAbo(text);
    const statementAccount = accountDigits(header.account);

    const company = state.companies.find((c) =>
        accountDigits(c.account).padStart(16, '0').slice(-16) === statementAccount.padStart(16, '0').slice(-16)) ||
        activeCompany();
    if (!company) throw new Error('Není vybraná firma.');

    const ownAccounts = state.companies.map((c) => ({ account: c.account, bankCode: accountBankCode(c.account) }));
    // Otisk platby se počítá z VS už bez levých nul; u dřív importovaných plateb
    // (kde VS měl ještě nuly z výpisu) si otisk přepočítáme, ať se neimportují znovu.
    const known = new Set();
    for (const payment of state.payments) {
        known.add(payment.fingerprint);
        const parts = sv(payment.fingerprint).split('|');
        if (parts.length === 8) { parts[5] = normVs(parts[5]); known.add(parts.join('|')); }
    }
    const now = new Date().toISOString();

    const stats = { total: items.length, imported: 0, duplicates: 0, outgoing: 0, internal: 0, refunds: 0, matched: 0, unmatched: 0 };
    const created = [];

    for (const item of items) {
        const fingerprint = fingerprintOf(item, statementAccount);
        if (known.has(fingerprint)) {
            // odchozí platba už je uložená: doplníme text a typ, kdyby je dřív nebylo z čeho poznat
            const old = !item.credit && state.payments.find((x) => x.kind === 'outgoing' && x.fingerprint === fingerprint);
            if (old && !old.levy) {
                old.av = item.av || old.av || '';
                const lv = levyFor(old);
                if (lv) { old.levy = lv; stats.levies = (stats.levies || 0) + 1; }
                await db.put('payments', old);
            }
            stats.duplicates++;
            continue;
        }
        if (!item.credit && item.storno) { stats.duplicates++; continue; }
        if (!item.credit) {
            // Odchozí platba: ukládáme kvůli zaplaceným zálohám (sociální, zdravotní, daň).
            const out = {
                id: uid('pay'), companyId: company.id, account: statementAccount, docNumber: item.docNumber,
                valueDate: item.valueDate, amount: Math.abs(item.amount), vs: item.vs, ks: item.ks, ss: item.ss,
                contraAccount: item.contraAccount, contraBank: item.contraBank, message: item.message, av: item.av || '',
                kind: 'outgoing', levy: levyFor(item), allocations: [], fingerprint,
                statementNo: header.statementNo, importedAt: now, sourceFile: fileName || '',
            };
            await db.put('payments', out);
            state.payments.push(out);
            known.add(fingerprint);
            stats.outgoing++;
            if (out.levy) stats.levies = (stats.levies || 0) + 1;
            continue;
        }
        const kind = classify(item, ownAccounts) === 'internal' || isPersonal(item) ? 'internal' : 'invoice';
        if (kind === 'internal') stats.internal++;
        const refund = kind === 'invoice' ? refundAccountFor({ contraAccount: item.contraAccount, contraBank: item.contraBank }) : null;
        if (refund) stats.refunds++;

        const payment = {
            id: uid('pay'),
            companyId: company.id,
            account: statementAccount,
            docNumber: item.docNumber,
            valueDate: item.valueDate,
            amount: item.amount,
            vs: item.vs, ks: item.ks, ss: item.ss,
            contraAccount: item.contraAccount, contraBank: item.contraBank,
            message: item.message, dueDate: item.dueDate,
            kind: refund ? 'refund' : kind,
            refundName: refund ? refund.name : undefined,
            allocations: [],
            fingerprint,
            statementNo: header.statementNo,
            importedAt: now,
            sourceFile: fileName || '',
        };
        await db.put('payments', payment);
        state.payments.push(payment);
        known.add(fingerprint);
        created.push(payment);
        stats.imported++;
    }

    stats.levies = (stats.levies || 0) + await redetectLevies();
    await applyPersonal();

    // automatické párování – i starších nespárovaných plateb (faktury mohly přibýt po importu výpisu)
    const auto = await autoMatchAll({ silent: true });
    stats.matched = auto.matched;
    stats.matchedBy = auto.by;
    stats.unmatched = state.payments.filter((p) => p.companyId === company.id && p.kind === 'invoice' &&
        allocatedTotal(p) < 0.005).length;

    emit();
    return { stats, header };
}

/**
 * Projde nespárované příchozí platby aktivní firmy a spáruje, co jde jednoznačně:
 *  1) VS platby = VS faktury a sedí částka,
 *  2) číslo/VS faktury je ve zprávě pro příjemce a sedí částka,
 *  3) bez VS: částka sedí na právě jednu otevřenou fakturu, platba přišla
 *     po vystavení (max. 180 dní) a stejnou částku nemá žádná jiná nespárovaná platba.
 */
export async function autoMatchAll(options = {}) {
    const companyId = options.companyId || state.activeCompanyId;
    const now = new Date().toISOString();
    const by = { vs: 0, message: 0, amount: 0 };
    const open = () => state.invoices.filter((i) => i.companyId === companyId && i.numberCommitted !== false &&
        !isProformaSettled(i) && remainingOf(i) > 0.005);
    const unmatched = () => state.payments.filter((p) => p.companyId === companyId && p.kind === 'invoice' &&
        allocatedTotal(p) < 0.005 && p.amount > 0);
    const same = (a, b) => Math.abs(a - b) <= 0.005;

    const assign = async (payment, invoice, how) => {
        payment.allocations = [{ invoiceId: invoice.id, amount: payment.amount, at: now, how }];
        await db.put('payments', payment);
        by[how]++;
    };

    for (const payment of unmatched()) {
        const exact = findAutoMatch(payment);
        if (exact) { await assign(payment, exact, 'vs'); continue; }
        const msgDigits = (sv(payment.message).match(/\d{5,10}/g) || []).map(normVs);
        if (msgDigits.length) {
            const hits = open().filter((i) => same(remainingOf(i), payment.amount) &&
                (msgDigits.includes(normVs(i.vs)) || msgDigits.includes(normVs(digitsOnly(i.number)))));
            if (hits.length === 1) { await assign(payment, hits[0], 'message'); continue; }
        }
    }
    for (const payment of unmatched()) {
        if (payment.vs && open().some((i) => normVs(i.vs) === normVs(payment.vs))) continue; // VS sedí, ale částka ne → ručně
        const pd = sv(payment.valueDate);
        const hits = open().filter((i) => same(remainingOf(i), payment.amount) && sv(i.issueDate) <= pd &&
            (Date.parse(pd) - Date.parse(i.issueDate)) / 86400000 <= 180);
        if (hits.length !== 1) continue;
        const rivals = unmatched().filter((p) => p !== payment && same(p.amount, payment.amount));
        if (rivals.length) continue;
        await assign(payment, hits[0], 'amount');
    }
    const matched = by.vs + by.message + by.amount;
    if (!options.silent && matched) emit();
    return { matched, by };
}

function isProformaSettled(invoice) {
    return invoice.kind === 'proforma' && !!invoice.settledBy;
}

export const normVsPublic = (vs) => normVs(vs);

function findAutoMatch(payment) {
    if (!payment.vs) return null;
    const candidates = state.invoices.filter((i) =>
        i.companyId === payment.companyId && normVs(i.vs) === normVs(payment.vs));
    if (candidates.length !== 1) return null;
    const invoice = candidates[0];
    const remaining = remainingOf(invoice);
    if (Math.abs(remaining - payment.amount) > 0.005) return null;
    if (paidAmount(invoice.id) > 0 && remaining <= 0.005) return null;
    return invoice;
}

/* ----------------------------- témata ----------------------------------- */

export async function setTheme(themeId) {
    state.settings.theme = themeId;
    await db.setMeta('settings', state.settings);
    // jen téma – nepřekreslujeme celou stránku (držíme scroll i pozici v Nastavení)
    emit('theme');
}

export async function addCustomTheme(theme) {
    const list = (state.settings.customThemes || []).filter((t) => t.id !== theme.id);
    list.push({ id: theme.id, name: theme.name, dark: !!theme.dark, vars: theme.vars });
    state.settings.customThemes = list;
    await db.setMeta('settings', state.settings);
    emit('all');
}

export async function removeCustomTheme(themeId) {
    state.settings.customThemes = (state.settings.customThemes || []).filter((t) => t.id !== themeId);
    if (state.settings.theme === themeId) state.settings.theme = 'light';
    await db.setMeta('settings', state.settings);
    emit('all');
}

/* --------------------------- zálohy / import ---------------------------- */

export async function exportData() {
    return {
        version: 2,
        exportedAt: new Date().toISOString(),
        companies: state.companies,
        customers: state.customers,
        items: state.items,
        units: state.units,
        invoices: state.invoices,
        payments: state.payments,
        settings: state.settings,
    };
}

/** Zapamatuje si čas poslední zálohy – podle něj se připomíná další. */
export async function markBackupDone() {
    state.settings.lastBackupAt = new Date().toISOString();
    await db.setMeta('settings', state.settings);
    emit('sidebar');
    emit('main');
}

/** Uloží obecné nastavení aplikace (např. připomínání zálohy). */
export async function setSetting(key, value) {
    state.settings[key] = value;
    await db.setMeta('settings', state.settings);
    emit('sidebar');
}

export async function importData(data) {
    if (!data || !Array.isArray(data.companies) || !data.companies.length) {
        throw new Error('Soubor neobsahuje platná data (chybí firmy).');
    }
    await db.clearAll();
    await db.putMany('companies', data.companies);
    await db.putMany('customers', data.customers || []);
    await db.putMany('items', data.items || []);
    await db.putMany('units', data.units || []);
    await db.putMany('invoices', data.invoices || []);
    await db.putMany('payments', data.payments || []);
    const settings = Object.assign({}, data.settings || {}, { demo: false });
    await db.setMeta('settings', settings);
    const maxCode = data.companies.reduce((m, c) => Math.max(m, Number(c.code) || 0), 0);
    await db.setMeta('lastCompanyCode', maxCode);

    state.companies = data.companies;
    sortCompanies();
    state.customers = data.customers || [];
    state.items = data.items || [];
    state.units = data.units || [];
    state.invoices = data.invoices || [];
    state.payments = data.payments || [];
    state.settings = settings;
    state.editing = null;
    state.view = 'overview';
    state.activeCompanyId = (state.companies.find((c) => c.id === settings.activeCompanyId) || state.companies[0]).id;
    emit();
}

/* --------------------- import dokladů z jiných systémů ------------------- */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Když číslo dováženého dokladu odpovídá naší číselné řadě (prefix + rok +
 * kód firmy + pořadí), posune se počítadlo, aby nové faktury navázaly.
 */
function bumpCounterFromNumber(company, number) {
    const prefix = sv(company.prefix);
    const code = sv(company.code);
    if (!prefix || !code) return;
    const match = sv(number).match(new RegExp('^' + escapeRe(prefix) + '(\\d{4})' + escapeRe(code) + '(\\d{4})$'));
    if (!match) return;
    const year = match[1];
    const counter = Number(match[2]);
    if (counter > counterFor(company, year)) {
        company.counters = Object.assign({}, company.counters, { [year]: counter });
    }
}

/**
 * Hromadný import faktur (Flexi XML / ISDOC). Odběratele, položky i měrné
 * jednotky doplní do číselníků, pokud tam ještě nejsou. Doklady se stejným
 * číslem ve stejné firmě přeskočí (opakovaný import nic nezduplikuje).
 *
 * @param {Array} drafts  doklady rozparsované v js/import.js
 * @param {{companyId?:string}} [options]
 * @returns {Promise<{invoices:number,skipped:number,customers:number,items:number,units:number,warnings:string[]}>}
 */
export async function importInvoices(drafts, options = {}) {
    const company = (options.companyId && state.companies.find((c) => c.id === options.companyId)) || activeCompany();
    if (!company) throw new Error('Není vybraná žádná firma.');

    const stats = { invoices: 0, skipped: 0, customers: 0, items: 0, units: 0, headerOnly: 0, filled: [], warnings: [] };
    const companySnapshot = snapshotCompany(company);

    // Firma bez bankovního účtu by nemohla mít na faktuře QR platbu – když účet
    // zná importovaný doklad (ISDOC), doplníme ho (nikdy nepřepisujeme).
    const draftAccount = drafts.map((d) => sv(d.account)).find(Boolean);
    if (!sv(company.account) && draftAccount) {
        company.account = draftAccount;
        await db.put('companies', company);
        stats.filled.push('bankovní účet firmy ' + draftAccount);
    }
    const label = (draft) => draft.number ? 'Doklad ' + draft.number : 'Doklad bez čísla';

    for (const draft of drafts) {
        const number = sv(draft.number).trim();
        if (!number) { stats.warnings.push(label(draft) + ' nemá číslo – přeskočen.'); continue; }
        if (state.invoices.some((i) => i.companyId === company.id && sv(i.number).trim() === number)) {
            stats.skipped++;
            continue;
        }

        // 1) odběratel – podle IČO, jinak podle názvu; existující údaje nepřepisujeme
        const wanted = draft.customer || {};
        const ico = digitsOnly(wanted.ico);
        const name = sv(wanted.name).trim() || sv(wanted.address).trim() ||
            (ico ? 'Odběratel IČO ' + ico : 'Odběratel faktury ' + number);
        if (!sv(wanted.name).trim()) stats.warnings.push(label(draft) + ': odběratel bez jména – uložen jako „' + name + '“, opravte v Odběratelích.');
        let customer = ico ? state.customers.find((c) => digitsOnly(c.ico) === ico) : null;
        if (!customer && name) {
            customer = state.customers.find((c) => sv(c.name).trim().toLowerCase() === name.toLowerCase()) || null;
        }
        if (!customer) {
            if (!name) { stats.warnings.push(label(draft) + ' nemá odběratele – přeskočen.'); continue; }
            customer = {
                id: uid('cu'), name, ico, dic: sv(wanted.dic), address: sv(wanted.address),
                account: '', email: sv(wanted.email), phone: sv(wanted.phone),
            };
            stats.customers++;
            await saveCustomer(customer);
        } else {
            let changed = false;
            for (const key of ['ico', 'dic', 'address', 'email', 'phone']) {
                const value = sv(wanted[key]);
                if (value && !sv(customer[key])) { customer[key] = value; changed = true; }
            }
            if (changed) await saveCustomer(customer);
        }

        // 2) řádky + automatické doplnění číselníků
        const rows = [];
        for (const row of draft.rows || []) {
            const rowName = sv(row.name).trim();
            if (!rowName) continue;
            const unit = sv(row.unit).trim() || 'ks';
            if (!state.units.some((u) => sv(u.name).toLowerCase() === unit.toLowerCase())) {
                await saveUnit({ id: null, name: unit });
                stats.units++;
            }
            if (!state.items.some((i) => sv(i.name).toLowerCase() === rowName.toLowerCase())) {
                await saveItem({ id: null, name: rowName, unit, vat: num(row.vat) || 0, price: num(row.price) || 0 });
                stats.items++;
            }
            rows.push({
                name: rowName,
                unit,
                quantity: String(num(row.quantity) || 1),
                price: String(num(row.price) || 0),
                discount: String(num(row.discount) || 0),
                vat: String(num(row.vat) || 0),
            });
        }
        if (!rows.length) { stats.warnings.push(label(draft) + ' nemá žádné řádky – přeskočen.'); continue; }

        // 3) faktura – číslo zůstává originální, aby šla dohledat ve starém systému
        const issueDate = sv(draft.issueDate) || new Date().toISOString().slice(0, 10);
        const invoice = {
            id: uid('inv'),
            companyId: company.id,
            number,
            numberCommitted: true,
            vs: digitsOnly(draft.vs) || vsFromNumber(number),
            ks: sv(draft.ks),
            ss: sv(draft.ss),
            issueDate,
            dueDate: sv(draft.dueDate) || issueDate,
            customerId: customer.id,
            customerSnapshot: snapshotCustomer(customer),
            companySnapshot,
            rows,
            note: sv(draft.note),
            contractNo: sv(draft.contractNo),
            projectNo: '',
            orderNo: sv(draft.orderNo),
            actionName: sv(draft.actionName), parcelNo: sv(draft.parcelNo), cadastre: sv(draft.cadastre), cadastreCode: sv(draft.cadastreCode),
            rounding: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            importedFrom: sv(draft.source),
        };
        await db.put('invoices', invoice);
        state.invoices.push(invoice);
        stats.invoices++;
        (stats.imported = stats.imported || []).push(invoice);
        if (draft.headerOnly) stats.headerOnly++;
        bumpCounterFromNumber(company, number);

        // 4) kontrola součtu proti původnímu dokladu
        if (num(draft.total)) {
            const computed = Math.round(invoiceTotals(invoice).payable * 100) / 100;
            if (Math.abs(computed - num(draft.total)) > 0.05) {
                stats.warnings.push(label(draft) + ': součet z řádků ' + computed + ' Kč ≠ ' +
                    num(draft.total) + ' Kč v původním dokladu.');
            }
        }
    }

    if (stats.invoices) {
        await db.put('companies', company);
        sortCompanies();
        emit('all');
    }
    return stats;
}

/* ------------------------- úklid ukázkových dat -------------------------- */

const isDemoInvoice = (i) => DEMO_ICOS.has(sv(i.customerSnapshot && i.customerSnapshot.ico));
const isDemoPayment = (p) => p.sourceFile === 'demo' || String(p.fingerprint || '').startsWith('demo|');

/** Co se smaže, když se ponechá jen firma `keepId` (bez jejích ukázkových dokladů). */
export function demoCleanupPlan(keepId) {
    const companies = state.companies.filter((c) => c.id !== keepId);
    const invoices = state.invoices.filter((i) => i.companyId !== keepId || isDemoInvoice(i));
    const goneInv = new Set(invoices.map((i) => i.id));
    const payments = state.payments.filter((p) => p.companyId !== keepId || isDemoPayment(p));
    const keptCustomerIcos = new Set(state.invoices.filter((i) => !goneInv.has(i.id)).map((i) => sv(i.customerSnapshot && i.customerSnapshot.ico)));
    const customers = state.customers.filter((c) => DEMO_ICOS.has(sv(c.ico)) && !keptCustomerIcos.has(sv(c.ico)));
    const items = state.items.filter((i) => DEMO_ITEMS.has(i.name + '|' + i.unit + '|' + i.price));
    return { companies, invoices, payments, customers, items };
}

/** Jsou v aplikaci ještě nějaká ukázková data? */
export function hasDemoData() {
    return state.invoices.some(isDemoInvoice) || state.payments.some(isDemoPayment) ||
        state.customers.some((c) => DEMO_ICOS.has(sv(c.ico))) ||
        state.items.some((i) => DEMO_ITEMS.has(i.name + '|' + i.unit + '|' + i.price));
}

/** Firma, kterou je nejrozumnější ponechat: ta s nejvíc vlastními (ne ukázkovými) fakturami. */
export function suggestedKeepCompany() {
    const own = (c) => state.invoices.filter((i) => i.companyId === c.id && !isDemoInvoice(i)).length;
    const demoNames = new Set(['Jan Novák', 'Ukázková firma s.r.o.']);
    return state.companies.slice().sort((a, b) => (own(b) - own(a)) || (demoNames.has(a.name) - demoNames.has(b.name)))[0];
}

/** Smaže ostatní firmy a všechna ukázková data; vlastní doklady firmy `keepId` zůstanou. */
export async function cleanupDemo(keepId) {
    const plan = demoCleanupPlan(keepId);
    for (const inv of plan.invoices) await removeInvoice(inv.id);
    const payIds = new Set(plan.payments.map((p) => p.id));
    state.payments = state.payments.filter((p) => !payIds.has(p.id));
    for (const id of payIds) await db.del('payments', id);
    const cuIds = new Set(plan.customers.map((c) => c.id));
    state.customers = state.customers.filter((c) => !cuIds.has(c.id));
    for (const id of cuIds) await db.del('customers', id);
    const itIds = new Set(plan.items.map((i) => i.id));
    state.items = state.items.filter((i) => !itIds.has(i.id));
    for (const id of itIds) await db.del('items', id);
    for (const c of plan.companies) await db.del('companies', c.id);
    const goneCo = new Set(plan.companies.map((c) => c.id));
    state.companies = state.companies.filter((c) => !goneCo.has(c.id));
    state.activeCompanyId = keepId;
    state.settings.activeCompanyId = keepId;
    state.settings.demo = false;
    await db.setMeta('settings', state.settings);
    emit();
    return plan;
}

/* ------------------------- odchozí platby: pojistné a daň ----------------- */

export const LEVY_LABEL = { social: 'Sociální pojištění', health: 'Zdravotní pojištění', tax: 'Daň (finanční úřad)', paus: 'Paušální daň', own: 'Osobní (vlastní účet)' };

/* Osobní účty uživatele (domácnost, osobní spotřeba) – zadává je sám v Bance,
 * ukládají se jen v prohlížeči. Převody na ně / z nich nejsou příjem ani odvod. */
const parseAcc = (s) => {
    const m = sv(s).replace(/\s/g, '').match(/^([\d-]+)\/(\d{4})$/);
    return m ? normAccount(m[1]) + '/' + m[2] : '';
};
export function personalAccounts() {
    return (state.settings.personalAccounts || []).map(parseAcc).filter(Boolean);
}
export const isPersonal = (p) => personalAccounts().includes(accKey(p));

/** Uloží seznam osobních účtů a přetřídí podle něj už nahrané platby. */
export async function setPersonalAccounts(text) {
    const list = sv(text).split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
    const bad = list.filter((x) => !parseAcc(x));
    state.settings.personalAccounts = list.filter((x) => parseAcc(x));
    await db.setMeta('settings', state.settings);
    const n = await applyPersonal();
    emit();
    return { n, bad };
}

/** Odchozí na osobní účet → „osobní“, příchozí z osobního účtu (nespárované) → vlastní převod. */
export async function applyPersonal() {
    const own = new Set(personalAccounts());
    if (!own.size) return 0;
    let n = 0;
    for (const p of state.payments) {
        if (!own.has(accKey(p))) continue;
        if (p.kind === 'outgoing' && p.levy !== 'own') { p.levy = 'own'; await db.put('payments', p); n++; }
        else if (p.kind === 'invoice' && !(p.allocations || []).length) { p.kind = 'internal'; await db.put('payments', p); n++; }
    }
    return n;
}
const accKey = (o) => normAccount(o.contraAccount) + '/' + digitsOnly(o.contraBank);

/** Odhad, komu odchozí platba šla: podle dřív označeného protiúčtu, jinak podle textu zprávy. */
export function levyFor(item) {
    if (isPersonal(item)) return 'own';
    const rules = state.settings.levyAccounts || {};
    const k = accKey(item);
    if (rules[k] !== undefined) return rules[k] || '';
    const t = (sv(item.message) + ' ' + sv(item.av) + ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    if (/CSSZ|OSSZ|SOCIAL|DUCHOD/.test(t)) return 'social';
    if (/VZP|VOZP|CPZP|OZP|ZPMV|RBP|ZPS|ZDRAV|POJISTOVN|\bZP\b/.test(t)) return 'health';
    if (/PAUSALNI DAN/.test(t)) return 'paus';
    if (/\bFU\b|FINANC|DAN Z PRIJ|\bDAN\b/.test(t)) return 'tax';
    // bez textu: přesně minimální záloha (2024–2027; 2026 do června 5 720, pak 5 005)
    const a = Math.round(Math.abs(num(item.amount)));
    if ([3852, 4759, 5720, 5005, 5280, 5281].includes(a)) return 'social';
    if ([2968, 3143, 3306, 3488].includes(a)) return 'health';
    if ([8716, 9984, 9162, 9661, 9662].includes(a)) return 'paus';
    return '';
}

/** Odchozí platby bez typu, které chodí pravidelně na stejný účet (aspoň 3 různé měsíce). */
export function recurringOutgoing(companyId = state.activeCompanyId) {
    const groups = new Map();
    for (const p of state.payments) {
        if (p.companyId !== companyId || p.kind !== 'outgoing' || p.levy) continue;
        const k = accKey(p);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(p);
    }
    const out = [];
    for (const [k, list] of groups) {
        const months = new Set(list.map((p) => sv(p.valueDate).slice(0, 7)));
        if (months.size < 3) continue;
        list.sort((a, b) => sv(b.valueDate).localeCompare(sv(a.valueDate)));
        out.push({ key: k, id: list[0].id, account: sv(list[0].contraAccount).replace(/^0+(?=\d)/, '') + '/' + sv(list[0].contraBank),
            text: sv(list[0].message || list[0].av), vs: sv(list[0].vs), count: list.length, months: months.size,
            last: list[0].amount, lastDate: list[0].valueDate });
    }
    return out.sort((a, b) => b.months - a.months);
}

/** Ruční označení odchozí platby; protiúčet si zapamatujeme pro další výpisy i ostatní platby. */
export async function setLevy(paymentId, levy) {
    const p = state.payments.find((x) => x.id === paymentId);
    if (!p) return;
    const k = accKey(p);
    state.settings.levyAccounts = { ...(state.settings.levyAccounts || {}), [k]: levy };
    await db.setMeta('settings', state.settings);
    for (const x of state.payments) {
        if (x.kind === 'outgoing' && accKey(x) === k && x.levy !== levy) { x.levy = levy; await db.put('payments', x); }
    }
    emit('main');
}

/** Součet odchozích plateb daného typu za rok (zdravotní: za prosinec se platí do 8. ledna). */
export function levyPaid(year, levy, companyId = state.activeCompanyId) {
    const y = String(year);
    // Zdravotní za prosinec se platí do 8. ledna. Sociální placená trvalým příkazem
    // koncem měsíce může kvůli víkendu odejít až 1.–7. dalšího měsíce.
    const socShift = levy === 'social' && advanceDay() >= 20;
    const from = levy === 'health' ? y + '-01-09' : socShift ? y + '-01-08' : y + '-01-01';
    const to = levy === 'health' ? (+y + 1) + '-01-08' : socShift ? (+y + 1) + '-01-07' : y + '-12-31';
    const list = state.payments.filter((p) => p.companyId === companyId && p.kind === 'outgoing' && p.levy === levy &&
        sv(p.valueDate).slice(0, 10) >= from && sv(p.valueDate).slice(0, 10) <= to);
    return { sum: list.reduce((s, p) => s + num(p.amount), 0), count: list.length, list };
}

/** Platby pojištění po měsících (1–12), za které záloha je: zdravotní zaplacená do 8. dne patří k předchozímu měsíci. */
export function levyMonths(year, levy, companyId = state.activeCompanyId) {
    const months = Array.from({ length: 12 }, () => ({ sum: 0, count: 0 }));
    // Platba na začátku měsíce (zdravotní do 8., sociální 1.–7. při trvalém příkazu
    // koncem měsíce) patří k předchozímu měsíci – ale jen když ten předchozí měsíc
    // jinak žádnou platbu nemá (jinak jde nejspíš o doplatek nebo jinou platbu).
    const list = levyPaid(+year - 1, levy, companyId).list.concat(levyPaid(year, levy, companyId).list, levyPaid(+year + 1, levy, companyId).list);
    const seen = new Set();
    const items = [];
    for (const p of list) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const d = sv(p.valueDate).slice(0, 10);
        items.push({ p, y: +d.slice(0, 4), m: +d.slice(5, 7), day: +d.slice(8, 10) });
    }
    const early = (x) => (levy === 'health' && x.day <= 8) || (levy === 'social' && x.day <= 7 && advanceDay() >= 20);
    const own = new Set(items.filter((x) => !early(x)).map((x) => x.y * 12 + x.m));
    for (const x of items) {
        let y = x.y, m = x.m;
        if (early(x)) {
            let py = y, pm = m - 1;
            if (pm === 0) { pm = 12; py -= 1; }
            if (!own.has(py * 12 + pm)) { y = py; m = pm; own.add(py * 12 + pm); }
        }
        if (y !== +year) continue;
        months[m - 1].sum += num(x.p.amount);
        months[m - 1].count++;
    }
    return months;
}

/** Den v měsíci, kdy odchází platba záloh (trvalý příkaz); 0 = zákonné termíny. Výchozí 28. */
export function advanceDay() {
    const v = state.settings.advanceDay;
    return v === undefined || v === null || v === '' ? 28 : Math.min(28, Math.max(0, +v || 0));
}

/** Po aktualizaci aplikace znovu zkusí poznat typ u dříve uložených odchozích plateb. */
export async function redetectLevies() {
    let n = 0;
    for (const p of state.payments) {
        if (p.kind !== 'outgoing' || p.levy) continue;
        const lv = levyFor(p);
        if (lv) { p.levy = lv; await db.put('payments', p); n++; }
    }
    // Stejný účet příjemce = stejný úřad: když se některá platba na účet poznala
    // (podle textu nebo částky), označí se i ostatní platby na tentýž účet –
    // např. zálohy OSSZ z první půlky roku v jiné výši bez textu.
    const rules = state.settings.levyAccounts || {};
    const byAcc = new Map();
    for (const p of state.payments) {
        if (p.kind !== 'outgoing' || !p.levy || normAccount(p.contraAccount) === '0') continue;
        const k = p.companyId + '|' + accKey(p);
        const set = byAcc.get(k) || new Set();
        set.add(p.levy);
        byAcc.set(k, set);
    }
    for (const p of state.payments) {
        if (p.kind !== 'outgoing' || p.levy || rules[accKey(p)] !== undefined) continue;
        const set = byAcc.get(p.companyId + '|' + accKey(p));
        if (set && set.size === 1) { p.levy = [...set][0]; await db.put('payments', p); n++; }
    }
    if (n) emit();
    return n;
}

/** Poznamená, že faktura byla odeslána e-mailem (datum + adresa); u odběratele doplní e-mail, pokud chyběl. */
export async function markInvoiceSent(id, to) {
    const inv = state.invoices.find((i) => i.id === id);
    if (!inv) return;
    inv.sentAt = todayLocal();
    inv.sentTo = sv(to);
    await db.put('invoices', inv);
    if (to && inv.customerSnapshot && !sv(inv.customerSnapshot.email)) {
        inv.customerSnapshot.email = sv(to);
        await db.put('invoices', inv);
        const cust = state.customers.find((c) => c.id === inv.customerId);
        if (cust && !sv(cust.email)) { cust.email = sv(to); await db.put('customers', cust); }
    }
    emit();
}
function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
