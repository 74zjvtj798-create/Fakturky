/* ---------------------------------------------------------------------------
 * Termíny OSVČ (neplátce DPH): zálohy, přiznání, přehledy, doplatky,
 * paušální daň. Data se počítají z pravidel zákona a posouvají se na
 * nejbližší pracovní den (víkendy + české státní svátky).
 *
 * Export do kalendáře (.ics): soubor se jednou naimportuje do Google
 * Kalendáře / iCloudu a ten pak posílá připomínky (i e-mailem).
 * ------------------------------------------------------------------------- */

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const mk = (y, m, d) => new Date(y, m - 1, d, 12);

/** Velikonoční neděle (anonymní gregoriánský algoritmus). */
function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return mk(y, month, day);
}

const holidayCache = new Map();
function holidays(y) {
    if (holidayCache.has(y)) return holidayCache.get(y);
    const set = new Set(['01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26']
        .map((md) => y + '-' + md));
    const e = easter(y);
    const fri = new Date(e); fri.setDate(e.getDate() - 2);
    const mon = new Date(e); mon.setDate(e.getDate() + 1);
    set.add(iso(fri)); set.add(iso(mon));
    holidayCache.set(y, set);
    return set;
}

/** Posune datum na nejbližší pracovní den (lhůta končící o víkendu/svátku). */
export function nextWorkday(d) {
    const x = new Date(d);
    while (x.getDay() === 0 || x.getDay() === 6 || holidays(x.getFullYear()).has(iso(x))) x.setDate(x.getDate() + 1);
    return x;
}

const MONTH_GEN = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

/**
 * Termíny v rozsahu [od, od + months měsíců).
 * @returns {{date:string, title:string, note:string, kind:'tax'|'advance'}[]}
 */
