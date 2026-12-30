/* ---------------------------------------------------------------------------
 * Identita aplikace na jednom místě.
 *
 * Aplikace se nikde neodkazuje na svou vlastní adresu (vše je relativní), takže
 * funguje z libovolné domény i podadresáře. Tyto konstanty jsou jen *text a odkaz*
 * – používají se v titulku, v patičce faktury a v nastavení.
 * Kdo si aplikaci nasadí vlastní, může si je přepsat.
 * ------------------------------------------------------------------------- */

/** Název aplikace (titulek, hlavička, patička faktury). */
export const APP_NAME = 'Fakturky';


/**
 * Verze aplikace. Při dalším vydání vždy +0,1 (0.1 → 0.2 → … → 1.0).
 * Technická verze cache v `sw.js` je od téhle oddělená (mění se při každé úpravě souborů).
 */
export const APP_VERSION = '0.9.3';


/** Patička faktury. */
export const APP_CREDIT = 'Vystaveno v aplikaci ' + APP_NAME;

