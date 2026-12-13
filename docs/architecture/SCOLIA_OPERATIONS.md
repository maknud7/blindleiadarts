# Scolia – driftsprinsipper og pilotgodkjenning

Status: styrende krav. Verifisert i kildekode er ikke det samme som godkjent fysisk drift. Pilot er ikke godkjent før sjekklisten nedenfor er gjennomført.

## Ufravikelige premisser

1. Scolia-appen skal være tilgjengelig til ordinær trening/Local Game når skiva ikke benyttes i Blindleia. Brukeren skal ikke trenge å be en administrator om hjelp til normal trening.
2. Skivenummer, serienummer, fast nettbrett og midlertidig disposisjon av fysisk Scolia er separate begreper. Frikobling skal aldri slette paring eller historikk.
3. Én aktiv scoringkontekst per fysisk skive. Blindleia kobler opp ved aktiv scoring, ikke ved bare planlagt turnering, og frigir når behovet opphører. TEST-lease er eksplisitt og tidsavgrenset; PROD-reservasjon har prioritet foran TEST.
4. Ingen automatisk forceConnect i PROD eller TEST, heller ikke ved reconnect. Direkte Scolia-bruk avsluttes av personen på stedet før Blindleia-kamp. Ingen automatisk overtakelse av en lokal kamp. Ved konflikt skal turneringen kunne fortsette manuelt.
5. Blindleia er fasit for spillere, turrekkefølge, poeng, bust, checkout, legs, kampresultat, statistikk og ELO. Scolia leverer kastehendelser til samme kampmotor som manuell scoring.
6. Ved nettverksbrudd: behold registrerte kast, gå til manuell fallback, ikke anta replay fra Scolia. Gjenopptakelse krever tilgjengelig fysisk enhet og eksplisitt scoreavstemming. Ikke gjenta mutasjoner ukritisk. Deduplisering og varig spool skal hindre doble/mistede mottatte hendelser.
7. Turnering skal kunne gjennomføres uten Magnus, utvikler, personlig innlogging, SQL, GitHub, Railway eller tilgang til hemmeligheter. Teknisk eskalering er aldri en forutsetning for å spille ferdig.
8. Vis tydelig om skiva er ledig, frikoblet, kobler til, i bruk, i konflikt/offline, i manuell fallback eller må avstemmes. Normal dvale er frisk. En teknisk feil skal ikke presenteres som klar skive. Frigivelse skal verifiseres, ikke antas av UI-status alene.

## Klubbens driftsrutine

**Roller:** Vanlig spiller bruker Scolia-app eller Blindleia Kiosk. Utpekt klubbadministrator/turneringsleder har ordinær autorisert tilgang til PROD Utstyr og turneringsledelse. Superadmin/driftsansvarlig håndterer teknisk hosting, sertifikater og hemmeligheter. Minst to andre klubbutpekte personer skal kunne rutinen; bruk personlige kontoer og avklar lokal kontaktvei.

**Før turnering:** Åpne Klubbadmin → Utstyr i PROD. Sjekk at fysisk skive og kiosk stemmer. Avslutt lokale Scolia-kamper; koble eventuelt til Blindleia igjen med «Koble til Blindleia». Ikke endre serienummer/token eller opprette skiva på nytt. Start én pilotkamp; se at kast treffer rett spiller/leg og at både kioskscore og Live oppdateres. Hvis oppkobling feiler, fortsett manuelt.

**Under kamp:** Ved manglende/feil kast, stopp kastingen kort og sammenlign canonical score, spiller i tur, og visit som eventuelt pågår. På kiosken velg «Fortsett manuelt» når nødvendig, bekreft og fullfør samme kamp. Ikke registrer allerede bokførte kast en gang til. Når Scolia er tilgjengelig igjen, velg «Score er avstemt – bruk Scolia igjen» bare etter kontroll. Ved tvil fortsett manuelt og avtal eventuell scorekorreksjon med turneringsleder.

