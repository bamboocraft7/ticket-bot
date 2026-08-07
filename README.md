# 🎫 Discord Ticket Bot mit Dashboard

Discord Ticket-Bot mit Web-Dashboard zum Verwalten der Tickets (anschauen, schließen, wieder öffnen, Transkripte kopieren). Läuft auf jedem Hosting mit Node.js 18+ – inklusive Konfiguration für **Fly.io** und **Render** (beide mit kostenlosem Tarif).

## Features

- **Ticket-Panel** per Slash-Command `/setup` erstellen (Embed + Button)
- User wählen per Dropdown ein **Thema** aus (Frage, Bug, Support, Zahlung, Sonstiges)
- **Privater Ticket-Channel** wird erstellt (nur User + Support-Rolle sehen ihn)
- **Übernehmen**, **Schließen** (mit 10s-Verzögerung) und **Wieder öffnen** direkt im Discord
- **Transkript** wird bei jedem Schließen gespeichert (letzte 100 Nachrichten)
- **Web-Dashboard**: Login per Passwort, Ticket-Liste, Detailansicht mit Transkript, Statistiken (offen/geschlossen/Thema), Schließen & Wieder öffnen per Klick
- **Live-Updates** im Dashboard über Socket.io (neue Tickets erscheinen sofort)
- **Log-Channel** für neue und geschlossene Tickets (optional)
- Datenbank: **SQLite** (eine Datei – einfach zu hosten, funktioniert überall)

## Voraussetzungen

- Node.js 18+ (lokal) – für Fly.io/Render nicht nötig
- Ein Discord-Server, auf dem du die Berechtigung `Server verwalten` hast
- Ein Discord-Bot (siehe unten)

## 1. Discord Bot erstellen

1. Gehe auf https://discord.com/developers/applications und klicke **New Application**
2. Gehe zu **Bot** → **Reset Token** → Token kopieren (für `DISCORD_TOKEN`)
3. Schalte unter **Bot → Privileged Gateway Intents** den Intent **Message Content** an
4. Unter **General Information** die **Application ID** kopieren (für `DISCORD_CLIENT_ID`)
5. Bot einladen – öffne diesen Link (ersetze `CLIENT_ID`):

```
https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot&permissions=268541424
```

Die Permission-Number beinhaltet: View Channel, Manage Channels, Manage Roles, Send Messages, Manage Messages, Embed Links, Attach Files, Read Message History.

6. Discord-Server: Erstelle eine **Ticket-Kategorie** und eine **Support-Rolle** (oder nutze bestehende). Kopiere deren IDs:
   - **Discord-Einstellungen → Erweitert → Entwicklermodus** aktivieren
   - Rechtsklick auf Kategorie/Rolle/Channel → **Channel-/Rollen-ID kopieren**

## 2. Lokal starten (Test)

```bash
cd TicketBot
cp .env.example .env   # und Werte eintragen
npm install
npm start
```

Dashboard: http://localhost:3000 (Login mit `DASHBOARD_PASSWORD`)

Im Discord dann im gewünschten Channel `/setup` ausführen – das Panel wird dort gepostet.

## 3. Auf Fly.io deployen (gratis)

1. Fly CLI installieren und einloggen: https://fly.io/docs/hands-on/install-flyctl/
2. In `fly.toml` unter `app = "..."` einen eindeutigen Namen eintragen
3. Secrets setzen:

```bash
fly secrets set DISCORD_TOKEN="dein_token"
fly secrets set DISCORD_GUILD_ID="deine_server_id"
fly secrets set SUPPORT_ROLE_ID="deine_support_role_id"
fly secrets set TICKET_CATEGORY_ID="deine_kategorie_id"
fly secrets set LOG_CHANNEL_ID="dein_log_channel_id"
fly secrets set DASHBOARD_PASSWORD="super_sicheres_passwort"
fly secrets set SESSION_SECRET="ein_langer_zufaelliger_string"
```

4. Volume für die SQLite-Datenbank anlegen und App starten:

```bash
fly volume create data --region fra --size 1
fly launch --no-deploy
fly deploy
```

5. Dashboard-URL anzeigen: `fly open`

Die Datenbank liegt dauerhaft auf dem Volume (`/data`), Tickets und Transkripte überleben also Redeploy-Neustarts.

## 4. Alternativ: Render (gratis)

`render.yaml` ist bereits dabei. Einfach auf https://render.com ein Blueprint bereitstellen:

1. **New → Blueprint** → Repository auswählen (enthält `render.yaml`)
2. Alle `sync: false` Variablen unter **Environment** ausfüllen
3. Deployen

Hinweis: Render schläft nach 15 Min. ohne Traffic ein (Free-Tarif) – der Bot ist dann offline, bis jemand das Dashboard öffnet. Für 24/7-Betrieb ist Fly.io besser geeignet.

## 5. Konfiguration (Umgebungsvariablen)

| Variable | Beschreibung |
|---|---|
| `DISCORD_TOKEN` | Bot-Token (Discord Developer Portal) |
| `DISCORD_CLIENT_ID` | Application ID des Bots (für den Einladungslink) |
| `DISCORD_GUILD_ID` | ID deines Servers |
| `SUPPORT_ROLE_ID` | Rolle, die Ticket-Channels sehen darf |
| `TICKET_CATEGORY_ID` | Kategorie, in der Ticket-Channels erstellt werden |
| `LOG_CHANNEL_ID` | Optional: Channel für Ticket-Logs |
| `DASHBOARD_PASSWORD` | Passwort für den Dashboard-Login |
| `SESSION_SECRET` | Zufälliger String für Session-Verschlüsselung |
| `PORT` | Port des Webservers (Standard 3000) |
| `DATA_DIR` | Ordner der SQLite-Datenbank (Fly: `/data`) |

## Bedienung

**Im Discord:**
- `/setup` → erstellt das Ticket-Panel im aktuellen Channel
- User klicken auf **🎫 Ticket erstellen** → Thema wählen → privater Channel öffnet sich
- Im Ticket: **🙋 Übernehmen** oder **🔒 Schließen** (Channel wird nach 10s gelöscht, Transkript bleibt gespeichert)
- Im Schließ-Embed: **🔓 Wieder öffnen** als Undo

**Im Dashboard:**
- Ticket aus Liste wählen → Details + Transkript
- **Schließen / Wieder öffnen** direkt im Dashboard
- **📋 Transkript kopieren** für Weiterleitung/Archiv
- Oben rechts: Live-Statistiken

## Troubleshooting

- **Slash-Command `/setup` fehlt:** Bot neu einladen oder Server neu starten, bis die Commands synchronisiert sind (bis zu 1 Stunde bei Discord).
- **„Du hast bereits ein offenes Ticket“:** Jeder User kann nur ein Ticket gleichzeitig offen haben.
- **Channel wird nicht erstellt:** Bot-Berechtigungen prüfen (Manage Channels, Manage Roles) – einladbar mit dem Permission-Link oben.
- **Datenverlust bei Fly.io:** Volume muss existieren – sonst wird `data.db` bei jedem Deploy neu erstellt (`fly volume create data`).
