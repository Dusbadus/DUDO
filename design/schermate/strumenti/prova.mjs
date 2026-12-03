// Prova delle schermate esplose: errori, catture a vari punti dello scorrimento, centratura
// dell'oggetto nella sua zona, aderenza dell'esplosione allo scorrimento (ritardo) e tempi di lavoro.
// Uso: node design/schermate/strumenti/prova.mjs [larghezza altezza] [mobile]
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apriPagina } from '../../tastiera/tools/cdp.mjs';
const radice = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(radice, 'prove');
await mkdir(OUT, { recursive: true });
const [w, h] = [Number(process.argv[2] ?? 1600), Number(process.argv[3] ?? 900)];
const mobile = process.argv.includes('mobile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const p = await apriPagina('schermate.html', { width: w, height: h, attesa: mobile ? '__soloTesti' : '__pronto3d', timeout: 120000, radice, mobile, scala: mobile ? 2 : 1 });
if (mobile) {
  // telefono: solo testi; nessuna tela WebGL, nessun lavoratore, nessun modello
  await sleep(1500);
  const stato = await p.valuta(`({ tele: document.querySelectorAll('canvas').length, schermate: !!window.__schermate, larghezzaPagina: document.documentElement.scrollWidth, altezzaPagina: document.documentElement.scrollHeight, colonnePalco: [...document.querySelectorAll('.colonna-palco')].map((e) => getComputedStyle(e).display) })`);
  console.log('telefono', JSON.stringify(stato));
  for (const [nome, y] of [['telefono-0', 0], ['telefono-1', 1], ['telefono-3', 3]]) {
    await p.valuta(`window.scrollTo(0, innerHeight * ${y} * 0.8 + (${y} ? innerHeight * 0.2 : 0))`);
    await sleep(300);
    await p.foto(join(OUT, `${nome}.png`));
  }
  if (p.log.length) console.log(p.log.filter((l) => !l.includes('favicon')).join('\n'));
  await p.chiudi();
  process.exit(0);
}
try {
  // la pagina segnala la fine della preparazione con la classe pronto-3d
  console.log('pronta in', ((Date.now() - t0) / 1000).toFixed(1), 's', JSON.stringify(await p.valuta(`({ ...Object.fromEntries(Object.entries(window.__schermate).filter(([k]) => k.startsWith('ms') || k === 'nelLavoratore')) })`)));
  const misura = `(() => {
    const out = [];
    for (const s of window.__schermate.sezioni) {
      const sc = s.schermata;
      const pal = sc.palco;
      const r = pal.contenitore.getBoundingClientRect();
      const box = new window.__THREE.Box3().setFromObject(sc.oggetto);
      const cam = pal.camera;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const v = new window.__THREE.Vector3(x, y, z).project(cam);
        const px = r.left + (v.x + 1) / 2 * r.width, py = r.top + (1 - v.y) / 2 * r.height;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      out.push({ p: +sc.p.toFixed(4), visibile: pal.visibile, centroOggetto: [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)],
        centroZona: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)], ingombro: [Math.round(x1 - x0), Math.round(y1 - y0)],
        zona: [Math.round(r.width), Math.round(r.height)], pxPerCm: +(sc.scala / 10).toFixed(2) });
    }
    return out;
  })()`;
  const altezzaPagina = await p.valuta('document.documentElement.scrollHeight');
  const punti = [['mouse-entra', -0.5], ['mouse-0', 0], ['mouse-25', 0.25], ['mouse-50', 0.5], ['mouse-75', 0.75], ['mouse-100', 1], ['mouse-esce', 1.5], ['tastiera-entra', -0.5], ['tastiera-0', 0], ['tastiera-45', 0.45], ['tastiera-50', 0.5], ['tastiera-100', 1], ['tastiera-esce', 1.5]];
  const report = [];
  for (const [nome, t] of punti) {
    const idx = nome.startsWith('mouse') ? 0 : 1;
    await p.valuta(`(() => { const s = window.__schermate.sezioni[${idx}]; window.scrollTo(0, s.inizio + s.corsa * ${t}); })()`);
    await sleep(350);
    await p.foto(join(OUT, `${nome}.png`));
    const m = await p.valuta(misura);
    report.push({ nome, sezione: m[idx] });
    const s = m[idx];
    console.log(nome.padEnd(13), 'p', s.p, 'centro oggetto', s.centroOggetto.join(','), 'centro zona', s.centroZona.join(','), 'ingombro', s.ingombro.join('x'), 'zona', s.zona.join('x'), 'px/cm', s.pxPerCm);
  }
  // aderenza allo scorrimento: si scorre di 7 px a ogni fotogramma (come una rotella fluida) e si
  // controlla, nel fotogramma successivo, che l'esplosione corrisponda già alla nuova posizione
  const aderenza = await p.valuta(`new Promise((fatto) => {
    const s = window.__schermate.sezioni[1];
    window.scrollTo(0, s.inizio);
    const tri = (t) => 1 - Math.abs(2 * t - 1);
    let n = 0, errMax = 0, intervalli = [], ultimo = null;
    window.__tempi.length = 0;
    const giro = (ora) => {
      if (ultimo !== null) { intervalli.push(ora - ultimo); if (ora - ultimo > 30) (window.__lenti ??= []).push([n, +(ora - ultimo).toFixed(1)]); }
      ultimo = ora;
      const atteso = tri(Math.min(1, Math.max(0, (window.scrollY - s.inizio) / s.corsa)));
      if (n > 1) errMax = Math.max(errMax, Math.abs(s.schermata.p - atteso));
      window.scrollBy(0, 7);
      if (++n < 420) requestAnimationFrame(giro);
      else {
        intervalli.sort((a, b) => a - b);
        const lav = window.__tempi.slice().sort((a, b) => a - b);
        fatto({ fotogrammi: n, erroreMassimoAvanzamento: +errMax.toFixed(5), msTraFotogrammi: { mediana: intervalli[intervalli.length >> 1], p95: intervalli[Math.floor(intervalli.length * 0.95)], max: intervalli.at(-1) },
          lenti: window.__lenti ?? [], msLavoroPerFotogramma: { mediana: +lav[lav.length >> 1].toFixed(2), p95: +lav[Math.floor(lav.length * 0.95)].toFixed(2), max: +lav.at(-1).toFixed(2) } });
      }
    };
    requestAnimationFrame(giro);
  })`);
  console.log('aderenza', JSON.stringify(aderenza));
  await writeFile(join(OUT, `report-${w}x${h}${mobile ? '-mobile' : ''}.json`), JSON.stringify({ altezzaPagina, report, aderenza }, null, 1));
  if (p.log.length) console.log(p.log.filter((l) => !l.includes('favicon')).join('\n'));
} finally { await p.chiudi(); }
