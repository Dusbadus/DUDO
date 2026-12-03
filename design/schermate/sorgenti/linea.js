// Linea arancione continua lungo il sito (2026-12-02, disegno di Luca).
// - Comincia col trattino in fondo all'intro (ne è il seguito) e scende di titolo in titolo: si ferma
//   sopra ogni titolo, esattamente a metà (i testi sono centrati sulla linea), e riprende sotto il testo.
// - Per passare da una colonna all'altra fa un gradino arrotondato esattamente a metà strada fra dove
//   comincia e dove arriva: tratto dritto, curva di 90°, tratto orizzontale, curva di 90°, tratto dritto
//   lungo quanto il primo. Fra due titoli della stessa colonna è dritta.
// - Si disegna scorrendo: la parte disegnata è una funzione diretta della posizione di scorrimento,
//   aggiornata nello stesso fotogramma dell'esplosione (nessun ritardo; risalendo torna indietro). Ogni
//   tratto comincia quando il suo inizio passa alla "punta" (60% dell'altezza dello schermo) e finisce
//   quando ci passa la sua fine: la linea arriva sopra un titolo mentre il titolo passa lì.
// - Con "riduci movimento" è tutta disegnata da subito.
// - Le misure si leggono solo quando cambiano (caricamento, caratteri, ridimensionamento); scorrendo si
//   cambia solo il tratteggio dei tracciati (nessuna lettura della pagina).
const SVG = 'http://www.w3.org/2000/svg';
const PUNTA = 0.6;
const ALLINEATI = 0.75; // due assi più vicini di così (px) sono la stessa verticale: niente gradino

const n = (v) => Number(v.toFixed(2));

/**
 * Tracciato di un tratto: da (xa, ya) a (xb, yb), scendendo. Se le x sono diverse fa il gradino a metà
 * fra `inizio` (dove la linea comincia davvero: per il primo tratto la cima del trattino) e `yb`, così
 * i due tratti verticali (dall'inizio al gradino e dal gradino all'arrivo) sono lunghi uguali.
 */
function tracciato(xa, inizio, ya, xb, yb, raggio) {
  if (Math.abs(xb - xa) < ALLINEATI) return { d: `M${n(xa)} ${n(ya)}V${n(yb)}`, gradino: null };
  const verso = Math.sign(xb - xa);
  const ym = Math.max((inizio + yb) / 2, ya + 1);
  const r = Math.max(0, Math.min(raggio, Math.abs(xb - xa) / 2, ym - ya, yb - ym));
  // curve: da giù a orizzontale e da orizzontale a giù (senso dell'arco secondo la direzione)
  const s1 = verso < 0 ? 1 : 0;
  const s2 = verso < 0 ? 0 : 1;
  const d = `M${n(xa)} ${n(ya)}V${n(ym - r)}A${n(r)} ${n(r)} 0 0 ${s1} ${n(xa + verso * r)} ${n(ym)}` +
    `H${n(xb - verso * r)}A${n(r)} ${n(r)} 0 0 ${s2} ${n(xb)} ${n(ym + r)}V${n(yb)}`;
  return { d, gradino: { y: ym, raggio: r, primo: ym - r - inizio, secondo: yb - ym - r } };
}

export class LineaSito {
  /**
   * @param {() => HTMLElement | null} trovaTrattino il trattino dell'intro ("Rivedi l'intro" lo sostituisce)
   * @param {HTMLElement[]} blocchi i blocchi di testo in ordine (un titolo h2, poi il testo)
   */
  constructor(trovaTrattino, blocchi) {
    this.trovaTrattino = trovaTrattino;
    this.blocchi = blocchi;
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.setAttribute('class', 'linea-sito');
    this.svg.setAttribute('aria-hidden', 'true');
    document.body.append(this.svg);
    this.pezzi = []; // { el, ya, yb, lunghezza, scarto, gradino }
    this.tappe = [];
    this.altezza = innerHeight;
    this.ferma = matchMedia('(prefers-reduced-motion: reduce)');
    this.tutta = false; // per le prove: tutta disegnata
    this.yPrima = 0;
  }

  /** Ricostruisce il percorso dalle posizioni attuali del trattino e dei testi. */
  misura() {
    const trattino = this.trovaTrattino();
    const t = trattino?.getBoundingClientRect();
    if (!t || !t.width) return;
    const sy = window.scrollY;
    const largo = innerWidth > 760;
    this.spazio = Math.round(Math.min(32, Math.max(20, innerWidth * 0.018)));
    this.altezza = innerHeight;
    const raggio = largo ? 36 : 24;
    // tappe: asse (metà del titolo), dove la linea si ferma (sopra il titolo), dove riprende (sotto il testo)
    this.tappe = this.blocchi.map((b) => {
      const titolo = b.querySelector('h2').getBoundingClientRect();
      const fine = b.lastElementChild.getBoundingClientRect();
      return {
        x: Math.round(titolo.left + titolo.width / 2),
        centroTitolo: titolo.left + titolo.width / 2,
        ferma: titolo.top + sy - this.spazio,
        riprende: fine.bottom + sy + this.spazio,
      };
    });
    // tratti: dal trattino al primo titolo, poi da sotto ogni testo al titolo successivo
    const tratti = [];
    let x = t.left + t.width / 2;
    let inizio = t.top + sy; // dove comincia la linea: la cima del trattino
    let da = t.bottom + sy; // dove comincia il disegno: il trattino c'è già
    for (const tappa of this.tappe) {
      if (tappa.ferma > da) tratti.push({ ...tracciato(x, inizio, da, tappa.x, tappa.ferma, raggio), ya: da, yb: tappa.ferma });
      x = tappa.x;
      inizio = da = tappa.riprende;
    }
    while (this.pezzi.length > tratti.length) this.pezzi.pop().el.remove();
    tratti.forEach((tr, i) => {
      let p = this.pezzi[i];
      if (!p) {
        p = { el: document.createElementNS(SVG, 'path') };
        this.svg.append(p.el);
        this.pezzi.push(p);
      }
      p.el.setAttribute('d', tr.d);
      p.ya = tr.ya;
      p.yb = tr.yb;
      p.gradino = tr.gradino;
      p.lunghezza = p.el.getTotalLength();
      p.el.style.strokeDasharray = `${p.lunghezza} ${p.lunghezza + 4}`;
      p.scarto = null;
    });
    const fondo = Math.max(0, ...tratti.map((tr) => tr.yb));
    this.svg.style.height = `${Math.ceil(fondo + 4)}px`;
    this.aggiorna(window.scrollY);
  }

  /** Parte disegnata per la posizione di scorrimento y (si chiama dentro il fotogramma). */
  aggiorna(y) {
    const punta = y + PUNTA * this.altezza;
    const tutta = this.tutta || this.ferma.matches;
    for (const p of this.pezzi) {
      const f = tutta ? 1 : Math.min(1, Math.max(0, (punta - p.ya) / Math.max(1, p.yb - p.ya)));
      const scarto = Math.round((1 - f) * p.lunghezza * 10) / 10;
      if (scarto !== p.scarto) {
        p.scarto = scarto;
        p.el.style.strokeDashoffset = String(scarto);
      }
    }
    // se si scorre mentre l'intro sta ancora allungando il trattino, lo si completa subito: la linea
    // disegnata ne è il seguito e non deve restare uno spazio fra i due
    if (y > 0 && this.yPrima <= 0) {
      for (const a of this.trovaTrattino()?.getAnimations?.({ subtree: true }) ?? []) a.finish();
    }
    this.yPrima = y;
  }
}
