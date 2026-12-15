# Last opp planer til Samvev

Du kan dele en PDF fra Meldinger eller Filer med en snarvei. Samvev lagrer
originalen og prøver å finne periode, huskepunkter, tider og steder lokalt.
Skannede eller passordbeskyttede dokumenter kan gi en tom oppsummering.
Originalen er fortsatt tilgjengelig med de vanlige tilgangene.

## Last opp i nettleseren

En innlogget husstandsadministrator kan åpne **Mer → Planer → Last opp plan**.
Velg en PDF på opptil 20 MiB, velg person eller **Hele familien** og plantype,
og skriv eventuelt en tittel. På iPhone kan du velge dokumentet fra **Filer**
i Safari eller i Samvev-appen på hjemskjermen. På PC brukes systemets filvelger.

Opplastingen bruker den vanlige økten. Kvitteringen skiller mellom en ny og
en allerede lagret plan, og arkivet oppdateres med gjeldende filtre. Ved feil
beholdes valgene slik at du kan prøve igjen. Opplastingen registreres med
kontoen som lastet opp. PDF-en behandles lokalt på samme måte som fra Snarveier.

## Sett opp snarveien

1. Åpne **Mer → Planer → Send planer fra iPhone** i Samvev. Opprett en
   opplastingsnøkkel med et gjenkjennelig navn. Kopier nøkkelen mens den vises.
2. Opprett snarveien **Send til Samvev**. Åpne detaljene for snarveien, slå på
   **Vis i delingsarket** og la snarveien motta filer. Bruk **Snarvei-inndata**
   som filen som skal sendes.
3. Bruk **Velg fra liste** eller **Velg fra meny** for person og plantype.
   Oppskriften i Samvev viser navnet og verdien som skal sendes for hver person
   og type. Velg husstandsverdien for en plan som gjelder hele familien.
4. Bruk **Hent innhold fra URL** med adressen som vises i Samvev, metoden
   **POST** og **Skjema** som forespørselskropp. Legg til `file` av typen Fil
   og `subject` og `kind` av typen Tekst. Sett eventuelt `title` som tekst.
   Legg til headeren `Authorization` med verdien `Bearer ` etterfulgt av nøkkelen.
5. Bruk **Hent ordlisteverdi** med nøkkelen `melding` fra resultatet.
   Vis den med **Vis varsling**. Prøv deretter med en syntetisk PDF fra Filer.

Behandle snarveien som privat når den inneholder opplastingsnøkkelen. Trekk
nøkkelen tilbake i Samvev hvis den kommer på avveie. Det er mulig å lage en
ny nøkkel uten å endre planene som allerede er lagret.

Apple beskriver [deling fra en annen app](https://support.apple.com/guide/shortcuts/launch-a-shortcut-from-another-app-apd163eb9f95/ios)
og [POST med skjema i Snarveier](https://support.apple.com/guide/shortcuts/request-your-first-api-apd58d46713f/ios).

## Tilgang fra iPhone

Telefonen må nå installasjonens HTTPS-adresse. En lokal HTTPS-adresse kan
fungere på hjemmenettet. Utenfor hjemmenettet må Pabben velge en godkjent privat
rute, for eksempel via Pangolin, og kontrollere at den slipper gjennom multipart
og Authorization-headeren. Samvev-publisering og nettverksoppsett tilhører
oppgave #24. Prøv med en syntetisk PDF før virkelige planer.

## Tavle og arkiv

Legg til kortet **Planer** i skjermoppsettet. Gi skjermen lesetilgang under
enhetens datatilganger. Sammendrag og original-PDF er to separate valg.
For personplaner må personen også være valgt for skjermen og ha
profiltilgang der. Personvernmodus skjuler planene. Originalene kan
inneholde informasjon om barn, så kontroller skjermens plassering før
du gir tilgang til originalene.

Arkivet kan filtreres etter person, type og periode. Når en nyere plan
overtar for den samme personen og perioden, beholdes den tidligere planen i
arkivet til lagringstiden utløper eller en administrator sletter den. En ukeplan,
treningsplan eller kampplan beholdes som standard i 12 måneder. Andre planer
beholdes i 24 måneder. Administrator kan endre lagringstid per type eller
beholde en type til den slettes manuelt. Lagringstiden regnes fra periodens
slutt. En kortere lagringstid gjelder også for arkiverte planer og kan føre
til automatisk sletting.

## Test med curl

Sett `SAMVEV_URL` til din godkjente Samvev-adresse og
`SAMVEV_PLAN_TOKEN` til nøkkelen i ditt lokale skall. Bruk en syntetisk PDF.

```sh
curl --fail-with-body "${SAMVEV_URL}/api/v1/plan-inbox" \
  -H "Authorization: Bearer ${SAMVEV_PLAN_TOKEN}" \
  -H 'Accept-Language: nb' \
  -F 'file=@synthetic-plan.pdf;type=application/pdf' \
  -F 'subject=household' \
  -F 'kind=weekly'
```

For en person bruker du ID-en som står ved siden av personens navn i
oppskriften. Bruk en eksisterende typenøkkel, for eksempel `weekly`,
`training`, `match` eller `other`. Du kan legge ved valgfritt `title`.
Filen kan være opptil 20 MiB. Husstanden kan lagre inntil 1 GiB med
originaler. Innsending støtter også `ukeplan`, `trening`, `kamp` og `annet`
som aliaser for standardtypene. Gjentatt innsending med samme person og type
returnerer den eksisterende planen.

## Lokal behandling

PDF-tekst leses lokalt. Dokumentene sendes ikke til en ekstern KI-tjeneste.
Tolkningen er best effort og bør sammenholdes med originalen når en dato
eller aktivitet er viktig. Hvis dokumentet mangler en entydig dato, markeres
perioden som antatt. En datert ny plan kan erstatte tavlevisningen for samme
periode uten å endre de opplastede PDF-ene.


## Migrering og tilbakeføring

Migrering 051 legger til husholdningsbundne plantyper, opplastingsnøkler,
arkiv og skjermtilganger. De nye skjermtilgangene er avslått som standard.
Ved tilbakeføring kan en eldre API- og worker-versjon kjøres med de additive
tabellene beholdt for senere gjenopptaking. Ikke fjern plantabellene for å
tilbakeføre kode. PDF-er og opplysninger som er slettet etter utløp eller en
manuell bekreftelse, kan bare gjenopprettes fra en egnet sikkerhetskopi.
