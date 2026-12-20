# Kalenderkoblinger i Samvev

Samvev leser Google Kalender, Outlook/Microsoft 365 og HTTPS-baserte ICS-abonnementer. Microsoft-kalendere kan også endres fra Samvev når eieren slår det på for den enkelte kalenderen. Google og ICS er bare lesing. Samvev sender ikke invitasjoner. Spond bruker primært Home Assistant-adapteren i den samme kalenderlivssyklusen; Google-/Outlook-broen beholdes som eksplisitt alternativ. Se [Home Assistant](HOME_ASSISTANT.md).

## Bruk i appen

Åpne **Mer → Integrasjoner** (eller `/?tab=integrations`). Velg Google Kalender, Outlook eller Kalenderlenke (ICS). Hvis appregistreringen mangler, vises dette før ekstern innlogging. En installasjonsadministrator må først fullføre appregistreringen i GUI-veiviseren; det er ikke en feil ved din kalenderkonto.

1. Koble din egen konto med leverandørens samtykke, eller legg inn en ICS-abonnementslenke. `webcal://` normaliseres til HTTPS med samme sikkerhetskontroller. Ikke send private kalenderlenker, passord eller tokens i chat.
2. Velg kalender og **Gjelder hvem?**. Velg deretter separat hvem som kan lese innholdet og hvilke skjermer som kan vise det. En personkobling er ikke en leserettighet.
3. Åpne forhåndsvisning. Dette henter kalenderdata, men publiserer ingen avtaler. Kontroller tidspunkt, heldagshendelser, kilde og personvalg.
4. Aktiver abonnementet. Status viser siste vellykkede synk, pågående synk, feil eller behov for ny innlogging. Oppdater henter på nytt uten AI.
5. Koble fra når tilgangen skal avsluttes. Nye hentinger stoppes og de importerte visningene trekkes tilbake; egne Samvev-beskjeder og avtaler slettes ikke. Microsofts lokale frakobling er ikke en bekreftelse på at samtykket er fjernet hos Microsoft; fjern også Samvev i kontoens apprettigheter hvis ønskelig.

## Endre Outlook-avtaler fra Samvev

Redigering er av til den som eier kalendertilkoblingen, slår den på.

1. Åpne **Mer → Integrasjoner**, velg Outlook-kalenderen og finn **Endre avtaler fra Samvev**.
2. Velg **Godkjenn hos Microsoft**. Samvev ber da om `Calendars.ReadWrite`. Avbryter du, fortsetter lesingen som før.
3. Åpne kalenderen igjen og slå på **Tillat endringer i denne kalenderen**. Valget gjelder bare denne kalenderen.
4. Slå eventuelt på **La andre voksne endre avtaler her**. Det gjelder voksne som både kan administrere husstanden og se kalenderen.

Deretter viser kalenderoversikten **Ny avtale** og **Rediger avtale**. Barn og felles skjermer kan aldri endre avtaler.

- Er avtalen endret et annet sted etter at du åpnet den, stopper Samvev og ber deg hente den på nytt.
- Avtaler med deltakere må endres i Outlook, fordi Microsoft varsler deltakerne.
- I en serie endres bare den ene dagen. Hele serien endres i Outlook.
- Oversikten oppdateres rett etter lagring. Hvis Microsoft er nede akkurat da, skjer det ved neste synk.
- Hvem som opprettet, endret eller slettet, logges uten tittel eller annet innhold.

## Logg inn med Microsoft

Innlogging med Microsoft er et tillegg til passordet og gir ikke tilgang til kalenderen.

1. Logg inn med passord. Åpne **Dine innstillinger → Microsoft-konto → Koble til**.
2. Bekreft passordet og velg kontoen hos Microsoft.
3. Neste gang kan du velge **Logg inn med Microsoft**.

