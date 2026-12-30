/**
 * Paušální daň: měsíční platby, jejich kontrola podle výpisů a upozornění.
 * Bez závislosti na views – používá ji stránka Daně, přehled i horní lišta.
 */
import * as store from './store.js';
import { nextWorkday } from './deadlines.js';
import { sv, num, todayStr } from './util.js';

/* Měsíční částky pásem (Finanční správa). 2026 po snížení zákonem 90/2026 Sb. */
const AMOUNTS = {
    2025: { 1: 8716, 2: 16745, 3: 27139 },
    2026: { 1: 9162, 2: 16745, 3: 27139 },
    2027: { 1: 9661, 2: 16745, 3: 27139 },
};
const lastYear = Math.max(...Object.keys(AMOUNTS).map(Number));

export const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

/** Platí se v roce y paušální daň? (podle volby na stránce Daně) */
export function isPausYear(y) {
    const r = sv(store.state.settings.taxRegime || 'pausal');
    if (r === 'pausalni-dan') return true;
    const m = r.match(/^pausalni-dan-(\d{4})$/);
    return !!m && +y >= +m[1];
}

export function pausBand(y) {
    return +((store.state.settings.pausalBandByYear || {})[y]) || 1;
}

export function pausAmount(y, band = pausBand(y)) {
    const own = num((store.state.settings.pausalAmounts || {})[y + '-' + band]);
    if (own) return own;
    return (AMOUNTS[y] || AMOUNTS[lastYear])[band];
}

/** Termín platby za měsíc m (1–12): 20. den, posunutý na pracovní den. */
export function pausDue(y, m) {
    return iso(nextWorkday(new Date(+y, m - 1, 20)));
}

/**
 * Platby po měsících. Platba do 20. dne patří k danému měsíci; po 20. dni
 * k dalšímu měsíci (zaplaceno předem), pokud ten už vlastní platbu nemá.
 */
export function pausMonths(y) {
    const amount = pausAmount(y);
    const pays = store.companyPayments().filter((p) => p.kind === 'outgoing' && p.levy === 'paus')
        .map((p) => {
            const d = sv(p.valueDate).slice(0, 10);
            return { p, y: +d.slice(0, 4), m: +d.slice(5, 7), day: +d.slice(8, 10) };
        });
    const key = (yy, mm) => yy * 12 + mm;
    const own = new Set(pays.filter((x) => x.day <= 20).map((x) => key(x.y, x.m)));
    const bank = Array.from({ length: 12 }, () => ({ sum: 0, count: 0, dates: [] }));
    for (const x of pays) {
        let yy = x.y, mm = x.m;
        if (x.day > 20) {
            let ny = yy, nm = mm + 1;
            if (nm === 13) { nm = 1; ny += 1; }
            if (!own.has(key(ny, nm))) { yy = ny; mm = nm; own.add(key(ny, nm)); }
        }
        if (yy !== +y) continue;
        bank[mm - 1].sum += num(x.p.amount);
        bank[mm - 1].count++;
        bank[mm - 1].dates.push(sv(x.p.valueDate).slice(0, 10));
    }
    // Do kdy máme nahrané výpisy (poslední pohyb na účtu)
    const lastStatement = store.companyPayments().reduce((mx, p) => {
        const d = sv(p.valueDate).slice(0, 10);
        return d > mx ? d : mx;
    }, '');
    const manual = ((store.state.settings.pausManual || {})[y]) || {};
    const today = todayStr();
    return bank.map((b, i) => {
        const m = i + 1;
        const due = pausDue(y, m);
        const man = manual[m];
        const hasMan = man !== undefined && man !== '';
        const paid = hasMan ? num(man) : b.sum;
        let state;
        if (paid >= amount - 0.5) state = paid > amount + 0.5 ? 'over' : 'paid';
        else if (paid > 0) state = 'short';
        else if (due >= today) state = 'wait';
        else if (lastStatement > due) state = 'late';      // výpis po termínu je nahraný a platba v něm není
        else state = 'unknown';                            // výpis za to období ještě chybí
        return { m, due, amount, bank: b.sum, bankCount: b.count, dates: b.dates, manual: hasMan ? num(man) : null, paid, state };
    });
}

/**
 * Co hlídat: chybějící / nízké platby (problémy) a nejbližší platba (připomínka).
 * Kontroluje letošní a loňský rok, pokud se v nich paušální daň platí.
 */
const dm = (d) => +d.slice(8, 10) + '. ' + +d.slice(5, 7) + '. ' + d.slice(0, 4);
const czk = (v) => Math.round(v).toLocaleString('cs-CZ') + '\u00a0Kč';

export function pausCheck() {
    const today = todayStr();
    const out = { problems: [], next: null };
    const cy = +today.slice(0, 4);
    // Při volbě „už ji platím“ bez roku hlídáme až od první nalezené platby.
    const firstPaid = sv(store.state.settings.taxRegime) === 'pausalni-dan'
        ? store.companyPayments().filter((p) => p.kind === 'outgoing' && p.levy === 'paus').map((p) => sv(p.valueDate).slice(0, 7)).sort()[0] || '9999'
        : '';
    for (const y of [cy - 1, cy]) {
        if (!isPausYear(y)) continue;
        for (const x of pausMonths(y)) {
            if (firstPaid && y + '-' + String(x.m).padStart(2, '0') < firstPaid) continue;
            if (x.state === 'late') out.problems.push({ y, ...x, text: 'Za ' + MONTHS[x.m - 1] + ' ' + y + ' ve výpisech nevidím platbu paušální daně ' + czk(x.amount) + ' (termín ' + dm(x.due) + ').' });
            if (x.state === 'short') out.problems.push({ y, ...x, text: 'Za ' + MONTHS[x.m - 1] + ' ' + y + ' odešlo jen ' + czk(x.paid) + ', má být ' + czk(x.amount) + ' – doplaťte ' + czk(x.amount - x.paid) + '.' });
            if (!out.next && x.state === 'wait' && x.due >= today) out.next = { y, ...x };
        }
    }
    return out;
}
