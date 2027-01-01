# Sicherheitsrichtlinie / Security Policy

## Unterstützte Versionen

Sicherheitsfixes erscheinen ausschließlich für das jeweils aktuelle Release der Reihe `1.x`.

| Version | Unterstützt |
| --- | --- |
| 1.x (aktuelles Release) | Ja |
| < 1.0 | Nein |

## Sicherheitsdesign

Honest Google Maps läuft mit `@grant none`, führt keinerlei externe Netzwerkabfragen aus, verzichtet auf `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` sowie `eval()` und erfüllt Googles Trusted-Types-CSP.

## Schwachstelle melden

Bitte melde Sicherheitslücken nicht öffentlich in einem regulären Issue, sondern vertraulich über die [privaten GitHub Security Advisories](https://github.com/t11z/honest-google-maps/security/advisories/new).

Beschreibe nach Möglichkeit die betroffene Version, den verwendeten Browser samt Userscript-Manager und eine minimale Reproduktion ohne persönliche Google-Kontodaten.
