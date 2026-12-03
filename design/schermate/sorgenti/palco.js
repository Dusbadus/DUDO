// Il "palco" di un oggetto 3D: un riquadro della pagina con la sua tela WebGL, la scena, la luce
// da studio e la camera. Ogni schermata ha il suo palco, quindi la sua tela scorre insieme alla
// pagina come qualunque altro elemento: durante lo scorrimento non serve ridisegnare niente e
// l'immagine resta nitida e agganciata al suo posto. Si ridisegna solo quando qualcosa cambia.
import * as THREE from 'three';

const DENSITA_MAX = 2; // oltre 2 pixel per punto la differenza non si vede, il costo sì

/** Lascia respirare la pagina: il resto del lavoro riprende nel prossimo giro del browser. */
export const respiro = () =>
  globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((fatto) => setTimeout(fatto, 0));

export class Palco {
  /**
   * @param {HTMLElement} contenitore riquadro della pagina che ospita la tela
   * @param {{ campo?: number, ombreProprie?: boolean, alCambio: () => void }} opzioni
   *   campo: apertura verticale dell'obiettivo (gradi); ombreProprie: l'oggetto fa ombra su se stesso
   */
  constructor(contenitore, { campo = 24, ombreProprie = false, alCambio }) {
    this.contenitore = contenitore;
    this.alCambio = alCambio;
    this.w = 0;
    this.h = 0;
    this.visibile = false;
    this.quota = 0; // parte del riquadro dentro la finestra (0..1)
    this.sporco = true; // l'ultima immagine disegnata non è più aggiornata
    this.impagina = null; // (w, h) => void, la imposta la schermata

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, DENSITA_MAX));
    renderer.setClearColor(0x000000, 0); // fondo trasparente: il colore lo decide la pagina
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping; // conserva tinte e saturazione delle plastiche
    renderer.shadowMap.enabled = ombreProprie;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false; // la mappa delle ombre si rifà solo quando qualcosa si muove
    contenitore.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scena = new THREE.Scene();
    this.scena.environmentIntensity = 0.75; // i riflessi da studio arrivano con preparaAmbiente()

    // luce principale: dall'alto, un po' da sinistra e da davanti; leggermente calda
    this.luce = new THREE.DirectionalLight(0xfff3e6, 1.7);
    this.direzioneLuce = new THREE.Vector3(-2.6, 8, 3.4).normalize();
    this.scena.add(this.luce, this.luce.target);
    // controluce fredda da dietro a destra: stacca i bordi dal fondo
    const contro = new THREE.DirectionalLight(0xe9f0ff, 0.55);
    contro.position.set(5, 4, -6);
    this.scena.add(contro);

    this.camera = new THREE.PerspectiveCamera(campo, 1, 0.1, 80);

    new ResizeObserver(() => this.misura()).observe(contenitore);
    new IntersectionObserver(
      (voci) => {
        const voce = voci[voci.length - 1];
        this.visibile = voce.isIntersecting;
        this.quota = voce.intersectionRatio;
        this.alCambio();
      },
      { threshold: [0, 0.35] },
    ).observe(contenitore);
    renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.sporco = true;
      this.alCambio();
    });
    this.seguiDensita();
  }

  /** Legge la misura del riquadro e, se è cambiata, adegua tela, camera e impaginazione. */
  misura(forza = false) {
    const w = this.contenitore.clientWidth;
    const h = this.contenitore.clientHeight;
    if (!w || !h || (!forza && w === this.w && h === this.h)) return;
    this.w = w;
    this.h = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.impagina?.(w, h);
    this.sporco = true;
    this.alCambio();
  }

  /** Puntamento della luce principale verso `centro`, con la stessa direzione in tutte le schermate. */
  puntaLuce(centro) {
    this.luce.position.copy(centro).addScaledVector(this.direzioneLuce, 12);
    this.luce.target.position.copy(centro);
    this.luce.updateMatrixWorld();
    this.luce.target.updateMatrixWorld();
  }

  preparaAmbiente() {
    this.scena.environment = creaStudio(this.renderer);
  }

  /** Porta sulla scheda grafica le texture dell'oggetto una alla volta, respirando tra l'una e l'altra. */
  async caricaTexture(oggetto) {
    const texture = new Set();
    oggetto.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        for (const v of Object.values(m)) if (v && v.isTexture) texture.add(v);
      }
    });
    for (const t of texture) {
      this.renderer.initTexture(t);
      await respiro();
    }
  }

  /** Shader compilati in parallelo (senza bloccare la pagina), poi il primo disegno. */
  async primoDisegno() {
    await this.renderer.compileAsync(this.scena, this.camera);
    await respiro();
    this.disegna();
  }

  disegna() {
    this.renderer.render(this.scena, this.camera);
    this.sporco = false;
    this.contenitore.classList.add('pronto');
  }

  // finestra spostata su uno schermo con un'altra densità di pixel (es. da esterno a Retina)
  seguiDensita() {
    const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    query.addEventListener(
      'change',
      () => {
        this.renderer.setPixelRatio(Math.min(devicePixelRatio, DENSITA_MAX));
        this.misura(true);
        this.seguiDensita();
      },
      { once: true },
    );
  }
}

/**
 * Riflessi da studio fotografico: una stanza grigio scuro con pannelli luminosi (un grande
 * softbox sopra il tavolo, una striscia a sinistra, una dietro a destra, un riempimento basso
 * davanti). Danno alle plastiche riflessi morbidi e bordi leggibili.
 */
function creaStudio(renderer) {
  const studio = new THREE.Scene();
  const stanza = new THREE.Mesh(new THREE.BoxGeometry(16, 10, 16), new THREE.MeshBasicMaterial({ color: 0x2c2c2e, side: THREE.BackSide }));
  stanza.position.y = 4.5;
  studio.add(stanza);
  const pannello = (larghezza, altezza, intensita, x, y, z) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(larghezza, altezza), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    p.material.color.setScalar(intensita);
    p.position.set(x, y, z);
    p.lookAt(0, 0.4, 0);
    studio.add(p);
  };
  pannello(8, 6, 3.4, 0, 9.4, 0.8); // softbox sopra
  pannello(2, 7, 2.6, -7.8, 3.6, 1.6); // striscia a sinistra
  pannello(2, 7, 1.8, 7.8, 3.6, -2.4); // striscia dietro a destra
  pannello(12, 2.2, 0.8, 0, 1.6, 7.8); // riempimento basso davanti
  const pmrem = new THREE.PMREMGenerator(renderer);
  const ambiente = pmrem.fromScene(studio, 0.03).texture;
  pmrem.dispose();
  studio.traverse((o) => {
    o.geometry?.dispose();
    o.material?.dispose();
  });
  return ambiente;
}
