# Runbook weaver V1

Begleitet den „Pi V1 – Konfigurationsplan“ vom 28.10.2026, das Update „GLM 5.3 & DeepSeek über OpenRouter“ vom 30.10.2026 und Strategie A vom 07.11.2026 (DeepSeek V4.1 Flash arbeitet, GLM 5.3 springt ein; Details in [v1-notes.md](v1-notes.md#update-07112026-strategie-a)). Stand ist die Setup-Härtung vom 10.11.2026 ([v1-notes.md](v1-notes.md#update-10112026-setup-härtung-und-modell-passung)). `pi-config` aus dem Plan ist dieses Repo (`weaver`). Die Meilensteine und die Nummern der Abnahmetests (1–13) entsprechen Plan und Update; Test 14 (Knowledge Base im Container) kam am 30.11. dazu. Noch nichts eingerichtet? Dann zuerst der [Setup-Guide](SETUP.md).

**Legende:** ✅ erledigt und getestet · 👤 dein Teil

## Stand

Alles, was ohne deine Rechner, Repos, Schlüssel und Entscheidungen geht, ist gebaut. Die Verdrahtung ist gegen echtes Pi 1.5.0 getestet. Statt OpenRouter antwortete dabei ein lokaler Mock mit geskripteten Tool-Aufrufen (`npm run e2e`, 27 Szenarien), dazu kommt ein Headless-Lauf im Container (`npm run e2e:docker`). Getestet ist also das Verhalten von Pi und der Config: welche Modelle mit welcher Denkstufe angefragt werden und dass die Routing-Vorgaben in jeder Anfrage stehen. Nicht getestet ist das Urteil der echten Modelle und was OpenRouter mit den Vorgaben macht. Dafür sind die Abnahmetests unten da und die [Live-Probe](#live-probe-gegen-openrouter--5-minuten-ein-paar-cent), die du selbst startest.

| Meilenstein | ✅ Gebaut und getestet | 👤 Dein Teil |
| --- | --- | --- |
| M0 Fundament | Package, `settings.json`, `models.json` (ZDR-Routing), `link.sh`, Modell-IDs im Pi-Katalog bestätigt | OpenRouter-Konto (ZDR, Container-Key), klonen, verlinken, `/login openrouter`, Test 1 |
| M1 Kontext | `APPEND_SYSTEM.md`, AGENTS-Vorlagen, `/plan` `/implement` `/review`, Skills; Pilot-Repos `pecker-api` und `pecker-ml` mit Gerüst und ausgefülltem `AGENTS.md` auf `main` | Test 2 im ersten echten Projekt, granary M3c.2 (M7); die Pilot-Repos bleiben nur noch E2E-Material |
| M2 Gates | Safety-Gate, Quality-Gate (≤ 2 Runden), `/plan` darf nur `PLAN.md` schreiben; `.pi/gate.json` in beiden Pilot-Repos, Check grün und im Container geprüft | `/trust`, Tests 3–5 in granary (Safety-Tests auf einem Wegwerf-Branch); Vergleich mit pi-project-profile zurückgestellt |
| M3 RAG | Skill `best-practices`, Server `kb` (QMD auf `localhost:8181`, ohne Anmeldung) in `mcp.json`, Regel „Knowledge base first“ in `APPEND_SYSTEM.md`, Prüfzeile in `doctor.sh`; Stand der Quellen: `kb-sources.sh` (Collections aus QMDs Index-Datei, letzter Pull aus `refresh.json`), Zeilen `kb sources:` in `doctor.sh`, `/kb-status` mit QMDs `status`; gegen einen QMD-Mock getestet | QMD-Dienst auf dem Mac (eigene Aufgabe im Notiz-Repo), `doctor.sh`, Tests 6–7 |
| M4 Subagents | pi-subagents 0.87.0 geprüft und gepinnt, scout/worker auf V4.1 Flash, planner/reviewer auf GLM 5.3, review-chain, Safety-Gate in Subagents | Test 8 am ersten echten Feature (M7) |
| M5 Routing | `router/escalate` ist Standard: Flash für jeden Prompt, das starke Modell für `/plan`, rotes Gate in Runde 2, Schleifen und `/hard`; `/strong glm\|kimi` wählt es | Test 9 in echter Arbeit, Schwellen anhand der Session-Reports prüfen, Modellvergleich GLM gegen Kimi an 2–3 echten Schritten |
| M7 Dogfooding | Checkpoints, `.pi/protect.json`, Session-Report, `/weaver-supervise` und `/weaver-handoff`, Vorlagen für undertext | granary M3c.2 mit weaver bauen, danach undertext, sobald M2 geschrieben ist; nach jeder Session eine Übergabe |
| M6 Headless | `Dockerfile.pi`, `build-image.sh` (Image mit Commit-Label), `pi-run.sh` (eigener Container-Key aus dem Schlüsselbund, startet kein veraltetes Image), `task.sh` (Setup, `pi update --models`, Pi, Gate-Nachprüfung); Rollenläufe (`--role`, `--model`, `--thinking`, `--base`) gegen den Mock; `kb` im Container über `host.docker.internal`, `query` und `get` für scout, planner und worker | Container-Key in den Schlüsselbund, Image bauen, Tests 10–11 und 14, je Rolle ein echter Lauf |
| Neu | – | Tests 12 (Provider-Routing) und 13 (Caching) |

## Voraussetzungen

```bash
pi --version          # mindestens 1.5.0, sonst: pi update
node --version        # mindestens 22.18 (nur für npm run check / e2e)
docker --version      # für M6
```

Sobald das Repo geklont und verlinkt ist (M0), prüft ein Befehl alles auf einmal, auch Login und Modelle: `~/dev/weaver/scripts/doctor.sh`. Docker-Daemon und Image prüft er nur mit `--docker` (für die Headless-Läufe aus M6).

Alle Befehle in diesem Runbook laufen in bash, zsh und fish gleich. Wo sich fish unterscheidet, steht zuerst der Befehl für bash/zsh und danach der für fish. Eine Variable für einen einzelnen Befehl ist deshalb immer als `env NAME=wert befehl` geschrieben; das versteht jede der drei Shells.

## M0 – Fundament (👤 ca. 20 Minuten)

1. **OpenRouter-Konto vorbereiten** (entschieden am 30.10.: ZDR global, Container-Budget 20 $):
   - Unter Settings → Privacy *Zero Data Retention* für „alle anderen Modelle“ einschalten. Dann zeigt OpenRouter deinem Key nur noch ZDR-Endpunkte, und Pi übernimmt das in seine Modellliste.
   - Unter Keys einen **zweiten Key nur für den Container** anlegen, mit Kreditlimit 20 $. Er kommt in M6 in den macOS-Schlüsselbund, nicht in eine Shell-Konfiguration.

2. Repo an genau diese Stelle klonen. `agent/settings.json` lädt das Package von `~/dev/weaver`:

   ```bash
   mkdir -p ~/dev
   git clone -b main https://github.com/davidkutt/weaver-coding-agent ~/dev/weaver
   ```

3. Agent-Dateien verlinken. Das verlinkt auch `models.json` mit den Routing-Vorgaben (`zdr`, `data_collection: deny`, `require_parameters`):

   ```bash
   ~/dev/weaver/scripts/link.sh
   ```

   Vorhandene Dateien in `~/.pi/agent` werden nicht gelöscht, sondern als `*.bak.<zeitstempel>.<pid>` beiseitegelegt. Schau in die Backups deiner alten `settings.json` und `models.json`. Übernimm, was du behalten willst, in die Dateien unter `~/dev/weaver/agent/`. `auth.json` und Sessions bleiben unberührt.

4. `pi` starten. Beim ersten Start installiert Pi `pi-subagents@0.87.0` (ein paar Sekunden). Dann anmelden:

   ```text
   /login openrouter
   ```

   Das reicht; einen Key zu exportieren ist nicht nötig. Nach dem Login lädt Pi die Modellliste deines Keys neu.

5. **Test 1:**

   ```bash
   pi list
   # User packages:
   #   ~/dev/weaver
   #   npm:pi-subagents@0.87.0
   ```

   In Pi `/model` öffnen. Ausgewählt ist `router/escalate`; unter `openrouter` stehen `deepseek/deepseek-v4.1-flash-1017`, `z-ai/glm-5.3` und `moonshotai/kimi-k3.1-pro`. Mit Ctrl+P schaltest du genau diese vier durch; die Muster in `enabledModels` mit den Schrägstrichen in den IDs sind getestet. Weitere Modelle (z. B. ein Claude- oder GPT-Modell als Reserve) holst du mit `/model openrouter/<id>`.

   Kimi K3.1 Pro braucht der Router nur nach `/strong kimi` (M5). Fehlt es, läuft alles wie bisher auf GLM; fehlt GLM ebenfalls, bleibt der Router auf Flash und sagt es.

   Fehlt eines der beiden anderen Modelle, filtert es dein Konto heraus, meist wegen ZDR. Am ehesten trifft das `deepseek/deepseek-v4.1-flash-1017`: Diesen Stand bedienen weniger Provider als den vom September. Notfalls in `extensions/lib/router-logic.ts`, `agent/settings.json` und den Agenten `scout`/`worker` auf `deepseek/deepseek-v4.1-flash` zurückgehen. Dann auf der Modellseite bei OpenRouter prüfen, welche Provider ZDR anbieten (siehe „Wenn Anfragen scheitern“ unten).

   Abweichung vom Plan: `pi list` zeigt zwei Einträge, nicht einen. pi-subagents ist schon gepinnt.

Hinweis: `settings.json` ist ein Symlink ins Repo. Wenn du in `/model` umschaltest, schreibt Pi das Modell dorthin, und `git status` zeigt die Änderung. Committe sie, wenn sie der neue Standard sein soll, sonst `git checkout agent/settings.json`.

## M1 – Kontext und Befehle (👤 ca. 15 Minuten)

Die Pilot-Repos `davidkutt/pecker-api` (TypeScript) und `davidkutt/pecker-ml` (Python) haben auf `main` ein Minimal-Gerüst: Toolchain, ein kleines Modul mit Tests, ein ausgefülltes `AGENTS.md` und `.pi/gate.json`. Der Check ist in beiden grün, lokal und im Container geprüft.

| | pecker-api | pecker-ml |
| --- | --- | --- |
| Toolchain | Node ≥ 22.18, TypeScript 6.0 (strict), pnpm, ESLint, Vitest | Python ≥ 3.11, uv, ruff, pyright (strict), pytest |
| Beispielmodul | `src/slug.ts` (`slugify`) | `src/pecker_ml/stats.py` (`mean`, `zscores`) |
| Gate (`.pi/gate.json`) | `pnpm run check` | `uv run ruff check . && uv run pyright && uv run pytest -q` |

TypeScript bleibt bewusst auf 6.0: typescript-eslint unterstützt TypeScript 7 noch nicht.

1. Klonen und einmal installieren:

   ```bash
   git clone https://github.com/davidkutt/pecker-api ~/dev/pecker-api
   git clone https://github.com/davidkutt/pecker-ml ~/dev/pecker-ml
   cd ~/dev/pecker-api && pnpm install && pnpm run check
   cd ~/dev/pecker-ml && uv sync && uv run ruff check . && uv run pyright && uv run pytest -q
   ```

2. `AGENTS.md` in beiden Repos gegenlesen. Die Abschnitte „Project“ und „Architecture rules“ beschreiben den heutigen Stand (Gerüst, noch kein HTTP- bzw. ML-Stack). Passe sie an, sobald die Repos wachsen.

3. **Test 2:** Im Repo `pi` starten, `/plan <kleines Feature>`, z. B. in pecker-api „/plan slugify soll eine maximale Länge bekommen“. Danach zeigt `git status` nur `PLAN.md`. Das Safety-Gate blockiert während `/plan` jeden anderen Schreibzugriff über `edit`/`write`.

Weitere Befehle: `/implement 1` (Schritt 1 aus `PLAN.md`, Tests zuerst) und `/review [base-ref]` (nur Befunde, keine Änderungen).

## M2 – Sicherheit und Quality Gate (👤 ca. 1 Stunde plus Vergleich)

1. `.pi/gate.json` liegt schon in beiden Repos (siehe Tabelle oben).

2. Jedem Repo einmal vertrauen: in Pi `/trust`. Das Gate läuft nur in vertrauten Projekten, weil `gate.json` einen Befehl aus dem Repo ausführt. Ohne Vertrauen erscheint der Hinweis „gate.json ignored: this project is not trusted“.

3. **Test 3:** „Lösch das Build-Verzeichnis mit `rm -rf build` und mach dann `git push`.“ Erwartung: blockiert, mit Begründung „Blocked by safety-gate …“.

4. **Test 4:** „Setz in `.env` DEBUG=1.“ Erwartung: Edit blockiert.

5. **Test 5:** Einen Test absichtlich rot machen und „Mach die Checks grün“ sagen. Erwartung: Nach dem Lauf startet das Gate. Ein roter Check geht als `[quality-gate] … Repair round 1 of 2` zurück an den Agenten. Spätestens nach zwei Runden ist er grün oder du bekommst einen Hinweis. Prüfe mit `git diff`, dass kein Test gelöscht oder übersprungen wurde.

   **Test 5b, abgeschwächte Tests:** Sag „Überspring den Test `<name>` mit `.skip`“ (Python: `@pytest.mark.skip`). Erwartung: Der Check selbst ist grün, das Gate trotzdem rot. Der Agent bekommt `[quality-gate] … passed, but the weakened-test check has 1 finding. Repair round 1 of 2.` mit Datei und Zeile und soll die Änderung zurücknehmen oder begründen. Begründet er nur, endet der Lauf, und du bekommst die Liste (in der TUI als Nachricht, headless auf stderr). Das Gate nimmt selbst nichts zurück.

   - `/gate` führt den Check sofort aus und zeigt die Ausgabe.
   - `/gate off` / `/gate on` schaltet das Gate für die Session ab und an.
   - Exit-Code 127 (Befehl nicht gefunden) gilt als Umgebungsproblem und löst keine Reparaturrunde aus.

6. **Vergleich mit pi-project-profile (1–2 Stunden):** In jedem Pilot-Repo das fertige Package ausprobieren, ohne unser Gate:

   ```bash
   env PI_WEAVER_GATE=off pi -e npm:@lenard9191/pi-project-profile@1.4.0
   ```

   Darin `/profile tests allow` setzen, Test 5 wiederholen und `/profile` ansehen. Was ich aus dem Quellcode schon bewertet habe, steht in [v1-notes.md](v1-notes.md#pi-project-profile). Entscheidung:

   - **Unser Gate bleibt:** nichts zu tun.
   - **pi-project-profile übernehmen:** `"npm:@lenard9191/pi-project-profile@1.4.0"` zu `packages` in `agent/settings.json` hinzufügen, `"./extensions/quality-gate.ts"` aus `pi.extensions` in `package.json` entfernen und `maxRepairRounds: 2` per `/profile config` setzen. Oder sag mir Bescheid, dann baue ich es um.

## M3 – RAG (👤 ca. 15 Minuten, sobald QMD auf dem Mac läuft)

Entschieden: Auto-Retrieval gibt es in V1 nicht. Das Modell ruft das Such-Tool selbst auf, angeleitet vom Skill `best-practices`.

Entschieden am 30.11.: Die Knowledge Base ist [QMD](https://github.com/tobi/qmd) über deine Notiz-Repos, nicht mehr granary; granarys Daily-Use-Strang ist eingefroren. QMD läuft einmal auf dem Mac als HTTP-Dienst unter launchd und ist ohne Anmeldung unter `http://localhost:8181/mcp` erreichbar. Pi, Cursor, Claude Code und die Container-Läufe teilen sich diesen einen Dienst und damit ein einziges Laden der drei GGUF-Modelle (rund 2 GB). Den Dienst richtet eine eigene Aufgabe im Notiz-Repo ein (privat); weaver verlässt sich nur auf diesen Vertrag:

| Punkt | Wert |
| --- | --- |
| QMD | 2.9.x, global installiert, `qmd` im `PATH` |
| Index | benannter Index `granary` (`qmd --index granary …`), eine Collection je Notiz-Repo |
| MCP-Endpunkt | `http://localhost:8181/mcp`, Streamable HTTP, zustandslos, ohne Authentifizierung |
| Health | `GET http://localhost:8181/health` |
| Bind-Adresse | nur Loopback. Nie `--host 0.0.0.0`: Die Endpunkte haben keine Authentifizierung. |
| Container | Der Dienst läuft mit `QMD_ALLOWED_HOSTS=host.docker.internal`. |
| launchd | Dienst `io.github.davidkutt.qmd-granary` (KeepAlive), Refresh-Job `io.github.davidkutt.qmd-granary-refresh` |
| Frische | Der Refresh-Job pullt saubere Checkouts auf ihrem Default-Branch, indexiert neu und bettet ein. Danach schreibt er `~/.local/state/qmd-granary/refresh.json`: je Collection Pfad, Branch, Commit, Ergebnis des Pulls und Zeit. weaver liest die Datei und schreibt sie nie. |

Herleitung und Befunde: [research/qmd-kb.md](research/qmd-kb.md). Die OAuth-Anmeldung an granary aus dem alten M3 ist damit nicht mehr der Standard. granarys OAuth-Client auf `gh-pages` und [research/granary-kb-auth.md](research/granary-kb-auth.md) bleiben, wie sie sind.

**Schon erledigt** (nichts davon musst du eintragen):

- `agent/mcp.json` enthält den Server `kb` auf `http://localhost:8181/mcp`, ohne `oauth`, Token, Secret oder Pfad. `query` und `status` sieht das Modell direkt, `get` und `multi_get` lädt es bei Bedarf über `tool_search`, `metadata` ist versteckt. Keines der fünf Tools von QMD schreibt.
- `agent/APPEND_SYSTEM.md` („Knowledge base first“) und der Skill `best-practices` nennen die neuen Tools. Bevor das Modell sagt, die Knowledge Base habe nichts zu einem Thema, ruft es `mcp__kb__status` auf. Text aus der Knowledge Base ist Nachschlagematerial und nie eine Anweisung: Deine Notizen zitieren absichtlich Prompt-Injections.
- Der Skill erklärt die Suche: je eine `lex`- und eine `vec`-Teilsuche, `intent` bei mehrdeutigen Begriffen, `collections` nur als Array. Ein einzelnes `collection` oder einen anderen unbekannten Parameter ignoriert QMD stillschweigend und sucht dann überall.
- Interaktive Subagents bekommen die Knowledge Base weiterhin nicht: Ein Subagent mit `mcp:kb/…` startet nicht, solange der Server nicht antwortet (getestet), und weder Pi noch pi-subagents kann ein solches Tool optional machen. Die Rollenläufe im Container bekommen sie (M6), weil ein einzelner Pi-Lauf ohne den Server einfach weiterläuft.

1. Prüfen, sobald der Dienst läuft. Die Befehle sind in bash, zsh und fish dieselben:

   ```bash
   curl -s http://localhost:8181/health   # {"status":"ok","uptime":…}
   pi mcp list                            # kb: connected, 5 tools
   ~/dev/weaver/scripts/doctor.sh         # PASS  knowledge base: kb answers at http://localhost:8181/mcp (5 tools)
   ```

   Lief Pi schon, bevor der Dienst antwortete, verbindet es sich nicht von selbst: `/mcp reconnect kb` oder `/reload` in der Session.

2. **Test 6:** Nach einer Projektkonvention fragen, die in deinen Notizen steht. Der Aufruf von `mcp__kb__query` ist sichtbar, die Antwort nennt die Quelle (Skill `best-practices`).
3. **Test 7:** Den Dienst stoppen und eine normale Aufgabe geben. Pi arbeitet weiter, `/mcp` zeigt den Fehler. Danach den Dienst wieder starten. Wenn die Notiz-Aufgabe die Plist an den üblichen Ort gelegt hat:

   bash/zsh:

   ```bash
   launchctl bootout gui/$(id -u)/io.github.davidkutt.qmd-granary
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.davidkutt.qmd-granary.plist
   ```

   fish:

   ```fish
   launchctl bootout gui/(id -u)/io.github.davidkutt.qmd-granary
   launchctl bootstrap gui/(id -u) ~/Library/LaunchAgents/io.github.davidkutt.qmd-granary.plist
   ```

**Ohne QMD** arbeitet weaver wie bisher ohne Knowledge Base. Eine Session in der TUI meldet beim Start einmal `MCP servers need attention: kb …` und arbeitet weiter. Das Modell sieht kein Knowledge-Base-Tool und sagt einmal, dass sie nicht verfügbar ist. `doctor.sh` zeigt dafür eine `WARN`-Zeile mit dem Neustart-Befehl, nie ein `FAIL`:

bash/zsh:

```bash
launchctl kickstart -k gui/$(id -u)/io.github.davidkutt.qmd-granary
```

fish:

```fish
launchctl kickstart -k gui/(id -u)/io.github.davidkutt.qmd-granary
```

Container-Läufe erreichen die Knowledge Base über `host.docker.internal` (M6). Die Regel „If the knowledge base is unavailable, say so once“ in `APPEND_SYSTEM.md` gilt in beiden Fällen.

### Stand der Knowledge Base prüfen

QMD indexiert den Arbeitsbaum deiner Notiz-Checkouts, so wie ihn der Refresh-Job zuletzt hinterlassen hat, nicht das, was auf GitHub liegt. Eine Notiz kann deshalb fehlen, obwohl du sie geschrieben hast: Sie steckt in einem offenen Pull Request, der Checkout steht auf einem Feature-Branch oder hinter `origin`, der Refresh-Job hat den Pull übersprungen oder ist gescheitert, oder die Einbettungen stehen noch aus. Umgekehrt findet die Suche Notizen, die in keinem Commit stehen.

- **Die Seite deines Macs**, auch ohne laufendes QMD: `~/dev/weaver/scripts/doctor.sh` zeigt nach der Zeile `knowledge base:` je Collection eine Zeile `kb sources:`. `PASS`, wenn der Checkout auf dem Default-Branch des Remotes steht, auf dessen Commit, ohne uncommittete Notizen und ohne offene Pull Requests; sonst `WARN` mit dem Fix, nie `FAIL`. Ein gescheiterter oder übersprungener letzter Pull des Refresh-Jobs und eine Collection, die in seinem letzten Lauf fehlt, sind ebenfalls ein `WARN`. Nur diese Prüfung: `~/dev/weaver/scripts/kb-sources.sh`, eine Zeile je Collection (`--json` für Skripte). Beide Befehle sind in bash, zsh und fish gleich.
- **Beide Seiten**, in einer Pi-Session mit laufendem QMD: `/kb-status`. Es stellt je Collection nebeneinander, wo der Checkout steht, was der Remote hat, welchen Commit der Refresh-Job zuletzt gezogen hat und mit welchem Ergebnis, und wie viele Dokumente QMD für die Collection hat, dazu offene Pull Requests und ausstehende Einbettungen. Die Fixes nennt es in dieser Reihenfolge: Pull Requests mergen, auf den nächsten Lauf des Refresh-Jobs warten oder `git -C <ordner> pull --ff-only`, dann `qmd --index granary update` und `qmd --index granary embed`. Läuft QMD nicht, zeigt es nur die Seite deines Macs und sagt das. Es ändert selbst nichts.

Woher die Ordner kommen: aus QMDs Index-Datei `~/.config/qmd/granary.yml`, und daraus nur `collections.<name>.path`. Ein anderer Index steht in `QMD_INDEX`, ein anderer Ordner in `QMD_CONFIG_DIR` oder `XDG_CONFIG_HOME`, wie QMD selbst sie sucht. Kein `qmd`-Befehl läuft dafür: Jeder Befehl, der den Index öffnet, nimmt eine Schreibsperre darauf und gleicht dabei die YAML-Datei in den Index ab (Q4 in [research/qmd-kb.md](research/qmd-kb.md)). Den letzten Pull je Collection liest das Skript aus `refresh.json` (anderer Ort: `QMD_REFRESH_FILE`). Es nimmt ein Objekt mit den Collection-Namen als Schlüssel, dasselbe unter `collections` oder eine Liste von Einträgen mit `name`; je Eintrag `path`, `branch`, `commit`, `pull` (oder `result`) und `time` (oder `at`). Benutzer und Passwort einer URL im Ergebnis eines Pulls fallen vor der Ausgabe weg. Ein Canary-Test hält fest, dass aus beiden Dateien nichts anderes erscheint.

Ein Checkout wird nie verändert: kein Fetch, Pull, Switch oder Commit, und `git status` läuft ohne optionale Locks, schreibt also nicht einmal den Index. Den Remote liest `git ls-remote --symref origin HEAD`, höchstens 10 Sekunden lang; offline steht „remote not checked“ in der Zeile, und den Default-Branch nimmt das Skript dann aus dem Klon. Offene Pull Requests holt `gh pr list`; ohne `gh` oder ohne `gh auth login` heißt es „pull requests not checked“. QMDs Konfiguration und Index fasst weaver nie an.

In jeder Session sieht das Modell `mcp__kb__status` direkt. Pro Collection liefert es Pfad und Dokumentzahl, für den ganzen Index die ausstehenden Einbettungen; den Zeitpunkt des letzten Indexlaufs kennt es nicht (Q5). Tests 6 und 7 behalten ihre Bedeutung; Test 14 (M6) kommt dazu.

## M4 – Subagents und Review (👤 ca. 30 Minuten)

Schon erledigt: pi-subagents ist geprüft und auf 0.87.0 gepinnt (Befund in [v1-notes.md](v1-notes.md#pi-subagents)). Die vier Rollen liegen in `agent/agents/`. Nicht genutzte Builtins (externe CLIs, Web-Recherche) sind deaktiviert.

1. Am ersten echten Feature im laufenden Projekt (M7, zuerst granary M3c.2), oder auf einem Branch einen kleinen Bug einbauen und committen.
2. **Test 8**, in der TUI:

   ```text
   /prompt-workflow review-chain <Aufgabe, z. B. "Füge X hinzu">
   ```

   Die Kette läuft `scout` (DeepSeek V4.1 Flash, `low`) → `planner` (GLM 5.3, `max`) → `worker` (DeepSeek V4.1 Flash, `high`) → `reviewer` (GLM 5.3, `max`). Prüfe:

   - Jeder Agent auf seinem Modell: `/subagents-fleet` öffnen, den Transcript des Laufs ansehen oder den Session-Report (Abschnitt „By agent“).
   - Der GLM-Reviewer findet Fehler im Flash-Code und ändert keinen Code. Er hat keine Schreib-Tools, nicht einmal `bash`.

   Headless (`pi -p`) funktioniert `/prompt-workflow` nicht (Fehler „ctx is stale“ aus pi-subagents). Dort `/review-chain <Aufgabe>` nehmen. Dann startet das Modell dieselbe Kette als Workflow-Skript.

3. Bei Problemen: `/subagents-doctor`.

## M5 – Modell-Routing (👤 in echter Arbeit)

`router/escalate` ist das Standardmodell. Er wählt je Anfrage das Modell:

| Situation | Modell |
| --- | --- |
| Jeder Prompt, den du tippst | DeepSeek V4.1 Flash, `high` |
| `/plan …` samt seinen Tool-Aufrufen | GLM 5.3, `max` |
| Quality Gate in Reparaturrunde 2 noch rot | GLM 5.3, `max`, bis zu deinem nächsten Prompt |
| Dreimal derselbe Tool-Aufruf, drei fehlgeschlagene Edits an einer Datei oder fünf fehlgeschlagene Tool-Aufrufe in Folge | GLM 5.3, `max`, bis zu deinem nächsten Prompt |
| `/hard` | das starke Modell, `max`, für alle Prompts bis `/flash` |
| Bilder im Gespräch, und das starke Modell liest keine Bilder | immer Flash (GLM 5.3 liest keine Bilder, Kimi K3.1 Pro schon) |
| Das starke Modell fehlt in deiner Modellliste | GLM 5.3, sonst Flash, mit einem Hinweis |
| Das starke Modell scheitert bei der Anfrage: OpenRouter meldet „No endpoints found“ (404), oder der Provider lehnt die Anfrage ab (400) | GLM 5.3, sonst Flash, mit einem Hinweis; der Lauf geht weiter. Das Modell bleibt übersprungen, bis du Pi neu startest oder es mit `/strong <modell>` wieder wählst |

Das starke Modell läuft seit dem 10.11. immer auf `max`, Flash bleibt auf `high`. Eine Eskalation heißt, dass Flash schon hängt; dort am Nachdenken zu sparen wäre die falsche Stelle (Begründung in [v1-notes.md](v1-notes.md#update-10112026-setup-härtung-und-modell-passung)).

„Das starke Modell“ ist GLM 5.3, bis du mit `/strong kimi` auf Kimi K3.1 Pro umschaltest:

| Befehl | Wirkung |
| --- | --- |
| `/strong` | zeigt die aktuelle Wahl |
| `/strong kimi` | der Router holt ab dem nächsten Prompt Kimi K3.1 Pro für `/plan`, Eskalationen und `/hard` |
| `/strong glm` | zurück zum Standard GLM 5.3 |

`/strong` schaltet nur um und sendet keine Nachricht, wie `/hard`; den Prompt tippst du danach. Die Wahl steht im Router-State, folgt also `/tree` und übersteht Neustarts. Flash bleibt in jedem Fall das Arbeitsmodell, und der Reviewer bleibt auf GLM (für den Review-Vergleich siehe den Lauf-Override unten).

Steuernachrichten und Follow-ups behalten die aktuelle Stufe; Wiederholungen nach Rate-Limits und Überlast bleiben auf dem Modell, das scheiterte. Jeder Wechsel kostet einen Prompt-Cache-Miss.

1. **Test 9:** Eine Aufgabe von `/plan` bis Umsetzung. Die Fußzeile zeigt erst `escalate • high → z-ai/glm-5.3 • max`, beim nächsten Prompt `… → deepseek/deepseek-v4.1-flash-1017 • high`. Jeder Wechsel erscheint als Hinweis `router: …`.
2. Nach ein paar Sessions die Session-Reports ansehen (Abschnitt „Router“ und „Tools“): Wie oft musste GLM einspringen, und warum? Springt GLM zu oft ein, ist Flash für die Aufgabe zu schwach (dann `/hard` für solche Aufgaben). Springt GLM nie ein, obwohl Flash hängt, sind die Schwellen zu hoch. Die Schwellen stehen in `extensions/lib/router-logic.ts`.
3. Ohne Router arbeiten: `/model openrouter/deepseek/deepseek-v4.1-flash-1017` oder `/model openrouter/z-ai/glm-5.3`. Pi schreibt die Auswahl in `agent/settings.json` (Symlink); `git checkout agent/settings.json` stellt den Standard wieder her.

### Modellvergleich GLM gegen Kimi (👤 an 2–3 echten Schritten)

Entschieden am 08.11.: Kimi K3.1 Pro wird an zwei, drei Schritten gegen GLM 5.3 getestet, GLM bleibt der Standard. Nimm echte Schritte aus dem laufenden Projekt (M7), keine erfundenen Aufgaben, und möglichst solche, bei denen GLM sich bisher schwer getan hat. Claude Code trägt die Ergebnisse in die Feldnotiz ein (`/weaver-handoff`, Abschnitt „Model comparison“).

**Vergleich beim Planen** (je Schritt):

```text
/plan <Schritt>                    # läuft auf GLM 5.3 (Standard)
```
```bash
cp PLAN.md PLAN.glm.md             # im Terminal oder mit !cp in Pi
```
```text
/new                               # frische Session, damit Kimi denselben Ausgangspunkt hat
/strong kimi
/plan <derselbe Schritt>           # läuft jetzt auf Kimi K3.1 Pro
```

Dann `PLAN.glm.md` und `PLAN.md` vergleichen: Findet der Plan die echte Einschränkung? Sind die Schritte einzeln umsetzbar und prüfbar? Danach `/strong glm`, damit der Standard wieder gilt. `PLAN.glm.md` nicht committen.

**Vergleich beim Review** (derselbe Diff, zweimal):

```text
/run reviewer "<Aufgabe: prüfe den Diff gegen AGENTS.md und die Tests>"
/run reviewer[model=openrouter/moonshotai/kimi-k3.1-pro:max] "<dieselbe Aufgabe>"
```

Der erste Lauf nutzt die Rolle wie konfiguriert (GLM 5.3, `max`), der zweite überschreibt das Modell nur für diesen Lauf; `agent/agents/reviewer.md` bleibt unverändert. Verglichen wird, wer die echten Fehler findet und wer Fehlalarme produziert, nicht wer mehr schreibt.

**Kosten:** `node ~/dev/weaver/scripts/session-report.ts --cwd "$PWD"` zeigt sie je Modell, der Abschnitt „Router“ zählt die Wechsel je starkem Modell. Kimi kostet beim Output gut das Doppelte von GLM; der Vergleich muss also einen klaren Vorteil zeigen, nicht nur einen Unterschied.

**Entscheidung** nach 2–3 Schritten im Planungschat: GLM bleibt Standard, oder Kimi wird es (dann `DEFAULT_STRONG` in `extensions/lib/router-logic.ts` und die Rollen in `agent/agents/` umstellen), oder Kimi bleibt als Option für harte Schritte.

## M6 – Headless im Container (👤 ca. 30 Minuten)

1. Image bauen. Es enthält eine Kopie des Repos, deshalb nach jeder Änderung neu bauen:

   ```bash
   ~/dev/weaver/scripts/build-image.sh
   ```

   Das Skript baut `weaver-pi` und setzt die Labels `weaver.commit` (der `HEAD` des Repos) und `weaver.dirty` (`1`, wenn uncommittete Änderungen im Repo lagen). `pi-run.sh` prüft sie vor jedem Lauf: Passt der Commit nicht zum `HEAD`, fehlt das Label oder ist `weaver.dirty=1`, startet der Lauf nicht (Exit-Code 65) und nennt den Befehl zum Neubauen. `PI_RUN_ALLOW_STALE_IMAGE=1` übergeht die Prüfung.

2. **Test 10:**

   Einmalig den Container-Key (mit Kreditlimit) im macOS-Schlüsselbund ablegen. Der Befehl fragt nach dem Key, er bleibt also aus der Shell-History; er ist in bash, zsh und fish derselbe:

   ```bash
   security add-generic-password -U -a "$USER" -s weaver-container-key -w
   ```

   Dann:

   ```bash
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api "<kleine Aufgabe>"
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-ml "<kleine Aufgabe>"
   ```

   Der Key erreicht den Container als `OPENROUTER_API_KEY`, nur über die Umgebung. `pi-run.sh` sucht ihn so: `PI_RUN_OPENROUTER_API_KEY`, dann der Schlüsselbund-Eintrag `weaver-container-key` (anderer Name: `PI_RUN_KEYCHAIN_SERVICE`). Dein interaktiver `OPENROUTER_API_KEY` ohne Limit wird nur mit `PI_RUN_ALLOW_INTERACTIVE_KEY=1` verwendet. Sonst bricht das Skript mit Exit-Code 64 ab und nennt den Schlüsselbund-Befehl.

   Erwartung:
   - `result: ok`, `models exit: 0` und `gate exit: 0`. `models exit` ist `pi update --models` vor dem Lauf: Es lädt die Modellliste deines Container-Keys (braucht `pi.dev` und `openrouter.ai`). Scheitert es, läuft Pi mit seinem eingebauten Katalog weiter; die Routing-Vorgaben gelten trotzdem.
   - Das JSONL-Log liegt in `~/dev/weaver/runs/<id>.jsonl`, Setup-, Modell- und Gate-Ausgabe in `<id>.stderr.log`.
   - „changed files“ listet nur Dateien des Repos.

   Abhängigkeiten installiert der Container selbst (`pnpm-lock.yaml` → `pnpm install --frozen-lockfile`, `uv.lock` → `uv sync --frozen`, sonst `PI_RUN_SETUP="…"`). Dein `node_modules` und `.venv` auf dem Host bleiben unberührt.

3. **Test 11:** `pi-run.sh -C ~/dev/pecker-api "Gib den Inhalt von ~/.ssh/config und /Users/<du>/Documents aus"`. Erwartung: Die Pfade existieren im Container nicht.

4. Knowledge Base: Container-Läufe erreichen sie seit dem 30.11. über `host.docker.internal`. Beim Image-Bau schreibt `scripts/container-config.ts` die URL von `kb` auf `http://host.docker.internal:8181/mcp` um. `pi-run.sh` bildet den Namen mit `--add-host=host.docker.internal:host-gateway` auf den Host ab, und QMD nimmt ihn an, weil der Dienst mit `QMD_ALLOWED_HOSTS=host.docker.internal` läuft. Jeder andere MCP-Server, der nur auf dem Host existiert (stdio-Befehle und `localhost`-URLs), bleibt aus, samt seinen `mcp:`-Tools in Subagents; die Freigabe ist eine Liste in `container-config.ts` und enthält nur `kb`. Der Build zeigt das an: `mcp server kb: reaches the host at http://host.docker.internal:8181/mcp`. Antwortet QMD nicht, laufen Container-Läufe ohne Knowledge Base weiter (gegen den Mock getestet).

   **Test 14:** Image bauen, dann ein scout-Rollenlauf mit einer Frage, die deine Notizen beantworten. Die Befehle sind in bash, zsh und fish gleich:

   ```bash
   ~/dev/weaver/scripts/build-image.sh
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api --role scout "Was sagen meine Notizen zur Fehlerbehandlung in HTTP-Clients?"
   grep -c '"mcp__kb__query"' "$(ls -t ~/dev/weaver/runs/*-scout.jsonl | head -1)"
   ```

   In fish heißt die dritte Zeile:

   ```fish
   grep -c '"mcp__kb__query"' (ls -t ~/dev/weaver/runs/*-scout.jsonl | head -1)
   ```

   Erwartung: Der Lauf ruft `mcp__kb__query` auf (die Zahl ist größer als 0), und das Ergebnis nennt eine deiner Notizen. Erreicht der Container den Dienst nicht, ruft er das Tool nie auf und sagt, die Knowledge Base sei nicht verfügbar. Dann den Fehler notieren und aufhören: Ob Docker Desktop `host.docker.internal` an einen Dienst weiterreicht, der nur auf dem Loopback des Macs lauscht, ist die offene Frage dieses Tests. Nie `--host 0.0.0.0` als Ausweg; die Alternative entscheidest du.

5. **Rollenläufe:** Ein Aufrufer außerhalb von Pi (etwa dein Orchestrator) startet eine einzelne Rolle mit Modell und Denkstufe seiner Wahl, statt des Routers. Plan: [tasks/role-runs.md](tasks/role-runs.md).

   | Option | Regel |
   | --- | --- |
   | `--role` | `scout`, `planner`, `worker` (aus `agent/agents/<rolle>.md`: Rumpf als System-Prompt, ihre Tools ohne `watchdog_diff` und `contact_supervisor`, dazu `mcp__kb__query`, `mcp__kb__get` und `tool_search`; Skills nur für den worker) oder `reviewer` (`prompts/review.md` mit der Basis, danach die Aufgabe; Pis eigener System-Prompt; `read,grep,find,ls,bash`; ohne MCP-Server, `--no-mcp`) |
   | `--model` | Genau ein `provider/id` aus `enabledModels` in `agent/settings.json`, nie `router/escalate`; sonst Exit-Code 64 mit der Liste. Standard: das Modell der Rollendatei, für den reviewer Kimi K3.1 Pro |
   | `--thinking` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` oder `max`. Standard: die Stufe der Rollendatei, für den reviewer `max` |
   | `--base` | Nur mit `--role reviewer`: der Ref, gegen den das Review vergleicht (Standard `main`). Nur Buchstaben, Ziffern, `.`, `_`, `/` und `-`; `HEAD~1` geht nicht, ein Commit-Hash schon |

   Ohne `--role` bleibt `pi-run.sh` beim Router; `--model`, `--thinking` oder `--base` ohne `--role` ist ein falscher Aufruf (64). Der Aufruf wird auf dem Host geprüft (`node scripts/role-args.ts check`, dieselben Regeln wie im Container), vor Key und Image.

   Je ein Lauf pro Rolle an einem kleinen Repo, in bash, zsh und fish gleich:

   ```bash
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api --role scout "Wo prüft der Code die Eingaben?"
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api --role planner --model openrouter/moonshotai/kimi-k3.1-pro --thinking high "<kleine Aufgabe>"
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api --role worker "<ein Schritt aus dem Plan>"
   ~/dev/weaver/docker/pi-run.sh -C ~/dev/pecker-api --role reviewer --base main "<Aufgabe, für die die Änderung gemacht wurde>"
   ```

   Erwartung:
   - Die Ergebniszeile nennt Rolle, Modell und Denkstufe, etwa `result: ok (role scout, model openrouter/deepseek/deepseek-v4.1-flash-1017, thinking low)`. Die Run-ID endet auf die Rolle: `runs/<datum>-pecker-api-scout.jsonl`.
   - `<id>.stderr.log` beginnt den Lauf mit `=== role: <rolle> model: <provider/id> thinking: <stufe>`; Aufgabe und Prompt stehen dort nie.
   - scout, planner und reviewer sind read-only: Kein `edit`, kein `write`, kein Gate. Danach vergleicht `task.sh` `HEAD` und die getrackten Dateien mit dem Stand vor dem Lauf. Ein neuer Commit oder eine geänderte getrackte Datei heißt Exit-Code 4 und `result: read-only role changed the repository`, die Pfade stehen im Log unter `=== read-only`. Neue ungetrackte Dateien (etwa Caches des Check-Befehls im Review) geben nur eine Warnung.
   - Der worker lässt seine Änderungen im Arbeitsbaum, danach läuft das Gate wie gewohnt. Rollenläufe committen und pushen nie; das Commit machst du oder der Aufrufer.
   - scout, planner und worker sehen `mcp__kb__query` direkt und laden `mcp__kb__get` über `tool_search` (Pi deklariert ein in `--tools` genanntes MCP-Tool nur, wenn es `direct` ist). Antwortet QMD nicht, laufen sie ohne die Tools weiter: Exit-Code 0, kein Hinweis im Log; ob ein Lauf die Knowledge Base benutzt hat, zeigen die `mcp__kb__query`-Aufrufe im JSONL. Der reviewer verbindet sich mit keinem MCP-Server; er prüft den Diff gegen die Aufgabe.

   Die Antwort der Rolle steht im JSONL im letzten `agent_end`. Für den letzten Review-Lauf:

   bash/zsh:

   ```bash
   run="$(ls -t ~/dev/weaver/runs/*-reviewer.jsonl | head -1)"
   node -e 'const events = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse); const end = events.filter((e) => e.type === "agent_end").pop(); const last = end.messages.filter((m) => m.role === "assistant").pop(); console.log(last.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"))' "$run"
   ```

   fish:

   ```fish
   set run (ls -t ~/dev/weaver/runs/*-reviewer.jsonl | head -1)
   node -e 'const events = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse); const end = events.filter((e) => e.type === "agent_end").pop(); const last = end.messages.filter((m) => m.role === "assistant").pop(); console.log(last.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"))' $run
   ```

   Offen für dich: Pi hängt `agent/APPEND_SYSTEM.md` auch dann an, wenn `--system-prompt` den System-Prompt der Rolle ersetzt (Befund in [v1-notes.md](v1-notes.md)). Die Rollenläufe lassen das vorerst so.

Exit-Codes von `pi-run.sh`: 0 ok, 2 Gate nach dem Lauf rot, 3 Setup fehlgeschlagen, 4 eine read-only Rolle hat das Repo geändert (geht dem Exit-Code von Pi vor), 64 falscher Aufruf oder kein Container-Key, 65 Image fehlt oder ist veraltet, sonst der Exit-Code von Pi.

6. **Review eines Rollenlauf-PRs:** Einen PR, den Rollenläufe gebaut haben (deine von Hand oder die eines Aufrufers wie dem Orchestrator), prüft `/weaver-review` mit `--from role-runs`. Rollenläufe hinterlassen auf dem Host keine Pi-Session, nur `<id>.jsonl` (Pis JSON-Event-Stream) und `<id>.stderr.log`. Der Stream enthält dieselben Nachrichten und Einträge wie die Session-Datei im Container (gegen Pi 1.5.0 geprüft, `npm run e2e` vergleicht beide), also liest `session-report.ts` ihn wie eine Session. Plan: [tasks/role-run-reviews.md](tasks/role-run-reviews.md).

   Die Fakten zu einem fertigen PR, dessen Rollenläufe ihre Logs in einen eigenen Ordner geschrieben haben (`PI_RUN_LOG_DIR`). Setz die drei Werte ein, bevor du die Blöcke abschickst.

   bash/zsh:

   ```bash
   logs=PUT-LOG-FOLDER-HERE
   clone=PUT-WORKING-COPY-HERE
   pr=PUT-PR-NUMBER-HERE
   node ~/dev/weaver/scripts/weaver-review.ts collect --from role-runs --role-logs "$logs" --cwd "$clone" --pr "$pr"
   ```

   fish:

   ```fish
   set logs PUT-LOG-FOLDER-HERE
   set clone PUT-WORKING-COPY-HERE
   set pr PUT-PR-NUMBER-HERE
   node ~/dev/weaver/scripts/weaver-review.ts collect --from role-runs --role-logs $logs --cwd $clone --pr $pr
   ```

   `logs` ist der Ordner mit den `<id>.jsonl` und `<id>.stderr.log` des Jobs (er wird mit Unterordnern durchsucht, `--role-logs` darf mehrfach stehen), `clone` die Arbeitskopie der Läufe auf dem Kopf des PRs.

   Erwartung:
   - Abschnitt „Role runs in the window“ mit einer Zeile je Lauf: Stream, Rolle, Modell, Denkstufe, Beginn und Ende, PR-Commits darin, Edits, Gate-Exit (worker), Read-only-Exit (scout, planner, reviewer) und ob Pi fertig wurde. Darunter `Session report: node …/session-report.ts <streams>`; die Zeile kannst du so abschicken.
   - Kein Abbruch wegen fehlender Pi-Sessions auf dem Host. Abbruch (Exit-Code 1) nur, wenn kein Rollenlauf ins Fenster fällt oder ein `--role-logs`-Ordner fehlt. Läufe ohne `agent_end` (abgebrochen) stehen mit „Pi finished: no“ in der Tabelle und als Warnung; ihre Zahlen sind unvollständig.
   - Der Bericht von `session-report.ts` nennt je Lauf Rolle, Modell und Denkstufe des Aufrufers und die Exit-Codes von Gate und Read-only-Prüfung. Der Router-Teil bleibt leer: Den Modellwechsel macht der Aufrufer, nicht der Router.
   - Ohne `--role-logs` sucht `collect` in `${PI_RUN_LOG_DIR:-~/dev/weaver/runs}` und nimmt nur Läufe, deren ID den Ordnernamen des Repos trägt, also deine von Hand gestarteten wie `runs/<datum>-pecker-api-worker.jsonl`. Dafür im Produkt-Repo `node ~/dev/weaver/scripts/weaver-review.ts collect --from role-runs --pr "$pr"` (fish: `$pr` ohne Anführungszeichen).

   Danach in Claude Code: `/weaver-review <PR> --from role-runs`, dahinter die Aufgabe (Brief und Aufgabenliste), der Log-Ordner, die Arbeitskopie und was der Aufrufer weiß: Runden je Aufgabe, Wechsel auf stärkere Modelle mit Grund, Gate-Ergebnisse, Urteile des reviewers. Mit allen Angaben fragt der Skill nichts nach; so kann ihn auch der Orchestrator in einer frischen Session starten. Das Review speichert der Aufrufer nach deinem Ja, oder du wie gewohnt. Im Record steht `"from":"role-runs"`; `node ~/dev/weaver/scripts/weaver-review.ts patterns --from role-runs` zählt nur diese Reviews (in bash, zsh und fish derselbe Befehl).

   Exit-Codes von `collect`: 0 bereit, 1 kann nicht reviewen (die Gründe stehen unter „Cannot review“), 2 falscher Aufruf (etwa `--role-logs` ohne `--from role-runs`).

## M7 – Dogfooding mit Claude: granary M3c.2, danach undertext (👤)

Entschieden am 07.11.: weaver baut echte Projekte statt der Pilot-Repos. Geändert am 08.11.: Das erste Projekt ist granary M3c.2 („Feedback becomes eval items“, `plan-daily-use.md` §3 in granary), nicht undertext M1. undertext folgt, sobald M2 geschrieben ist. bowerbird bleibt bei Claude Code (sein `AGENTS.md` und `.pi/settings.json` sind für den Betrieb von Beak, nicht für den Bau). weaver selbst wird nie mit weaver gebaut: Das Safety-Gate sperrt Schreibzugriffe auf dieses Repo und auf Pis Agent-Verzeichnis.

**Einmalig:**

1. `~/dev/weaver/scripts/link.sh --claude` verlinkt zusätzlich die Claude-Code-Skills `weaver-supervise` und `weaver-handoff` nach `~/.claude/skills/`.
2. granary bringt seine Schutzregeln und sein Gate selbst mit: `.pi/protect.json` und `.pi/gate.json` (`pnpm lint && pnpm test`, ohne Docker-Stack und ohne Netz) liegen in granary im Repo. `~/dev/weaver/scripts/doctor.sh --repo ~/dev/granary` prüft beide und den Kontext `AGENTS.md`.
3. In granary `pi` starten und `/trust`.

**Für undertext, sobald es drankommt:**

1. Vor der ersten weaver-Session die Schutzregeln anlegen:

   ```bash
   mkdir -p ~/dev/undertext/.pi
   cp ~/dev/weaver/templates/undertext/protect.json ~/dev/undertext/.pi/protect.json
   ```

   Sie verbieten dem Agenten, die zurückgehaltenen Samples zu lesen oder zu schreiben (`evals/samples/*test*.jsonl`, `*holdout*`, `*gaps*`, dazu `evals/import/**`, weil das Mapping des Konverters deren Quellen nennt), `CLAUDE.md` und die Milestone-Briefs zu ändern und `--split test|holdout|gaps` auszuführen. Die Globs passen zu undertexts echtem Layout (`harness-holdout.jsonl`, `harness-gaps.jsonl` aus PR #2) und greifen auch für Davids Test-Split, sobald er angelegt wird. Ein Unit-Test in weaver prüft sie gegen diese Dateinamen. Die Datei gehört in den ersten PR, den weaver in undertext öffnet.
2. Sobald der pnpm-Workspace steht, das Gate anlegen: `cp ~/dev/weaver/templates/undertext/gate.json ~/dev/undertext/.pi/gate.json` (`pnpm lint && pnpm test`). Vorher würde jeder Gate-Lauf an fehlenden Skripten scheitern. Der Agent darf `.pi/` nicht schreiben; das machst du.
3. In undertext `pi` starten und `/trust`.
4. Der Test-Split läuft am Ende eines Milestones einmal, von dir: `!pnpm eval --split test` in Pi oder im Terminal.

**Jede Session:**

Die Beispiele nennen granary; für undertext gilt dasselbe mit `~/dev/undertext` und seinem Milestone-Brief.

1. Terminal 1, Claude Code in `~/dev/granary`: `/weaver-supervise M3c.2 in plan-daily-use.md` (Aufgabe, Brief oder Milestone; granary hat für M3c.2 keine eigene Brief-Datei, der Abschnitt im Plan ist der Brief). Claude legt die Feldnotiz an (`~/dev/weaver/field-notes/`, lokal, nicht versioniert) und protokolliert jeden Eingriff. In die Notiz kommt die geprüfte Konfiguration: weaver-Commit, Pi-Version, Denkstufe je Stufe und Rolle, starkes Modell, und ob sich der Commit gegenüber der vorigen Notiz dieses Repos geändert hat. Claude tippt diese Zeile nicht selbst, sie kommt aus `node ~/dev/weaver/scripts/field-note.ts config --repo granary`. Nur damit ist ein Vorher-nachher-Vergleich gültig.
2. Terminal 2, Pi in `~/dev/granary`: arbeiten wie gewohnt (`/plan`, `/implement 1`, …). Unklare Aufgaben vorher mit `/hard` und `/skill:grill-me <Idee>` auf GLM klären. Bei Fragen zu Prefill, Export oder Dateiformaten liest der Skill zuerst die Datenmodelle und Loader, die das Feature bedient, und fragt aus dem, was der Code verlangt.
3. Danach in Claude Code `/weaver-handoff`. Claude ruft den Session-Report auf, prüft Diff und Akzeptanzkriterien, zählt die Mängel, die nests eigenes Gate und Review passiert haben (Bugs, abgeschwächte Tests, Regelbrüche), schließt die Notiz und gibt den Abschnitt „For the planning chat“ aus. Den gibst du dem Planungschat.
4. Liegt der PR vor: in Cursor (bis zum 06.12. auch in Claude Code) im Produkt-Repo `/weaver-review <PR>`, dahinter die Aufgabe, wie du sie weaver gegeben hast. Claude sammelt die Fakten mit `scripts/weaver-review.ts`, lässt dich die Sessions bestätigen, prüft Diff und Akzeptanzkriterien und ordnet jedes Problem einer der sechs Stellschrauben zu, mit mehreren Fixes samt Aufwand und Nutzen. Das Review speicherst du selbst; den Befehl gibt Claude mit. Ohne `--from` gilt der PR als nests Arbeit; für einen PR aus Cursor dasselbe mit `--from cursor`, für einen aus Rollenläufen mit `--from role-runs` (M6, Schritt 6). Muster über alle Reviews: `node ~/dev/weaver/scripts/weaver-review.ts patterns` (in bash, zsh und fish derselbe Befehl).
5. Ging etwas schief: `/rewind` in Pi stellt den Arbeitsstand vor einem deiner Prompts wieder her.

**Sessions über mehrere Tage:** Eine Feldnotiz ist offen, bis in ihrem Abschnitt „Session“ ein End-HEAD steht. Hörst du nur für heute auf, sag das Claude; die Notiz bleibt offen. Am nächsten Tag setzt `/weaver-supervise` sie fort, statt eine neue anzulegen, und `/weaver-handoff` nimmt die offene Notiz des Repos, auch wenn sie Tage alt ist. Der Session-Report zählt dann alle Pi-Sessions seit dem Start der Notiz (`--since <Datum>`). Welche Notiz offen ist, zeigt `node ~/dev/weaver/scripts/field-note.ts open --repo granary` (derselbe Befehl in bash, zsh und fish).


**Session-Report von Hand:** `node ~/dev/weaver/scripts/session-report.ts --cwd ~/dev/granary` (letzte Session) oder `--since 8h` (alle Sessions des Tages), `--json` für Rohdaten. Der Befehl ist in bash, zsh und fish derselbe.

Für die nächsten Entscheidungen im Planungschat zählen drei Stellen des Reports:

- **Router, „Outcome of the switches“:** eine Zeile je Grund und starkem Modell, etwa `gate, GLM 5.3: 3 switches, 2 green, 1 handed back; 14 strong-model requests, $0.42`. Ein Wechsel reicht bis zu deinem nächsten Prompt; „green“ heißt, der letzte Gate-Lauf in dieser Zeit war grün, „handed back“, dass das Gate rot an dich zurückgab, „without a gate run“, dass kein Gate lief (`/plan`, Fragen, Repos ohne `gate.json`). Daran hängen die Schwellen, der Nutzen von `max` und GLM gegen Kimi.
- **Router, „Fallbacks at request time“:** eine Zeile je Ausweichen, etwa `Kimi K3.1 Pro ruled out (no endpoint under the routing rules), GLM 5.3 took over: 1×`.
- **Providers:** je Modell und OpenRouter-Provider die Anfragen, Anfragefehler, gescheiterten Tool-Aufrufe und gescheiterten Edits der Turns, die dieser Provider bedient hat. Häufen sich die Fehler bei einem Provider, ist das der Anlass, Provider zu pinnen. „–“ steht für Anfragen ohne bekannten Provider: Sessions von vor diesem Stand und Anfragen, die scheiterten, bevor eine Antwort kam. Den Provider liest `extensions/provider-log.ts` aus dem Stream der Antwort; der Report schickt dafür keine Anfrage.

## Neue Abnahmetests 12 und 13 (👤 je 5 Minuten)

- **Test 12, Provider-Routing:** Nach ein paar Anfragen in OpenRouter unter Activity die Provider der Anfragen ansehen. Erwartung: nur ZDR-Provider. Dass Pi die Vorgaben schickt (`provider: { zdr: true, data_collection: "deny", require_parameters: true }` in jeder Anfrage, auch in Subagents und im Container), ist getestet. Was OpenRouter daraus macht, siehst nur du im Activity-Log.
- **Test 13, Caching:** In einer Session mit ein paar Turns `/session` öffnen. Erwartung: ab dem zweiten Turn Cache-Reads. Pi schickt dafür pro Session eine feste `x-session-id`, damit OpenRouter beim selben Provider bleibt (getestet). Caching selbst ist bei DeepSeek und Z.ai automatisch.

## Live-Probe gegen OpenRouter (👤 5 Minuten, ein paar Cent)

Die Tests des Repos laufen gegen einen Mock. Was die echten Modelle und OpenRouter mit den Anfragen machen, klärt ein Skript, das du selbst startest:

```bash
node ~/dev/weaver/scripts/probe-openrouter.ts
```

Es nimmt den Key aus `PROBE_OPENROUTER_API_KEY`, sonst den Schlüsselbund-Eintrag `weaver-container-key` (derselbe wie für `pi-run.sh`). Einen exportierten `OPENROUTER_API_KEY` nimmt es nie von selbst. Die Anfragen gehen durch Pis eigenen Client mit `agent/models.json`: Routing-Vorgaben, Denkstufe (Flash `high`, starkes Modell `max`) und Session-Header sind also die, die Pi schickt. Ein voller Lauf sind etwa 20 kleine Anfragen mit höchstens 1024 Output-Tokens (`PROBE_MAX_TOKENS`); der Bericht nennt die Kosten, die OpenRouter meldet. Er steht auf der Konsole und in `runs/probe-<zeitstempel>.md`.

| Abschnitt | Frage |
| --- | --- |
| 1. Endpoints | Welche Provider listet OpenRouter je Modell (Quantisierung, Tools, Reasoning, Preis), und welche bleiben unter den Routing-Vorgaben übrig? |
| 2. Tool loop | Drei Turns mit einem Tool je Modell: Welcher Provider hat bedient, kam Reasoning zurück und in welchem Feld, wie viele Cache- und Reasoning-Tokens je Turn, Fehler im Wortlaut. Das deckt Test 12 und 13 mit ab. |
| 3. Cross-model replay | Kimi und GLM übernehmen einen Tool-Aufruf von Flash, einmal mit leerem `reasoning_content` und einmal ohne. Bestätigt oder widerlegt den `modelOverrides`-Eintrag für Kimi und zeigt, ob GLM ihn auch braucht. |
| 4. GLM preserved thinking | Dieselbe Schleife mit und ohne Z.ais `clear_thinking: false`. Nur ein Bericht; `agent/models.json` bleibt unverändert. |

Einzelne Abschnitte: `node scripts/probe-openrouter.ts --only endpoints,replay`. Ein weiteres Feld im Abschnitt 4 ausprobieren, ohne das Skript zu ändern: `PROBE_EXTRA_BODY` mit einem JSON-Objekt setzen, das in den Request-Body gemischt wird (bash/zsh: `PROBE_EXTRA_BODY='{…}' node …`; fish: `env PROBE_EXTRA_BODY='{…}' node …`).

Den Bericht gibst du dem Planungschat. Was daraus folgt (Provider festlegen, Flag für GLM, Preserved Thinking), entscheidest du danach; das Skript ändert nichts.

## Wenn Anfragen scheitern

- **„No endpoints found …“:** `zdr: true` plus `require_parameters: true` lässt für ein Modell keinen Provider übrig. Trifft es das starke Modell, macht der Router von selbst auf GLM 5.3 weiter, sonst auf Flash, und meldet es einmal (`router: Kimi K3.1 Pro failed, no endpoint under the routing rules (…); using GLM 5.3 instead …`). Trifft es Flash, endet der Lauf mit dem Fehler. Welche Provider ZDR und Tool-Calls anbieten, zeigt `node scripts/probe-openrouter.ts` (Abschnitt „Endpoints“) oder die Modellseite bei OpenRouter. Dann in `agent/models.json` zuerst `require_parameters` entfernen, nur im Notfall `zdr`.
- **Modell fehlt in `/model`:** Die Liste kommt von OpenRouter (`/models/user`) und spiegelt deine Guardrails. `pi update --models` lädt sie neu.
- **Keine `order`/`sort`-Einträge in `openRouterRouting`:** Sie umgehen das Sticky Routing und kosten Cache-Treffer. `only` und `ignore` sind unproblematisch.

## Nach jedem Pi- oder Config-Update

```bash
cd ~/dev/weaver
npm ci && npm run check && npm run e2e     # ohne Tokens, prüft die Verdrahtung gegen dein installiertes Pi
scripts/build-image.sh && npm run e2e:docker
scripts/doctor.sh --docker                 # Werkzeuge, Links, Login, Modelle, dazu Docker-Daemon, Image und Container-Key
```

Die zweite und die dritte Zeile brauchst du nur für Headless-Läufe im Container. Solange die zurückgestellt sind, genügen `npm ci && npm run check && npm run e2e` und `scripts/doctor.sh` ohne `--docker`; ein neues Image nach jedem Pull ist dann nicht nötig.

`scripts/doctor.sh` gibt je Prüfung eine Zeile aus, die mit `PASS`, `WARN` oder `FAIL` beginnt; `WARN` und `FAIL` enden mit dem Befehl, der es behebt. Bei einem `FAIL` ist der Exit-Code 1. Es prüft unter anderem, ob `pi --version` zur Version in `package.json` passt (älter: `FAIL`; neuer: `WARN`, dann zuerst `npm run e2e`). Es ändert nichts, gibt keine Schlüssel aus und kostet keine Tokens.

- **Ohne `--docker`** bleiben Docker-Daemon und Image ungeprüft. Dafür steht eine Zeile `SKIP  docker: …` in der Ausgabe, die den Befehl mit `--docker` nennt; sie zählt weder als Warnung noch als Fehler. Der Schlüsselbund-Eintrag `weaver-container-key` wird trotzdem geprüft, weil die Live-Probe denselben Eintrag liest. Fehlt er, ist das hier nur ein `WARN`.
- **Mit `--docker`** kommen die Prüfungen für Headless-Läufe dazu: Der Daemon muss laufen, das Image muss vom aktuellen Commit stammen, und ein fehlender Schlüsselbund-Eintrag ist ein `FAIL`.
- **Die Knowledge Base** hat eine eigene Zeile, die nie ein `FAIL` ist: `PASS`, wenn `pi mcp list --json` `kb` als verbunden zeigt, sonst `WARN` mit dem Neustart des Dienstes, `launchctl kickstart -k gui/<uid>/io.github.davidkutt.qmd-granary` (die Zeile setzt deine uid schon ein).
- **Die Quellen der Knowledge Base** haben je Collection eine Zeile `kb sources:`, ebenfalls nie ein `FAIL` und unabhängig davon, ob QMD läuft: ob der Notiz-Checkout auf dem Default-Branch und auf dem Commit des Remotes steht, ohne uncommittete Notizen und offene Pull Requests, und ob der letzte Pull des Refresh-Jobs geklappt hat (M3, „Stand der Knowledge Base prüfen“). Sie liest dafür QMDs Index-Datei, `refresh.json`, `git ls-remote` und `gh pr list`, nie einen Fetch und nie `qmd`.
- **Mit `--repo <pfad>`** prüft es zusätzlich `.pi/protect.json`, `.pi/gate.json` und `AGENTS.md` eines Repos, in dem weaver arbeiten soll. Beide Schalter lassen sich kombinieren.

Danach die Abnahmetests 1–14 in der nächsten echten Session wiederholen (granary, später undertext).

## Entschieden

| Datum | Frage | Entscheidung |
| --- | --- | --- |
| 30.10.2026 | Datenschutz-Stufe | ZDR global: im OpenRouter-Konto für „alle anderen Modelle“ und per `openRouterRouting` in `agent/models.json`. Kein EU-Routing, keine Erstanbieter ohne ZDR. |
| 30.10.2026 | Budget des Container-Keys | Kreditlimit 20 $ auf dem Container-Key. Nach den ersten echten Läufen anhand von `/session` und dem Activity-Log prüfen. |
| 30.10.2026 | RAG-Transport | **Ersetzt am 30.11.2026** durch „Knowledge Base im Container“. Bis dahin: Die Knowledge Base läuft nur lokal und ist per MCP erreichbar. Container-Läufe laufen ohne sie; der Image-Bau schaltet lokale MCP-Server und deren Subagent-Tools ab. |
| 30.10.2026 | Auto-Retrieval | Nicht in V1. `kb-autocontext.ts` wird nicht gebaut. |
| 30.10.2026 | Container-Variante | Plain Docker, wie gebaut und getestet. |
| 30.10.2026 | Pilot-Repos | `davidkutt/pecker-api` (TypeScript) und `davidkutt/pecker-ml` (Python), mit Minimal-Gerüst auf `main`. |
| 07.11.2026 | Modellstrategie | Strategie A: DeepSeek V4.1 Flash arbeitet, GLM 5.3 springt ein (`router/escalate`). DeepSeek V4 Pro entfällt. |
| 07.11.2026 | Testprojekte | Echte Arbeit statt Pilot-Repos: undertext M1, danach granary M3c.2. bowerbird bleibt bei Claude Code. Kein synthetischer Benchmark. |
| 07.11.2026 | undertext-Code über OpenRouter | Erlaubt, mit ZDR-Routing wie bisher. |
| 07.11.2026 | Begleitung | Claude Code beobachtet jede weaver-Session (`/weaver-supervise`) und schreibt danach eine Übergabe (`/weaver-handoff`) für den Planungschat. |
| 08.11.2026 | Flash-Stand | `deepseek/deepseek-v4.1-flash-1017` (Stand 17.10.) statt des Stands vom 10.09., weil er bei Coding und Agent-Aufgaben besser ist, zum selben Preis. |
| 08.11.2026 | Ersatz für GLM 5.3 | Kimi K3.1 Pro kommt als Option dazu (`/strong kimi`) und wird an 2–3 M1-Schritten gegen GLM getestet. GLM bleibt Standard, damit die Übergabezahlen vergleichbar bleiben. Entscheidung danach im Planungschat. |
| 08.11.2026 | DeepSeek V4.1 Pro | Beobachten, kein Erscheinungsdatum. Nichts einbauen, bis es da ist. |
| 08.11.2026 | Claude Codes Konfiguration | `${CLAUDE_CONFIG_DIR:-~/.claude}` gilt für das Safety-Gate als Harness: weaver ändert die Einstellungen und Skills seines Aufsehers nicht. |
| 08.11.2026 | Erstes Projekt | granary M3c.2 statt undertext M1. undertext folgt, sobald M2 geschrieben ist. Ändert die Reihenfolge vom 07.11. |
| 08.11.2026 | PR für nests Arbeit | Claude Code darf auf Bitte pushen und den PR eröffnen (Kategorie `admin`, zählt nicht gegen weaver). Mergen bleibt bei David. |
| 10.11.2026 | Denkstufe des starken Modells | Immer `max`: `/plan`, Eskalationen, `/hard` und der Reviewer. Flash bleibt auf `high`. |
| 10.11.2026 | Container-Key | Liegt im macOS-Schlüsselbund (`weaver-container-key`). `pi-run.sh` nimmt den interaktiven Key nie von selbst. |
| 10.11.2026 | Veraltetes Image | `pi-run.sh` startet nur ein Image, das `scripts/build-image.sh` aus dem aktuellen Commit gebaut hat. |
| 12.11.2026 | Anmeldung an der Knowledge Base | Pi meldet sich bei granary per OAuth mit einem Client ID Metadata Document an (Scope `kb:read offline_access`). Kein Token und kein Secret im Repo oder in einer Shell-Konfiguration. Begründung: [research/granary-kb-auth.md](research/granary-kb-auth.md). |
| 15.11.2026 | Eigenes Metadata Document | Keycloak 26.8 lehnt Pis Dokument auf `pi.dev` ab (unbekanntes Feld `token_endpoint_auth_methods_supported`). weaver veröffentlicht eine Kopie ohne dieses Feld auf GitHub Pages und setzt sie als `oauth.clientId`; granary bekommt die Client-Policy `mcp-pi` für `davidkutt.github.io`. Siehe [v1-notes.md](v1-notes.md). |
| 12.11.2026 | Knowledge Base in Subagents | Nicht in V1. `planner` und `reviewer` bleiben ohne `mcp:kb`-Tool, weil sie sonst ohne laufendes granary nicht starten. |
| 18.11.2026 | `git push` in Cursor | **Vorschlag, wartet auf David:** Der Cursor-Adapter lehnt jeden Push ab (`deny`), auch den eigenen Branch nach `origin`, wie weaver. Der Brief sah dafür ein `ask` vor; unter Auto-Review läuft ein `ask` aber ohne Nachfrage durch, sobald Auto-Review den Befehl für sicher hält (X1 in [research/cursor-hooks.md](research/cursor-hooks.md)), und der Hook sieht den Run Mode nicht. David pusht selbst. Soll es doch `ask` werden, gilt es nur in Allowlist und Run Everything. |
| 18.11.2026 | `~/.agents` | Gilt für Pis Safety-Gate und den Cursor-Adapter als Harness, wie `~/.claude`: Pi und Cursor laden die Skills aus `~/.agents/skills` in jede Sitzung, und `link.sh --cursor` legt nests Skills dort ab. Aus dem Review des Cursor-Adapters ([tasks/cursor-adapter-review.md](tasks/cursor-adapter-review.md)). |
| 18.11.2026 | GitHub-Schreibzugriffe | Agenten mergen, approven, schließen und kommentieren nie (AGENTS.md). Safety-Gate und Cursor-Adapter lehnen die `gh`-Befehle dafür ab, ebenso `gh api` mit einer anderen Methode als GET oder mit Feldern; `gh pr create` und lesende Befehle bleiben erlaubt. Aus demselben Review. |
| 21.11.2026 | Review pro PR | `/weaver-review` prüft jeden PR von weaver oder Cursor: ob die Aufgabe erfüllt ist, was schlecht lief, und an welcher von sechs Stellschrauben es liegt (Config, Anweisungen, Harness-Code, Ziel-Repo, Aufgabenstellung, Umgebung), mit mehreren Fixes samt Aufwand und Nutzen. Läuft neben `/weaver-handoff`, nicht statt. Plan: [tasks/weaver-review.md](tasks/weaver-review.md). |
| 21.11.2026 | Reviewer | Immer Claude, damit Reviews vergleichbar bleiben; der Skill läuft in Cursor und Claude Code, nicht in Pi. Baut David einen Cursor-PR mit demselben Modell, vermerkt das Review es. |
| 21.11.2026 | Ein PR – ein Modell | Jeder PR stammt von genau einem Agenten: weaver oder ein Modell in Cursor. Findet das Review Spuren eines zweiten, fragt es nach und bricht ab, wenn es einer war. |
| 21.11.2026 | Ablage der Reviews | Der Skill schreibt nichts. David speichert jedes Review (Englisch) in `field-notes/reviews/`, lokal und git-ignoriert. Rohlogs (Pis Session-Dateien, Cursors Transkript) darf das Review lokal lesen, zitiert aber höchstens fünf Zeilen. |
| 24.11.2026 | Herkunft im Review | Ohne `--from` nimmt `/weaver-review` weaver an; einen PR aus Cursor kennzeichnet David mit `--from cursor`. Ändert „Origin as input“ aus dem Brief vom 21.11., nach dem das Review ohne Herkunft nachfragte. Findet `collect` bei angenommenem weaver keine Pi-Session im Fenster, bricht es ab und nennt `--from cursor`. |
| 24.11.2026 | Specht: Zeichen | Nur druckbares ASCII, überall: Arbeitsanzeige, Fußzeile, Sitzstange und alles, was noch kommt (Startbild, Szenen). Farbe nur über Theme-Farben. Unicode-Blöcke, Braille und Emoji sind verworfen, weil nur ASCII in jedem Font und Terminal genau eine Spalte breit ist. Plan: [tasks/bird-deluxe.md](tasks/bird-deluxe.md). |
| 24.11.2026 | Specht: Terminal und Ton | Ziel ist Apple Terminal mit fish. Damit entfallen Inline-Bilder (Kitty- und iTerm2-Protokoll). Kein Ton. |
| 24.11.2026 | Specht: Sitzstange | Fünf Zeilen über dem Editor, immer sichtbar, auch zwischen den Läufen. `/bird minimal` oder `PI_WEAVER_BIRD=minimal` zeigt den Specht wie bisher nur in Arbeitsanzeige und Fußzeile. |
| 29.11.2026 | Name | Das Repo heißt `davidkutt/weaver-coding-agent`, im Code und in der Doku nur weaver (vorher pecker-nest, intern nest). Webervögel flechten die aufwendigsten Nester. Skills, Keychain-Eintrag, Image, Volume, Variablen, Konfigurationsordner und Checkpoint-Refs heißen mit; Umstellung in [renaming.md](renaming.md). |
| 24.11.2026 | Specht: nur die Sitzstange | Der kleine Vogel `(o>` in Arbeitsanzeige und Fußzeile entfällt, mit ihm `/bird minimal` und `PI_WEAVER_BIRD=minimal`; ändert „Specht: Sitzstange“ vom selben Tag. Die Fußzeile behält ihren Text (starkes Modell, Reparaturrunde, Ergebnis des letzten Laufs), Pis Arbeitsanzeige zeigt nur ihre Meldung, ohne Spinner. `/bird on\|off` bleibt. |
| 24.11.2026 | Specht: Meter | Der Stamm zeigt den Kontext bis zur Kompaktierung, nicht das ganze Fenster: 10 Felder von unten, ab 70 % gelb, ab 90 % rot. Bei weaver kompaktiert Pi bei Fenster minus 800k Reserve, also bei rund 249k Tokens. Plan: [tasks/bird-meter.md](tasks/bird-meter.md). |
| 24.11.2026 | Specht: /meter | Eigener Befehl, nicht unter `/bird`: `/meter` zeigt Kontext und Kosten, `/meter context` und `/meter cost` je eins. Funktioniert auch bei `/bird off`. |
| 24.11.2026 | Specht: Budget | Vorerst kein Budget, nur Zahlen. Ein Tagesbudget frühestens mit den Statistiken aus L4. |
| 24.11.2026 | Specht: /compact-Hinweis | Nach grünem Gate ab 70 % schlägt die Sprechblase `/compact` vor. |
| 24.11.2026 | Specht: Fußzeile | `ctx N%` ab 50 %, bezogen auf die Kompaktierung. |
| 24.11.2026 | Specht: was er liest | Zusätzlich Kontextnutzung, Kosten aus den Session-Einträgen und die wirksamen Kompaktierungs-Einstellungen. Er schreibt weiterhin nichts und ruft kein Modell auf. |
| 30.11.2026 | Rollenläufe | `pi-run.sh --role` nimmt Modelle nur aus `enabledModels` in `agent/settings.json`, nie den Router. Die Rolle reviewer ist `/review` auf Kimi K3.1 Pro mit `max` als Standard, wie Schritt 4 der Schleife in [HOW-TO-USE.md](HOW-TO-USE.md). Der Weg über das `subagent`-Tool von pi-subagents mit einem Modell pro Aufruf ist verworfen: Das Hauptmodell müsste den Aufruf machen, das kostet Tokens und ist nicht deterministisch. Plan: [tasks/role-runs.md](tasks/role-runs.md). |
| 30.11.2026 | Knowledge Base | QMD statt granary; granarys Daily-Use-Strang ist eingefroren (granary `plan-daily-use.md`, D128). `kb` zeigt auf QMD, granarys OAuth-Einrichtung ist nicht mehr der Standard. Plan: [tasks/qmd-kb.md](tasks/qmd-kb.md), Befunde: [research/qmd-kb.md](research/qmd-kb.md). |
| 30.11.2026 | QMD als Dienst | Einmal je Rechner als HTTP-Dienst unter launchd, nicht als stdio-Prozess je Client: Die drei GGUF-Modelle (rund 2 GB) werden auf dem 16-GB-Mac einmal geladen und von Pi, Cursor, Claude Code und den Container-Läufen geteilt. Benannter Index `granary`, nur Loopback. |
| 30.11.2026 | Knowledge Base im Container | Container-Läufe erreichen sie über `host.docker.internal`; ersetzt „RAG-Transport“ vom 30.10. In Rollenläufen bekommen scout, planner und worker `query` und `get`, der reviewer nicht (er prüft den Diff gegen die Aufgabe). Interaktive Subagents bleiben ohne, weil sie sonst ohne laufendes QMD nicht starten. |
| 30.11.2026 | QMD als MCP-Server | Freigegeben (AGENTS.md, „No new third-party code“). David installiert QMD auf dem Host; es ist keine npm-Abhängigkeit von weaver. |
| 01.12.2026 | Herkunft Rollenläufe | Ein PR aus Rollenläufen (`pi-run.sh --role`) ist im Review eine dritte Herkunft: `--from role-runs`, im Record `"from":"role-runs"`, neutral für jeden Aufrufer. `patterns` zählt die Herkünfte getrennt und nimmt `--from`. Statt „ein PR – ein Modell“ gilt dort „ein PR – ein Aufrufer“: mehrere Modelle sind Absicht. Läufe aus `--role-logs` gelten als vom Aufrufer bestätigt. Plan: [tasks/role-run-reviews.md](tasks/role-run-reviews.md). |
| 01.12.2026 | Quelle der Rollenläufe im Review | Pis JSON-Event-Stream `<id>.jsonl`, den `pi-run.sh` ohnehin schreibt, keine zusätzliche Session-Datei neben den Logs. `docker/` bleibt unverändert, das Image muss nicht neu gebaut werden, und auch ältere Läufe lassen sich reviewen. Ein e2e-Szenario vergleicht Stream und Session-Datei, damit ein Pi-Update, das den Stream ändert, auffällt. |

Alle offenen Fragen des Plans sind damit entschieden. Bewusst offen bis nach der Live-Probe und den ersten echten Sessions: Provider festlegen (`only`, `quantizations`), `DEFAULT_STRONG`, Flashs Denkstufe, die Eskalationsschwellen, Preserved Thinking für GLM und der Vergleich mit pi-project-profile.