En ny person kan velge **Aktiver og koble til Microsoft** når invitasjonen godtas. En Microsoft-konto som ikke er koblet til, blir avvist; Samvev oppretter aldri en konto og bruker aldri e-postadressen til å finne en. **Koble fra** samme sted stopper Microsoft-innloggingen. Passordet virker hele tiden.

Innlogging krever klienthemmelighet og returadressen for innlogging, se oppsettet nedenfor. Se [ADR 0027](decisions/0027-microsoft-sign-in-and-opt-in-calendar-writing.md) for sikkerhetsvalgene.

### Jobb- og skolekontoer

En annen organisasjon kan kreve at administratoren der godkjenner Samvev, særlig fordi utgiveren ikke er verifisert hos Microsoft. Samvev forklarer dette før du går videre og hvis du kommer tilbake uten å godkjenne. Private Microsoft-kontoer trenger ikke administratorgodkjenning. Se [Microsofts forklaring](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview).

## Synkvindu

Nye kilder foreslår et vindu på siste 28 og neste 364 dager. Forhåndsvisning og synk bruker samme valgte vindu; eldre lagrede valg beholdes. Bare en komplett henting kan erstatte kalenderinnhold. Ved nettverks-/sidefeil beholdes siste gyldige innhold. Gjentatt synk gir ikke nye kopier. En avlyst og senere gjenopprettet forekomst får en ny intern incarnation, mens den gamle withdrawal-tombstonen beholdes. Ulike kilder slås ikke sammen bare fordi titlene ligner.

Henting er avgrenset til 100 sider, 10 000 hendelser og 8 MiB per snapshot;
provider-JSON har også en strømmet bytegrense. ICS-regler per time, minutt eller
sekund avvises før ekspansjon; daglige/ukentlige/månedlige/årlige gjentakelser
støttes innenfor vinduet og forekomstgrensen. For store svar gir en synlig feil
og beholder siste gyldige innhold. Maksimalt 12 aktive kalenderforbindelser per
husstand og varige konto-/husstands-/IP-grenser beskytter tunge operasjoner.

ICS laster hele svaret før datovinduet filtreres. Størrelsesgrensen er **8 MiB
som standard**, og kan settes mellom 5 og 16 MiB med `SAMVEV_ICS_MAX_BYTES`
(byte); ugyldige verdier eller verdier utenfor intervallet bruker 8 MiB.
Henting er tidsavgrenset til **15 sekunder** og høyst **tre omdirigeringer**.
Forekomstvinduet reduserer ikke nedlastingsstørrelsen, og oppdateringsforsinkelse
hos ICS-utgiveren er utenfor Samvevs kontroll.
Historiske enkeltavtaler utenfor vinduet bruker ikke forekomstgrensen på 10 000.
Gjentakelser beholder opprinnelig start, COUNT, unntak og flyttede forekomster.
Høyst fire ICS-nedlastinger/konverteringer kjører samtidig per API-prosess;
ekstra kall avvises umiddelbart som opptatt uten ventekø. Parsing skjer i høyst
to arbeidstråder per prosess, med fire ventende parserjobber; nye jobber utover
dette avvises som opptatt. Hver arbeidstråd har fem sekunders frist og
128 MiB grense for V8s gamle heap, i tillegg til 16 MiB for den unge heapen.
Dette er ikke en total RSS-grense for hele appen. Siste gyldige kalender beholdes
ved hente- eller parserfeil. Feiltypene skiller tilgang, feil lenketype, ugyldig
kalender, nettverk, nedlastingsfrist, parserfrist, minne og importgrenser.

En husstandsadministrator kan åpne **Kalenderlenke (ICS)** på en lagret
ICS-forbindelse for å lese, kopiere, åpne eller redigere hele adressen.
Adressen lagres fortsatt kryptert og returneres bare fra et separat,
administratorbeskyttet endepunkt uten mellomlagring. Den følger ikke med i
vanlige forbindelseslister, deltaker- eller skjermprojeksjoner. Endring av
adressen bevarer delingsvalg og siste gyldige innhold, markerer dette som
utdatert og avskjærer eldre pågående synkronisering. Skjermbilder fra
review-rutinen maskerer adressefeltet; administrasjonsvisningen gjør det ikke.

