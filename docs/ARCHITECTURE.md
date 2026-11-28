# Architektur

## Überblick

```
                ┌──────────────────────────── ein Node.js-Prozess ────────────────────────────┐
 Discord  ◄────►│ discord.js Client ──► ModuleManager ──► Module (events, leveling, …)        │
 Gateway/REST   │        ▲                    │  Fehler-Isolation + Circuit Breaker          │
                │        │                    ▼                                               │
                │   Discord-Cache        Scheduler (Erinnerungen, Tempbans, Zeitpläne …)      │
                │        │                    │                                               │
                │        ▼                    ▼                                               │
 Browser  ◄────►│ Express REST-API ◄──── LiveBus (EventEmitter) ────► socket.io (Live-Updates)│
 (Dashboard)    │        │                                                                    │
                └────────┼────────────────────────────────────────────────────────────────────┘
                         ▼
                    PostgreSQL (Prisma, parametrisierte Queries)
```

Bot und API laufen bewusst im selben Prozess: Das Dashboard kann Kanäle, Rollen und Mitgliederrechte direkt aus dem
Discord-Cache lesen und Änderungen (z. B. Rollenmenü veröffentlichen) sofort über den Bot ausführen – ohne zweite
Gateway-Verbindung. Für sehr große Installationen lässt sich der Bot später per discord.js-Sharding aufteilen;
alle Zustände liegen ohnehin in der Datenbank.

## Ordnerstruktur

```
voxel-bot/
├── prisma/
│   ├── schema.prisma            Datenmodell (33 Tabellen)
│   └── migrations/              versionierte SQL-Migrationen
├── src/
│   ├── index.ts                 Einstieg: DB → API → Discord-Login, sauberes Herunterfahren
│   ├── bot.ts                   Client (Intents/Partials/Cache-Limits), Modulregistrierung, Command-Deployment
│   ├── config.ts                .env-Validierung mit zod
│   ├── core/
│   │   ├── types.ts             BotModule-, SlashCommand-, Task-Schnittstellen
│   │   ├── moduleManager.ts     Event-/Interaktions-Routing, Fehler-Isolation, Circuit Breaker
│   │   ├── settings.ts          Modulstatus + Konfiguration pro Server (Cache, zod-Validierung)
│   │   ├── scheduler.ts         periodische Tasks ohne Überlappung
│   │   └── bus.ts               interner Event-Bus → WebSocket
│   ├── lib/                     Logger, Prisma, Krypto, Zeit/Zeitzonen, Dauer, Templates, Rechte, Embeds
│   ├── modules/
│   │   ├── core/                /help /ping /module /settings /zeitzone
│   │   ├── events/              logic.ts (rein) · render.ts · service.ts · index.ts (Commands/Buttons/Tasks)
│   │   ├── leveling/            xp.ts (rein) · card.ts (PNG) · service.ts · index.ts
│   │   ├── moderation/          automod.ts (rein) · service.ts (Fälle, Eskalation, Statistik) · index.ts
│   │   ├── roles/               logic.ts (rein) · service.ts · index.ts
│   │   ├── scoreboards/         elo.ts · bracket.ts (rein) · service.ts · tournament.ts · index.ts
│   │   └── automation/          engine.ts (Workflows, rein) · index.ts
│   ├── api/
│   │   ├── server.ts            Express, Helmet/CSP, Rate-Limit, CSRF, Fehlerbehandlung, socket.io
│   │   ├── auth.ts              Discord OAuth2, signierte Sessions, Token-Refresh
│   │   ├── access.ts            Zugriffsstufen VIEWER/EDITOR/ADMIN, Audit-Log
│   │   └── routes/              eine Datei pro Modul + öffentliche Ranglisten
│   └── scripts/deployCommands.ts
├── public/                      Dashboard (ES-Module ohne Build-Schritt)
│   ├── index.html · styles.css
│   └── js/ app.js · core.js · ui.js · pages/*.js
├── tests/                       vitest: Unit- und API-Integrationstests
├── Dockerfile · docker-compose.yml
└── docs/ARCHITECTURE.md
```

Konvention in jedem Modul: **reine Logik** (`logic.ts`, `xp.ts`, `elo.ts`, `automod.ts` …) ist frei von Discord und
Datenbank und vollständig unit-getestet; `service.ts` kapselt Datenbank + Discord; `index.ts` definiert Commands,
Event-Handler, Komponenten und Tasks.

## Modulsystem

```ts
interface BotModule<C> {
  name; displayName; description;
  toggleable; defaultEnabled;
  configSchema: ZodSchema<C>;          // Defaults + Validierung der Server-Konfiguration
  commands?: SlashCommand[];
  events?: { messageCreate?, guildMemberAdd?, … };
  handleComponent?(interaction);        // customId "<modul>:<aktion>:…"
  tasks?: { name, intervalMs, run }[];
  onReady?();
}
```

* **Aktivierung pro Server:** Vor jedem Event, Command und Button prüft der ModuleManager `settings.isEnabled(guild, modul)`.
  Deaktivierte Module reagieren nicht, ihre Commands antworten mit einem Hinweis.
* **Fehler-Isolation:** Jeder Modulaufruf läuft in `safeRun`. Fehler werden geloggt und gezählt; bei ≥ 25 Fehlern in
  5 Minuten wird nur dieses Modul 2 Minuten pausiert (Circuit Breaker) und im Dashboard gelb markiert.
  Der Rest des Bots läuft weiter. Prozessweite `unhandledRejection`/`uncaughtException` werden geloggt, nicht fatal.
* **Kommunikation zwischen Modulen** nur über den Bus (z. B. `levelUp` → Workflows mit Auslöser *Level-Up*) –
  ein deaktiviertes oder fehlerhaftes Modul blockiert kein anderes.

