/* ---------------------------------------------------------------------------
 * Přehled faktur: souhrn, filtry, seznam po rocích (akordeon).
 * Filtry se překreslují zvlášť od seznamu, aby neztrácely fokus.
 * ------------------------------------------------------------------------- */
import * as store from '../store.js';
import { esc, sv, fmtCZK, fmtDate, debounce, todayStr } from '../util.js';
import { invoiceTotals } from '../invoice.js';
import { icon } from '../icons.js';
import { confirmDialog, toast, formDialog } from '../ui.js';
import { invoiceHtml, printInvoices } from '../print.js';
import { deadlines, deadlinesIcs } from '../deadlines.js';
import { receipts } from './taxes.js';
import { openModal } from '../ui.js';
import { todoItems, toggleTodo } from '../todo.js';
import { pausCheck, MONTHS as PD_MONTHS } from '../pausal.js';

/** Vybrané faktury pro hromadné akce (id). Drží se jen v paměti. */
const selected = new Set();

const STATUS_LABEL = {
    paid: 'Zaplaceno',
    overdue: 'Po splatnosti',
    partial: 'Částečně uhrazeno',
    open: 'Nezaplaceno',
};

function matches(invoice, filters, search) {
    const year = sv(invoice.issueDate).slice(0, 4);
    const month = sv(invoice.issueDate).slice(5, 7);
    if (filters.year !== 'all' && year !== filters.year) return false;
    if (filters.month !== 'all' && month !== filters.month) return false;

    const status = store.invoiceStatus(invoice);
    if (filters.status === 'paid' && status !== 'paid') return false;
    if (filters.status === 'open' && !(status === 'open' || status === 'partial')) return false;
    if (filters.status === 'overdue' && status !== 'overdue') return false;
    if (filters.status === 'unpaid' && !(status === 'open' || status === 'partial' || status === 'overdue')) return false;

    if (search) {
        const q = search.toLowerCase();
        const customer = sv(invoice.customerSnapshot && invoice.customerSnapshot.name);
        const payable = invoiceTotals(invoice).payable;
        const haystack = [
            sv(invoice.number), customer,
            fmtCZK(payable), String(payable),
            sv(invoice.issueDate), sv(invoice.note),
        ].join(' ').toLowerCase();
        // Toleruje i jiný zápis čísla: „16800" najde „16 800,00" (tisíce odděluje
        // pevná mezera), „16 800" i „16800,00" samozřejmě taky.
        const compact = (s) => s.replace(/[\s\u00a0]/g, '');
        if (!haystack.includes(q) && !compact(haystack).includes(compact(q))) return false;
    }
    return true;
}

/** Výseč koláče, podle které se filtruje seznam (jméno odběratele nebo OTHER). */
let custFilter = null;
const OTHER = '\u0000ostatni';
/** Koláč se rozbalí animací jen při prvním vykreslení přehledu, ne při každém filtrování. */
let animateNext = false;
/** Faktura zobrazená v pravém náhledu. */
let previewId = null;
let lastPreviewHtml = '';
/** Pevné pořadí barev výsečí (top 5 odběratelů) + šedá pro „Ostatní“. */
const SLICE_COLORS = ['#1e8ce0', '#3a3d42', '#9fd0f5', '#0b5ea8', '#c3c7cc'];
const OTHER_COLOR = '#e3e6ea';
/** Celé koruny pro souhrnná čísla nahoře (v seznamu zůstávají haléře). */
const kc = (v) => Math.round(Number(v) || 0).toLocaleString('cs-CZ') + '\u00a0Kč';
const MONTHS = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];

export function renderOverview(host) {
    const invoices = store.companyInvoices();
    const years = [...new Set(invoices.map((i) => sv(i.issueDate).slice(0, 4)))].sort().reverse();
    const months = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
    const f = store.state.filters;
    animateNext = true;

    host.innerHTML =
        '<div class="ov-head">' +
        '<div class="ov-head-text"><div class="muted" id="ov-sub"></div><h1 class="ov-title">Obrat <span id="ov-total"></span></h1></div>' +
        '<label class="ov-year"><span class="sr-only">Účetní období</span><select data-filter="year" title="Účetní období">' +
        '<option value="all"' + (f.year === 'all' ? ' selected' : '') + '>Všechny roky</option>' +
        years.map((y) => '<option value="' + y + '"' + (f.year === y ? ' selected' : '') + '>' + y + '</option>').join('') +
        '</select></label>' +
        '<button class="btn" data-ov-archive title="Vytiskne všechny faktury vybraného roku najednou – v tiskovém okně zvolte Uložit jako PDF">' + icon('printer') + ' Archiv PDF</button>' +
        '</div>' +

        '<section class="ov-hero" id="overview-stats"></section>' +
        nextHtml() +

        '<div class="ov-split">' +
        '<section class="ov-list" aria-label="Seznam faktur">' +
        '<div class="ov-toolbar">' +
        '<label class="ov-search"><span class="sr-only">Hledat</span><input type="search" data-search value="' + esc(store.state.search) + '"' +
        ' placeholder="Hledat číslo, odběratele, částku, poznámku…"></label>' +
        '<label><span class="sr-only">Stav úhrady</span><select data-filter="status" title="Stav úhrady">' +
        [['all', 'Všechny stavy'], ['unpaid', 'Nezaplacené vč. po splatnosti'], ['open', 'Nezaplacené ve splatnosti'], ['paid', 'Zaplacené'], ['overdue', 'Po splatnosti']]
            .map(([v, l]) => '<option value="' + v + '"' + (f.status === v ? ' selected' : '') + '>' + l + '</option>').join('') +
        '</select></label>' +
        '<label><span class="sr-only">Měsíc vystavení</span><select data-filter="month" title="Měsíc vystavení">' +
        '<option value="all"' + (f.month === 'all' ? ' selected' : '') + '>Všechny měsíce</option>' +
        months.map((m, i) => '<option value="' + m + '"' + (f.month === m ? ' selected' : '') + '>' + MONTHS[i] + ' (/' + m + ')</option>').join('') +
        '</select></label>' +
        '<button class="btn" data-action="clear-filters" data-clear-cust>Zrušit filtry</button>' +
        '</div>' +
        '<div id="overview-list"></div>' +
        '</section>' +
        '<section class="ov-preview" id="ov-preview" aria-label="Náhled faktury"></section>' +
        '</div>';

    lastPreviewHtml = '';
    renderOverviewList(host);
}