## Spond via kalender – alternativ

Velg **Spond via kalender**. I Spond aktiverer du kalendersynk og velger en konto som også finnes i Google Kalender eller Outlook. Kontroller i denne kontoens kalender at arrangementet vises; en lokal telefonkalender alene kan ikke leses av Samvev. Velg deretter den samme kalenderen i Samvev, forhåndsvis og knytt den til riktig person. Bruk en allerede tilkoblet kilde når den finnes, så det ikke oppstår en ekstra import.

Broen henter kalenderarrangementer. Spond-meldinger, oppmøte, svar og generell gruppeadministrasjon inngår ikke. Samvev spør ikke etter Spond-passord og bruker ingen udokumentert Spond-API.

## Installasjonsadministrator: engangsoppsett

Åpne **Integrasjoner → Kalenderoppsett** med `installation.manage`. En vanlig
husstandsadministrator eller et familiemedlem kan ikke endre installasjonens
leverandørregistrering. Google-/Microsoft-kontoer kobles deretter separat gjennom
leverandørens innlogging. Vanlige voksne kan administrere egne private koblinger;
deling til andre personer eller skjermer krever husstandsrettighetene. Barn og
skjermer får ikke kalenderadministrasjon.

Direkte innganger (krever innlogging):

- Google: `/?tab=integrations&setup=google`
- Microsoft: `/?tab=integrations&setup=microsoft`
- Spond/Home Assistant: `/?tab=integrations&setup=spond`