export function deadlines(fromIso, months = 13, regimeIn = 'pausal', payDayIn = 28) {
    // payDay: den v měsíci, kdy odchází platba záloh (trvalý příkaz); 0 = zákonné termíny
    const payDay = Math.min(28, Math.max(0, parseInt(payDayIn, 10) || 0));
    const from = new Date(fromIso + 'T12:00:00');
    const to = new Date(from); to.setMonth(to.getMonth() + months);
    // 'pausal' | 'pausalni-dan' (už ji platím) | 'pausalni-dan-2027' (přechod od daného roku)
    const pdFrom = regimeIn === 'pausalni-dan' ? -Infinity : /^pausalni-dan-\d{4}$/.test(regimeIn || '') ? +regimeIn.slice(-4) : Infinity;
    const regimeOf = (y) => (y >= pdFrom ? 'pausalni-dan' : 'pausal');
    const out = [];
    const add = (d, title, note, kind) => { if (d >= from && d < to) out.push({ date: iso(d), title, note, kind }); };

    for (let y = from.getFullYear(); y <= to.getFullYear() + 1; y++) {
        if (y === pdFrom) {
            add(nextWorkday(mk(y, 1, 10)), 'POSLEDNÍ DEN: oznámení o vstupu do paušálního režimu na rok ' + y,
                'Podejte finančnímu úřadu (MOJE daně nebo datová schránka) a zvolte pásmo. Bez toho od ledna paušální daň platit nemůžete.', 'tax');
        } else {
            add(nextWorkday(mk(y, 1, 10)), 'Přihláška / odhláška paušální daně na rok ' + y,
                'Kdo chce od ledna platit paušální daň (nebo z ní odejít), oznámí to finančnímu úřadu.', 'tax');
        }
        if (regimeOf(y - 1) === 'pausal') {
            const dp = nextWorkday(mk(y, 5, 1));
            const dpPaper = nextWorkday(mk(y, 4, 1));
            add(dp, 'Daňové přiznání za rok ' + (y - 1) + ' + doplatek daně',
                'Elektronicky (na papíře do ' + dpPaper.getDate() + '. ' + (dpPaper.getMonth() + 1) + '.). Doplatek daně ve stejném termínu.', 'tax');
            const ph = nextWorkday(mk(y, 6, dp.getDate() > 28 ? 28 : dp.getDate()));
            add(ph, 'Přehledy pro ČSSZ a zdravotní pojišťovnu za rok ' + (y - 1),
                'Do měsíce po termínu přiznání. Od dalšího měsíce platí nové zálohy.', 'tax');
            const dd = new Date(ph); dd.setDate(dd.getDate() + 8);
            add(nextWorkday(dd), 'Doplatky sociálního a zdravotního pojištění za rok ' + (y - 1),
                'Nejpozději do 8 dnů od podání přehledů (při podání v poslední den lhůty).', 'tax');
        }
        for (let m = 1; m <= 12; m++) {
            if (regimeOf(y) === 'pausalni-dan') {
                add(nextWorkday(mk(y, m, 20)), 'Paušální daň za ' + MONTH_GEN[m - 1],
                    'Jedna platba finančnímu úřadu (daň + sociální + zdravotní), musí být připsaná do 20. dne. Trvalý příkaz nastavte nejpozději na 20.', 'advance');
            } else if (payDay) {
                let d = mk(y, m, payDay);
                const exec = nextWorkday(d);
                const lastDay = new Date(y, m, 0, 12);
                let note = 'Platba sociálního i zdravotního pojištění (trvalý příkaz ' + payDay + '. dne). Zákonné lhůty: sociální do konce měsíce, zdravotní do 8. dne dalšího měsíce.';
                if (exec > lastDay) {
                    // banka by platbu provedla až v dalším měsíci → sociální by byla pozdě
                    d = new Date(d);
                    while (d.getDay() === 0 || d.getDay() === 6 || holidays(d.getFullYear()).has(iso(d))) d.setDate(d.getDate() - 1);
                    note = 'POZOR: ' + payDay + '. připadá na víkend/svátek a trvalý příkaz odejde až v dalším měsíci – sociální zálohu za ' + MONTH_GEN[m - 1] +
                        ' zaplaťte ručně dnes, ať je připsaná do konce měsíce. Zdravotní stačí do 8. dalšího měsíce.';
                } else if (exec.getTime() !== d.getTime()) {
                    note += ' ' + payDay + '. připadá na víkend/svátek, platba odejde ' + exec.getDate() + '. ' + (exec.getMonth() + 1) + '.';
                }
                add(d, 'Zálohy OSSZ + zdravotní za ' + MONTH_GEN[m - 1], note + ' Mějte na účtu dost peněz.', 'advance');
            } else {
                const last = new Date(y, m, 0, 12);
                add(last, 'Záloha na sociální pojištění za ' + MONTH_GEN[m - 1], 'Musí být připsaná na účet ČSSZ do konce měsíce.', 'advance');
                const zp = nextWorkday(mk(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 8));
                add(zp, 'Záloha na zdravotní pojištění za ' + MONTH_GEN[m - 1], 'Do 8. dne následujícího měsíce.', 'advance');
            }
        }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

/** Soubor .ics s termíny na rok dopředu (celodenní události). */
export function deadlinesIcs(fromIso, regime = 'pausal', months = 13, name = 'Fakturky – termíny', payDay = 28) {
    const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
    const fold = (line) => {
        const parts = [];
        let rest = line;
        while (rest.length > 36) { parts.push(rest.slice(0, 36)); rest = " " + rest.slice(36); }
        parts.push(rest);
        return parts.join('\r\n');
    };
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fakturky//Terminy OSVC//CS', 'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH', 'X-WR-CALNAME:' + name, 'REFRESH-INTERVAL;VALUE=DURATION:P1D', 'X-PUBLISHED-TTL:P1D'];
    for (const d of deadlines(fromIso, months, regime, payDay)) {
        const day = d.date.replace(/-/g, '');
        const next = new Date(d.date + 'T12:00:00'); next.setDate(next.getDate() + 1);
        const uidKey = (d.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').toLowerCase() + '-' + day).slice(0, 58);
        lines.push('BEGIN:VEVENT', 'UID:' + uidKey + '@fakturky', 'DTSTAMP:' + stamp,
            'DTSTART;VALUE=DATE:' + day, 'DTEND;VALUE=DATE:' + iso(next).replace(/-/g, ''),
            fold('SUMMARY:' + esc(d.title)), fold('DESCRIPTION:' + esc(d.note)), 'TRANSP:TRANSPARENT',
            // připomínky: 3 dny předem v 9:00 a v den termínu v 9:00
            'BEGIN:VALARM', 'ACTION:DISPLAY', fold('DESCRIPTION:' + esc(d.title)), 'TRIGGER:-P2DT15H', 'END:VALARM',
            'BEGIN:VALARM', 'ACTION:DISPLAY', fold('DESCRIPTION:' + esc(d.title)), 'TRIGGER:PT9H', 'END:VALARM',
            'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
}
