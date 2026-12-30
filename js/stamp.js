/**
 * Načtení údajů z razítka (rohového razítka) výkresu v PDF.
 * Funguje jen u PDF s textovou vrstvou (export z Archicadu, AutoCADu…),
 * u naskenovaného výkresu text není.
 */
import { pdfRows } from './pdfimport.js';
import { digitsOnly } from './util.js';

const LABELS = {
    investor: /^(investor|stavebník|stavebnik|objednatel|zadavatel|klient)\b/i,
    action: /^(název\s+(stavby|akce|zakázky|projektu)|nazev\s+(stavby|akce)|akce|stavba|zakázka|projekt)\b/i,
    place: /^(místo\s+stavby|misto\s+stavby|lokalita|umístění\s+stavby)\b/i,
    parcel: /^(parc(elní)?\.?\s*(č(\.|íslo|ísla)?|c\.)|pozemk(y|ek)|p\.\s*č\.)/i,
    cadastre: /^(k\.?\s*ú\.?|katastrální\s+území|katastr|kat\.\s*úz\.)/i,
};
// popisky, které v razítku bývají, ale nejsou to hledané údaje – nesmí být brány jako hodnota
const OTHER = /^(stavební\s+objekt|název\s+výkresu|souřadnicový|výškový|systém|vypracoval|zpracoval|projektant|zodp(\.|ovědný)|kontroloval|hip|gip|datum|měřítko|meritko|formát|format|stupeň|stupen|č\.\s*výkresu|číslo\s+výkresu|výkres|obsah|paré|pare|zakázkové|změna|revize|ič|ičo|dič|tel|e-?mail|autorizace|č\.\s*zak)\b/i;

const isLabel = (s) => Object.values(LABELS).some((re) => re.test(s)) || OTHER.test(s);
const clean = (s) => s.replace(/^[\s:.\-–]+/, '').replace(/[\s,;]+$/, '').trim();

/** Rozdělí řádek na „buňky“ (pdfLines spojuje kusy textu dvěma mezerami). */
const cells = (line) => line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);

// rozumná hodnota: aspoň pár písmen, ne kóta / výšková úroveň / měřítko
const plausible = (v) => v && (v.match(/\p{L}/gu) || []).length >= 3 &&
    !/^(úroveň|uroven|±|\+|-?\d)/i.test(v) && !/m\s?n\.\s?m|bpv|^1\s?:\s?\d/i.test(v);

/**
 * Najde hodnotu k popisku podle polohy v razítku: za popiskem ve stejném kusu textu,
 * vpravo na stejném řádku, nebo pod popiskem ve stejném sloupci.
 * `res` = popisky v pořadí důležitosti (nejdřív „Název stavby“, až pak obecné „Stavba“).
 */
function valueFor(rows, res, ok = plausible) {
    for (const re of [].concat(res)) {
        for (let i = 0; i < rows.length; i++) {
            const parts = rows[i].parts;
            for (let j = 0; j < parts.length; j++) {
                const txt = parts[j].s.trim();
                const m = txt.match(re);
                if (!m) continue;
                const own = clean(txt.slice(m[0].length));
                if (own && !isLabel(own) && ok(own)) return own;
                // okolní kusy textu: vpravo na stejném řádku nebo kousek níž (razítko: popisek vlevo, hodnota vpravo / pod ním)
                const lx = parts[j].x, ly = rows[i].y;
                const near = [];
                for (let k = Math.max(0, i - 2); k < rows.length && k <= i + 6; k++) {
                    const r = rows[k];
                    if (r.page !== rows[i].page) continue;
                    const dy = ly - r.y;               // kladné = níž
                    if (dy < -4 || dy > 40) continue;
                    for (const q of r.parts) {
                        if (q === parts[j]) continue;
                        const dx = q.x - lx;
                        if (dx < -15 || dx > 450) continue;
                        if (Math.abs(dy) <= 4 && dx <= 0) continue;
                        near.push({ s: clean(q.s), d: Math.max(0, dy) * 4 + Math.abs(dx) });
                    }
                }
                near.sort((a, b) => a.d - b.d);
                const hit = near.find((c) => c.s && !isLabel(c.s) && ok(c.s));
                if (hit) return hit.s;
            }
        }
    }
    return '';
}
const ACTION = [/^název\s+(stavby|akce|zakázky|projektu)\b\s*[:.]?/i, /^nazev\s+(stavby|akce)\b\s*[:.]?/i, /^akce\b\s*[:.]?/i,
    /^stavba\b\s*[:.]?/i, /^předmětný\s+objekt(\/objekty)?\s*[:.]?/i, /^(zakázka|projekt)\b\s*[:.]?/i];

function parcelFrom(text) {
    const m = text.match(/(?:parc(?:elní)?\.?\s*(?:č(?:\.|íslo|ísla)?|c\.)|p\.\s*č\.|pozemk(?:y|u|ek))\s*[:.]?\s*((?:st\.\s*)?\d+(?:\/\d+)?(?:\s*(?:,|a|\+)\s*(?:st\.\s*)?\d+(?:\/\d+)?)*)/i);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}
