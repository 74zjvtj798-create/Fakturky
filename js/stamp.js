/**
 * Načtení údajů z razítka (rohového razítka) výkresu v PDF.
 * Funguje jen u PDF s textovou vrstvou (export z Archicadu, AutoCADu…),
 * u naskenovaného výkresu text není.
 */
import { pdfLines } from './pdfimport.js';
import { digitsOnly } from './util.js';

const LABELS = {
    investor: /^(investor|stavebník|stavebnik|objednatel|zadavatel|klient)\b/i,
    action: /^(název\s+(stavby|akce|zakázky|projektu)|nazev\s+(stavby|akce)|akce|stavba|zakázka|projekt)\b/i,
    place: /^(místo\s+stavby|misto\s+stavby|lokalita|umístění\s+stavby)\b/i,
    parcel: /^(parc(elní)?\.?\s*(č(\.|íslo|ísla)?|c\.)|pozemk(y|ek)|p\.\s*č\.)/i,
    cadastre: /^(k\.?\s*ú\.?|katastrální\s+území|katastr|kat\.\s*úz\.)/i,
};
// popisky, které v razítku bývají, ale nejsou to hledané údaje – nesmí být brány jako hodnota
const OTHER = /^(vypracoval|zpracoval|projektant|zodp(\.|ovědný)|kontroloval|hip|gip|datum|měřítko|meritko|formát|format|stupeň|stupen|č\.\s*výkresu|číslo\s+výkresu|výkres|obsah|paré|pare|zakázkové|změna|revize|ič|ičo|dič|tel|e-?mail|autorizace|č\.\s*zak)\b/i;

const isLabel = (s) => Object.values(LABELS).some((re) => re.test(s)) || OTHER.test(s);
const clean = (s) => s.replace(/^[\s:.\-–]+/, '').replace(/[\s,;]+$/, '').trim();

/** Rozdělí řádek na „buňky“ (pdfLines spojuje kusy textu dvěma mezerami). */
const cells = (line) => line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);

function valueFor(lines, re) {
    for (let i = 0; i < lines.length; i++) {
        const cs = cells(lines[i]);
        for (let j = 0; j < cs.length; j++) {
            const m = cs[j].match(re);
            if (!m) continue;
            // hodnota ve stejné buňce za popiskem („Investor: Jan Novák“)
            const rest = clean(cs[j].slice(m[0].length));
            if (rest && !isLabel(rest)) return rest;
            // hodnota v další buňce na stejném řádku
            if (cs[j + 1] && !isLabel(cs[j + 1])) return clean(cs[j + 1]);
            // hodnota na dalším řádku (popisek nad hodnotou)
            const next = lines[i + 1] ? cells(lines[i + 1]) : [];
            const cand = next.find((c) => !isLabel(c));
            if (cand) return clean(cand);
        }
    }
    return '';
}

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
    const lines = await pdfLines(buffer, 2);
    const text = lines.join('\n');
    const out = { investor: '', address: '', ico: '', actionName: '', parcelNo: '', cadastre: '', lines: lines.length };
    if (!lines.length) return out;

    out.investor = valueFor(lines, LABELS.investor);
    out.actionName = valueFor(lines, LABELS.action);

    const place = valueFor(lines, LABELS.place);
    out.parcelNo = parcelFrom(text) || parcelFrom(place) || valueFor(lines, LABELS.parcel);
    out.cadastre = cadastreFrom(text) || cadastreFrom(place) || valueFor(lines, LABELS.cadastre);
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
