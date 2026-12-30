/**
 * Odeslání faktury e-mailem: připraví PDF (tisk → Uložit jako PDF) a otevře
 * e-mail klientovi s vyplněným textem. Prohlížeč neumí přílohu vložit sám –
 * uložené PDF se do e-mailu přetáhne.
 */
import * as store from './store.js';
import { invoiceTotals, vsFromNumber } from './invoice.js';
import { openModal, toast } from './ui.js';
import { printInvoice } from './print.js';
import { esc, sv, digitsOnly, todayStr } from './util.js';

const kc = (v) => Number(v || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,00$/, '') + ' Kč';
const dm = (d) => d ? +d.slice(8, 10) + '. ' + +d.slice(5, 7) + '. ' + d.slice(0, 4) : '';

function texts(inv, co, paid) {
    const t = invoiceTotals(inv);
    const due = Math.max(0, t.payable - (paid || 0));
    const vs = digitsOnly(inv.vs) || vsFromNumber(inv.number);
    const isPro = sv(inv.kind) === 'proforma';
    const what = isPro ? 'zálohovou fakturu' : 'fakturu';
    const subject = (isPro ? 'Zálohová faktura ' : 'Faktura ') + sv(inv.number) + ' – ' + sv(co.name);
    const lines = [
        'Dobrý den,',
        '',
        'v příloze posílám ' + what + ' č. ' + sv(inv.number) + ' na částku ' + kc(t.payable) + (inv.dueDate ? ' se splatností ' + dm(inv.dueDate) : '') + '.',
        '',
    ];
    if (due > 0.005) {
        lines.push('Platební údaje:');
        if (co.account) lines.push('Číslo účtu: ' + co.account);
        if (vs) lines.push('Variabilní symbol: ' + vs);
        lines.push('Částka: ' + kc(due));
        lines.push('', 'Na faktuře je i QR kód pro rychlou platbu z mobilu.', '');
    } else {
        lines.push('Faktura je již uhrazena, posílám ji pro vaši evidenci.', '');
    }
    lines.push('Děkuji a přeji hezký den', sv(co.name));
    if (co.phone) lines.push(sv(co.phone));
    if (co.email) lines.push(sv(co.email));
    return { subject, body: lines.join('\n') };
}

/** Otevře dialog pro odeslání faktury. */
export function emailDialog(inv, company, paid) {
    const co = company || {};
    const c = inv.customerSnapshot || {};
    const { subject, body } = texts(inv, co, paid);
    const sent = sv(inv.sentAt);
    openModal({
        title: 'Odeslat fakturu ' + sv(inv.number) + ' e-mailem',
        size: 'wide',
        bodyHtml:
            (sent ? '<p class="small" style="background:var(--primary-weak);padding:8px 12px;border-radius:10px">Tuto fakturu jste už posílal ' + esc(dm(sent)) + '.</p>' : '') +
            '<ol class="mail-steps">' +
            '<li><strong>Uložte PDF</strong> – otevře se tisk, vyberte <em>Uložit jako PDF</em> (název souboru je předvyplněný). ' +
            '<button type="button" class="btn small" data-mail-pdf>Uložit PDF</button></li>' +
            '<li><strong>Otevřete e-mail</strong> – text je připravený, PDF do něj jen přetáhněte jako přílohu. ' +
            '<button type="button" class="btn small primary" data-mail-open>Otevřít e-mail</button></li>' +
            '</ol>' +
            '<label class="field"><span>Komu</span><input type="email" data-mail-to value="' + esc(sv(c.email)) + '" placeholder="e-mail odběratele"></label>' +
            '<label class="field"><span>Předmět</span><input data-mail-subject value="' + esc(subject) + '"></label>' +
            '<label class="field"><span>Text</span><textarea data-mail-body rows="12">' + esc(body) + '</textarea></label>' +
            '<p class="muted small">Když se e-mail neotevře (není nastavená poštovní aplikace), použijte <button type="button" class="link-btn" data-mail-copy>Zkopírovat text</button> a vložte ho do e-mailu ručně.</p>',
        buttons: [{ label: 'Zavřít', value: null }],
        onMount({ body: el }) {
            el.querySelector('[data-mail-pdf]').addEventListener('click', () => printInvoice(inv, co, paid));
            el.querySelector('[data-mail-open]').addEventListener('click', async () => {
                const to = el.querySelector('[data-mail-to]').value.trim();
                if (!to) { toast('Doplňte e-mail odběratele.', 'err'); el.querySelector('[data-mail-to]').focus(); return; }
                const url = 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent(el.querySelector('[data-mail-subject]').value) +
                    '&body=' + encodeURIComponent(el.querySelector('[data-mail-body]').value.replace(/\n/g, '\r\n'));
                window.location.href = url;
                await store.markInvoiceSent(inv.id, to);
                toast('Faktura označena jako odeslaná ' + dm(todayStr()) + '.', 'ok');
            });
            el.querySelector('[data-mail-copy]').addEventListener('click', async () => {
                const txt = el.querySelector('[data-mail-body]').value;
                try { await navigator.clipboard.writeText(txt); toast('Text zkopírován.', 'ok'); }
                catch { el.querySelector('[data-mail-body]').select(); toast('Text je označený – zkopírujte ho (Cmd+C).', 'info'); }
            });
        },
    });
}
