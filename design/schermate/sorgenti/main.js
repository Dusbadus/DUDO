// Avvio delle due schermate con l'esplosione guidata dallo scorrimento (2026-12-02).
// - I modelli si costruiscono in un lavoratore (Web Worker), in parallelo: la pagina non si blocca
//   mentre si calcolano forme e texture. Il lavoratore esegue questo stesso file: se non c'è
//   `document`, è lui.
// - Coppie di schermate: i testi scorrono normalmente; l'oggetto accanto entra e esce con loro e,
//   tra il momento in cui la prima schermata della coppia è al centro e quello in cui lo è la seconda,
//   resta fermo a metà schermo (position: sticky). In quel tratto esplode fino al punto di mezzo
//   (prima schermata che esce in alto, seconda che entra dal basso) e si ricompone del tutto quando la
//   seconda schermata arriva al centro.
// - Ritardo zero: l'avanzamento si legge dalla posizione di scorrimento DENTRO il fotogramma
//   (requestAnimationFrame, dopo l'aggiornamento dello scorrimento) e si disegna in quello stesso
//   fotogramma. Nessuna molla, nessuna media: l'esplosione è una funzione diretta dello scorrimento.
//   Si lavora solo quando lo scorrimento o le misure cambiano.
// - L'intro della schermata 0 (circa 5 s a ogni ingresso) deve girare senza scatti: il lavoratore parte
//   subito, ma la preparazione nella pagina (contesti WebGL, shader, texture: compiti da 30-50 ms che
//   fermerebbero le lettere) aspetta che l'intro sia ferma, oppure che si cominci a scorrere.
// - Linea arancione (linea.js): su ogni schermo e da subito; si disegna nello stesso fotogramma
//   dell'esplosione, con la stessa posizione di scorrimento.
import { creaModelli } from './modelli.js';
import { impacchetta, ricostruisci } from './trasporto.js';
import { SchermataEsplosa } from './schermata-esplosa.js';
import { respiro } from './palco.js';
import { LineaSito } from './linea.js';

// telefono: per ora solo i testi (stessa condizione del CSS); i modelli si costruiscono solo se lo
// schermo diventa abbastanza grande (telefono girato, finestra allargata)
const TELEFONO = '(max-width: 760px), (max-height: 520px)';

// viste di tre quarti: abbastanza basse perché gli strati che salgono non si coprano a vicenda.
// mouse: davanti e fianco del pollice, il muso punta verso il testo (a sinistra);
// tastiera: davanti e lato destro, si apre verso il testo (a destra)
const VISTE = {
  mouse: { elevazione: 22, azimut: 40, ombra: { larghezza: 1.1, profondita: 1.7, altezza: 0.08, sfocatura: 0.09, opacita: 0.42, risoluzione: 256 } },
  // distanze tra gli strati al 72%: la tastiera esplosa è meno alta, quindi la scala comune (e con lei
  // il mouse) cresce di circa il 30%, restando proporzionata
  tastiera: { elevazione: 24, azimut: 20, distanze: 0.72, ombra: { larghezza: 3.7, profondita: 1.55, altezza: 0.08, sfocatura: 0.12, opacita: 0.42, risoluzione: 512 } },
};

// ---------------------------------------------------------------- nel lavoratore
function lavora() {
  try {
    // le tele 2D di texture e scritte dei tasti diventano OffscreenCanvas (nel lavoratore non c'è pagina)
    const prova = new OffscreenCanvas(8, 8).getContext('2d');
    if (!prova || !(prova.measureText('M').width > 0)) throw new Error('testo non disponibile nel lavoratore');
    self.document = { createElement: () => new OffscreenCanvas(1, 1) };
    const { dati, trasferibili } = impacchetta(creaModelli());
    self.postMessage({ dati }, trasferibili);
  } catch (errore) {
    self.postMessage({ errore: String(errore?.message ?? errore) });
  }
}

// ---------------------------------------------------------------- nella pagina
const fotogramma = () => new Promise((fatto) => requestAnimationFrame(() => fatto()));

