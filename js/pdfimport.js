/* ---------------------------------------------------------------------------
 * Import vydaných faktur z PDF.
 *
 * 1) Pokud PDF obsahuje vloženou elektronickou fakturu ISDOC (Pohoda a další
 *    programy ji umí přikládat), použije se ta – údaje jsou přesné.
 * 2) Jinak se z PDF přečte text (pdf.js, přibalený v lib/pdfjs) a podle
 *    obvyklých popisků se dohledá číslo, data, VS, částka a IČO odběratele.
 *    Takto načtené faktury mají jen jeden souhrnný řádek a je dobré je
 *    po importu zkontrolovat.
 * ------------------------------------------------------------------------- */
import { digitsOnly } from './util.js';

const latin1 = new TextDecoder('latin1');

/** Najde vložené ISDOC dokumenty – zkusí rozbalit každý stream v PDF. */
export async function embeddedIsdocs(buffer) {
    const u8 = new Uint8Array(buffer);
    const text = latin1.decode(u8);
    const found = [];
    const re = /stream\r?\n/g;
    let m;
    while ((m = re.exec(text))) {
        const start = m.index + m[0].length;
        const end = text.indexOf('endstream', start);
        if (end < 0) break;
        re.lastIndex = end + 9;
        if (text.slice(m.index - 3, m.index) === 'end') continue;
        const objAt = text.lastIndexOf(' obj', m.index);
        const head = text.slice(objAt >= 0 && m.index - objAt < 4000 ? objAt : Math.max(0, m.index - 600), m.index);
        // obrázky a písma přeskočíme, ať zbytečně nerozbalujeme
        if (/\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/Length1|\/FontFile/.test(head)) continue;
        const lenM = head.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
        let stop = lenM && start + Number(lenM[1]) <= end ? start + Number(lenM[1]) : end;
        while (stop > start && (u8[stop - 1] === 0x0a || u8[stop - 1] === 0x0d)) stop--;
        let bytes = u8.subarray(start, stop);
        try {
            if (/\/FlateDecode/.test(head)) bytes = await inflate(bytes);
            else if (/\/Filter/.test(head)) continue;
        } catch (e) { continue; }
        const head200 = new TextDecoder('utf-8').decode(bytes.subarray(0, 600));
        if (/<(\w+:)?Invoice[\s>]/.test(head200) && /isdoc/i.test(head200)) {
            found.push(new TextDecoder('utf-8').decode(bytes));
        }
    }
    return found;
}

