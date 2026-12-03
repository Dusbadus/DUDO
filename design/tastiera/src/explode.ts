// Vista esplosa guidata dalla specifica (deskSetData.EXPLODE). Una sola definizione di "parte": ogni
// oggetto con userData.explodePart si muove intero (i figli lo seguono: dettagli di superficie e
// sottoassiemi). La posizione di ogni parte è una funzione continua e liscia del progresso globale p:
//   pos = casa + spostamento * smootherstep((p - inizio) / (fine - inizio))
// smootherstep ha velocità e accelerazione nulle agli estremi: nessuno scatto quando una parte parte o si
// ferma, e qualunque p (anche da un cursore o da una molla che inverte) dà sempre la stessa posa.
// Nessuna geometria viene creata o cambiata durante l'animazione: si spostano solo le parti.
import * as THREE from 'three';
import { EXPLODE } from './deskSetData.ts';

type PartDef = { label: string; dir: readonly number[]; dist: number; window: readonly number[]; pieces?: Record<string, number>; piecesWindow?: readonly number[] };
const PARTS = EXPLODE.parts as unknown as Record<string, PartDef>;

export const smootherstep = (t: number) => {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return x * x * x * (x * (6 * x - 15) + 10);
};

type Entry = {
  obj: THREE.Object3D;
  part: string;
  home: THREE.Vector3;
  offset: THREE.Vector3; // nello spazio del genitore
  w0: number;
  w1: number;
  current: THREE.Vector3;
};

export type Explode = {
  readonly entries: Entry[];
  progress: number;
  /** Porta l'esplosione al progresso p in [0, 1]. */
  set(p: number): void;
  /** Spostamento attuale di un oggetto registrato (spazio del genitore). */
  offsetOf(o: THREE.Object3D): THREE.Vector3 | null;
  /** Parte (id della specifica) a cui appartiene un oggetto colpito. */
  partOf(o: THREE.Object3D | null): THREE.Object3D | null;
  label(o: THREE.Object3D | null): string;
  /** Riquadro del mondo a un dato progresso (per inquadrare e per le ombre). */
  boundsAt(p: number): THREE.Box3;
  onChange: ((p: number) => void)[];
};

/** opzioni.distanze: moltiplica tutte le distanze dell'esplosione (1 = come nella specifica). */
export function createExplode(root: THREE.Object3D, products: Record<'kb' | 'mouse', THREE.Object3D>, opzioni: { distanze?: number } = {}): Explode {
  const k = opzioni.distanze ?? 1;
  root.updateMatrixWorld(true);
  const entries: Entry[] = [];
  const byObj = new Map<THREE.Object3D, Entry>();
  const q = new THREE.Quaternion();
  const qp = new THREE.Quaternion();
  root.traverse((o) => {
    const part = o.userData.explodePart as string | undefined;
    if (!part) return;
    const def = PARTS[part];
    if (!def || !o.parent) return;
    // in un pezzo dell'interruttore aperto lo spostamento è dentro il gruppo, lungo +Y del prodotto
    const piece = o.userData.explodePiece as string | undefined;
    const product = part.startsWith('kb') ? products.kb : products.mouse;
    product.getWorldQuaternion(q);
    o.parent.getWorldQuaternion(qp).invert();
    let dir: THREE.Vector3;
    let dist: number;
    let w: readonly number[];
    if (piece) {
      dir = new THREE.Vector3(0, 1, 0);
      dist = def.pieces?.[piece] ?? 0;
      w = def.piecesWindow ?? def.window;
    } else {
      dir = new THREE.Vector3(def.dir[0], def.dir[1], def.dir[2]).normalize();
      dist = def.dist;
      w = def.window;
    }
    const offset = dir.multiplyScalar(dist * k).applyQuaternion(q).applyQuaternion(qp);
    const e: Entry = { obj: o, part, home: o.position.clone(), offset, w0: w[0], w1: w[1], current: new THREE.Vector3() };
    entries.push(e);
    byObj.set(o, e);
  });
  const api: Explode = {
    entries,
    progress: 0,
    onChange: [],
    set(p: number) {
      const x = Math.max(0, Math.min(1, p));
      api.progress = x;
      for (const e of entries) {
        const k = smootherstep((x - e.w0) / (e.w1 - e.w0));
        e.current.copy(e.offset).multiplyScalar(k);
        e.obj.position.copy(e.home).add(e.current);
      }
      for (const f of api.onChange) f(x);
    },
    offsetOf(o) {
      return byObj.get(o)?.current ?? null;
    },
    partOf(o) {
      let cur: THREE.Object3D | null = o;
      // la parte più esterna che lo contiene (un sottoassieme si sceglie intero)
      let found: THREE.Object3D | null = null;
      while (cur) {
        if (cur.userData.explodePart && !cur.userData.explodePiece) found = cur;
        if (cur.userData.explodePiece) return cur;
        cur = cur.parent;
      }
      return found;
    },
    label(o) {
      let cur: THREE.Object3D | null = o;
      while (cur) {
        if (cur.userData.partLabel) return cur.userData.partLabel as string;
        cur = cur.parent;
      }
      const p = api.partOf(o);
      return p ? PARTS[p.userData.explodePart]?.label ?? '' : '';
    },
    boundsAt(p: number) {
      const saved = api.progress;
      api.set(p);
      root.updateMatrixWorld(true);
      const box = new THREE.Box3();
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.visible || o.userData.noBounds) return;
        box.expandByObject(o, false);
      });
      api.set(saved);
      root.updateMatrixWorld(true);
      return box;
    },
  };
  return api;
}

export const EXPLODE_LABELS: Record<string, string> = Object.fromEntries(Object.entries(PARTS).map(([k, v]) => [k, v.label]));
export const EXPLODE_CAMERA = (EXPLODE as unknown as { camera: { elevationDeg: number; azimuthDeg: number; margin: number } }).camera;