## Datenmodell (Auszug)

```
Guild ─┬─ GuildModule (enabled, config JSON)        DashboardSession (Tokens AES-GCM verschlüsselt)
       ├─ DashboardAccess / DashboardAudit           UserSettings (persönliche Zeitzone)
       ├─ Event ── EventParticipant (GOING/MAYBE/DECLINED/WAITLIST)
       ├─ MemberLevel · LevelReward
       ├─ ModCase (fortlaufende Nummer pro Server via CaseCounter) · AutomodRule
       ├─ RoleMenu ── RoleMenuOption · AutoRole · PendingAutoRole · ConditionalRole
       ├─ Scoreboard ─┬─ Season ── ScoreEntry (points, rating, highscore, wins/losses/draws, streak)
       │              ├─ Match ── MatchParticipant (team, ratingDelta)
       │              ├─ ScoreSubmission · ScoreLog · PlacementReward
       ├─ Tournament ── TournamentPlayer · TournamentMatch (round, slot)
       └─ CustomCommand · Trigger · ScheduledMessage · Workflow (conditions/actions JSON)
```

* **Strikte Server-Trennung:** Jede fachliche Tabelle hat `guildId` (Kaskaden-Löschung). Jede API-Abfrage filtert
  zusätzlich nach `guildId`; IDs aus dem Request (Kanal, Rolle) werden gegen den Cache *dieses* Servers geprüft.
* **Historische Ranglisten:** Beim Saisonende wird die Tabelle als JSON-Snapshot in `Season.snapshot` gespeichert;
  die Einträge der alten Saison bleiben erhalten.

## Wichtige Abläufe

* **Event-Anmeldung** – `Serializable`-Transaktion: Zusage → `GOING` oder `WAITLIST`; Absagen rücken Wartende nach
  (Benachrichtigung per DM). Nachrichten-Updates werden 1,5 s entprellt.
* **Wiederkehrende Events** – sobald eine Instanz beginnt, legt der Scheduler die nächste an. Gerechnet wird in der
  Zeitzone des Events (Luxon), damit 19:00 Uhr auch nach der Zeitumstellung 19:00 Uhr bleibt.
* **XP-Vergabe** – atomares `updateMany … WHERE lastXpAt < cutoff` setzt den Cooldown auch bei parallelen Nachrichten durch.
* **ELO** – Bestätigung eines Matches in einer `Serializable`-Transaktion (idempotent: nur `PENDING` wird verbucht).
  Teams spielen gegen das Durchschnittsrating der Gegner.
* **Erinnerungen/Ablauf** – Zustände (gesendete Erinnerungen, `nextRunAt`, `expiresAt`) werden *vor* dem Senden
  gespeichert: kein Doppelversand nach Neustart.

## Sicherheit

| Thema | Umsetzung |
|---|---|
| SQL-Injection | ausschließlich Prisma (parametrisiert), keine String-SQL |
| Eingaben | jedes API-Body/Query-Feld per zod validiert; Größenlimit 100 kB |
| Regex-Regeln (ReDoS) | `isSafeRegex` lehnt verschachtelte Quantoren, Rückverweise, Lookarounds und > 200 Zeichen ab |
| XSS | Dashboard escaped alle dynamischen Werte; strikte CSP (`script-src 'self'`, keine Inline-Skripte) |
| CSRF | `SameSite=Lax`-Cookie + Origin-Prüfung + Pflicht-Header `X-Requested-With` bei schreibenden Requests |
| Sessions | zufällige Session-ID in HS256-signiertem, httpOnly-Cookie; Session-Datensatz serverseitig widerrufbar |
| Tokens | OAuth2-Tokens AES-256-GCM-verschlüsselt in der DB; Bot-Token nur in Umgebungsvariablen; Logger schwärzt Secrets |
| Berechtigungen | Discord: `defaultMemberPermissions` + Laufzeitprüfung + Rollen-Hierarchie. Dashboard: *Server verwalten* = Admin, sonst explizite Freigabe (Lesen/Bearbeiten/Admin) |
| Massen-Erwähnungen | Bot-Standard `allowedMentions: users`; Benutzertexte werden von `@everyone/@here` befreit |
| Missbrauch | Rate-Limits (API 300/min, Login 20/min), Limits pro Server (50 Befehle/Workflows, 25 Rollen pro Menü) |
| Nachvollziehbarkeit | jede Moderationsaktion = nummerierter Fall + Mod-Log; jede Dashboard-Änderung = Audit-Eintrag |

## Discord-Rate-Limits

* discord.js reiht REST-Aufrufe pro Route automatisch ein und wartet bei 429 (geloggt auf `debug`).
* Häufig geänderte Nachrichten (Event-Teilnehmerlisten, öffentliche Leaderboards) werden **entprellt/gebündelt**.
* Massenoperationen sind begrenzt: Erinnerungs-DMs max. 100 pro Event, bedingte Rollen nur über gecachte Mitglieder,
  Custom-Command-Registrierung beim Start gestaffelt (1 s pro Server), Bulk-Delete nur für Nachrichten < 14 Tage.
* OAuth2-Aufrufe des Dashboards (`/users/@me/guilds`) werden 60 s gecacht; 429-Antworten werden mit `retry-after` wiederholt.

## Erweiterung um ein neues Modul

1. Ordner `src/modules/<name>/` mit `index.ts`, das ein `BotModule` exportiert.
2. Namen in `ModuleName` (`core/types.ts`) ergänzen und in `ALL_MODULES` (`bot.ts`) eintragen.
3. Tabellen in `prisma/schema.prisma` (mit `guildId` + Relation auf `Guild`), dann `npm run db:migrate`.
4. Optional: API-Router in `src/api/routes/` und Seite in `public/js/pages/`.
