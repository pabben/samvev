# Assistenttilgang

En assistent har en egen husholdningsbundet tilgang med en fast liste over
rettigheter. Den bruker Bearer-autentisering på assistent-API-et. Tilgangen
utløper etter 12 måneder og kan trekkes tilbake under **Mer → Assistenttilgang**
av en innlogget husstandsadministrator. Siden viser tilganger, sist brukt og
utløpsdato.

Utstedelse skjer via driftens CLI. Generer nøkkelen i den beskyttede lokale
mappen der klienten skal bruke den. CLI-en mottar bare SHA-256-hashen over
standard input til `npm run assistant:key --workspace @samvev/api -- issue --name NAME`. CLI-en velger bare automatisk når installasjonen har nøyaktig én live-husstand. Ved eksplisitt valg brukes `--household UUID`. Arbeidsstasjonens katalog og nøkkelfilen har modus 700 og 600.
Oppbevar nøkkelen i filen og send den over HTTPS i Authorization-headeren.

## Assistentens API

| Metode | Sti | Innhold |
| --- | --- | --- |
| GET | `/api/v1/assistant/people` | Person-ID og visningsnavn |
| GET | `/api/v1/assistant/displays` | Skjerminnstillinger og datatilganger |
| PATCH | `/api/v1/assistant/displays/:displayId` | Avgrensede skjerminnstillinger |
| GET, POST | `/api/v1/assistant/display-setups` | Liste og oppretting av skjermoppsett |
| PATCH | `/api/v1/assistant/display-setups/:setupId` | Oppsett, kort og personvalg |
| PATCH | `/api/v1/assistant/displays/:displayId/plan-grant` | Skjermens plantilgang |
| GET, PUT | `/api/v1/assistant/displays/:displayId/board-read-grants` | Skjermens lesetilgang til handleliste og middager |
| GET | `/api/v1/assistant/plan-kinds` | Plantyper og lagringstid |
| PATCH | `/api/v1/assistant/plan-kinds/:kindId` | Plantype og lagringstid for fremtidige planer |
| GET | `/api/v1/assistant/operations/connections` | Tilkoblingsstatus og avgrensede feilkoder |
| POST | `/api/v1/assistant/plans` | PDF og metadata inn, lagringskvittering ut |

PDF-opplastingen bruker samme multipart-felter, duplikatkontroll og lokale
tolkning som [planmottaket](PLAN_INBOX.md). Serveren kontrollerer live-tilgang
før operasjoner og registrerer assistentmutasjoner med aktørtypen `assistant`.
Eksisterende planer beholder lagringstiden ved en retensjonsendring gjort av
assistenten.

## MCP og tilbakeføring

Assistent-API-et bruker avgrensede tjenesteoperasjoner og relevante
rettighetsnavn fra MCP-utkastet. MCP krever fortsatt en egen gjennomgang av
OAuth-bundet samtykke, ressursgrenser, tilbakekalling og alle responsskjemaer
før det kan kobles til tjenesteoperasjonene.

Migrering 075 oppretter nøkkeltabellen. Ved applikasjonsrollback kan tabellen og
revisjonshistorikken beholdes. Trekk tilbake nøkkelen ved varig avvikling.