function cadastreFrom(text) {
    const m = text.match(/(?:k\.\s*ú\.|katastrální\s+území|kat\.\s*úz\.)\s*[:.]?\s*([A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ][^,;\n]{1,60}?)(?=\s{2,}|[,;\n]|$)/);
    return m ? m[1].trim() : '';
}

/**
 * Vrátí { investor, address, ico, actionName, parcelNo, cadastre, lines }.
 * ownIcos = IČO vlastních firem (zpracovatel na razítku), ta se přeskočí.
 */
export async function readStamp(buffer, ownIcos = []) {
    return readStampRows(await pdfRows(buffer, 2), ownIcos);
}

export function readStampRows(rows, ownIcos = []) {
    const lines = rows.map((r) => r.parts.map((q) => q.s.trim()).join('  ').replace(/\s{3,}/g, '  ').trim());
    const text = lines.join('\n');
    const out = { investor: '', address: '', ico: '', actionName: '', parcelNo: '', cadastre: '', lines: lines.length };
    if (!lines.length) return out;

    out.investor = valueFor(rows, LABELS.investor);
    out.actionName = valueFor(rows, ACTION);

    const place = valueFor(rows, LABELS.place, (v) => /\d|k\.\s*ú/i.test(v));
    out.parcelNo = parcelFrom(place) || parcelFrom(text) || valueFor(rows, LABELS.parcel, (v) => /\d/.test(v));
    out.cadastre = cadastreFrom(place) || cadastreFrom(text) || valueFor(rows, LABELS.cadastre, (v) => /\p{L}{3}/u.test(v));
    if (!out.cadastre && place) {
        // „Místo stavby: Brno, Žabovřesky“ – poslední část bez čísel
        const parts = place.split(',').map((s) => s.trim()).filter((s) => s && !/\d/.test(s));
        if (parts.length) out.cadastre = parts[parts.length - 1];
    }

    // „Petr Novák, Kounicova 12, 602 00 Brno, IČO …“ → jméno a adresa zvlášť
    if (out.investor) {
        out.investor = out.investor.replace(/,?\s*IČO?\s*[:.]?\s*[\d\s]{8,11}/i, '').trim();
        const k = out.investor.search(/,\s*[^,]*\d/);
        if (k > 0) { out.address = out.investor.slice(k + 1).trim(); out.investor = out.investor.slice(0, k).trim(); }
    }
    // jinak adresa investora: řádek pod jménem, když obsahuje PSČ nebo číslo domu
    if (out.investor && !out.address) {
        const idx = lines.findIndex((l) => l.includes(out.investor));
        for (let k = idx + 1; k > 0 && k <= idx + 2 && k < lines.length; k++) {
            const c = cells(lines[k]).find((x) => /\d{3}\s?\d{2}|\d+\/\d+|\s\d+[a-z]?$/i.test(x) && !isLabel(x));
            if (c) { out.address = clean(c); break; }
        }
    }

    // IČO jen u investora (IČO projektanta / zpracovatele v razítku se nebere)
    const own = ownIcos.map(digitsOnly).filter(Boolean);
    const invIdx = lines.findIndex((l) => LABELS.investor.test(l) || cells(l).some((c) => LABELS.investor.test(c)));
    const near = invIdx >= 0 ? lines.slice(invIdx, invIdx + 3).filter((l) => !/projektant|vypracoval|zpracoval|zpracovatel|autor/i.test(l)).join('\n') : '';
    const icos = [...near.matchAll(/IČO?\s*[:.]?\s*(\d{2}\s?\d{3}\s?\d{3})/gi)].map((m) => digitsOnly(m[1]));
    out.ico = icos.find((i) => i.length === 8 && !own.includes(i)) || '';

    // kód k. ú. v hranatých závorkách („RADĚJOV U STRÁŽNICE [737461]“)
    const kc = out.cadastre.match(/\[(\d{6})\]|\((\d{6})\)/);
    out.cadastreCode = kc ? (kc[1] || kc[2]) : '';
    out.cadastre = out.cadastre.replace(/\s*[[(]\d{6}[\])]/, '').trim();
    out.parcelNo = out.parcelNo.replace(/\bST\.\s*/g, 'st. ');
    // VELKÁ PÍSMENA → běžný zápis jména a adresy
    if (isCaps(out.investor)) out.investor = titleCase(out.investor);
    if (isCaps(out.address)) out.address = titleCase(out.address);
    out.address = out.address.replace(/,?\s*(Česko|Česká republika|CZ)$/i, '').trim();

    // název akce bez zbytečných uvozovek
    out.actionName = out.actionName.replace(/^[„"“]+|[“"”]+$/g, '').trim();
    return out;
}

const isCaps = (t) => /[A-ZÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]{3}/.test(t) && t === t.toLocaleUpperCase('cs');
const SMALL = new Set(['a', 'u', 'v', 'nad', 'pod', 'na', 've', 'z', 'ze', 'při', 's.r.o.', 'a.s.', 'spol.', 'r.o.']);
function titleCase(t) {
    return t.toLocaleLowerCase('cs').split(/(\s+)/).map((w, i) => {
        if (!w.trim() || (i > 0 && SMALL.has(w))) return w;
        return w.charAt(0).toLocaleUpperCase('cs') + w.slice(1);
    }).join('');
}