**Mellom/etter kamper:** Ledige skiver skal ikke ha en aktiv Scolia-forbindelse. Dersom medlemmet ikke får startet Local Game, bruk «Frikoble Scolia» i PROD Utstyr, vent opptil ca. 12 sekunder (konfigurert forventning, ikke bekreftet fysisk ACK), test direkte bruk. «Koble til Blindleia» ved neste turneringsbehov. Ikke frikoble en pågående kamp uten å først avklare manuell fallback med spillerne. Hvis problemet vedvarer, eskaler med skivenummer, tid, skjermstatus og kamp-ID; aldri del token eller passord.

## Godkjenningskrav før første ordinære Scolia-turnering

- [ ] Verifiser faktisk deployet bridge-versjon, PROD-router, hardwarekonfigurasjon og at forceConnect ikke sendes, også med gammel konfig eller TEST-lease.
- [ ] Start og spill Local Game direkte uten Blindleia-kamp; la Blindleia være åpen på samme nettbrett uten å beslaglegge skiva.
- [ ] Forsøk Blindleia-oppkobling mens en lokal kamp pågår: ingen tvangsovertakelse; tydelig konflikt/fallback.
- [ ] Gjennomfør SC-OWN-01–10: test mulig overtakelse fra Scolia-appen, konto-/skivekonflikt, reconnect og selvstendig gjenoppretting.
- [ ] Avslutt lokal kamp, start Blindleia-kamp: rett skive, spiller, visit, checkout, leg og resultat.
- [ ] Avslutt Blindleia-kamp; bekreft faktisk frigivelse og start Local Game igjen uten omparing.
- [ ] Frikoble/koble til fra ordinær klubbadmin. Verifiser at skive/serienummer/paring beholdes.
- [ ] Test aktiv TEST-lease, utløp, PROD-reservasjon/preemption og ingen hendelser i feil miljø. Gjennomfør uten å forstyrre ekte turnering.
- [ ] Simuler nettbrudd, feil kast, bust, uferdig visit og reconnect; fullfør manuelt og test eksplisitt avstemt gjenopptakelse. Verifiser ingen dobbeltkast og riktig statistikk.
- [ ] Kjør blandet turnering med én Scolia-skive og øvrige manuelle; sjekk kampavslutning, sluttspill, ELO, Live og responstid.
- [ ] La minst to andre operatører gjennomføre rutinen uten veiledning fra utvikler. Noter hvem, dato, resultat, avvik og ansvarlig for oppfølging.
- [ ] Først etter godkjent pilot: utvid gradvis til flere Scolia-skiver. Ved kritisk avvik går klubben tilbake til manuell scoring, uten å avbryte turneringen.

## Eget testscenario: Scolia-appen forsøker å overta Blindleia

**Uavklart leverandøratferd:** Det er ikke fastslått om åpning av Scolia-appen, valg av skive, oppstart av Local Game, kontoens samtidige sesjoner eller andre handlinger kan bryte en aktiv External API-forbindelse. Tidligere observasjoner av konflikt mellom nettbrett er hypoteser, ikke bevis for hvilken handling som utløser dette. Test begge retninger uavhengig. Ikke bruk en ekte turneringskamp.

### Arkitekturkrav ved konflikt

- Blindleia skal ikke tvangsovertake en ekstern sesjon eller havne i en gjentatt kamp om eierskap. Reconnect skal være ikke-preemptiv, med begrenset backoff og tydelig manuell fallback. Verifiser at ordinær reconnect faktisk respekterer ekstern sesjon; fravær av forceConnect alene er ikke fysisk bevis.
- Hvis API-forbindelsen brytes under kamp, må det oppdages og vises lokalt på kiosken. Behold bokførte visits og kampstatus, gå til manuell fallback og sperr automatisk scoring til eksplisitt avstemming.
- Skille mellom dokumentert eierskapskonflikt og ukjent nettverksfeil. Ikke påstå at en bruker har overtatt skiva uten leverandørbevis; vis heller at Scolia-forbindelsen er brutt eller opptatt.
- Dersom en ny forbindelse kan forstyrre den eksterne sesjonen, skal automatisk reconnect sperres etter konflikt inntil operatøren frigir skiva eller velger en kontrollert ny tilkobling. Ingen avbrudd, omparing, SQL eller teknisk administrator skal kreves for å fullføre kampen manuelt.
- Ved gjenopptakelse: fysisk tilgjengelighet, rett kamp/skive/spiller, gjenværende poeng og eventuell uferdig visit må kontrolleres. Gamle eller dupliserte hendelser må ikke føres som nye kast. Ikke anta at leverandøren kan replaye hendelser.

