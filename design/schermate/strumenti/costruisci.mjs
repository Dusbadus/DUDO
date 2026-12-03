// Costruisce design/schermate/schermate.html: un unico file che si apre con un doppio clic, senza
// server e senza internet. Dentro ci sono le due schermate (sorgenti/), i due modelli 3D presi dalla
// pagina tastiera-mouse-3d.html (i loro sorgenti TypeScript in design/tastiera/src) e three.js r170,
// la stessa versione con cui i modelli sono stati costruiti.
// Uso: node design/schermate/strumenti/costruisci.mjs
import { rolldown } from 'rolldown';
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const radice = fileURLToPath(new URL('..', import.meta.url));
const progetto = fileURLToPath(new URL('../../..', import.meta.url));
const THREE_DIR = fileURLToPath(new URL('../../tastiera/vendor/three-0.170.0/', import.meta.url));
if (!existsSync(join(THREE_DIR, 'build', 'three.module.js'))) throw new Error(`three.js non trovato in ${THREE_DIR}`);

const bundle = await rolldown({
  input: join(radice, 'sorgenti', 'main.js'),
  platform: 'browser',
  // gli import esterni rimasti (effetti di post-produzione che i modelli importano ma non usano)
  // non hanno effetti collaterali: se nessuno li usa spariscono
  treeshake: { moduleSideEffects: (_id, esterno) => !esterno },
  plugins: [
    {
      name: 'three-locale',
      resolveId(sorgente) {
        if (sorgente === 'three') return join(THREE_DIR, 'build', 'three.module.js');
        const m = sorgente.match(/^three\/(?:addons|examples\/jsm)\/(.+)$/);
        if (!m) return null;
        const file = join(THREE_DIR, 'examples', 'jsm', m[1]);
        return existsSync(file) ? file : { id: sorgente, external: true };
      },
    },
    {
      name: 'niente-lavoro-buttato',
      transform(codice, id) {
        if (!id.endsWith('createDeskSetModel.generated.ts')) return null;
        // Il generatore crea prima dei materiali segnaposto, con texture calcolate pixel per pixel
        // (5 immagini 1024×1024 per materiale) o caricate da immagini di lavoro in
        // design/tastiera/analisi; poi createDeskSetModel li butta via tutti e usa i materiali veri
        // di materials.ts. Saltarli non cambia il modello finale e toglie più di un secondo di
        // calcolo che bloccherebbe la pagina.
        const segnaposto = 'makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options)';
        const caricamento = 'new THREE.TextureLoader().load(url)'; // per sicurezza: mai file esterni
        if (!codice.includes(segnaposto) || !codice.includes(caricamento)) {
          this.error('materiali segnaposto del generatore non trovati: aggiornare costruisci.mjs');
        }
        return { code: codice.replace(segnaposto, 'null').replace(caricamento, 'new THREE.Texture()'), map: null };
      },
    },
  ],
});
// script classico (non modulo): la pagina lo esegue e il lavoratore (Web Worker) ne riusa il testo,
// così nel file c'è una sola copia del codice
const { output } = await bundle.generate({ format: 'iife', minify: true });
await bundle.close();
let codice = output[0].code;

const rimasti = [...codice.matchAll(/(?:^|[;}\s])import\s*(?:[\w*{][^;]*?from\s*)?["']([^"']+)["']/g)].map((m) => m[1]);
if (rimasti.length) throw new Error(`import rimasti fuori dal file: ${rimasti.join(', ')}`);

// niente percorsi del computer dentro un file che si può condividere
codice = codice.split(progetto).join('').replace(/\/Users\/[^/"'`\s]+/g, '~');
// il codice sta dentro <script>: queste sequenze chiuderebbero o confonderebbero il tag
codice = codice.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const licenza = readFileSync(join(THREE_DIR, 'LICENSE'), 'utf8').trim();
const intestazione = `/*! Contiene three.js r170 (https://threejs.org).\n${licenza}\n*/`;

const pagina = readFileSync(join(radice, 'sorgenti', 'pagina.html'), 'utf8');
if (!pagina.includes('<!--APP-->')) throw new Error('manca il segnaposto <!--APP--> in sorgenti/pagina.html');
const uscita = join(radice, 'schermate.html');
writeFileSync(uscita, pagina.replace('<!--APP-->', () => `<script id="codice-3d">\n${intestazione}\n${codice}\n</script>`));
console.log(`scritto ${uscita} (${(statSync(uscita).size / 1024).toFixed(0)} KB, nessun file esterno)`);
