// Prova della linea arancione:
// - geometria: la linea si ferma sopra ogni titolo esattamente a metà e riprende sotto il testo (stessa
//   distanza), è dritta fra due titoli della stessa colonna, e nei gradini i due tratti verticali sono
//   lunghi uguali (gradino esattamente a metà strada);
// - disegno legato allo scorrimento: a varie posizioni la parte disegnata è quella prevista;
// - fogli di immagini: il disegno mentre si scorre e la linea intera, schermata per schermata.
// Uso: node design/schermate/strumenti/prova-linea.mjs [larghezza altezza] [mobile]
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apriPagina } from '../../tastiera/tools/cdp.mjs';
const radice = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(radice, 'prove');
await mkdir(OUT, { recursive: true });
const mobile = process.argv.includes('mobile');
const numeri = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number);
const [w, h] = numeri.length >= 2 ? numeri : mobile ? [390, 844] : [1440, 900];
const sigla = mobile ? 'telefono' : `${w}x${h}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dueFotogrammi = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';

const p = await apriPagina('schermate.html', { width: w, height: h, attesa: mobile ? '__soloTesti' : '__pronto3d', timeout: 120000, radice, mobile, scala: mobile ? 2 : 1 });
async function foglio(nome, voci, colonne) {
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#777;font:600 13px system-ui}
    .g{display:grid;grid-template-columns:repeat(${colonne},1fr);gap:${colonne > 1 ? 4 : 0}px;padding:4px}.g div{position:relative}
    .g img{display:block;width:100%}.g span{position:absolute;left:6px;top:6px;background:#000;color:#fff;padding:2px 6px}</style>
    <div class="g">${voci.map(([t, n]) => `<div><img src="${n}"><span>${t}</span></div>`).join('')}</div>
    <script>Promise.all([...document.images].map((i) => i.decode())).then(() => { window.__pronto = window.__pronto3d = window.__soloTesti = true; });</script>`;
  await writeFile(join(OUT, `${nome}.html`), html);
  return `prove/${nome}.html`;
}
try {
  await p.valuta(`document.fonts.ready.then(() => ${dueFotogrammi})`);
  await sleep(300);
  // ---------------------------------------------------------------- geometria
  const g = await p.valuta(`(() => {
    const L = window.__linea;
    const sy = scrollY;
    const tappe = L.blocchi.map((b, i) => {
      const t = b.querySelector('h2').getBoundingClientRect();
      const f = b.lastElementChild.getBoundingClientRect();
      const tp = L.tappe[i];
      return { titolo: b.querySelector('h2').textContent.trim(), xLinea: tp.x, metaTitolo: +(t.left + t.width / 2).toFixed(2),
        spazioSopra: +((t.top + sy) - tp.ferma).toFixed(2), spazioSotto: +(tp.riprende - (f.bottom + sy)).toFixed(2) };
    });
    const pezzi = L.pezzi.map((q) => ({ dritto: !q.gradino, lunghezza: Math.round(q.lunghezza),
      gradino: q.gradino && { a: +q.gradino.y.toFixed(1), raggio: q.gradino.raggio, primoTratto: +q.gradino.primo.toFixed(2), secondoTratto: +q.gradino.secondo.toFixed(2) } }));
    const t0 = document.querySelector('.intro .scorri').getBoundingClientRect();
    const primo = L.pezzi[0]?.el.getPointAtLength(0);
    return { spazio: L.spazio, tappe, pezzi, attaccoTrattino: primo && { dx: +(primo.x - (t0.left + t0.width / 2)).toFixed(2), dy: +(primo.y - (t0.bottom + sy)).toFixed(2) } };
  })()`);
  console.log(sigla, 'spazio sopra/sotto', g.spazio, 'px; attacco al trattino', JSON.stringify(g.attaccoTrattino));
  for (const t of g.tappe) console.log(`  ${t.titolo.padEnd(30)} linea x ${t.xLinea}  metà titolo ${t.metaTitolo}  sopra ${t.spazioSopra}  sotto ${t.spazioSotto}`);
  g.pezzi.forEach((q, i) => console.log(`  tratto ${i}: ${q.dritto ? 'dritto' : 'gradino ' + JSON.stringify(q.gradino)}  lunghezza ${q.lunghezza}`));

  // ---------------------------------------------------------------- disegno legato allo scorrimento
  const prova = await p.valuta(`(async () => {
    const L = window.__linea;
    const H = innerHeight, massimo = document.documentElement.scrollHeight - H;
    let errore = 0;
    const punti = [];
    for (let i = 0; i <= 40; i++) {
      const y = Math.round(massimo * i / 40);
      window.scrollTo(0, y);
      await ${dueFotogrammi};
      const sy = scrollY;
      for (const q of L.pezzi) {
        const f = Math.min(1, Math.max(0, (sy + 0.6 * L.altezza - q.ya) / Math.max(1, q.yb - q.ya)));
        const atteso = Math.round((1 - f) * q.lunghezza * 10) / 10;
        errore = Math.max(errore, Math.abs(parseFloat(q.el.style.strokeDashoffset) - atteso));
      }
    }
    window.scrollTo(0, 0);
    await ${dueFotogrammi};
    return { posizioni: 41, erroreMassimoPx: errore };
  })()`);
  console.log('  disegno e scorrimento', JSON.stringify(prova));

  // ---------------------------------------------------------------- foglio: il disegno mentre si scorre
  const tappeScorrimento = await p.valuta(`(() => {
    const L = window.__linea, k = 0.6 * L.altezza;
    const s = (q, f) => Math.max(0, Math.round(q.ya + f * (q.yb - q.ya) - k));
    const P = L.pezzi;
    const out = [['0 · intro', 0], ['trattino che sale', Math.round(P[0].ya - k)]];
    out.push(['tratto 1 al 40%', s(P[0], 0.4)], ['tratto 1 al 75%', s(P[0], 0.75)], ['sopra il titolo 1', s(P[0], 1)]);
    if (P[1]) out.push(['tratto 2 al 60%', s(P[1], 0.6)]);
    if (P[2]) out.push(['tratto 3 al 45%', s(P[2], 0.45)], ['sopra il titolo 3', s(P[2], 1)]);
    if (P[3]) out.push(['sopra il titolo 4', s(P[3], 1)]);
    return out;
  })()`);
  const voci = [];
  for (const [nome, y] of tappeScorrimento) {
    await p.valuta(`(async () => { window.scrollTo(0, ${y}); await ${dueFotogrammi}; })()`);
    await sleep(120);
    const file = `linea-${sigla}-${voci.length}.png`;
    await p.foto(join(OUT, file));
    voci.push([`${nome} (${y})`, file]);
  }
  // ---------------------------------------------------------------- foglio: la linea intera, schermata per schermata
  const tutte = [];
  const altezzaPagina = await p.valuta('document.documentElement.scrollHeight');
  await p.valuta('window.__linea.tutta = true');
  for (let i = 0; i * h < altezzaPagina - 10 && i < 8; i++) {
    await p.valuta(`(async () => { window.scrollTo(0, ${i * h}); await ${dueFotogrammi}; })()`);
    await sleep(120);
    const file = `linea-${sigla}-intera-${i}.png`;
    await p.foto(join(OUT, file));
    tutte.push([`${i}`, file]);
  }
  await p.valuta('window.__linea.tutta = false; window.scrollTo(0, 0)');
  const errori = p.log.filter((l) => !l.includes('favicon'));
  if (errori.length) console.log(errori.join('\n'));
  // fogli (per il telefono su una pagina larga, così le schermate stanno affiancate)
  const largoFoglio = mobile ? 1600 : w;
  if (mobile) await p.send('Emulation.setDeviceMetricsOverride', { width: largoFoglio, height: 1000, deviceScaleFactor: 1, mobile: false });
  await p.vai(await foglio(`linea-${sigla}-scorrimento`, voci, 3));
  for (let i = 0; i < 40 && !(await p.valuta('window.__pronto === true')); i++) await sleep(100);
  await p.foto(join(OUT, `linea-${sigla}-scorrimento.png`));
  await p.vai(await foglio(`linea-${sigla}-intera`, tutte, mobile ? Math.min(tutte.length, 6) : 1));
  for (let i = 0; i < 40 && !(await p.valuta('window.__pronto === true')); i++) await sleep(100);
  // foto dell'intero foglio (alto quanto serve), rimpicciolito
  const alto = await p.valuta('document.documentElement.scrollHeight');
  const s = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: largoFoglio, height: alto, scale: mobile ? 1 : 0.5 } });
  await writeFile(join(OUT, `linea-${sigla}-intera.png`), Buffer.from(s.result.data, 'base64'));
} finally {
  await p.chiudi();
}