/** Dati dei modelli costruiti nel lavoratore; null se il browser non lo permette (si costruiranno qui). */
async function datiDalLavoratore() {
  const codice = document.getElementById('codice-3d')?.textContent;
  if (!codice || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  const indirizzo = URL.createObjectURL(new Blob([codice], { type: 'text/javascript' }));
  let lavoratore;
  try {
    lavoratore = new Worker(indirizzo);
    const risposta = await new Promise((fatto, fallito) => {
      lavoratore.onmessage = (e) => fatto(e.data);
      lavoratore.onerror = (e) => {
        e.preventDefault();
        fallito(new Error(e.message || 'il lavoratore non è partito'));
      };
    });
    if (risposta.errore) throw new Error(risposta.errore);
    return risposta.dati;
  } catch (errore) {
    console.warn('Modelli costruiti nella pagina:', errore.message);
    return null;
  } finally {
    lavoratore?.terminate();
    URL.revokeObjectURL(indirizzo);
  }
}

/**
 * Si risolve quando nell'intro non si muove più niente, o appena l'utente scorre verso il basso; senza
 * intro (movimento ridotto) subito. Vale per qualunque composizione dell'intro: per ogni animazione si
 * calcola l'istante da cui il valore resta quello finale (ritardo + durata x posizione del primo
 * fotogramma chiave uguale all'ultimo) e si aspetta che tutte lo abbiano passato. Si controlla a ogni
 * fotogramma: con la scheda del browser nascosta l'intro non parte e si aspetta.
 */
function quandoIntroFerma() {
  return new Promise((fatto) => {
    let finito = false;
    const esci = () => {
      if (finito) return;
      finito = true;
      removeEventListener('scroll', alloScorrere);
      fatto();
    };
    const alloScorrere = () => {
      if (window.scrollY > 0) esci();
    };
    addEventListener('scroll', alloScorrere, { passive: true });
    const fermaDa = new WeakMap();
    const fineMovimento = (a) => {
      let t = fermaDa.get(a);
      if (t === undefined) {
        const chiavi = a.effect.getKeyframes();
        const valore = (k) => JSON.stringify({ ...k, offset: 0, computedOffset: 0, easing: '' });
        const ultimo = valore(chiavi[chiavi.length - 1]);
        let da = 1;
        for (let i = chiavi.length - 1; i >= 0 && valore(chiavi[i]) === ultimo; i--) da = chiavi[i].computedOffset;
        const tempi = a.effect.getTiming();
        t = (Number(tempi.delay) || 0) + da * Number(tempi.duration);
        fermaDa.set(a, t);
      }
      return t;
    };
    const guarda = () => {
      if (finito) return;
      // "Rivedi l'intro" sostituisce gli elementi: si leggono ogni volta le animazioni presenti
      const animazioni = document.querySelector('.intro')?.getAnimations?.({ subtree: true }) ?? [];
      if (animazioni.every((a) => a.playState === 'finished' || (a.currentTime ?? 0) >= fineMovimento(a))) return esci();
      requestAnimationFrame(guarda);
    };
    guarda();
  });
}

let sezioni = []; // { el, schermata, inizio, corsa }
let linea = null;
let richiesto = false;

function sveglia() {
  if (richiesto) return;
  richiesto = true;
  requestAnimationFrame(passo);
}

/**
 * Posizione delle coppie nella pagina: si legge solo quando cambiano le misure, mai durante lo
 * scorrimento. Inizio = prima schermata della coppia al centro (cima della coppia in cima allo schermo);
 * corsa = una schermata (fino a quando è al centro la seconda).
 */
function misuraSezioni() {
  const y = window.scrollY;
  for (const s of sezioni) {
    const r = s.el.getBoundingClientRect();
    s.inizio = r.top + y;
    s.corsa = Math.max(1, s.el.querySelector('.blocco')?.offsetHeight ?? innerHeight);
  }
}

/** Scala comune: la più grande con cui mouse e tastiera stanno entrambi nelle loro zone, esplosi. */
function adattaScala() {
  if (sezioni.length < 2) return;
  const k = Math.min(...sezioni.map((s) => s.schermata.scalaMassima()));
  for (const s of sezioni) s.schermata.impostaScala(k);
  misuraSezioni();
  sveglia();
}

// 0 all'arrivo della schermata, 1 a metà corsa, di nuovo 0 alla fine
const andataRitorno = (t) => 1 - Math.abs(2 * t - 1);

const tempi = (globalThis.__tempi = []); // durata di ogni fotogramma di lavoro (ms), per le prove

function passo() {
  richiesto = false;
  const avvio = performance.now();
  const y = window.scrollY;
  linea?.aggiorna(y);
  for (const s of sezioni) {
    const t = Math.min(1, Math.max(0, (y - s.inizio) / s.corsa));
    s.schermata.imposta(andataRitorno(t));
    s.schermata.aggiorna();
  }
  tempi.push(performance.now() - avvio);
  if (tempi.length > 600) tempi.shift();
}

let avviato = false;
function avvia() {
  // linea arancione: misure all'avvio, ai caratteri pronti, al ridimensionamento e quando cambia la
  // misura di un titolo o di un testo; scorrendo si aggiorna in passo()
  linea = new LineaSito(() => document.querySelector('.intro .scorri'), [...document.querySelectorAll('.blocco')]);
  window.__linea = linea;
  const rimisura = () => {
    linea.misura();
    misuraSezioni();
    sveglia();
  };
  rimisura();
  addEventListener('scroll', sveglia, { passive: true });
  addEventListener('resize', rimisura);
  document.fonts?.ready.then(rimisura);
  if (typeof ResizeObserver !== 'undefined') {
    const osserva = new ResizeObserver(rimisura);
    for (const b of document.querySelectorAll('.blocco')) for (const el of b.children) osserva.observe(el);
  }

  const telefono = matchMedia(TELEFONO);
  const parti = () => {
    if (avviato || telefono.matches) return;
    avviato = true;
    avvia3D().catch((errore) => {
      console.error(errore);
      document.documentElement.dataset.errore3d = String(errore?.message ?? errore);
    });
  };
  telefono.addEventListener('change', parti);
  parti();
  if (telefono.matches) window.__soloTesti = true;
}

async function avvia3D() {
  await fotogramma(); // prima la pagina si mostra
  const inizio = performance.now();
  const lavoro = datiDalLavoratore(); // parte subito: il lavoratore è su un altro filo
  await quandoIntroFerma();
  const finitaIntro = performance.now();
  const dati = await lavoro;
  let modelli = null;
  if (dati) {
    try {
      modelli = ricostruisci(dati);
    } catch (errore) {
      console.warn('Modelli costruiti nella pagina:', errore.message);
    }
  }
  const nelLavoratore = modelli !== null;
  if (!modelli) {
    await respiro();
    modelli = creaModelli();
  }
  const pronti = performance.now();

  // una schermata alla volta, lasciando respirare la pagina; shader compilati in parallelo e texture
  // caricate subito sulla scheda grafica: allo scorrimento è già tutto pronto
  await respiro();
  const vistaMouse = { ...VISTE.mouse, alRidimensiona: () => adattaScala() };
  const vistaTastiera = { ...VISTE.tastiera, alRidimensiona: () => adattaScala() };
  const mouse = new SchermataEsplosa(document.getElementById('palco-mouse'), modelli.mouse, vistaMouse, sveglia);
  const tastiera = new SchermataEsplosa(document.getElementById('palco-tastiera'), modelli.tastiera, vistaTastiera, sveglia);
  sezioni = [
    { el: document.getElementById('coppia-mouse'), schermata: mouse },
    { el: document.getElementById('coppia-tastiera'), schermata: tastiera },
  ];
  adattaScala();
  await mouse.prepara();
  await respiro();
  await tastiera.prepara();
  adattaScala();

  // scorrimento, ridimensionamento e caratteri sono già seguiti da avvia()
  misuraSezioni();

  window.__schermate = {
    mouse,
    tastiera,
    sezioni,
    nelLavoratore,
    msModelli: Math.round(modelli.millisecondi),
    msIntro: Math.round(finitaIntro - inizio),
    msAttesa: Math.round(pronti - inizio),
    msScene: Math.round(performance.now() - pronti),
  };
  document.documentElement.classList.add('pronto-3d');
  window.__pronto3d = true;
  window.__THREE = (await import('three'));
  sveglia();
}

// ---------------------------------------------------------------- partenza (in fondo: tutto è già definito)
if (typeof document === 'undefined') lavora();
else avvia();