### Fysisk testmatrise

Forutsetning: én avsatt pilotskive (f.eks. skive 4), kontrollert testkamp med aktive kast, to nettbrett/mobiler, autoriserte Scolia-kontoer, lokal operatør og observatør. Ingen TEST-lease eller annen kamp på skiva med mindre det er selve scenarioet. Registrer baseline for WebSocket, canonical kamp/visit og kioskstatus. Gjenta fra ren baseline for hver test, også med delvis registrert visit. Vent på observerbar respons mellom handlingene.

| ID | Handling | Registrer |
|---|---|---|
| SC-OWN-01 | Åpne Scolia-appen uten å velge skive mens Blindleia scorer | Endring i socket, status, scoring |
| SC-OWN-02 | Velg den aktive pilotskiva i Scolia, uten å starte spill | Første handling som eventuelt bryter forbindelsen |
| SC-OWN-03 | Forsøk å starte Local Game på samme skive | Om appen avviser, tillater eller overtar; konsekvens på kiosken |
| SC-OWN-04 | Gjenta 01–03 på annet nettbrett med samme Scolia-konto | Konto-/sesjonskonflikt vs skivekonflikt |
| SC-OWN-05 | Gjenta 01–03 med en annen autorisert Scolia-konto | Om konflikten er kontouavhengig |
| SC-OWN-06 | Bruk en annen fysisk skive i Scolia mens pilotkampen pågår | Om andre skiver påvirkes ved felles konto |
| SC-OWN-07 | Gjenta oppkobling fra Blindleia mens Local Game allerede pågår | Ingen uventet tvangsovertakelse; tydelig fallback |
| SC-OWN-08 | Utløs en eventuell påvist konflikt under uferdig visit og observer reconnect | Ingen doble kast, ingen gjentatt overtakelse, trygg manuell fortsettelse |
| SC-OWN-09 | Avslutt ekstern Scolia-sesjon, avstem og gjenoppta på kiosk | Rett kamp/spiller/score, ingen gamle hendelser |
| SC-OWN-10 | Avslutt Blindleia-kamp og start Local Game igjen | Faktisk frigivelse uten omparing |

Logg per test: dato/tid, bridge-versjon, Scolia-appversjon, miljø, skivenummer, kamp-ID, konto som samme/annen (ikke brukernavn eller hemmeligheter), nøyaktig handling, WebSocket close code/reason dersom tilgjengelig (redigert for hemmeligheter), kioskstatus, tid til fallback, reconnect-forsøk, score før/etter, resultat og avvik. Ikke fastsett en bestemt leverandørtrigger før testen viser den.

**Godkjenning:** Ingen stille feilscoring, ingen ukontrollert overtakelse i noen retning, ingen reconnect-sløyfe som forstyrrer andre brukere, ingen tap av bokførte visits, og operatøren kan fullføre kampen uten utviklerhjelp. Dersom Scolia-appen kan overta en aktiv API-forbindelse, må konkret begrensning og sikker operatørrutine dokumenteres, og eventuell manglende konfliktbeskyttelse implementeres før pilotgodkjenning. Gjennomføres av minst én operatør uten Magnus til stede.

## Åpne punkter

Fysisk tilgjengelighet ved konflikt, automatisk frigivelse og UI-status i faktisk installasjon er ikke verifisert i dette dokumentet. Særlig må vi teste at en lokal Scolia-kamp ikke avbrytes ved ordinær oppkobling. Ved router-/nettfeil kan en eksisterende socket bli holdt til neste vellykkede routerkontakt; avklar maksimal tid og fail-safe fysisk frigivelse som pilotkrav. Guide og automatiske tester skal følge endringer; ingen utrulling av nye hardware-regler midt i turnering.
