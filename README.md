# Voxel Bot – All-in-One Discord-Bot mit Web-Dashboard

Voxel Bot vereint in einem Bot, was sonst sechs Bots erledigen:

| Modul | Ersetzt | Kurz |
|---|---|---|
| **Events** | Apollo | Events mit Zu-/Absage-Buttons, Teilnehmerlimit + Warteliste, Erinnerungen (Kanal + DM), Serien (täglich/wöchentlich/14-tägig/monatlich), Zeitzonen, Kalender-Export (.ics) |
| **Level & XP** | Arcane, MEE6 | XP pro Nachricht und Sprachminute, Cooldown, Rollen-/Kanal-Boosts, Levelkarten (PNG), Ranglisten, Level-Belohnungen, eigene Level-Up-Texte |
| **Moderation** | Dyno, MEE6 | Ban/Tempban/Softban/Kick/Timeout, Warnsystem mit Eskalation, Purge, Fälle mit Nummern, Mod-/Nachrichten-/Mitglieder-Logs, AutoMod (11 Regeltypen), Raid-Schutz, Anti-Bot, Statistiken |
| **Reaction Roles** | Reaction Roles | Rollen per Emoji-Reaktion, Button oder Auswahlmenü, exklusive Gruppen, Voraussetzungs-Rolle, Autorollen beim Beitritt, bedingte Rollen |
| **Scoreboards** | Scoreboards | Punkte, ELO (auch Teams) und Highscores, Moderator-Bestätigung, Saisons mit Archiv, K.-o.-Turniere, Spielerprofile, Platzierungs-Rollen, öffentliche Leaderboards |
| **Automatisierung** | MEE6/Dyno | Eigene Slash-Commands, Trigger/Auto-Responder, geplante & wiederkehrende Nachrichten, Begrüßung/Abschied, Wenn-Dann-Workflows |

Jedes Modul lässt sich pro Server einzeln an- und ausschalten – im Dashboard oder mit `/module`.

---

## Schnellstart

### 1. Discord-Anwendung anlegen

1. <https://discord.com/developers/applications> → **New Application**.
2. **Bot** → *Reset Token* → Token kopieren (`DISCORD_TOKEN`).
3. **Bot → Privileged Gateway Intents**: **Server Members Intent** und **Message Content Intent** aktivieren
   (nötig für Beitritte/Autorollen/Raid-Schutz bzw. XP/AutoMod/Trigger).
4. **OAuth2**: *Client ID* (`DISCORD_CLIENT_ID`) und *Client Secret* (`DISCORD_CLIENT_SECRET`) kopieren.
   Unter *Redirects* eintragen: `https://deine-domain.de/auth/callback` (lokal: `http://localhost:3000/auth/callback`).

### 2. Konfiguration

```bash
cd voxel-bot
cp .env.example .env
# Werte eintragen. Schlüssel erzeugen:
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"   # SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"         # ENCRYPTION_KEY
```

### 3a. Start mit Docker (empfohlen)

```bash
docker compose up -d --build
```

Startet PostgreSQL und den Bot, wendet Datenbank-Migrationen an und öffnet das Dashboard auf Port 3000.

### 3b. Start ohne Docker

Voraussetzungen: Node.js ≥ 20.11, PostgreSQL ≥ 14.

```bash
npm install
npx prisma migrate deploy     # Tabellen anlegen
npm run build && npm start    # oder: npm run dev (mit Auto-Reload)
```

### 3c. Hosting-Panel (bot-hosting.net, Pterodactyl o. Ä.)

Solche Panels haben kein Docker und keine PostgreSQL-Datenbank – die Datenbank holst du dir kostenlos extern.

1. **Datenbank:** Auf <https://neon.tech> kostenlos registrieren → Projekt erstellen → *Connection string* kopieren
   (sieht aus wie `postgresql://user:passwort@ep-….neon.tech/neondb?sslmode=require`).
2. **Server im Panel** als **Node.js** (Version 20 oder neuer) anlegen.
3. **Dateien hochladen:** Den Inhalt dieses Repositorys (ohne `node_modules`) in den Server laden –
   oder im Panel unter *Startup* das Git-Repository eintragen, falls angeboten.