async function inflate(bytes) {
    // zlib hlavička → 'deflate', jinak zkusíme 'deflate-raw'
    const format = bytes[0] === 0x78 ? 'deflate' : 'deflate-raw';
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* ------------------------------ text z PDF -------------------------------- */

let pdfjsPromise = null;
function loadPdfjs() {
    if (!pdfjsPromise) {
        const base = new URL('../lib/pdfjs/', import.meta.url);
        pdfjsPromise = import(new URL('pdf.min.mjs', base).href).then((lib) => {
            lib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', base).href;
            return lib;
        });
    }
    return pdfjsPromise;
}

/** Text PDF po řádcích (položky se stejnou výškou na stránce = jeden řádek). */
export async function pdfLines(buffer, maxPages = 0) {
    return (await pdfRows(buffer, maxPages)).map((r) => r.parts.map((q) => q.s.trim()).join('  ').replace(/\s{3,}/g, '  ').trim());
}

/** Řádky i s polohou kusů textu: [{ page, y, parts: [{ x, s }] }] (shora dolů, zleva doprava). */
export async function pdfRows(buffer, maxPages = 0) {
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise;
    const lines = [];
    const last = maxPages ? Math.min(maxPages, doc.numPages) : doc.numPages;
    for (let p = 1; p <= last; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const rows = [];
        for (const it of content.items) {
            if (!it.str || !it.str.trim()) continue;
            const y = it.transform[5];
            const x = it.transform[4];
            let row = rows.find((r) => Math.abs(r.y - y) < 3);
            if (!row) { row = { y, parts: [] }; rows.push(row); }
            row.parts.push({ x, s: it.str });
        }
        rows.sort((a, b) => b.y - a.y);
        for (const r of rows) {
            r.parts.sort((a, b) => a.x - b.x);
            r.page = p;
            lines.push(r);
        }
    }
    await doc.destroy();
    return lines;
}

const DATE = '(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4})';
const isoOf = (m) => (m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : '');
const money = (s) => Number(String(s).replace(/[\s\u00a0]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));

function dateAfter(text, labels) {
    for (const label of labels) {
        const m = text.match(new RegExp(label + '[^\\d\\n]{0,40}' + DATE, 'i'));
        if (m) return isoOf([m[0], m[1], m[2], m[3]]);
    }
    return '';
}

/**
 * Z textu faktury vytáhne základní údaje. ownIcos = IČO vlastních firem
 * (dodavatel), aby se odlišil od odběratele.
 */
export function parseInvoiceText(lines, ownIcos = []) {
    const text = lines.join('\n');
    const warnings = [];

    let number = '';
    const numRe = [
        /(?:faktura|daňový doklad)[^\n]{0,40}?(?:č\.|číslo|no\.?)\s*[:.]?\s*([A-Z0-9][A-Z0-9/\-]{2,})/i,
        /(?:číslo (?:faktury|dokladu))\s*[:.]?\s*([A-Z0-9][A-Z0-9/\-]{2,})/i,
        /faktura\s*[-–:]?\s*(?:daňový doklad)?\s*[-–:]?\s*(\d{4,})/i,
    ];
    for (const re of numRe) { const m = text.match(re); if (m) { number = m[1]; break; } }

    const vsM = text.match(/variabilní\s+symbol\s*[:.]?\s*(\d{1,10})/i) || text.match(/\bVS\s*[:.]?\s*(\d{1,10})/);
    const vs = vsM ? vsM[1] : digitsOnly(number).slice(-10);
    if (!number && vs) number = vs;

    const issueDate = dateAfter(text, ['datum vystavení', 'vystaveno', 'datum vyhotovení']);
    const dueDate = dateAfter(text, ['datum splatnosti', 'splatnost', 'splatné do']);
    const taxDate = dateAfter(text, ['datum zdanitelného plnění', 'DUZP', 'datum uskutečnění']);

    let total = 0;
    const totRe = /(?:celkem\s+k\s+úhradě|k\s+úhradě|zbývá\s+uhradit|celkem\s+kč|celková\s+částka|celkem)\s*(?:kč|czk)?\s*[:.]?\s*(-?\d[\d\s\u00a0.]*,\d{2}|-?\d[\d\s\u00a0]*\.\d{2}|-?\d[\d\s\u00a0]*)\s*(?:kč|czk)?/gi;
    const totals = [...text.matchAll(totRe)].map((m) => money(m[1])).filter((n) => Number.isFinite(n) && n !== 0);
    if (totals.length) {
        const kUhrade = [...text.matchAll(/k\s+úhradě[^\d\n-]{0,30}(-?\d[\d\s\u00a0.]*(?:,\d{2})?)/gi)].map((m) => money(m[1])).filter((n) => n);
        total = kUhrade.length ? kUhrade[kUhrade.length - 1] : Math.max(...totals);
    }

    // IČO: všechna v dokumentu; odběratel = první, které není naše
    const own = new Set(ownIcos.map(digitsOnly).filter(Boolean));
    const icos = [...text.matchAll(/IČO?\s*[:.]?\s*(\d{6,8})/gi)].map((m) => m[1].padStart(8, '0'));
    const customerIco = icos.find((i) => !own.has(i)) || '';
    const dicM = customerIco && text.match(new RegExp('DIČ\\s*[:.]?\\s*(CZ\\s?' + customerIco + ')', 'i'));

    // název odběratele: první řádek pod popiskem „Odběratel“
    let customerName = '';
    const idx = lines.findIndex((l) => /^(odběratel|příjemce|zákazník)\b/i.test(l) || /\bodběratel\s*:?\s*$/i.test(l));
    if (idx >= 0) {
        const sameLine = lines[idx].replace(/^.*?(odběratel|příjemce|zákazník)\s*:?\s*/i, '').trim();
        const cand = sameLine && !/^(dodavatel|IČ|DIČ)/i.test(sameLine) ? sameLine : lines[idx + 1] || '';
        customerName = cand.split(/\s{2,}/).pop().trim();
        if (/^(IČ|DIČ|dodavatel)/i.test(customerName)) customerName = '';
    }

    if (!number) warnings.push('nenašel jsem číslo faktury');
    if (!issueDate) warnings.push('nenašel jsem datum vystavení');
    if (!total) warnings.push('nenašel jsem celkovou částku');
    if (!customerIco && !customerName) warnings.push('nenašel jsem odběratele');

    return {
        source: 'PDF (text)',
        number,
        issueDate: issueDate || taxDate,
        dueDate: dueDate || issueDate || taxDate,
        vs, ks: '', ss: '', note: '', contractNo: '', orderNo: '',
        total,
        supplier: { ico: '' },
        account: '',
        customer: {
            name: customerName, ico: customerIco, dic: dicM ? dicM[1].replace(/\s/g, '') : '',
            address: '', email: '', phone: '',
        },
        rows: total ? [{ name: 'Plnění dle faktury ' + (number || ''), unit: 'ks', quantity: 1, price: total, discount: 0, vat: 0 }] : [],
        warnings,
    };
}
