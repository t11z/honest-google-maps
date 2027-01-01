# Honest Google Maps

[![CI](https://github.com/t11z/honest-google-maps/actions/workflows/ci.yml/badge.svg)](https://github.com/t11z/honest-google-maps/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/t11z/honest-google-maps)](https://github.com/t11z/honest-google-maps/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Ein Userscript für Tampermonkey und Violentmonkey, das bei Google Maps den Transparenzhinweis zu wegen Diffamierung entfernten Bewertungen ausliest, diese mit der Band-Mitte als 1-Stern-Bewertung gegenrechnet und die korrigierte Gesamtnote direkt im Tab `Rezensionen` einblendet.

![Vorschau von Honest Google Maps](assets/preview.svg)

## Hintergrund

In Deutschland blendet Google im Tab `Rezensionen` von Unternehmensprofilen einen Hinweis ein, wenn in den vergangenen 365 Tagen Bewertungen nach rechtlichen Beschwerden wegen Diffamierung entfernt wurden und kein erfolgreicher Einspruch zur Wiederherstellung geführt hat. Google nennt dabei keine Einzelzahl, sondern feste Spannen. Dieses Script rechnet jede angenommene Entfernung minimal als `1 ★` in den Durchschnitt ein, um eine konservativere Vergleichszahl sichtbar zu machen.

## Installation

Installiere zuerst einen Userscript-Manager wie Tampermonkey, Violentmonkey oder Userscripts (Safari). Danach genügt ein Klick auf einen der folgenden Links:

- [Neuestes stabiles Release installieren](https://github.com/t11z/honest-google-maps/releases/latest/download/honest-google-maps.user.js)
- [Aktuellen Stand von `main` installieren](https://github.com/t11z/honest-google-maps/raw/main/honest-google-maps.user.js)

Für manuelle Installationen lässt sich der Inhalt von [`honest-google-maps.user.js`](honest-google-maps.user.js) direkt als neues Script im Dashboard anlegen.

## Berechnung

$$R_{\text{bereinigt}} = \frac{S_{\text{sichtbar}} + M \cdot 1}{N_{\text{sichtbar}} + M}$$

Dabei ist $M = \frac{\text{min} + \text{max}}{2}$ die Mitte des gemeldeten Entfernungsbandes und $N_{\text{sichtbar}}$ die angezeigte Gesamtzahl an Rezensionen.

Für die sichtbare Sternesumme $S_{\text{sichtbar}}$ liest das Script nach Möglichkeit die exakten Einzelzahlen aus den `aria-label`-Attributen der 5 Histogramm-Balken aus. So entfällt Googles Rundungsfehler bei der großen Durchschnittszahl. Falls diese Labels fehlen oder nicht zu $N_{\text{sichtbar}}$ passen, fällt das Script auf $R_{\text{offiziell}} \cdot N_{\text{sichtbar}}$ zurück.

### Unterstützte Google-Bänder

| Google-Hinweis (DE) | Englisch | Angenommene Spanne | Band-Mitte ($M$) |
| --- | --- | --- | --- |
| Eine Bewertung / 1 Bewertung | 1 review | 1 | 1 |
| 2 bis 5 Bewertungen | 2 to 5 reviews | 2–5 | 3,5 |
| 6 bis 10 Bewertungen | 6 to 10 reviews | 6–10 | 8 |
| 11 bis 20 Bewertungen | 11 to 20 reviews | 11–20 | 15,5 |
| 21 bis 50 Bewertungen | 21 to 50 reviews | 21–50 | 35,5 |
| 51 bis 100 Bewertungen | 51 to 100 reviews | 51–100 | 75,5 |
| 101 bis 150 Bewertungen | 101 to 150 reviews | 101–150 | 125,5 |
| 151 bis 200 Bewertungen | 151 to 200 reviews | 151–200 | 175,5 |
| 201 bis 250 Bewertungen | 201 to 250 reviews | 201–250 | 225,5 |
| Über 250 / Mehr als 250 | Over 250 reviews | 251–300* | 275,5 |

*Google nennt oberhalb von 250 keine Obergrenze. Standardmäßig nimmt das Script über `OPEN_BAND_ASSUMED_WIDTH: 50` das Band 251–300 an und kennzeichnet das Ergebnis mit `≤`.

### Rechenbeispiel (fiktives Beispiel-Bistro)

Angenommene Werte im Histogramm: `1.333 × 5★`, `171 × 4★`, `16 × 3★`, `14 × 2★`, `19 × 1★`. Das ergibt `7.444` Sterne aus `1.553` Berichten (exakt `4,79 ★`, bei Google gerundet `4,8 ★`). Bei einem Hinweis über `101 bis 150` entfernte Bewertungen lautet die Band-Mitte `125,5`:

$$\frac{7.444 + 125,5 \cdot 1}{1.553 + 125,5} = \frac{7.569,5}{1.678,5} \approx 4,51 \text{ (gerundet } 4,5 \text{)}$$

Für die Bandgrenzen zeigt die Detailkarte zusätzlich `4,46 ★` (bei 150 Entfernungen) bis `4,56 ★` (bei 101 Entfernungen) an. Ohne Histogramm-Labels ergäbe der Fallback `(1.553 × 4,8 + 125,5) ÷ 1.678,5 ≈ 4,52 ★`.

## Funktionen auf Google Maps

- Der originale Durchschnitt bleibt im DOM als Textknoten erhalten, wird per CSS durchgestrichen und um den bereinigten Wert mit anteilig gefüllten Sternen ergänzt.
- Bei identischer 1-Nachkommastellen-Rundung springt die Hauptanzeige auf zwei Nachkommastellen um, damit Original und bereinigter Wert nicht gleich aussehen.
- Unter der Gesamtzahl erscheinen die angenommenen Entfernungen und die neue Gesamtzahl.
- Im 1-Stern-Balken ergänzt das Script den entfernten Anteil schraffiert und skaliert alle fünf Balken herunter, sobald der 1-Stern-Balken zum höchsten Balken wird.
- Unter Googles Hinweisbox zeigt eine Detailkarte Vergleich, Band-Mitte, Löschquote, neue 1-Stern-Zahl, Spanne und Rechenformel.
- Gelesene Ergebnisse werden für die Sitzung in `sessionStorage` gemerkt, damit der Wechsel zurück auf `Übersicht` denselben Ort ebenfalls markiert.
- Helle und dunkle Darstellung wird aus der jeweiligen Panel-Farbe abgeleitet.

## Konfiguration

Am Anfang von [`honest-google-maps.user.js`](honest-google-maps.user.js) befindet sich das `CONFIG`-Objekt:

| Option | Standard | Bedeutung |
| --- | --- | --- |
| `REMOVED_STAR_VALUE` | `1` | Angenommene Sternzahl pro entfernter Bewertung |
| `OPEN_BAND_ASSUMED_WIDTH` | `50` | Angenommene Breite bei offenen Bändern wie `Über 250` |
| `USE_EXACT_HISTOGRAM` | `true` | Exakte Balken-Labels nutzen, falls vorhanden und konsistent |
| `CACHE_IN_SESSION` | `true` | Ergebnisse pro Sitzung für den Tab `Übersicht` merken |
| `SCAN_DEBOUNCE_MS` | `80` | Verzögerung beim erneuten Scannen nach DOM-Änderungen |

## Datenschutz und Technik

Das Script läuft mit `@grant none`, führt keinerlei externe Netzwerkabfragen aus und speichert optional nur die gelesene Ortskennung samt Bewertungsspanne lokal in `sessionStorage`. Alle DOM- und SVG-Elemente werden ohne `innerHTML`, `outerHTML` oder `insertAdjacentHTML` erzeugt, sodass Googles Trusted-Types-CSP gewahrt bleibt.

## English Summary

Honest Google Maps is a Tampermonkey/Violentmonkey userscript for Google Maps business profiles displaying Germany's defamation removal transparency notice (*"X to Y reviews removed due to defamation complaints"*). It assumes each removed review equals `1` star, takes the midpoint $M$ of the reported range (defaulting to `251–300` / `275.5` for *"Over 250"*), and recomputes the average:

$$R_{\text{adjusted}} = \frac{S_{\text{visible}} + M \cdot 1}{N_{\text{visible}} + M}$$

When Google exposes exact per-star counts in the 5 histogram `aria-label` attributes, $S_{\text{visible}}$ uses those exact counts; otherwise it falls back to `displayedRating * visibleCount`. Install via the [latest release link](https://github.com/t11z/honest-google-maps/releases/latest/download/honest-google-maps.user.js) or [`main` branch raw link](https://github.com/t11z/honest-google-maps/raw/main/honest-google-maps.user.js). The script uses `@grant none`, makes zero network requests, and complies with Trusted Types CSP.

## Mitwirken und Lizenz

Hinweise zu Tests, Pull Requests und Commit-Konventionen stehen in [`CONTRIBUTING.md`](CONTRIBUTING.md). Sicherheitsmeldungen gehen über den Weg in [`SECURITY.md`](SECURITY.md). Das Projekt steht unter der [MIT-Lizenz](LICENSE).