4. **`.env` anlegen** (im Datei-Manager des Panels):
   ```env
   DATABASE_URL=postgresql://…neon.tech/neondb?sslmode=require
   DISCORD_TOKEN=…
   DISCORD_CLIENT_ID=…
   DISCORD_CLIENT_SECRET=…
   DEV_GUILD_ID=deine-server-id
   PUBLIC_URL=http://<Server-IP>:<Port>
   SESSION_SECRET=mindestens-32-zufällige-zeichen
   ENCRYPTION_KEY=64-zeichen-aus-0-9-und-a-f
   NODE_ENV=production
   ```
   IP und Port stehen im Panel unter *Network*/*Allocation*. Den Port übernimmt der Bot automatisch.
5. **Startdatei** im Panel: `index.js` – dann **Start**. Beim ersten Start werden die Pakete installiert
   und die Datenbank-Tabellen automatisch angelegt.
6. Im Discord Developer Portal unter *OAuth2 → Redirects* `http://<Server-IP>:<Port>/auth/callback` eintragen.

### 4. Bot einladen

Im Dashboard auf **Bot einladen** klicken (die nötigen Berechtigungen sind vorausgefüllt).
Danach: Bot-Rolle in den Servereinstellungen **über** die Rollen ziehen, die er vergeben soll.

> **Tipp zum Entwickeln:** `DEV_GUILD_ID` setzen – dann sind Slash-Commands in diesem Server sofort verfügbar
> (globale Commands brauchen bei Discord bis zu einer Stunde).

---

## Befehle

| Modul | Befehle |
|---|---|
| Kern | `/help` `/ping` `/module list·enable·disable` `/settings timezone·dashboard` `/zeitzone` |
| Events | `/event create·edit·cancel·delete·list·info` |
| Level | `/rank` `/leaderboard` `/xp add·remove·set·reset·reset-all` `/levelrewards add·remove·list` |
| Moderation | `/ban` (mit `dauer` = Tempban) `/unban` `/kick` `/softban` `/timeout` `/untimeout` `/warn` `/warnings` `/delwarn` `/note` `/purge` `/case show·reason` `/lock` `/slowmode` `/modstats` `/automod setup·list·toggle·words` |
| Rollen | `/rolemenu create·add·remove·publish·delete·list` `/autorole add·remove·list` `/condrole add·remove·list` |
| Scoreboards | `/scoreboard create·delete·list·show·public·reward` `/points add·remove·set` `/highscore` `/match report·history` `/profile` `/season end·history` `/tournament create·start·win·show·cancel` |
| Automatisierung | `/customcommand add·remove·list` `/trigger add·remove·list` `/schedule add·remove·list` `/announce` `/greet welcome·goodbye·disable·test` `/workflow list·toggle` |

Jede administrative Aktion prüft die Berechtigung **zur Laufzeit** (zusätzlich zu Discords Command-Berechtigungen),
Moderationsbefehle prüfen außerdem die Rollen-Hierarchie von Moderator, Ziel und Bot.

### Beispiel: Minecraft-PvP-Liga

```
/scoreboard create name:PvP typ:ELO-Ranking spiel:Minecraft PvP moderator_rolle:@Schiedsrichter
/scoreboard public board:PvP kanal:#rangliste
/scoreboard reward board:PvP von:1 bis:1 rolle:@Champion
/match report board:PvP gewinner:@Steve verlierer:@Alex ergebnis:3:1   → Schiedsrichter bestätigt per Button
/tournament create name:Wintercup board:PvP max:16                      → Spieler melden sich per Button an
/season end board:PvP name:Saison 2                                    → Tabelle wird archiviert
```

---

## Dashboard

Erreichbar unter `PUBLIC_URL`. Anmeldung per Discord OAuth2 (Scopes `identify guilds`).

- Server-Auswahl (nur Server, auf denen du *Server verwalten* hast oder freigeschaltet wurdest)
- Modul-Schaltpult mit Live-Status (WebSocket)
- Eigene Seiten für Events, Level, Moderation, AutoMod, Rollen, Scoreboards, Automatisierung
- **Berechtigungen:** Rollen/Personen Lesen-, Bearbeiten- oder Admin-Zugriff geben; Änderungsprotokoll
- **Öffentliche Ranglisten** ohne Login: `https://…/#/public/<Server-ID>`

---

## Entwicklung & Tests

```bash
npm run dev          # Bot + Dashboard mit Auto-Reload
npm run typecheck    # TypeScript strikt
npm test             # Unit-Tests + API-Integrationstests (brauchen DATABASE_URL)
npm run db:migrate   # nach Änderungen an prisma/schema.prisma
```

Die Tests decken XP-Formel, ELO, Turnierbaum, AutoMod-Erkennung (inkl. Umgehungsversuchen und ReDoS-Schutz),
Zeitzonen/Sommerzeit, Rollenmenü-Logik, Workflows, Verschlüsselung und die Dashboard-API ab
(Login, CSRF, Zugriffsrechte, Validierung, ELO-Transaktion gegen echte PostgreSQL).

Architektur, Datenmodell und Sicherheitskonzept: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.
