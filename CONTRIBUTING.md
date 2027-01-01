# Mitwirken / Contributing

Danke für dein Interesse an Honest Google Maps. Fehlerberichte, Sprachanpassungen und Pull Requests sind willkommen.

## Lokal testen

Voraussetzung ist Node.js ab Version 20. Es gibt keine externen npm-Abhängigkeiten.

```sh
npm test
```

Für manuelle Tests im Browser öffnest du das Dashboard von Tampermonkey oder Violentmonkey, erstellst ein Userscript und fügst den Inhalt von `honest-google-maps.user.js` ein.

## Technische Regeln für Pull Requests

- Keine HTML-String-Sinks verwenden. `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` und `eval()` sind tabu, damit Googles Trusted-Types-CSP nicht anschlägt. Der Testlauf prüft das automatisch.
- Googles eigene Textknoten unberührt lassen. Änderungen an bestehenden Zahlen erfolgen nur per CSS-Klassen, damit Googles Incremental DOM beim Navigieren nicht aus dem Tritt kommt.
- Selektoren robust halten. Bevorzuge Textinhalte, `role`- und `aria-label`-Attribute oder stabile Strukturmerkmale statt ausschließlich obfuskierter CSS-Klassennamen.
- Keine echten Konto- oder Sitzungsdaten teilen. Wenn du für ein Issue einen DOM-Auszug anhängst, entferne vorher `<head>`, E-Mail-Adressen, Cookies und gespeicherte Listen. Vollständige Browser-Snapshots (`dom.txt`, `dom.html`, `*.har`, `*.mhtml`) werden über `.gitignore` ausgeschlossen und dürfen nicht committet werden.
- In Beispielen, Tests und Screenshots nur erfundene Ortsnamen wie `Beispiel-Bistro` verwenden.

## Commits und automatische Releases

Dieses Repository nutzt **Release Please** mit [Conventional Commits](https://www.conventionalcommits.org/):

- `fix: ...` erhöht die Patch-Version (`1.0.x`).
- `feat: ...` erhöht die Minor-Version (`1.x.0`).
- `feat!: ...` oder `BREAKING CHANGE:` erhöht die Major-Version (`x.0.0`).
- `docs: ...`, `test: ...`, `refactor: ...`, `chore: ...` lösen keinen eigenen Release-Sprung aus.

Ändere `@version` in `honest-google-maps.user.js` und `version` in `package.json` nicht manuell in Feature-PRs. Release Please aktualisiert beide Dateien sowie `CHANGELOG.md` über einen Release-PR. Die Marker `// x-release-please-start-version` und `// x-release-please-end` im Userscript-Header müssen unverändert um die `// @version`-Zeile stehen bleiben.
