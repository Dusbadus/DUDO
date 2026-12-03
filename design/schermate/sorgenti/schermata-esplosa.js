// Una schermata con un oggetto 3D che esplode seguendo lo scorrimento (mouse o tastiera).
// - L'esplosione è quella del modello (design/tastiera/src/explode.ts, dati della specifica): ogni parte
//   si sposta con una curva liscia dentro la sua finestra; qui la si porta a un avanzamento p in [0, 1]
//   letto DIRETTAMENTE dallo scorrimento: nessuna molla, nessun inseguimento, nessun ritardo aggiunto.
// - L'oggetto resta sempre al centro del suo riquadro: mentre si apre, il suo ingombro cresce e il
//   centro si sposta, quindi lo si ricentra a ogni istante (tabella precalcolata, costo trascurabile).
// - Scala comune: mouse e tastiera hanno gli stessi pixel per centimetro (main.js sceglie la scala che
//   fa stare entrambi nelle loro zone, ciascuno al massimo della sua esplosione).
// - Si disegna solo quando l'avanzamento cambia: con la pagina ferma la scheda grafica non lavora.
import * as THREE from 'three';
import { createExplode } from '../../tastiera/src/explode.ts';
import { Palco, respiro } from './palco.js';
import { creaOmbraMorbida } from './ombra.js';

