// Prova dell'intro (schermata 0):
// - fluidità durante il caricamento: fotogrammi del browser mentre l'intro gira e intanto si preparano
//   le scene 3D (le lettere si muovono tra il 24% e il 58% dei 5,5 s: lì il filo principale deve essere libero);
// - fotogrammi a tempi fissi (animazioni ferme a un istante preciso) raccolti in un foglio unico;
// - ripartenza a ogni ingresso (ricaricando a metà pagina si riparte dall'inizio) e "Rivedi l'intro".
// Uso: node design/schermate/strumenti/prova-intro.mjs [larghezza altezza] [mobile]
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
const DURATA = 5500;

// registratore messo prima di ogni altro codice della pagina
const REGISTRA = `
  window.__intro = { raf: [], lunghi: [], pronto3d: null };
  requestAnimationFrame(function giro(t) { window.__intro.raf.push(t); if (t < 12000) requestAnimationFrame(giro); });
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__intro.lunghi.push([Math.round(e.startTime), Math.round(e.duration)]); })
      .observe({ type: 'longtask', buffered: true });
  } catch {}
  new MutationObserver(() => {
    if (window.__intro.pronto3d === null && document.documentElement.classList.contains('pronto-3d')) window.__intro.pronto3d = Math.round(performance.now());
  }).observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] });
`;

const p = await apriPagina('nessuna.html', { width: w, height: h, attesa: null, radice, mobile, scala: mobile ? 2 : 1 });
try {
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: REGISTRA });
  await p.vai('schermate.html');
  await sleep(7500);
  const misure = await p.valuta(`(() => {
    const nomi = ['planeA', 'dl', 'dr', 'u', 'o'];
    const anim = document.getAnimations().filter((a) => nomi.includes(a.animationName));
    const inizio = Math.min(...anim.map((a) => a.startTime));
    const raf = window.__intro.raf;
    // intervalli tra fotogrammi interamente dentro la finestra [a, b] (ms dall'inizio dell'intro)
    const finestra = (a, b) => {
      const salti = [];
      for (let i = 1; i < raf.length; i++) if (raf[i - 1] >= inizio + a && raf[i] <= inizio + b) salti.push([raf[i] - raf[i - 1], raf[i - 1] - inizio]);
      salti.sort((x, y) => y[0] - x[0]);
      return { fotogrammi: salti.length, peggiori: salti.slice(0, 3).map(([d, t]) => Math.round(d) + ' ms a ' + Math.round(t)), oltre25ms: salti.filter((s) => s[0] > 25).length, oltre50ms: salti.filter((s) => s[0] > 50).length };
    };
    return {
      animazioni: document.getAnimations().length,
      inizioIntro: Math.round(inizio),
      volo: finestra(0, ${DURATA} * 0.2),
      lettere: finestra(${DURATA} * 0.24, ${DURATA} * 0.58),
      scritte: finestra(${DURATA} * 0.58, ${DURATA}),
      lunghiDuranteIntro: window.__intro.lunghi.filter(([t, d]) => t + d > inizio && t < inizio + ${DURATA}),
      pronto3d: window.__intro.pronto3d === null ? null : window.__intro.pronto3d - Math.round(inizio),
      tempi3d: window.__schermate ? { msIntro: window.__schermate.msIntro, msAttesa: window.__schermate.msAttesa, msScene: window.__schermate.msScene } : null,
      carattere: getComputedStyle(document.querySelector('.intro .frase p')).fontFamily,
      sairaCaricato: document.fonts.check('600 16px Saira'),
      coloreFondo: getComputedStyle(document.querySelector('.intro')).backgroundColor,
      coloreLettere: getComputedStyle(document.querySelector('.intro .u')).fill,
      larghezzaPagina: document.documentElement.scrollWidth,
    };
  })()`);
  console.log(sigla, JSON.stringify(misure, null, 1));

  // fotogrammi a tempi fissi
  const tempi = [0.15, 0.45, 0.9, 1.5, 1.95, 2.35, 2.75, 3.75, 5.5];
  const nomiFile = [];
  for (const t of tempi) {
    await p.valuta(`(async () => {
      for (const a of document.getAnimations()) if (a.animationName) { a.pause(); a.currentTime = ${t * 1000}; }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    const nome = `intro-${sigla}-${t.toFixed(2)}s.png`;
    await p.foto(join(OUT, nome));
    nomiFile.push([t, nome]);
  }
  await p.foto(join(OUT, `intro-${sigla}-fine.png`));

  // a ogni ingresso: ricaricando a metà pagina si riparte dall'inizio con l'intro da capo
  await p.valuta('window.scrollTo(0, innerHeight * 2.5)');
  await sleep(300);
  const primaDi = await p.valuta('window.scrollY');
  await p.send('Page.reload', {});
  await sleep(900);
  const dopo = await p.valuta(`({ scrollY: window.scrollY, tempoIntro: Math.round(Math.max(...document.getAnimations().filter((a) => a.animationName === 'planeA').map((a) => a.currentTime))) })`);
  await sleep(6000);
  // "Rivedi l'intro": riparte da zero
  await p.valuta(`document.querySelector('[data-replay]').click()`);
  await sleep(200);
  const rivista = await p.valuta(`Math.round(Math.max(...document.getAnimations().filter((a) => a.animationName === 'planeA').map((a) => a.currentTime)))`);
  console.log('ingresso', JSON.stringify({ scorrimentoPrima: Math.round(primaDi), dopoRicarica: dopo, rivediDopo200ms: rivista }));

  // foglio con i fotogrammi
  const foglio = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#888;font:600 14px system-ui}
    .g{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px}.g div{position:relative}
    .g img{display:block;width:100%}.g span{position:absolute;left:6px;top:6px;background:#000;color:#fff;padding:2px 6px}</style>
    <div class="g">${nomiFile.map(([t, n]) => `<div><img src="${n}"><span>${t.toFixed(2)} s</span></div>`).join('')}</div>
    <script>Promise.all([...document.images].map((i) => i.decode())).then(() => (window.__pronto = true));</script>`;
  await writeFile(join(OUT, `intro-${sigla}-foglio.html`), foglio);
  await p.vai(`prove/intro-${sigla}-foglio.html`);
  for (let i = 0; i < 40 && !(await p.valuta('window.__pronto === true')); i++) await sleep(100);
  await p.foto(join(OUT, `intro-${sigla}-foglio.png`));
  const errori = p.log.filter((l) => !l.includes('favicon') && !l.includes('nessuna.html'));
  if (errori.length) console.log(errori.join('\n'));
} finally {
  await p.chiudi();
}
