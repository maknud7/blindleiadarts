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
- [ ] Avslutt lokal kamp, start Blindleia-kamp: rett skive, spiller, visit, checkout, leg og resultat.
- [ ] Avslutt Blindleia-kamp; bekreft faktisk frigivelse og start Local Game igjen uten omparing.
- [ ] Frikoble/koble til fra ordinær klubbadmin. Verifiser at skive/serienummer/paring beholdes.
- [ ] Test aktiv TEST-lease, utløp, PROD-reservasjon/preemption og ingen hendelser i feil miljø. Gjennomfør uten å forstyrre ekte turnering.
- [ ] Simuler nettbrudd, feil kast, bust, uferdig visit og reconnect; fullfør manuelt og test eksplisitt avstemt gjenopptakelse. Verifiser ingen dobbeltkast og riktig statistikk.
- [ ] Kjør blandet turnering med én Scolia-skive og øvrige manuelle; sjekk kampavslutning, sluttspill, ELO, Live og responstid.
- [ ] La minst to andre operatører gjennomføre rutinen uten veiledning fra utvikler. Noter hvem, dato, resultat, avvik og ansvarlig for oppfølging.
- [ ] Først etter godkjent pilot: utvid gradvis til flere Scolia-skiver. Ved kritisk avvik går klubben tilbake til manuell scoring, uten å avbryte turneringen.

## Åpne punkter

Fysisk tilgjengelighet ved konflikt, automatisk frigivelse og UI-status i faktisk installasjon er ikke verifisert i dette dokumentet. Særlig må vi teste at en lokal Scolia-kamp ikke avbrytes ved ordinær oppkobling. Ved router-/nettfeil kan en eksisterende socket bli holdt til neste vellykkede routerkontakt; avklar maksimal tid og fail-safe fysisk frigivelse som pilotkrav. Guide og automatiske tester skal følge endringer; ingen utrulling av nye hardware-regler midt i turnering.