export const CAMPO = 22; // apertura verticale dell'obiettivo (gradi): poca deformazione prospettica
const CAMPIONI = 96; // passi della tabella dei centri e degli ingombri
const MARGINE_V = 0.07; // spazio libero sopra e sotto l'esplosione, rispetto all'altezza del riquadro
const MARGINE_O = 0.08; // spazio libero ai lati, rispetto alla larghezza del riquadro
const PROSPETTIVA = 1.05; // le parti più vicine alla camera appaiono un poco più grandi

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class SchermataEsplosa {
  /**
   * @param {HTMLElement} contenitore riquadro della pagina che ospita la tela
   * @param {THREE.Object3D} oggetto mouse o tastiera (nodo del prodotto, con le parti esplodibili)
   * @param {{ elevazione: number, azimut: number, ombra: object }} vista gradi; ombra = misure dell'ombra morbida
   * @param {() => void} sveglia chiede un fotogramma
   */
  constructor(contenitore, oggetto, vista, sveglia) {
    this.oggetto = oggetto;
    this.vista = vista;
    this.palco = new Palco(contenitore, { campo: CAMPO, alCambio: sveglia });
    this.gruppo = new THREE.Group(); // si sposta solo questo, per tenere l'oggetto al centro
    this.gruppo.add(oggetto);
    this.palco.scena.add(this.gruppo);
    // le distanze tra gli strati si possono stringere (vista.distanze): gli oggetti restano in scala
    this.esplosione = createExplode(oggetto, { kb: oggetto, mouse: oggetto }, { distanze: vista.distanze ?? 1 });
    this.p = -1;
    this.scala = 0;

    // direzione della camera (dal centro verso l'osservatore) e assi dello schermo
    const el = THREE.MathUtils.degToRad(vista.elevazione);
    const az = THREE.MathUtils.degToRad(vista.azimut);
    this.dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    this.destra = new THREE.Vector3(0, 1, 0).cross(this.dir).normalize();
    this.alto = new THREE.Vector3().crossVectors(this.dir, this.destra).normalize();

    // tabella: centro dell'ingombro per ogni avanzamento e massimo ingombro visto dalla camera
    this.centri = new Float32Array((CAMPIONI + 1) * 3);
    this.scatole = []; // ingombro 3D di ogni campione (per ricentrare sull'immagine, a camera nota)
    this.mezzaLarghezza = 0; // unità del modello (1 = 10 cm)
    this.mezzaAltezza = 0;
    const box = new THREE.Box3();
    const c = new THREE.Vector3();
    const s = new THREE.Vector3();
    for (let i = 0; i <= CAMPIONI; i++) {
      this.esplosione.set(i / CAMPIONI);
      this.gruppo.updateMatrixWorld(true);
      box.setFromObject(oggetto);
      box.getCenter(c);
      box.getSize(s).multiplyScalar(0.5);
      this.centri.set([c.x, c.y, c.z], i * 3);
      this.scatole.push(box.clone());
      const mw = Math.abs(s.x * this.destra.x) + Math.abs(s.y * this.destra.y) + Math.abs(s.z * this.destra.z);
      const mh = Math.abs(s.x * this.alto.x) + Math.abs(s.y * this.alto.y) + Math.abs(s.z * this.alto.z);
      this.mezzaLarghezza = Math.max(this.mezzaLarghezza, mw);
      this.mezzaAltezza = Math.max(this.mezzaAltezza, mh);
    }
    this.esplosione.set(0);
    this.gruppo.updateMatrixWorld(true);
    this.palco.impagina = () => vista.alRidimensiona?.();
  }

  /** Massimi pixel per unità con cui l'esplosione completa sta nel riquadro (w x h). */
  scalaMassima(w = this.palco.w, h = this.palco.h) {
    if (!w || !h) return Infinity;
    const kw = ((w / 2) * (1 - 2 * MARGINE_O)) / (this.mezzaLarghezza * PROSPETTIVA);
    const kh = ((h / 2) * (1 - 2 * MARGINE_V)) / (this.mezzaAltezza * PROSPETTIVA);
    return Math.min(kw, kh);
  }

  /** Imposta la scala comune (pixel per unità): la distanza della camera dipende dall'altezza del riquadro. */
  impostaScala(k) {
    const { w, h } = this.palco;
    if (!w || !h || !Number.isFinite(k) || k <= 0) return;
    this.scala = k;
    const cam = this.palco.camera;
    const d = h / 2 / (k * Math.tan(THREE.MathUtils.degToRad(CAMPO) / 2));
    cam.position.copy(this.dir).multiplyScalar(d);
    cam.up.set(0, 1, 0);
    cam.lookAt(0, 0, 0);
    const r = Math.hypot(this.mezzaLarghezza, this.mezzaAltezza) * 2;
    cam.near = Math.max(0.05, d - r);
    cam.far = d + r;
    cam.updateProjectionMatrix();
    this.ricentraSulloSchermo();
    this.palco.puntaLuce(new THREE.Vector3());
    this.palco.sporco = true;
  }

  /**
   * Con la prospettiva il centro dell'immagine di una scatola non coincide col suo centro 3D: per
   * ogni campione si misura il centro del riquadro proiettato e lo si riporta al centro dello
   * schermo spostando l'oggetto parallelamente allo schermo (due passaggi bastano).
   */
  ricentraSulloSchermo() {
    const cam = this.palco.camera;
    cam.updateMatrixWorld();
    const v = new THREE.Vector3();
    const c = new THREE.Vector3();
    const d = cam.position.length();
    const mezzaH = d * Math.tan(THREE.MathUtils.degToRad(CAMPO) / 2);
    const mezzaW = mezzaH * cam.aspect;
    for (let i = 0; i <= CAMPIONI; i++) {
      const box = this.scatole[i];
      box.getCenter(c);
      const spost = new THREE.Vector3().copy(c).negate();
      for (let passo = 0; passo < 2; passo++) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
          v.set(x, y, z).add(spost).project(cam);
          x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
        }
        spost.addScaledVector(this.destra, -((x0 + x1) / 2) * mezzaW).addScaledVector(this.alto, -((y0 + y1) / 2) * mezzaH);
      }
      this.centri.set([-spost.x, -spost.y, -spost.z], i * 3);
    }
    this.p = -1; // la prossima impostazione rifà la posizione
  }

  /** Porta l'esplosione all'avanzamento p e ricentra l'oggetto. true se è cambiato qualcosa. */
  imposta(p) {
    const x = Math.min(1, Math.max(0, p));
    if (x === this.p) return false;
    this.p = x;
    this.esplosione.set(x);
    // centro dell'ingombro per questo avanzamento (interpolazione lineare nella tabella)
    const f = x * CAMPIONI;
    const i = Math.min(CAMPIONI - 1, Math.floor(f));
    const t = f - i;
    const a = i * 3;
    const b = a + 3;
    this.gruppo.position.set(
      -(this.centri[a] + (this.centri[b] - this.centri[a]) * t),
      -(this.centri[a + 1] + (this.centri[b + 1] - this.centri[a + 1]) * t),
      -(this.centri[a + 2] + (this.centri[b + 2] - this.centri[a + 2]) * t),
    );
    // l'ombra morbida tiene l'oggetto chiuso appoggiato; appena si apre si dissolve
    if (this.ombra) this.ombra.material.opacity = this.vista.ombra.opacita * (1 - smooth(0.0, 0.14, x));
    this.palco.sporco = true;
    return true;
  }

  /** Disegna se serve (riquadro visibile e immagine non aggiornata). */
  aggiorna() {
    if (this.palco.visibile && this.palco.sporco) this.palco.disegna();
  }

  /** Riflessi, ombra, texture e shader pronti prima che l'utente arrivi: nessuno scatto allo scorrimento. */
  async prepara() {
    this.palco.misura(true);
    this.palco.preparaAmbiente();
    await respiro();
    const o = this.vista.ombra;
    this.ombra = creaOmbraMorbida(this.palco.renderer, this.palco.scena, this.gruppo, o);
    await respiro();
    await this.palco.caricaTexture(this.oggetto);
    this.imposta(0);
    await this.palco.primoDisegno();
  }
}