**Google – raskest:** Finn **Integrer kalender → Hemmelig adresse i iCal-format**
i [Google Kalender](https://calendar.google.com/), og lim den inn som en ICS-kilde
i Samvev. Dette krever ingen Cloud-app. Tilgangen er bare for lesing, og endringer
kan vises senere enn Samvevs synkintervall. Behandle lenken som en hemmelighet.
Google Workspace-administratorer kan skjule denne muligheten.
[Googles veiledning for iCal](https://support.google.com/calendar/answer/37648)

**Google – familieoppsett med kontopålogging:** Aktiver
[Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)
i et eget Cloud-prosjekt. Opprett en OAuth-klient av typen **Web application** med
returadressen fra Samvev. Importer web-klientens JSON, eller lim inn klient-ID og
klienthemmeligheten manuelt. Velg **External → In production** for flere
Google-kontoer, og fyll ut obligatoriske felter i **Branding**, inkludert
hjemmeside, personvern og vilkår. Google skiller disse kravene fra verifisering
av tilgangene. En begrenset målgruppe under 100 kan bruke en ubekreftet app og
får Googles advarsel når den ber om ikke-verifiserte sensitive tilganger.
Logo og innsending til verifisering er valgfrie for denne målgruppen, med
forbehold om Googles øvrige regler og eventuelle Workspace-retningslinjer.
[Branding](https://support.google.com/cloud/answer/15549049) ·
[Unntak for begrenset målgruppe](https://support.google.com/cloud/answer/13464323)

I **Testing** må de aktuelle Google-kontoene legges til som testbrukere.
Kalendertilgangen og refresh-token utløper etter sju dager i dette oppsettet.
Produksjonsstatus fjerner denne spesifikke testgrensen. Token kan fortsatt
utløpe eller trekkes tilbake av andre grunner. **Personal mode** kan brukes
for prosjektoppretterens egen konto. For flere Google-kontoer trengs et
External-prosjekt. Googles dokumenterte enhetskodeflyt har ingen Calendar-scope.
[Audience](https://support.google.com/cloud/answer/15549945) ·
[Tokenutløp](https://developers.google.com/identity/protocols/oauth2#expiration) ·
[Tillatte scope i enhetskodeflyten](https://developers.google.com/identity/protocols/oauth2/limited-input-device#allowedscopes)

Samvev ber om lesetilgangene `calendar.calendarlist.readonly` og
`calendar.events.readonly`, samt `openid` og `email`. Importerte endepunkter
brukes aldri til å styre nettverkskall. Bruk web-klientens JSON.

**Microsoft – enhetskode:** En registrering i Entra som tillater offentlige
klienter holder. Veien med enhetskode trenger klient-ID og autoriteten
`common` og har ingen klienthemmelighet eller returadresse. Jobb- og
skolekontoer er fortsatt underlagt organisasjonens samtykke- og tilgangsregler.

1. Opprett en [Entra-appregistrering](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)
   med støtte for både organisasjonskontoer og personlige Microsoft-kontoer.
2. Under **Authentication → Advanced settings** aktiverer du
   **Allow public client flows**.
3. Legg til de delegerte Microsoft Graph-tillatelsene
   `Calendars.Read`, `offline_access` og `User.Read`. Legg også til
   `Calendars.ReadWrite` hvis noen skal kunne endre avtaler.
4. Kopier **Application (client) ID** til Samvev. Velg Outlook, åpne
   Microsoft-lenken i veiviseren og tast inn koden fra Samvev.

Samvev bruker også OpenID-scope-ene `openid`, `profile` og `email` for å kjenne igjen
kontoen på tvers av de to innloggingsmåtene.

**Microsoft – nettleser med Entra:** Familiemedlemmer logger først inn med
sin vanlige Samvev-konto. Det første Microsoft-samtykket gjelder bare lesing av
Outlook-kalender og identifisering av den tilkoblede kalenderkontoen. Denne veien
kreves også for **Logg inn med Microsoft**.

1. I [Entra → App registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade),
   velg **New registration**. Velg organisasjonskataloger og personlige
   Microsoft-kontoer hvis begge skal støttes. Da bruker Samvev tenant `common`.
2. Under **Authentication → Add a platform**, velg **Web** og registrer
   `https://samvev.pabben.org/api/v1/calendar/oauth/microsoft/callback` nøyaktig,
   uten avsluttende skråstrek. For andre installasjoner kopierer du adressen som
   Samvev viser. Legg til `https://samvev.pabben.org/api/v1/auth/microsoft/callback`
   på samme plattform for innlogging med Microsoft. Nettleserflyten krever ingen
   offentlig klientflyt.
3. Under **API permissions → Add a permission → Microsoft Graph → Delegated permissions**
   velger du `Calendars.Read`, `offline_access`, `openid`, `email` og `profile`.
   Legg til `Calendars.ReadWrite` hvis noen skal kunne endre avtaler. Samvev ber
   om den først når eieren slår på redigering. Bruk ingen applikasjonstillatelser. Organisasjonens samtykkeregler
   gjelder. Eldre koblinger kan fornye sitt eksisterende `Calendars.ReadBasic`-samtykke.
4. Under **Certificates & secrets → Client secrets → New client secret**
   oppretter du en hemmelighet. Kopier **Value** mens den vises. Åpne
   [Outlook-oppsettet i Samvev](https://samvev.pabben.org/?tab=integrations&setup=microsoft)
   som installasjonsadministrator og velg
   **Nettleser med returadresse (kreves for innlogging med Microsoft)**.
   Fyll inn **Application (client) ID**, tenant og **Klienthemmelighetens verdi**.
   Lim hemmeligheten direkte i feltet. Samvev lagrer den kryptert.
5. Velg Outlook under Integrasjoner. Når hemmeligheten er lagret, brukes
   nettleseren; uten hemmelighet tilbys enhetskode. Godkjenn hos Microsoft, velg kalender,
   forhåndsvis og aktiver ønsket deling.

Se [Microsofts Entra-veiledning](https://learn.microsoft.com/en-us/graph/auth-register-app-v2)
og [samtykke og tillatelser](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-configure-app-access-web-apis).

**Outlook via kalenderlenke:** Åpne Outlook på nett og velg **Innstillinger →
Kalender → Delte kalendere → Publiser en kalender**. Velg kalender og hvor mye
som kan vises, publiser og kopier **ICS-lenken**. Lim den inn under
**Mer → Integrasjoner → Annen kalender · ICS** i Samvev, forhåndsvis og
aktiver. Samvev leser den periodisk etter valgt intervall. Alle som har lenken
kan lese de publiserte detaljene. Oppbevar lenken privat og opphev
publiseringen i Outlook når den ikke lenger trengs. Arbeidskontoens
administrator kan begrense publisering.
[Microsofts veiledning for publisering](https://support.microsoft.com/en-us/outlook/share-your-calendar-in-outlook-on-the-web).

Anonyme installasjonssider finnes på `/om`, `/personvern` og `/vilkar`. De bruker
samme installasjonsspesifikke kontaktkonfigurasjon; en administrator med
`installation.manage` kan oppdatere den under **Integrasjoner → Kalenderoppsett**.
Den offentlige DTO-en inneholder bare operatørnavn, postadresse og kontaktadresse.
Branding-tabellens sideadresser utledes fra installasjonens serverkonfigurerte
returadresse, ikke fra nettleserens tilfeldige LAN-/proxy-vertsnavn. For den
kjente installasjonen `samvev.pabben.org` vises `pabben.org` som autorisert domene.
Andre vertsnavn får ingen automatisk utledning; bekreft domenet med installasjonseier.
Innlogging er `/`, og innstillingslenken går til `/?tab=integrations`.

Appregistrering mangler, app konfigurert, konto tilkoblet og vellykket synk er
fire forskjellige tilstander. Lagret skjema betyr ikke at noen konto eller
kalender er kontrollert. Hemmeligheter returneres aldri fra API eller fylles inn
igjen i skjemaet. Endring er eksplisitt full erstatning; deaktivering krever
bekreftelse og stopper videre bruk av gammel registrering.

### Migrering og tilbakeføring av enhetskode

Migrering 050 legger til typen innloggingsforsøk og pollfrister. Eksisterende
forbindelser beholder nettlesermetoden. Stopp API og worker før tilbakeføring.
Utløp ventende enhetskodeforsøk og sett enhetskodeforbindelser på pause før en
eldre worker startes. Eldre kode kan ikke fornye offentlige klienters token.
Behold de krypterte dataene for fremoverretting. Se migreringens SQL-notat for
eventuell fjerning av de additive kolonnene.

### Migrering og tilbakeføring av innlogging og redigering

Migrering 077 legger bare til tabeller og kolonner. Redigering starter avslått for
alle kalendere, og eksisterende tilkoblinger beholder lesetilgangen. Eldre kode
starter på det nye skjemaet og leser fortsatt kalendere, også de med
`Calendars.ReadWrite`, fordi samtykket beholder `Calendars.Read`.

### Bytte av Microsoft-app

Appen i Entra kan byttes ut med en ny app, også i en annen tenant.

1. Registrer den nye appen med de samme returadressene og tillatelsene.
2. Lagre ny klient-ID og hemmelighet i **Kalenderoppsett**. Samvev merker da
   Outlook-tilkoblinger som ble godkjent med en annen app, og stopper synken.
3. Eieren av hver tilkobling velger **Erstatt Outlook-tilkobling** og godkjenner
   den nye appen. Kalendervalg, personer, deling og redigering må velges på nytt.

Innlogging med Microsoft trenger ikke ny kobling. Microsoft kan be brukeren
godkjenne den nye appen første gang.

Samvev gjenkjenner Microsoft-kontoer på tenant-ID og objekt-ID (`tid` og `oid`)
fra ID-tokenet, både ved innlogging og i kalendertilkoblinger. `sub` brukes ikke,
fordi den er forskjellig for hver app. Se [Microsofts forklaring](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference).

Hver tilkobling lagrer klient-ID-en den ble godkjent med. Den er ikke hemmelig.
Settes den gamle appen tilbake før tilkoblingen er erstattet, holder det å koble
til på nytt. Migrering 078 legger bare til dette feltet, og eldre kode ser bort
fra det. Tilkoblinger godkjent før migreringen gjenkjennes på `sub` én siste gang
og får den nye identiteten ved neste tilkobling. Ved tilbakeføring fortsetter
synken, men nyere tilkoblinger kan ikke godkjennes på nytt i eldre kode.

### Én konfigurasjonskilde og trygg overgang

Registrering lagres kryptert i `installation_calendar_provider_configs` med
installasjons-/leverandørbinding i den eksisterende vaulten. App og worker leser
samme kilde. Uten DB-rad brukes allerede eksisterende private miljøverdier. Når
administrator lagrer en rad, er den autoritativ; en disabled-rad faller **ikke**
tilbake til miljøverdier. .env redigeres ikke automatisk. Identisk klient med ny
hemmelighet bevarer kontoens refresh-token og fencer pågående arbeid; ny klient
krever nytt kontosamtykke. Ingen ekstra master-nøkkel eller konkurrerende cache.

Oppsettet må tas med i samme databasebackup og bruke eksisterende vault-nøkkel
ved restore. Gammel kode kan ikke lese GUI-registrering eller nye HA-koblinger;
se ADR 0023 og migrasjon 025 før image-rollback. Ikke erstatt live data med en
eldre backup uten en eksplisitt gjenopprettingsbeslutning.

Kilder kontrollert 14. oktober 2026:
[Google OAuth/tokenutløp](https://developers.google.com/identity/protocols/oauth2),
[Google app states](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview),
[Google Branding](https://support.google.com/cloud/answer/15549049),
[Google Testing](https://support.google.com/cloud/answer/15549945),
[Google personal-use verification exception](https://support.google.com/cloud/answer/13464323),
[Google web JSON](https://github.com/googleapis/google-api-python-client/blob/main/docs/client-secrets.md),
[Microsoft registrering](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app),
[Microsoft account types](https://learn.microsoft.com/en-us/entra/identity-platform/v2-supported-account-types),
[Microsoft tenant eligibility](https://learn.microsoft.com/en-us/entra/fundamentals/create-new-tenant),
[Microsoft calendarView](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0).

## Sikkerhet og bevis

OAuth bruker PKCE og kortlevd engangs state knyttet til den faktiske innloggede kontoen/sesjonen. Returen lander først på samme origin, der autentisert CSRF-beskyttet fullføring verifiserer bindingen. Leverandørtokens og ICS-lenker lagres kryptert; de publiseres ikke i kildeinformasjon eller feillogger. ICS-henting avviser private/lokale adresser, pinner DNS og kontrollerer hver omdirigering.

Runde-9-rapporten skiller isolerte adapter-/OAuth-tester, faktisk offentlig UI-kontroll og eventuell livekontroll med egen konto. Manglende registrering eller samtykke skal aldri merkes som en tilkoblet/live-verifisert kalender. Offisielle kilder kontrollert 14. oktober 2026: [Spond synk](https://help.spond.com/app/nb/articles/115529-kalendersynkronisering), [Spond kalenderkonto](https://help.spond.com/app/en/articles/361306-add-a-calendar-account-to-your-phone-settings).

Ved mislykket synk, deaktivert registrering eller tap av eierautorisasjon beholder
medlems- og skjermprojeksjoner siste gyldige kalenderinnhold med sanitisert
utdatert-status. Eierens kontodetaljer eller interne feil deles ikke. Videre
henting stoppes når eierautorisasjonen mangler.
