// Vygeneruje veřejné kalendáře termínů OSVČ (bez osobních údajů) do složky kalendar/.
// Spuštění: node tools/make-ics.mjs  – pokrývá 4 roky dopředu, jednou za čas spusťte znovu.
import { writeFileSync } from 'node:fs';
import { deadlinesIcs } from '../js/deadlines.js';

const d = new Date();
const from = new Date(d.getFullYear(), d.getMonth(), 1, 12).toISOString().slice(0, 10);
writeFileSync(new URL('../kalendar/terminy.ics', import.meta.url),
    deadlinesIcs(from, 'pausal', 49, 'Fakturky – termíny OSVČ', 28));
writeFileSync(new URL('../kalendar/terminy-zakonne.ics', import.meta.url),
    deadlinesIcs(from, 'pausal', 49, 'Fakturky – termíny OSVČ', 0));
writeFileSync(new URL('../kalendar/terminy-pausalni-dan.ics', import.meta.url),
    deadlinesIcs(from, 'pausalni-dan', 49, 'Fakturky – paušální daň'));
const next = d.getFullYear() + 1;
writeFileSync(new URL('../kalendar/terminy-pausalni-dan-' + next + '.ics', import.meta.url),
    deadlinesIcs(from, 'pausalni-dan-' + next, 49, 'Fakturky – termíny OSVČ', 28));
console.log('kalendar/*.ics od', from);
