# Umbenennung: pecker-nest → weaver

Stand: 29.11.2026. Das Repo heißt auf GitHub `davidkutt/weaver-coding-agent`, im Code und in der Doku nur **weaver**. Webervögel flechten die aufwendigsten Nester.

## Was sich geändert hat

| Vorher | Jetzt |
|---|---|
| Repo `davidkutt/pecker-nest`, Checkout `~/dev/pecker-nest` | Repo `davidkutt/weaver-coding-agent`, Checkout `~/dev/weaver` |
| Skills `nest-review`, `nest-supervise`, `nest-handoff` | `weaver-review`, `weaver-supervise`, `weaver-handoff` |
| Keychain-Eintrag `pecker-nest-container-key` | `weaver-container-key` |
| Docker-Image `pecker-nest-pi`, Labels `nest.commit`/`nest.dirty`, Volume `pecker-nest-sessions` | `weaver-pi`, `weaver.commit`/`weaver.dirty`, `weaver-sessions` |
| `PI_NEST_CHECKPOINT`, `PI_NEST_BIRD`, `PI_NEST_GATE` | `PI_WEAVER_CHECKPOINT`, `PI_WEAVER_BIRD`, `PI_WEAVER_GATE` |
| `~/.config/pecker-nest/`, `~/.local/state/pecker-nest/` | `~/.config/weaver/`, `~/.local/state/weaver/` |
| Checkpoints unter `refs/nest/checkpoints/` | `refs/weaver/checkpoints/` |
| Pi-Client für granary: `https://davidkutt.github.io/pecker-nest/oauth/pi-client.json` | `https://davidkutt.github.io/weaver-coding-agent/oauth/pi-client.json` |
| `GROVE_DIR` (Pfad zu grove) | `GRANARY_DIR`, Standard `~/dev/granary` |

Die anderen Repos heißen jetzt granary (`granary-rag`), granary-research, granary-study, nuthatch, cowbird, shrike, bowerbird und magpie.

## Umstellen auf dem Mac

Reihenfolge einhalten: erst das Repo auf GitHub umbenennen, dann den PR in `gh-pages` mergen (sonst passt `client_id` nicht zur URL), dann diesen PR mergen.

1. Checkout verschieben und Remote setzen.

   bash/zsh und fish gleich:

   ```bash
   mv ~/dev/pecker-nest ~/dev/weaver
   git -C ~/dev/weaver remote set-url origin https://github.com/davidkutt/weaver-coding-agent.git
   git -C ~/dev/weaver pull
   ```

2. Alte Links entfernen und neu verlinken. Die alten Skill-Links zeigen ins verschobene Verzeichnis und laden sonst als Leichen.

   bash/zsh:

   ```bash
   rm -f ~/.claude/skills/nest-* ~/.cursor/skills/nest-* ~/.pi/agent/skills/nest-*
   ~/dev/weaver/scripts/link.sh --claude --cursor --pi
   ~/dev/weaver/scripts/link.sh --check --claude --cursor --pi
   ```

   fish:

   ```fish
   rm -f ~/.claude/skills/nest-* ~/.cursor/skills/nest-* ~/.pi/agent/skills/nest-*
   ~/dev/weaver/scripts/link.sh --claude --cursor --pi
   ~/dev/weaver/scripts/link.sh --check --claude --cursor --pi
   ```

   fish meldet `No matches for wildcard`, wenn es einen der Ordner nicht gibt. Das ist harmlos.

3. Konfiguration und Zustand umziehen.

   bash/zsh und fish gleich:

   ```bash
   mv ~/.config/pecker-nest ~/.config/weaver
   mv ~/.local/state/pecker-nest ~/.local/state/weaver
   ```

4. Container-Key in den neuen Keychain-Eintrag kopieren, prüfen, alten löschen. Der Key erscheint dabei nicht im Terminal.

   bash/zsh:

   ```bash
   security add-generic-password -U -a "$USER" -s weaver-container-key -w "$(security find-generic-password -a "$USER" -s pecker-nest-container-key -w)"
   security find-generic-password -a "$USER" -s weaver-container-key >/dev/null && security delete-generic-password -a "$USER" -s pecker-nest-container-key
   ```

   fish:

   ```fish
   security add-generic-password -U -a $USER -s weaver-container-key -w (security find-generic-password -a $USER -s pecker-nest-container-key -w)
   security find-generic-password -a $USER -s weaver-container-key >/dev/null; and security delete-generic-password -a $USER -s pecker-nest-container-key
   ```

5. Image neu bauen, altes Image löschen. Das alte Volume `pecker-nest-sessions` enthält die bisherigen Container-Sessions. Lösche es erst, wenn du sie nicht mehr brauchst.

   bash/zsh und fish gleich:

   ```bash
   ~/dev/weaver/scripts/build-image.sh
   docker image rm pecker-nest-pi
   ```

6. Variablen in `~/.config/fish/config.fish` (oder `~/.zshrc`) umbenennen, falls gesetzt: `PI_NEST_*` → `PI_WEAVER_*`, `GROVE_DIR` → `GRANARY_DIR`.

7. Checkpoints in jedem Repo umhängen, in dem du mit weaver gearbeitet hast (sonst findet `/rewind` die alten nicht). Im jeweiligen Repo:

   bash/zsh:

   ```bash
   git for-each-ref --format='%(refname)' refs/nest/ | while read -r ref; do git update-ref "refs/weaver/${ref#refs/nest/}" "$ref" && git update-ref -d "$ref"; done
   ```

   fish:

   ```fish
   for ref in (git for-each-ref --format='%(refname)' refs/nest/)
       git update-ref refs/weaver/(string replace refs/nest/ '' $ref) $ref; and git update-ref -d $ref
   end
   ```

8. Pi neu bei granary anmelden, weil sich die Client-ID geändert hat. Die Keycloak-Policy `mcp-pi` prüft nur den Host `davidkutt.github.io` und bleibt, wie sie ist. Seit dem 30.11. entfällt dieser Schritt: `kb` ist QMD ohne Anmeldung (RUNBOOK, M3).

   bash/zsh und fish gleich:

   ```bash
   pi mcp login kb
   ```

9. Prüfen.

   bash/zsh und fish gleich:

   ```bash
   ~/dev/weaver/scripts/doctor.sh --docker
   ```