/* --------------------- termíny a hlídač obratu -------------------------- */

const LIMITS = [
    { v: 1000000, label: '1 mil. – 1. pásmo paušální daně (obecně)' },
    { v: 1500000, label: '1,5 mil. – 1. pásmo paušální daně při 60% paušálu' },
    { v: 2000000, label: '2 mil. – limit pro registraci k DPH' },
];

/**
 * Jedna karta „Co mě čeká“: upozornění, termíny a úkoly v jednom seznamu
 * podle data (nejbližší 4, zbytek po rozbalení) a dole stručně hlídač obratu.
 */
function nextHtml() {
    const today = todayStr();
    const year = today.slice(0, 4);
    const days = (d) => Math.round((new Date(d + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000);
    const when = (n) => n < 0 ? 'po termínu' : n === 0 ? 'dnes' : n === 1 ? 'zítra' : 'za ' + n + (n < 5 ? ' dny' : ' dní');
    const { items } = todoItems();
    const todos = items.filter((i) => !i.done);
    const todoDates = new Set(todos.map((i) => i.due).filter(Boolean));
    const dls = deadlines(today, 3, store.state.settings.taxRegime, store.advanceDay()).filter((d) => !todoDates.has(d.date));
    const rows = [
        ...todos.map((i) => ({ date: i.due || '', todo: i })),
        ...dls.map((d) => ({ date: d.date, dl: d })),
    ].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
    const row = (r) => {
        const n = r.date ? days(r.date) : null;
        const cls = n !== null && n <= 3 ? ' soon' : '';
        const date = r.date ? '<span class="dl-date"><strong>' + esc(fmtDate(r.date)) + '</strong><span class="muted small">' + when(n) + '</span></span>' : '<span class="dl-date"><span class="muted small">kdykoli</span></span>';
        if (r.dl) return '<li class="' + cls + '">' + date + '<span class="dl-text">' + esc(r.dl.title) + '<span class="muted small">' + esc(r.dl.note) + '</span></span></li>';
        const i = r.todo;
        return '<li class="' + cls + '">' + date + '<label class="dl-text nx-todo"><input type="checkbox" data-todo="' + esc(i.id) + '"' +
            (i.auto !== undefined ? ' disabled title="Odškrtne se samo, až to aplikace pozná z dat"' : ' title="Hotovo"') + '><span>' + esc(i.text) + '</span></label>' +
            (i.go ? '<button class="link-btn" data-action="go" data-view="' + i.go + '">otevřít</button>' : '') +
            (i.action ? '<button class="link-btn" data-action="' + i.action + '">zálohovat</button>' : '') + '</li>';
    };
    const first = rows.slice(0, 4), rest = rows.slice(4);
    const invoiced = store.companyInvoices().filter((i) => sv(i.issueDate).startsWith(year) && !sv(i.kind).includes('proforma'))
        .reduce((s, i) => s + invoiceTotals(i).payable, 0);
    const received = receipts().filter((r) => r.date.startsWith(year)).reduce((s, r) => s + r.amount, 0);
    const mini = (label, value, limit) => {
        const pct = Math.min(100, value / limit * 100);
        const lvl = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
        return '<div class="meter ' + lvl + '"><div class="meter-top"><span>' + esc(label) + '</span><strong>' + kc(value) + ' <span class="muted small">/ ' + kc(limit) + '</span></strong></div>' +
            '<div class="meter-track" role="img" aria-label="' + esc(label + ': ' + Math.round(pct) + ' %') + '"><div class="meter-fill" style="width:' + pct.toFixed(1) + '%"></div></div></div>';
    };
    return '<section class="ov-card ov-next"><div class="ov-card-head"><h2 class="ov-card-title">Co mě čeká</h2>' +
        '<button class="btn small" data-ov-ics-help title="Propojit termíny s Apple nebo Google kalendářem">' + icon('download') + ' Do kalendáře</button></div>' +
        pausAlertHtml() +
        '<ul class="dl-list">' + first.map(row).join('') + '</ul>' +
        (rest.length ? '<details class="nx-more"><summary>Zobrazit další (' + rest.length + ')</summary><ul class="dl-list">' + rest.map(row).join('') + '</ul></details>' : '') +
        '<div class="nx-meters">' +
        mini('Obrat ' + year + ' – limit DPH', invoiced, 2000000) +
        mini('Příjmy ' + year + ' – limit 1. pásma', received, 1500000) +
        '</div></section>';
}

function watchHtml() {
    const today = new Date().toISOString().slice(0, 10);
    const year = today.slice(0, 4);
    const list = deadlines(today, 3, store.state.settings.taxRegime, store.advanceDay()).slice(0, 5);
    const days = (d) => Math.round((new Date(d + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86400000);
    const when = (n) => n === 0 ? 'dnes' : n === 1 ? 'zítra' : 'za ' + n + ' dní';
    const invoiced = store.companyInvoices().filter((i) => sv(i.issueDate).startsWith(year) && !sv(i.kind).includes('proforma'))
        .reduce((s, i) => s + invoiceTotals(i).payable, 0);
    const received = receipts().filter((r) => r.date.startsWith(year)).reduce((s, r) => s + r.amount, 0);
    const bar = (label, value, limit, sub) => {
        const pct = Math.min(100, value / limit * 100);
        const lvl = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
        return '<div class="meter ' + lvl + '"><div class="meter-top"><span>' + esc(label) + '</span><strong>' + kc(value) + '</strong></div>' +
            '<div class="meter-track" role="img" aria-label="' + esc(label + ': ' + Math.round(pct) + ' % z ' + kc(limit)) + '"><div class="meter-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
            '<div class="meter-sub muted small">' + esc(sub) + ' · ' + Math.round(pct) + ' %</div></div>';
    };
    return '<section class="ov-watch">' +
        '<div class="ov-card"><div class="ov-card-head"><h2 class="ov-card-title">Nejbližší termíny</h2>' +
        '<button class="btn small" data-ov-ics-help title="Propojit termíny s Apple nebo Google kalendářem">' + icon('download') + ' Do kalendáře</button></div>' +
        '<ul class="dl-list">' + list.map((d) => {
            const n = days(d.date);
            return '<li class="' + (n <= 3 ? 'soon' : '') + '"><span class="dl-date"><strong>' + esc(fmtDate(d.date)) + '</strong><span class="muted small">' + when(n) + '</span></span>' +
                '<span class="dl-text">' + esc(d.title) + '<span class="muted small">' + esc(d.note) + '</span></span></li>';
        }).join('') + '</ul>' +
        '<p class="muted small" style="margin:8px 0 0"><button class="link-btn" data-ov-ics-help>Připomínky v Apple / Google kalendáři</button> · <button class="link-btn" data-ov-ics>stáhnout soubor .ics</button></p></div>' +
        '<div class="ov-card"><h2 class="ov-card-title">Hlídač obratu ' + esc(year) + '</h2>' +
        bar('Vystavené faktury', invoiced, 2000000, 'limit DPH 2 000 000 Kč za rok') +
        bar('Přijaté platby (příjmy)', received, 1500000, '1. pásmo paušální daně při 60% paušálu: 1 500 000 Kč') +
        '<p class="muted small" style="margin:10px 0 0">Pozor: i bez překročení limitu se plátcem / identifikovanou osobou stanete, když nakoupíte službu od firmy z EU (reklama, software, hosting).</p></div>' +
        '</section>';
}

function icsDownload() {
    const today = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([deadlinesIcs(today, store.state.settings.taxRegime, 13, 'Fakturky – termíny', store.advanceDay())], { type: 'text/calendar' }));
    a.download = 'fakturky-terminy.ics';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function icsHelp() {
    const pd = store.advanceDay();
    const reg = store.state.settings.taxRegime || 'pausal';
    const file = reg === 'pausalni-dan' ? 'kalendar/terminy-pausalni-dan.ics' : reg.startsWith('pausalni-dan-') ? 'kalendar/terminy-' + reg + '.ics' : pd === 28 ? 'kalendar/terminy.ics' : pd === 0 ? 'kalendar/terminy-zakonne.ics' : null;
    const url = file ? new URL(file, document.baseURI).href : '';
    const webcal = url.replace(/^https?:/, 'webcal:');
    openModal({
        title: 'Připomínky termínů v kalendáři',
        size: 'wide',
        bodyHtml:
            '<p>Fakturky běží jen ve vašem prohlížeči, samy upozornění neposílají. Termíny (zálohy, přiznání, přehledy, doplatky) proto ' +
            'odebírá váš kalendář – obsahují jen obecné zákonné lhůty, žádné vaše údaje.</p>' +
            '<h4>Apple Kalendář (iPhone, Mac) – doporučeno, aktualizuje se samo</h4>' +
            (file
                ? '<p><strong>Na iPhonu:</strong> klepněte na <a href="' + esc(webcal) + '">Odebírat kalendář</a> a potvrďte. ' +
                  'Nebo ručně: <strong>Nastavení → Aplikace → Kalendář → Účty → Přidat účet → Jiný → Přidat odebíraný kalendář</strong> a vložte adresu níže.</p>' +
                  '<p><strong>Na Macu:</strong> v Kalendáři <strong>Soubor → Nový odebíraný kalendář…</strong>, vložte adresu, ' +
                  'jako umístění zvolte <strong>iCloud</strong> (pak ho uvidíte i na iPhonu) a nechte <strong>odškrtnuté „Odstranit upozornění“</strong>.</p>' +
                  '<div class="input-row"><input readonly data-ics-url value="' + esc(url) + '"><button type="button" class="btn" data-ics-copy>Zkopírovat</button></div>'
                : '<p>Odebíraný kalendář je připravený pro platbu záloh 28. dne nebo pro zákonné termíny. Pro váš den platby (' + pd + '.) si stáhněte soubor ' +
                  '<button class="link-btn" data-ov-ics>fakturky-terminy.ics</button> a otevřete ho v Kalendáři (neaktualizuje se sám – jednou za rok ho stáhněte znovu).</p>') +
            '<p class="muted small">Každá událost má upozornění 3 dny předem v 9:00 a v den termínu v 9:00. Apple Kalendář posílá upozornění na iPhone/Mac, ne e-mailem.</p>' +
            '<h4>Google Kalendář (i e-mailem)</h4><ol>' +
            (file ? '<li>Google Kalendář na počítači → vlevo <strong>Další kalendáře → + → Přihlásit se k odběru kalendáře podle adresy URL</strong> a vložte adresu výše.</li>' : '<li>Google Kalendář → <strong>Nastavení → Import a export → Import</strong> staženého souboru.</li>') +
            '<li>V nastavení přidaného kalendáře → <strong>Oznámení pro celodenní události</strong> → přidejte <strong>E-mail</strong>, např. 3 dny předem v 9:00.</li></ol>' +
            '<p class="muted small">Odebíraný kalendář si Google obnovuje sám, jen s několikahodinovým zpožděním.</p>',
        buttons: [{ label: 'Zavřít', value: null }],
        onMount: ({ body }) => {
            body.querySelector('[data-ov-ics]')?.addEventListener('click', icsDownload);
            body.querySelector('[data-ics-copy]')?.addEventListener('click', () =>
                navigator.clipboard.writeText(url).then(() => toast('Adresa zkopírována.', 'ok')));
        },
    });
}

/** Skupiny pro koláč: top 5 odběratelů podle obratu + „Ostatní“. */
function customerGroups(list) {
    const map = new Map();
    for (const inv of list) {
        const name = sv(inv.customerSnapshot && inv.customerSnapshot.name) || 'Bez odběratele';
        map.set(name, (map.get(name) || 0) + invoiceTotals(inv).payable);
    }
    const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 5).map(([name, v], i) => ({ key: name, label: name, v, color: SLICE_COLORS[i] }));
    const rest = sorted.slice(5);
    if (rest.length) top.push({ key: OTHER, label: 'Ostatní (' + rest.length + ')', v: rest.reduce((s, r) => s + r[1], 0), color: OTHER_COLOR, others: new Set(rest.map((r) => r[0])) });
    return top;
}

function custOf(inv) { return sv(inv.customerSnapshot && inv.customerSnapshot.name) || 'Bez odběratele'; }

function donutHtml(groups, total, animate) {
    const R = 80, C = 2 * Math.PI * R;
    let cum = 0;
    const segs = groups.map((g, i) => {
        const frac = total > 0 ? g.v / total : 0;
        const len = Math.max(frac * C - (groups.length > 1 ? 3 : 0), 0.5);
        const sel = custFilter === g.key;
        const html = '<circle class="seg' + (animate ? ' anim' : '') + (sel ? ' sel' : '') + '" cx="100" cy="100" r="' + R + '"' +
            ' stroke="' + g.color + '" stroke-dasharray="' + len.toFixed(2) + ' ' + C.toFixed(2) + '" stroke-dashoffset="' + (-cum * C).toFixed(2) + '"' +
            ' style="--len:' + len.toFixed(2) + ';animation-delay:' + (i * 0.12) + 's" data-slice="' + i + '">' +
            '<title>' + esc(g.label) + ': ' + kc(g.v) + ' (' + Math.round(frac * 100) + ' %)</title></circle>';
        cum += frac;
        return html;
    }).join('');
    const legend = groups.map((g, i) => {
        const pct = total > 0 ? Math.round(g.v / total * 100) : 0;
        return '<li><button class="leg' + (custFilter === g.key ? ' sel' : '') + '" data-slice="' + i + '" aria-pressed="' + (custFilter === g.key) + '">' +
            '<span class="sw" style="background:' + g.color + '"></span><span class="nm">' + esc(g.label) + '</span>' +
            '<span class="pc">' + pct + ' %</span><strong class="am">' + kc(g.v) + '</strong></button></li>';
    }).join('');
    const focus = groups.find((g) => g.key === custFilter);
    return '<div class="ov-card ov-donut">' +
        '<h2 class="ov-card-title">Obrat podle odběratelů</h2>' +
        (groups.length
            ? '<div class="donut-wrap"><div class="donut">' +
              '<svg viewBox="0 0 200 200" role="img" aria-label="Koláčový graf obratu podle odběratelů"><g transform="rotate(-90 100 100)">' +
              '<circle cx="100" cy="100" r="80" class="donut-track"></circle>' + segs + '</g></svg>' +
              '<div class="donut-center" aria-live="polite"><span class="dc-k" data-dc-k>' + esc(focus ? focus.label : 'Celkem') + '</span>' +
              '<strong class="dc-v" data-dc-v>' + kc(focus ? focus.v : total) + '</strong>' +
              '<span class="dc-s" data-dc-s>' + (focus ? Math.round(focus.v / total * 100) + ' % obratu' : groups.length + (groups.length === 1 ? ' odběratel' : ' skupin')) + '</span></div>' +
              '</div><ul class="legend">' + legend + '</ul></div>' +
              '<p class="muted small ov-hint">Klikněte na výseč nebo jméno – seznam níže ukáže jen faktury toho odběratele.</p>'
            : '<div class="empty">Zatím žádný obrat.</div>') +
        '</div>';
}

function barsHtml(list, yearFilter, animate) {
    let buckets, title;
    if (yearFilter !== 'all') {
        title = 'Obrat po měsících ' + yearFilter;
        buckets = MONTHS.map((l) => ({ l, v: 0 }));
        for (const inv of list) {
            const m = parseInt(sv(inv.issueDate).slice(5, 7), 10) - 1;
            if (m >= 0 && m < 12) buckets[m].v += invoiceTotals(inv).payable;
        }
    } else {
        title = 'Obrat po letech';
        const map = new Map();
        for (const inv of list) {
            const y = sv(inv.issueDate).slice(0, 4);
            map.set(y, (map.get(y) || 0) + invoiceTotals(inv).payable);
        }
        buckets = [...map.keys()].sort().slice(-12).map((y) => ({ l: y, v: map.get(y) }));
    }
    const max = Math.max(0, ...buckets.map((b) => b.v));
    return '<div class="ov-card ov-bars"><h2 class="ov-card-title">' + esc(title) + '</h2>' +
        '<div class="bars" role="img" aria-label="' + esc(title) + '">' +
        buckets.map((b, i) => '<div class="bar-col" title="' + esc(b.l + ': ' + kc(b.v)) + '">' +
            '<span class="bar-tip">' + kc(b.v) + '</span>' +
            '<div class="bar' + (animate ? ' anim' : '') + '" style="height:' + (b.v && max ? Math.max(b.v / max * 100, 3) : 0).toFixed(1) + '%;animation-delay:' + (i * 0.04) + 's"></div></div>').join('') +
        '</div><div class="bar-labels">' + buckets.map((b) => '<span>' + esc(b.l) + '</span>').join('') + '</div></div>';
}

export function renderOverviewList(host) {
    const statsHost = host.querySelector('#overview-stats');
    const listHost = host.querySelector('#overview-list');
    if (!statsHost || !listHost) return;

    const invoices = store.companyInvoices();
    const base = invoices.filter((i) => matches(i, store.state.filters, store.state.search));
    const sum = (list) => list.reduce((s, i) => s + invoiceTotals(i).payable, 0);
    const groups = customerGroups(base);
    if (custFilter && !groups.some((g) => g.key === custFilter)) custFilter = null;
    const cg = groups.find((g) => g.key === custFilter);
    const filtered = cg ? base.filter((i) => (cg.others ? cg.others.has(custOf(i)) : custOf(i) === cg.key)) : base;

    const paid = filtered.filter((i) => store.invoiceStatus(i) === 'paid');
    const overdue = filtered.filter((i) => store.invoiceStatus(i) === 'overdue');
    const unpaidSum = filtered.reduce((s, i) => s + Math.max(store.remainingOf(i), 0), 0);
    const total = sum(base);
    const yr = store.state.filters.year;

    const sub = host.querySelector('#ov-sub');
    const tot = host.querySelector('#ov-total');
    if (sub) sub.textContent = (yr === 'all' ? 'Všechny roky' : 'Rok ' + yr) + ' · ' + base.length + ' ' + plural(base.length, 'faktura', 'faktury', 'faktur');
    if (tot) tot.textContent = kc(total);

    const animate = animateNext;
    animateNext = false;
    statsHost.innerHTML =
        donutHtml(groups, total, animate) +
        barsHtml(base, yr, animate) +
        '<div class="ov-kpis">' +
        stat('Zaplaceno', kc(sum(paid)), 'ok') +
        stat('Nezaplaceno', kc(unpaidSum), unpaidSum > 0.005 ? 'warn' : '', unpaidSum > 0.005 ? 'unpaid' : '') +
        stat('Po splatnosti' + (overdue.length ? ' (' + overdue.length + '×)' : ''), kc(sum(overdue)), overdue.length ? 'danger' : '', overdue.length ? 'overdue' : '') +
        stat('Průměrná faktura', filtered.length ? kc(sum(filtered) / filtered.length) : '—') +
        '</div>';
    bindDonut(statsHost, groups, total);

    const byYear = new Map();
    for (const invoice of filtered) {
        const year = sv(invoice.issueDate).slice(0, 4);
        if (!byYear.has(year)) byYear.set(year, []);
        byYear.get(year).push(invoice);
    }
    const listYears = [...byYear.keys()].sort().reverse();
    const chip = cg
        ? '<div class="cust-chip">Jen odběratel: <strong>' + esc(cg.label) + '</strong>' +
          '<button class="btn small" data-cust-clear>Zrušit ✕</button></div>'
        : '';

    if (!listYears.length) {
        listHost.innerHTML = chip + '<div class="empty">' +
            (invoices.length
                ? 'Žádné faktury neodpovídají filtru.'
                : 'Zatím žádné faktury. Začněte tlačítkem „+ Nová faktura“ (nebo si v Nastavení nahrajte ukázková data).') +
            '</div>';
        renderPreview(host, []);
        return;
    }

    const existing = new Set(invoices.map((i) => i.id));
    for (const id of [...selected]) if (!existing.has(id)) selected.delete(id);

    listHost.innerHTML = chip + bulkBar() + listYears.map((year) => {
        const list = byYear.get(year).slice().sort((a, b) => sv(b.issueDate).localeCompare(sv(a.issueDate)));
        // selectedYear: undefined = první ročník otevřený, null = vše sbaleno
        const openYear = store.state.selectedYear === undefined ? listYears[0] : store.state.selectedYear;
        const isOpen = store.state.filters.year === year || listYears.length === 1 ? true : year === openYear;
        return '<div class="acc-year">' +
            '<button class="acc-head' + (isOpen ? ' open' : '') + '" data-action="toggle-year" data-year="' + esc(year) + '"' +
            (isOpen ? ' data-open="1"' : '') + '>' +
            '<span class="chev">' + (isOpen ? '▾' : '▸') + '</span>' +
            '<span class="year">' + esc(year) + '</span>' +
            '<span class="muted">' + list.length + '× · ' + fmtCZK(sum(list)) + ' Kč</span>' +
            '</button>' +
            (isOpen ? invoiceTable(list) : '') +
            '</div>';
    }).join('');
    renderPreview(host, filtered);
}

/** Pravý panel: nástroje a náhled vybrané faktury (stejná šablona jako tisk). */
function renderPreview(host, list) {
    const pane = host.querySelector('#ov-preview');
    if (!pane) return;
    const sorted = list.slice().sort((a, b) => sv(b.issueDate).localeCompare(sv(a.issueDate)));
    let inv = sorted.find((i) => i.id === previewId);
    if (!inv) { inv = sorted[0]; previewId = inv ? inv.id : null; }
    for (const el of host.querySelectorAll('.inv-row')) el.classList.toggle('current', el.dataset.row === previewId);
    if (!inv) {
        pane.innerHTML = '<div class="empty">Vyberte fakturu ze seznamu.</div>';
        lastPreviewHtml = '';
        return;
    }
    const status = store.invoiceStatus(inv);
    const id = esc(inv.id);
    const html = invoiceHtml(inv, store.companyForInvoice(inv), store.paidAmount(inv.id));
    let tools = pane.querySelector('.pv-tools');
    if (!tools) {
        pane.innerHTML = '<div class="pv-tools"></div><div class="pv-paper"><iframe class="pv-frame" title="Náhled faktury"></iframe></div>';
        tools = pane.querySelector('.pv-tools');
        lastPreviewHtml = '';
    }
    tools.innerHTML =
        '<h2 class="pv-num">' + esc(inv.number || '(koncept)') + (inv.test ? ' <span class="test-tag">ZKUŠEBNÍ</span>' : '') + ' <span class="badge ' + status + '">' + STATUS_LABEL[status] + '</span></h2>' +
        '<div class="pv-actions">' +
        '<button class="btn" data-action="open-invoice" data-id="' + id + '">' + icon('pencil') + ' Upravit</button>' +
        '<button class="btn" data-action="print-invoice" data-id="' + id + '">' + icon('printer') + ' Tisk / PDF</button>' +
        '<button class="btn" data-action="email-invoice" data-id="' + id + '" title="' + (inv.sentAt ? 'Odesláno ' + esc(fmtDate(inv.sentAt)) : 'Odeslat e-mailem') + '">' + icon('envelope') + (inv.sentAt ? ' Odesláno ' + esc(fmtDate(inv.sentAt)).slice(0, 6) : ' Odeslat e-mailem') + '</button>' +
        (status === 'paid'
            ? '<button class="btn" data-action="unmark-paid" data-id="' + id + '">' + icon('arrow-counterclockwise') + ' Zrušit úhradu</button>'
            : '<button class="btn dark" data-action="mark-paid" data-id="' + id + '">' + icon('check-lg') + ' Označit jako zaplacené</button>') +
        (status === 'overdue' || status === 'partial'
            ? '<button class="btn" data-ov-remind="' + id + '">' + icon('broadcast') + ' Upomínka</button>' : '') +
        '<button class="btn" data-action="duplicate-invoice" data-id="' + id + '">' + icon('copy') + ' Duplikovat</button>' +
        '<button class="btn del" data-action="delete-invoice" data-id="' + id + '">' + icon('trash') + ' Smazat</button>' +
        '</div>';
    if (html === lastPreviewHtml) return;
    lastPreviewHtml = html;
    const frame = pane.querySelector('.pv-frame');
    const base = new URL('.', document.baseURI).href;
    frame.onload = () => {
        try { frame.style.height = Math.ceil(frame.contentDocument.body.getBoundingClientRect().height) + 'px'; } catch (e) { /* nic */ }
    };
    frame.srcdoc = '<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8"><base href="' + esc(base) + '">' +
        '<link rel="stylesheet" href="css/print.css"><style>html,body{margin:0;background:#fff}body{padding:28px 30px}</style></head><body>' + html + '</body></html>';
}

/** Upomínka k faktuře po splatnosti: text ke zkopírování nebo otevření v e-mailu. */
function reminderDialog(invoiceId) {
    const inv = store.state.invoices.find((i) => i.id === invoiceId);
    if (!inv) return;
    const co = store.companyForInvoice(inv) || {};
    const cust = inv.customerSnapshot || {};
    const remaining = store.remainingOf(inv);
    const days = Math.max(0, Math.round((Date.now() - new Date(sv(inv.dueDate) + 'T12:00:00')) / 86400000));
    const known = store.state.customers.find((c) => (cust.ico && c.ico === cust.ico) || c.name === cust.name);
    const email = sv(cust.email) || sv(known && known.email);
    const subject = 'Upomínka – faktura ' + sv(inv.number);
    const text = 'Dobrý den,\n\n' +
        'dovoluji si upozornit, že faktura č. ' + sv(inv.number) + ' vystavená ' + fmtDate(inv.issueDate) +
        ' byla splatná ' + fmtDate(inv.dueDate) + (days ? ' (' + days + ' dní po splatnosti)' : '') + ' a dosud neevidujeme její úhradu' +
        (remaining < invoiceTotals(inv).payable - 0.005 ? ' v plné výši' : '') + '.\n\n' +
        'Zbývá uhradit: ' + fmtCZK(remaining) + ' Kč\n' +
        'Číslo účtu: ' + sv(co.account) + '\n' +
        'Variabilní symbol: ' + sv(inv.vs) + '\n\n' +
        'Pokud jste již platbu odeslali, považujte prosím tuto zprávu za bezpředmětnou.\n\n' +
        'Děkuji a přeji hezký den\n' + sv(co.name) + (co.phone ? '\n' + sv(co.phone) : '');
    openModal({
        title: subject,
        size: 'wide',
        bodyHtml: '<label class="field"><span>Komu</span><input data-rm-to value="' + esc(email) + '" placeholder="e-mail odběratele"></label>' +
            '<label class="field" style="margin-top:10px"><span>Text upomínky</span><textarea data-rm-text rows="14">' + esc(text) + '</textarea></label>',
        buttons: [
            { label: 'Zkopírovat text', onClick: ({ body }) => {
                navigator.clipboard.writeText(body.querySelector('[data-rm-text]').value).then(() => toast('Zkopírováno.', 'ok'));
                return false;
            } },
            { label: 'Otevřít v e-mailu', variant: 'primary', onClick: ({ body }) => {
                const to = body.querySelector('[data-rm-to]').value.trim();
                location.href = 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent(subject) +
                    '&body=' + encodeURIComponent(body.querySelector('[data-rm-text]').value);
                return null;
            } },
        ],
    });
}

function plural(n, one, few, many) { return n === 1 ? one : n > 1 && n < 5 ? few : many; }

/** Najetí na výseč ukáže její částku uprostřed, kliknutí filtruje seznam. */
function bindDonut(root, groups, total) {
    const k = root.querySelector('[data-dc-k]'), v = root.querySelector('[data-dc-v]'), s = root.querySelector('[data-dc-s]');
    if (!k) return;
    const show = (g) => {
        const f = g || groups.find((x) => x.key === custFilter);
        k.textContent = f ? f.label : 'Celkem';
        v.textContent = kc(f ? f.v : total);
        s.textContent = f ? Math.round(f.v / total * 100) + ' % obratu' : groups.length + (groups.length === 1 ? ' odběratel' : ' skupin');
        for (const el of root.querySelectorAll('[data-slice]')) el.classList.toggle('hot', !!g && groups[el.dataset.slice] === g);
    };
    for (const el of root.querySelectorAll('[data-slice]')) {
        const g = groups[el.dataset.slice];
        el.addEventListener('mouseenter', () => show(g));
        el.addEventListener('focus', () => show(g));
        el.addEventListener('mouseleave', () => show(null));
        el.addEventListener('blur', () => show(null));
    }
}

/**
 * Posune obsah tak, aby byl prvek vidět – ale jen v oblasti #main, ne celou
 * stránku (scrollIntoView by odsunul i horní lištu mimo obrazovku).
 */
function scrollToEl(el) {
    if (!el) return;
    const main = document.getElementById('main');
    const shell = document.querySelector('.shell');
    if (shell) shell.scrollTop = 0;
    if (main && main.scrollHeight > main.clientHeight + 1 && getComputedStyle(main).overflowY !== 'visible') {
        const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - 12;
        main.scrollTo({ top, behavior: 'smooth' });
    } else {
        const bar = document.querySelector('.topbar');
        const top = el.getBoundingClientRect().top + window.scrollY - (bar ? bar.offsetHeight : 0) - 12;
        window.scrollTo({ top, behavior: 'smooth' });
    }
}

/** Kontrola paušální daně: chybějící platby, případně připomínka nejbližší platby. */
function pausAlertHtml() {
    const c = pausCheck();
    if (c.problems.length) {
        return '<div class="pd-alert"><strong>Paušální daň – kontrola plateb:</strong><ul>' + c.problems.slice(0, 5).map((x) => '<li>' + esc(x.text) + '</li>').join('') + (c.problems.length > 5 ? '<li>… a další ' + (c.problems.length - 5) + '</li>' : '') + '</ul>' +
            '<button class="btn small" data-action="go" data-view="taxes">Otevřít Daně</button></div>';
    }
    if (c.next) {
        const days = Math.round((new Date(c.next.due) - new Date(todayStr())) / 86400000);
        if (days <= 7) {
            return '<div class="pd-alert pd-info">Paušální daň za ' + MONTHS[c.next.m - 1] + ': <strong>' + esc(kc(c.next.amount)) + '</strong> musí být na účtu finančního úřadu do <strong>' +
                esc(fmtDate(c.next.due)) + '</strong>' + (days <= 0 ? ' (dnes)' : ' (za ' + days + (days === 1 ? ' den' : days < 5 ? ' dny' : ' dní') + ')') + '.</div>';
        }
    }
    return '';
}

function stat(label, value, kind, filterTo) {
    if (filterTo) {
        const on = store.state.filters.status === filterTo;
        return '<button type="button" class="stat stat-link ' + (kind || '') + (on ? ' on' : '') + '" data-kpi-status="' + filterTo + '" aria-pressed="' + on + '" title="' +
            (on ? 'Zrušit filtr' : 'Zobrazit tyto faktury v seznamu') + '"><div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + '</div>' +
            '<div class="stat-go">' + (on ? '✕ zrušit filtr' : 'zobrazit faktury →') + '</div></button>';
    }
    return '<div class="stat ' + (kind || '') + '"><div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + '</div></div>';
}

function bulkBar() {
    if (!selected.size) return '';
    const n = selected.size;
    const word = n === 1 ? 'faktura' : n < 5 ? 'faktury' : 'faktur';
    return '<div class="bulk-bar">' +
        '<strong>Vybráno: ' + n + ' ' + word + '</strong>' +
        '<span style="flex:1"></span>' +
        '<button class="btn" data-bulk="clear">Zrušit výběr</button>' +
        '<button class="btn" data-bulk="paid">' + icon('check-lg') + ' Označit jako zaplacené</button>' +
        '<button class="btn danger" data-bulk="delete">' + icon('trash') + ' Smazat vybrané</button></div>';
}

function initials(name) {
    const words = sv(name).replace(/[,.]/g, ' ').split(/\s+/).filter((w) => w && !/^(s\.?r\.?o|a\.?s|spol|ing|mgr|bc|z\.?s)$/i.test(w));
    return (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
}

function invoiceTable(list) {
    const allOn = list.length > 0 && list.every((i) => selected.has(i.id));
    return '<div class="inv-rows">' +
        '<div class="inv-rows-head"><label class="inline"><input type="checkbox" data-select-all="' + esc(list.map((i) => i.id).join(',')) + '"' +
        (allOn ? ' checked' : '') + ' title="Vybrat všechny v tomto roce" aria-label="Vybrat všechny"> <span class="muted small">Vybrat vše</span></label></div>' +
        list.map((invoice) => {
            const t = invoiceTotals(invoice);
            const paid = store.paidAmount(invoice.id);
            const status = store.invoiceStatus(invoice);
            const customer = sv(invoice.customerSnapshot && invoice.customerSnapshot.name);
            const id = esc(invoice.id);
            return '<div class="inv-row' + (selected.has(invoice.id) ? ' selected' : '') + (invoice.id === previewId ? ' current' : '') + '" data-row="' + id + '">' +
                '<input type="checkbox" data-select="' + id + '"' + (selected.has(invoice.id) ? ' checked' : '') +
                ' aria-label="Vybrat fakturu ' + esc(invoice.number || '') + '">' +
                '<button class="inv-pick" data-preview="' + id + '" aria-label="Zobrazit fakturu ' + esc(invoice.number || '') + '">' +
                '<span class="avatar" aria-hidden="true">' + esc(initials(customer)) + '</span>' +
                '<span class="inv-main"><span class="inv-line"><strong class="inv-title">' + esc(customer || '—') + '</strong>' +
                '<strong class="inv-amt">' + fmtCZK(t.payable) + ' Kč</strong></span>' +
                '<span class="inv-line inv-meta"><span><span class="inv-num">' + esc(invoice.number || '(koncept)') + '</span>' + (invoice.test ? ' <span class="test-tag">ZKUŠEBNÍ</span>' : '') + ' · ' + esc(fmtDate(invoice.issueDate)) + '</span>' +
                '<span class="st-' + status + '">' + (status === 'partial' ? 'Uhrazeno ' + fmtCZK(paid) + ' Kč' : STATUS_LABEL[status]) + '</span></span></span>' +
                '</button></div>';
        }).join('') + '</div>';
}

/* --------------------------- obsluha ------------------------------------ */

export function bindOverview(host) {
    if (host.dataset.overviewBound) return;
    host.dataset.overviewBound = '1';

    host.addEventListener('change', (e) => {
        if (e.target.matches('[data-todo]')) { toggleTodo(e.target.dataset.todo, e.target.checked).then(() => renderOverview(host)); return; }
        const t = e.target;
        if (t.dataset.select !== undefined || t.dataset.selectAll !== undefined) {
            const ids = t.dataset.select !== undefined ? [t.dataset.select] : t.dataset.selectAll.split(',').filter(Boolean);
            for (const id of ids) { if (t.checked) selected.add(id); else selected.delete(id); }
            renderOverviewList(host);
            return;
        }
        const filter = e.target.dataset.filter;
        if (!filter) return;
        store.state.filters[filter] = e.target.value;
        if (filter === 'year') {
            store.state.selectedYear = e.target.value === 'all' ? null : e.target.value;
        }
        renderOverviewList(host);
    });

    host.addEventListener('click', async (e) => {
        const kpi = e.target.closest('[data-kpi-status]');
        if (kpi) {
            const st = kpi.dataset.kpiStatus;
            store.state.filters.status = store.state.filters.status === st ? 'all' : st;
            const sel = host.querySelector('[data-filter="status"]');
            if (sel) sel.value = store.state.filters.status;
            renderOverviewList(host);
            if (store.state.filters.status !== 'all') {
                // první faktura do náhledu a seznam do zorného pole
                const phone = window.matchMedia('(max-width: 700px)').matches;
                const first = host.querySelector('#overview-list [data-preview]');
                if (first && !phone) first.click();
                // na telefonu neposouváme (lišta by zmizela z obrazovky), jen dáme vědět
                if (window.matchMedia('(max-width: 700px)').matches) {
                    toast('Faktury jsou vyfiltrované v seznamu níže (' + host.querySelectorAll('#overview-list .inv-row').length + ').', 'info');
                } else scrollToEl(host.querySelector('.ov-split'));
            }
            return;
        }
        const hide = e.target.closest('[data-todo-hide]');
        if (hide) { await store.setSetting('todoHidden', +hide.dataset.todoHide); renderOverview(host); toast('Seznam skrytý – vrátíte ho v Nastavení → Aplikace.', 'info'); return; }
        if (e.target.closest('[data-ov-ics]')) { icsDownload(); return; }
        if (e.target.closest('[data-ov-ics-help]')) { icsHelp(); return; }
        if (e.target.closest('[data-ov-archive]')) {
            const list = store.companyInvoices().filter((i) => matches(i, store.state.filters, store.state.search))
                .sort((a, b) => sv(a.issueDate).localeCompare(sv(b.issueDate)));
            if (!list.length) { toast('Žádné faktury k tisku.', 'info'); return; }
            const yr = store.state.filters.year;
            if (!await confirmDialog({ title: 'Archiv PDF – ' + list.length + ' faktur', okLabel: 'Otevřít tisk',
                body: 'Vytisknou se všechny faktury ' + (yr === 'all' ? 'ze všech let' : 'roku ' + yr) + ', které odpovídají filtrům (každá na samostatné stránce). V tiskovém okně zvolte „Uložit jako PDF“.' })) return;
            printInvoices(list, 'faktury-' + (yr === 'all' ? 'vse' : yr));
            const years = new Set(list.map((i) => sv(i.issueDate).slice(0, 4)));
            const done = new Set(store.state.settings.archivedYears || []);
            for (const y of years) done.add(y);
            await store.setSetting('archivedYears', [...done]);
            return;
        }
        if (e.target.closest('[data-ov-remind]')) { reminderDialog(e.target.closest('[data-ov-remind]').dataset.ovRemind); return; }
        const pick = e.target.closest('[data-preview]');
        if (pick) {
            previewId = pick.dataset.preview;
            const invoices = store.companyInvoices().filter((i) => i.id === previewId);
            renderPreview(host, invoices);
            const pane = host.querySelector('#ov-preview');
            if (pane && window.matchMedia('(max-width: 1000px)').matches) scrollToEl(pane);
            return;
        }
        const slice = e.target.closest('[data-slice]');
        if (slice && host.querySelector('#overview-stats')) {
            const groups = customerGroups(store.companyInvoices().filter((i) => matches(i, store.state.filters, store.state.search)));
            const g = groups[slice.dataset.slice];
            custFilter = g && custFilter !== g.key ? g.key : null;
            renderOverviewList(host);
            return;
        }
        if (e.target.closest('[data-cust-clear]') || e.target.closest('[data-clear-cust]')) {
            custFilter = null;
            if (e.target.closest('[data-cust-clear]')) { renderOverviewList(host); return; }
        }
        const btn = e.target.closest('[data-bulk]');
        if (!btn) return;
        if (btn.dataset.bulk === 'clear') { selected.clear(); renderOverviewList(host); return; }
        if (btn.dataset.bulk === 'paid') {
            const open = store.state.invoices.filter((i) => selected.has(i.id) && store.remainingOf(i) > 0.005);
            if (!open.length) { toast('Vybrané faktury už jsou zaplacené.', 'info'); return; }
            const v = await formDialog({
                title: 'Označit ' + open.length + ' faktur jako zaplacené',
                fields: [{ key: 'mode', label: 'Datum úhrady', type: 'select', options: [
                    { value: 'due', label: 'Podle data splatnosti každé faktury (doporučeno)' },
                    { value: 'issue', label: 'Podle data vystavení každé faktury' },
                    { value: 'fixed', label: 'Jedno datum pro všechny' },
                ] }, { key: 'date', label: 'Datum (jen pro „Jedno datum“)', type: 'date' }],
                values: { mode: 'due', date: new Date().toISOString().slice(0, 10) },
                okLabel: 'Označit',
                validate: (x) => (x.mode === 'fixed' && !x.date ? 'Zadejte datum.' : null),
            });
            if (!v) return;
            for (const inv of open) {
                const date = v.mode === 'fixed' ? v.date : v.mode === 'issue' ? (inv.issueDate || store.suggestedPaidDate(inv)) : store.suggestedPaidDate(inv);
                await store.markInvoicePaid(inv.id, date);
            }
            selected.clear();
            toast('Označeno jako zaplacené: ' + open.length + '.', 'ok');
            return;
        }
        const ids = [...selected];
        const list = store.state.invoices.filter((i) => ids.includes(i.id));
        if (!list.length) return;
        const paidCount = list.filter((i) => store.paidAmount(i.id) > 0).length;
        const names = list.slice(0, 8).map((i) => i.number || '(koncept)').join(', ') + (list.length > 8 ? ' a další' : '');
        if (!await confirmDialog({
            title: list.length === 1 ? 'Smazat vybranou fakturu?' : 'Smazat vybrané faktury (' + list.length + ')?',
            body: 'Trvale se odstraní: ' + names + '.' +
                (paidCount ? ' ' + paidCount + ' z nich má přiřazenou platbu – platby zůstanou v Bance jako nespárované.' : '') +
                ' Smazání nejde vrátit.',
            okLabel: 'Smazat ' + list.length, danger: true,
        })) return;
        await store.deleteInvoices(list.map((i) => i.id));
        selected.clear();
        toast('Smazáno faktur: ' + list.length + '.', 'ok');
    });

    const search = debounce(() => renderOverviewList(host), 250);
    host.addEventListener('input', (e) => {
        if (e.target.dataset.search === undefined) return;
        store.state.search = e.target.value;
        search();
    });
}
