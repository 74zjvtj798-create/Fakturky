<p align="center"><strong><a href="https://74zjvtj798-create.github.io/Fakturky/">👉 Otevřít Fakturky</a></strong></p>

<p align="center">
  <img src="brand/logo-mark.svg" width="104" height="104" alt="Fakturky">
</p>

<h1 align="center">Fakturky</h1>

<p align="center">
  <strong>Moje fakturace pro OSVČ.</strong><br>
  Bez serveru, bez registrace a bez poplatků. Data zůstávají jen v prohlížeči.
</p>

---

## Co umí

| | |
| --- | --- |
| **Faktury** | Vystavení, úprava, duplikace, zálohové faktury, tisk a PDF, archiv PDF za celý rok. |
| **QR platba** | Platební QR kód přímo na faktuře. |
| **Odběratelé** | Načtení údajů z **ARES** podle IČO. |
| **Banka** | Import výpisů (ABO/GPC), automatické párování plateb, odchozí platby na OSSZ a zdravotní pojišťovnu. |
| **Přehled** | Obrat, graf podle odběratelů, měsíční sloupce, hlídač obratu (limity DPH a paušální daně). |
| **Daně a pojištění** | Odhad daně a pojištění, tabulka zaplacených záloh, doplatky, srovnání s paušální daní. |
| **Termíny** | Kalendář termínů OSVČ s připomínkami (Apple / Google kalendář). |
| **Upomínky** | Text upomínky k faktuře po splatnosti, připravený do e-mailu. |
| **Import** | PDF a ISDOC faktury z jiných programů (např. POHODA). |
| **Zabezpečení** | Šifrování dat a zámek heslem, záloha do jednoho souboru. |

## Soukromí a data

- Všechna data jsou uložená **jen ve vašem prohlížeči**. Aplikace nemá server a nikam nic neposílá.
- Výjimkou je vyhledání v **ARES** podle IČO, když na něj kliknete.
- **Zálohujte** (*Nastavení → Záloha dat*) – přenos na jiný počítač je export a import zálohy.

## Technika

Statický web bez buildu a bez závislostí (ES moduly, IndexedDB, service worker pro offline režim).
Technické detaily jsou v [DEVELOPMENT.md](DEVELOPMENT.md), cizí komponenty v [THIRD-PARTY.md](THIRD-PARTY.md).
