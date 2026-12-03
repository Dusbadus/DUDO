# DuDo — prima bozza del sito

Sito dello studio web **DuDo** (Luca Dusi e Matteo Dondollaku). Questa è la prima bozza, la base di
partenza del sito:

- **Schermata 0**: intro animata del logo DuDo, fondo bianco, frase e pulsanti in arancione. Parte a
  ogni ingresso nella pagina.
- **Schermate 1-2**: testi a sinistra, a destra il mouse 3D che si apre nei suoi pezzi mentre si scorre
  e si ricompone.
- **Schermate 3-4**: la tastiera 3D a sinistra, che si apre strato per strato, e i testi a destra.
- **Linea arancione**: parte dal trattino in fondo all'intro, si ferma sopra ogni titolo
  (esattamente a metà) e riprende sotto il testo; si disegna mentre si scorre.
- **Telefono**: per ora solo testi e linea, niente 3D.

Tutto è legato allo scorrimento senza ritardo: l'esplosione e la linea si calcolano dalla posizione
di scorrimento nello stesso fotogramma in cui vengono disegnate.

## Cosa serve

- [Node.js](https://nodejs.org) 22.12 o più recente.
- Solo per le prove automatiche: Chrome o Chromium. Gli script cercano Chromium di Playwright in
  `~/Library/Caches/ms-playwright/chromium-1255`; altrimenti indica il tuo browser con la variabile
  `CHROME_PATH`, per esempio
  `CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run prova`.

## Comandi

```bash
npm install          # una volta, installa lo strumento che unisce i file (rolldown)
npm run build        # costruisce design/schermate/schermate.html
```

`design/schermate/schermate.html` è un file unico: si apre con un doppio clic, anche senza server
(serve internet solo per il carattere Saira, da Google Fonts). Non è su GitHub perché si rifà con
`npm run build`.

Altri comandi:

| Comando | Cosa fa |
| --- | --- |
| `npm run anteprima` | server locale su http://localhost:8790/schermate.html |
| `npm run prova` | centratura di mouse e tastiera, esplosione legata allo scorrimento, fotogrammi |
| `npm run prova:intro` | fluidità dell'intro durante il caricamento, fotogrammi a tempi fissi |
| `npm run prova:linea` | linea a metà dei titoli, curve simmetriche, disegno legato allo scorrimento |
| `npm run artifact` | prepara `design/schermate/pubblica/mockup-dudo.html` per la versione online |

Le prove salvano immagini e fogli di controllo in `design/schermate/prove/` (non su GitHub).

## Come è fatto

```
design/schermate/
  sorgenti/
    pagina.html            struttura, testi e stile della pagina, intro del logo
    main.js                avvio: modelli 3D in un Web Worker, scorrimento, misure
    schermata-esplosa.js   una schermata con un oggetto che esplode seguendo lo scorrimento
    palco.js, ombra.js     scena WebGL di ogni oggetto e ombra morbida
    modelli.js             crea mouse e tastiera
    trasporto.js           porta i modelli dal Web Worker alla pagina
    linea.js               la linea arancione
  strumenti/               costruzione, server di prova e prove automatiche
design/tastiera/
  src/                     modelli 3D in codice (TypeScript + three.js)
    keyboard.ts, mouse.ts, kbInternals.ts, shellkit.ts, legends.ts, materials.ts
    explode.ts             l'esplosione: ogni parte si sposta con una curva liscia
    deskSetData.ts         dati dei modelli (generato, non toccarlo a mano)
  object-sculpt-spec.json  specifica dei modelli: misure, parti, materiali, esplosione
  tools/build_spec.py      scrive la specifica (le decisioni sui modelli sono qui)
  tools/export_data.py     dalla specifica genera src/deskSetData.ts
  tools/cdp.mjs            pilota Chromium per le prove
  vendor/three-0.170.0/    three.js r170, la versione con cui sono costruiti i modelli
```

Per cambiare i dati dei modelli (misure, tasti, materiali, distanze dell'esplosione):

```bash
python3 design/tastiera/tools/build_spec.py design/tastiera/object-sculpt-spec.json
python3 design/tastiera/tools/export_data.py
npm run build
```

## Lavorare in due con GitHub

Prima volta:

```bash
git clone https://github.com/Dusbadus/DUDO.git
cd DUDO
npm install
npm run build
```

Ogni volta:

1. `git pull` per prendere le modifiche dell'altro.
2. Modifica, poi `npm run build` e controlla la pagina.
3. `git add -A`, poi `git commit -m "cosa hai cambiato"`.
4. `git pull` di nuovo (se nel frattempo l'altro ha caricato qualcosa), poi `git push`.

Per una modifica grande conviene un ramo: `git switch -c nome-modifica`, poi `git push -u origin
nome-modifica` e una pull request su GitHub, così l'altro la guarda prima di unirla a `main`.

## Versione online

La bozza è pubblicata come pagina su claude.ai (privata, la condivide Luca). Per aggiornarla dopo una
modifica: `npm run build`, `npm run artifact`, poi si ripubblica `design/schermate/pubblica/mockup-dudo.html`
sullo stesso indirizzo.
