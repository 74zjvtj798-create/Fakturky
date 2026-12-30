/* ---------------------------------------------------------------------------
 * Horní lišta: záložky sekcí, firma, záloha, nastavení, zámek a tlačítko
 * „+ Nová faktura“ s nabídkou dalších dokladů. (Soubor si nechává starý název,
 * aby se nemuselo měnit napojení v app.js.)
 * ------------------------------------------------------------------------- */
import * as store from '../store.js';
import { hasKey } from '../crypto.js';
import { esc, sv } from '../util.js';
import { icon } from '../icons.js';
import { backupNudgeHtml } from '../backup.js';
import { pausCheck } from '../pausal.js';
import { needsPermission } from '../autobackup.js';

let menuBound = false;

export function renderSidebar() {
    const host = document.getElementById('sidebar-body');
    if (!host) return;
    const company = store.activeCompany();
    const view = store.state.view;
    const unmatched = unmatchedCount();

    const tab = (id, label, extra, also) =>
        '<button class="tab-link' + (view === id || (also && also.includes(view)) ? ' active' : '') + '" data-action="go" data-view="' + id + '"' +
        (view === id ? ' aria-current="page"' : '') + '>' + label + (extra || '') + '</button>';

    // Ukázková data už nejsou (např. smazaná ručně) → příznak potichu zrušíme.
    if (store.state.settings.demo && !store.hasDemoData()) store.setSetting('demo', false);

    host.innerHTML =
        '<nav class="topnav" aria-label="Sekce">' +
        tab('overview', 'Faktury', '', ['invoice']) +
        tab('bank', 'Banka', unmatched ? '<span class="badge warn" title="Nespárované platby">' + unmatched + '</span>' : '') +
        tab('taxes', 'Daně a pojištění') +
        '</nav>' +

        '<div class="topbar-tools">' +
        (store.state.settings.demo && store.hasDemoData()
            ? '<button class="demo-chip" data-action="demo-quick-clean"' +
              ' title="Máte načtená ukázková data – klikněte a smažte je">' + icon('beaker') + ' Ukázková data</button>'
            : '') +
        (() => { const n = pausCheck().problems.length; return n ? '<button class="demo-chip pd-chip" data-action="go" data-view="taxes" title="Kontrola plateb paušální daně našla problém">⚠ Paušální daň: chybí ' + n + (n === 1 ? ' platba' : n < 5 ? ' platby' : ' plateb') + '</button>' : ''; })() +
        (needsPermission() ? '<button class="demo-chip" data-action="autobackup-reconnect" title="Prohlížeč potřebuje znovu potvrdit zápis zálohy do složky">' + icon('download') + ' Povolit zálohu do složky</button>' : backupNudgeHtml()) +
        '<label class="company-picker"><span class="sr-only">Firma</span>' +
        '<select id="companySelect" title="Firma">' +
        store.state.companies.map((c) =>
            '<option value="' + esc(c.id) + '"' + (company && c.id === company.id ? ' selected' : '') + '>' +
            esc((store.state.companies.length > 1 ? sv(c.code) + ' · ' : '') + (c.name || 'Bez názvu')) + '</option>').join('') +
        '</select></label>' +
        '<button class="tool-btn' + (view === 'settings' ? ' active' : '') + '" data-action="go" data-view="settings" title="Nastavení" aria-label="Nastavení">' + icon('gear') + '</button>' +
        (hasKey() ? '<button class="tool-btn" data-action="lock-now" title="Zamknout" aria-label="Zamknout">' + lockIcon() + '</button>' : '') +
        '<div class="split">' +
        '<button class="btn primary split-main" data-action="new-invoice">+ Nová faktura</button>' +
        '<details class="split-more"><summary class="btn primary" aria-label="Další doklady" title="Další doklady">▾</summary>' +
        '<div class="menu" role="menu">' +
        '<button role="menuitem" data-action="new-invoice">Faktura</button>' +
        '<button role="menuitem" data-action="new-proforma">Zálohová faktura</button>' +
        '</div></details>' +
        '</div>' +
        '</div>';

    if (!menuBound) {
        menuBound = true;
        // Nabídku zavřeme po výběru položky i po kliknutí jinam.
        document.addEventListener('click', (e) => {
            for (const d of document.querySelectorAll('details.split-more[open]')) {
                if (!d.contains(e.target) || e.target.closest('.menu button')) d.open = false;
            }
        });
    }
}

function lockIcon() {
    return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="fill:none">' +
        '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
}

/** Platby, které ještě čekají na spárování (vratky, převody a úroky se nepárují). */
function unmatchedCount() {
    return store.companyPayments().filter((p) =>
        p.kind !== 'internal' && p.kind !== 'manual' && p.kind !== 'outgoing' && p.kind !== 'refund' && p.kind !== 'interest' &&
        store.freeAmount(p) > 0.005).length;
}
