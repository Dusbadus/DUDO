// Tastiera 65%: parti interne per la vista esplosa (dedotte da smontaggi reali, non osservate nel
// riferimento). Spazio locale del nodo kb-case: fondo del case a y = 0, fronte verso +Z. Unità: 1 = 100 mm.
// Pila (dal basso): fondo del case, schiuma del fondo + batteria + schedina USB-C, circuito con prese
// hot-swap, foglio IXPE, schiuma della piastra, piastra con gasket, cornice superiore, stabilizzatori,
// interruttori MX, tasti.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { KB, KB_INTERNALS, LAYOUT, U } from './deskSetData.ts';

const MM = 0.01;
const KI = KB_INTERNALS;
const SW = KI.switch;
type Key = (typeof LAYOUT)[number];

export const Y = {
  floor: KI.floorTopY,
  pcbBottom: KI.pcbTopY - KI.pcbThickness,
  pcbTop: KI.pcbTopY,
  ixpeTop: KI.pcbTopY + KI.ixpeThickness,
  plateBottom: KI.plateTopY - KI.plateThickness,
  plateTop: KI.plateTopY,
  housingTop: KI.plateTopY + SW.topHeight,
  stemTop: KI.plateTopY + SW.topHeight + SW.stemAbove,
};

/** Tasti con stabilizzatore e distanza dei due steli dal centro. */
export function stabOf(key: Key): number | null {
  const w = (KI.stabilized as Record<string, number>)[key.id];
  if (!w) return null;
  return w >= 6 ? 50 * MM : 11.938 * MM;
}

const prep = (g: THREE.BufferGeometry) => {
  const x = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') x.deleteAttribute(k);
  if (!x.attributes.uv) x.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2));
  if (!x.attributes.normal) x.computeVertexNormals();
  return x;
};
export const merge = (gs: THREE.BufferGeometry[], recompute = false) => {
  const g = mergeGeometries(gs.map(prep)) as THREE.BufferGeometry;
  if (recompute) g.computeVertexNormals();
  return g;
};
function rrShape(w: number, d: number, r: number, cx = 0, cz = 0): THREE.Shape {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hd = d / 2;
  const rr = Math.min(r, hw - 1e-6, hd - 1e-6);
  // y della forma = -z del mondo (dopo rotateX(-90°))
  const X = (x: number) => cx + x;
  const Z = (z: number) => -(cz + z);
  s.moveTo(X(-hw + rr), Z(-hd));
  s.lineTo(X(hw - rr), Z(-hd));
  s.quadraticCurveTo(X(hw), Z(-hd), X(hw), Z(-hd + rr));
  s.lineTo(X(hw), Z(hd - rr));
  s.quadraticCurveTo(X(hw), Z(hd), X(hw - rr), Z(hd));
  s.lineTo(X(-hw + rr), Z(hd));
  s.quadraticCurveTo(X(-hw), Z(hd), X(-hw), Z(hd - rr));
  s.lineTo(X(-hw), Z(-hd + rr));
  s.quadraticCurveTo(X(-hw), Z(-hd), X(-hw + rr), Z(-hd));
  return s;
}
const rrPath = (w: number, d: number, r: number, cx: number, cz: number) => rrShape(w, d, r, cx, cz) as unknown as THREE.Path;
function circlePath(r: number, cx: number, cz: number, seg = 14) {
  const p = new THREE.Path();
  p.absarc(cx, -cz, r, 0, Math.PI * 2, true);
  void seg;
  return p;
}
/** Estrusione di una forma nel piano x-z tra y0 e y1 (UV = x, z del mondo). */
function slab(shape: THREE.Shape, y0: number, y1: number, bevel = 0, curveSegments = 6): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, bevel > 0
    ? { depth: y1 - y0 - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments }
    : { depth: y1 - y0, bevelEnabled: false, curveSegments });
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0 + bevel, 0);
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, bevel = 0) {
  if (bevel <= 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    return g;
  }
  const g = slab(rrShape(w, d, bevel), -h / 2, h / 2, Math.min(bevel, h / 3), 3);
  g.translate(x, y, z);
  return g;
}

const keyField = { w: KB.keyFieldWidth + 0.022, d: KB.keyFieldDepth + 0.022 };
const plateOutline = () => rrShape(keyField.w, keyField.d, 0.012);

// ------------------------------------------------------------------ case diviso in due
function roundedOutline(w: number, d: number, r: number, nc: number): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  const hw = w / 2;
  const hd = d / 2;
  const c = [[hw - r, hd - r, 0], [-hw + r, hd - r, Math.PI / 2], [-hw + r, -hd + r, Math.PI], [hw - r, -hd + r, Math.PI * 1.5]];
  for (const [cx, cz, a0] of c) for (let k = 0; k <= nc; k++) {
    const a = a0 + (Math.PI / 2) * (k / nc);
    pts.push(new THREE.Vector2(cx + r * Math.cos(a), cz + r * Math.sin(a)));
  }
  return pts;
}
const toShape = (pts: THREE.Vector2[]) => new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.y)));
const toPath = (pts: THREE.Vector2[]) => new THREE.Path(pts.map((p) => new THREE.Vector2(p.x, -p.y)).reverse());

/** Contorno a "C": anello esterno/interno aperto sul retro tra x0 e x1 (per la feritoia della USB-C). */
function cShape(outer: THREE.Vector2[], inner: THREE.Vector2[], x0: number, x1: number, n: number): THREE.Shape {
  // in roundedOutline il lato posteriore sta tra l'ultimo punto del 3° angolo e il primo del 4°
  const hd = -outer[3 * n].y;
  const hdi = -inner[3 * n].y;
  const pts: THREE.Vector2[] = [new THREE.Vector2(x1, -hd)];
  for (let i = 3 * n; i < outer.length; i++) pts.push(outer[i]);
  for (let i = 0; i < 3 * n; i++) pts.push(outer[i]);
  pts.push(new THREE.Vector2(x0, -hd), new THREE.Vector2(x0, -hdi));
  for (let i = 3 * n - 1; i >= 0; i--) pts.push(inner[i]);
  for (let i = inner.length - 1; i >= 3 * n; i--) pts.push(inner[i]);
  pts.push(new THREE.Vector2(x1, -hdi));
  return toShape(pts);
}

/** Fondo del case: piano con i fori delle viti, pareti fino alla linea di giunzione, feritoia USB-C sul retro. */
export function buildBottomCase(): THREE.BufferGeometry {
  const W = KB.caseWidth;
  const D = KB.caseDepth;
  const R = KB.caseCornerRadius;
  const innerW = KB.keyFieldWidth + 0.024;
  const innerD = KB.keyFieldDepth + 0.024;
  const g = 0.0025;
  const NC = 10;
  const outer = roundedOutline(W, D, R, NC);
  const inner = roundedOutline(innerW, innerD, 0.012, NC);
  const groove = roundedOutline(W - 2 * g, D - 2 * g, R - g, NC);
  const floorS = toShape(outer);
  for (const [x, z] of KI.screws) floorS.holes.push(circlePath(1.15 * MM, x, z));
  const floor = slab(floorS, 0, Y.floor);
  const ring = () => { const r = toShape(outer); r.holes.push(toPath(inner)); return r; };
  const db = KI.daughterboard;
  const ux = db.center[0];
  const uy = db.usbY;
  const hw = 4.9 * MM;
  const hh = 1.9 * MM;
  const s0 = KB.splitSeamY - KB.splitSeamWidth / 2;
  const bandA = slab(ring(), Y.floor, uy - hh);
  const bandB = slab(cShape(outer, inner, ux - hw, ux + hw, NC + 1), uy - hh, uy + hh);
  const bandC = slab(ring(), uy + hh, s0);
  const ringG = toShape(groove);
  ringG.holes.push(toPath(inner));
  const grooveLow = slab(ringG, s0 - 0.001, KB.splitSeamY);
  const res = merge([floor, bandA, bandB, bandC, grooveLow]);
  return res;
}

/** Cornice superiore: metà superiore del solco, parete fino al bordo smussato (gruppo 1 = facce del bordo). */
export function buildTopFrame(): THREE.BufferGeometry {
  const W = KB.caseWidth;
  const D = KB.caseDepth;
  const R = KB.caseCornerRadius;
  const H = KB.caseHeight;
  const innerW = KB.keyFieldWidth + 0.024;
  const innerD = KB.keyFieldDepth + 0.024;
  const g = 0.0025;
  const s1 = KB.splitSeamY + KB.splitSeamWidth / 2;
  const outer = roundedOutline(W, D, R, 10);
  const inner = roundedOutline(innerW, innerD, 0.012, 6);
  const groove = roundedOutline(W - 2 * g, D - 2 * g, R - g, 10);
  const ringG = toShape(groove);
  ringG.holes.push(toPath(inner));
  const grooveUp = slab(ringG, KB.splitSeamY, s1 + 0.001);
  const ring = toShape(outer);
  ring.holes.push(toPath(inner));
  const b = KB.rimChamfer;
  const upper = new THREE.ExtrudeGeometry(ring, { depth: H - s1 - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 1 });
  upper.rotateX(-Math.PI / 2);
  upper.translate(0, s1 + b, 0);
  // gruppi: 0 = facce piane (bordo lucido), 1 = pareti e smussi
  const up = upper.toNonIndexed();
  const groups = upper.groups;
  const flat = new THREE.BufferGeometry();
  const walls = new THREE.BufferGeometry();
  const split = (dst: THREE.BufferGeometry, idx: number) => {
    for (const name of ['position', 'normal', 'uv']) {
      const a = up.attributes[name] as THREE.BufferAttribute;
      const out: number[] = [];
      for (const gr of groups.filter((x) => (x.materialIndex ?? 0) === idx)) {
        for (let i = gr.start; i < gr.start + gr.count; i++) for (let k = 0; k < a.itemSize; k++) out.push(a.array[i * a.itemSize + k]);
      }
      dst.setAttribute(name, new THREE.Float32BufferAttribute(out, a.itemSize));
    }
  };
  split(flat, 0);
  split(walls, 1);
  const body = mergeGeometries([prep(grooveUp), walls]) as THREE.BufferGeometry;
  const res = mergeGeometries([body, flat], true) as THREE.BufferGeometry;
  res.computeVertexNormals();
  return res;
}

// ------------------------------------------------------------------ piastra, gasket, schiume
function switchHoles(shape: THREE.Shape, size: number, stabSize: [number, number] | null, r = 0.3 * MM) {
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    shape.holes.push(rrPath(size, size, r, x, z));
    const d = stabOf(key);
    if (d && stabSize) for (const s of [-1, 1]) shape.holes.push(rrPath(stabSize[0], stabSize[1], 0.5 * MM, x + s * d, z + 0.75 * MM));
  }
  return shape;
}

export function buildPlate(): THREE.BufferGeometry {
  const s = switchHoles(plateOutline(), SW.cutout, [7.0 * MM, 15.4 * MM]);
  return slab(s, Y.plateBottom, Y.plateTop);
}

/** Strisce di gasket sul bordo superiore della piastra (seguono la piastra). */
export function buildGaskets(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const n = KI.gaskets;
  const per = [4, 2, 4, 2]; // fronte, destra, retro, sinistra
  const hw = keyField.w / 2;
  const hd = keyField.d / 2;
  let k = 0;
  for (let side = 0; side < 4 && k < n; side++) {
    for (let i = 0; i < per[side]; i++, k++) {
      const t = (i + 0.5) / per[side] - 0.5;
      const along = side % 2 === 0 ? 2 * hw : 2 * hd;
      const x = side === 0 || side === 2 ? t * along * 0.9 : side === 1 ? hw - 2.5 * MM : -hw + 2.5 * MM;
      const z = side === 1 || side === 3 ? t * along * 0.8 : side === 0 ? hd - 2.5 * MM : -hd + 2.5 * MM;
      const len = 22 * MM;
      const g = box(side % 2 === 0 ? len : 4.5 * MM, 2.5 * MM, side % 2 === 0 ? 4.5 * MM : len, x, Y.plateTop + 1.25 * MM, z, 0.6 * MM);
      parts.push(g);
    }
  }
  return merge(parts);
}

export function buildPlateFoam(): THREE.BufferGeometry {
  // fori degli interruttori; per i tasti con stabilizzatore un unico scasso (interruttore, alloggiamenti e
  // barra): fori separati si sovrapporrebbero e romperebbero la triangolazione
  const s = plateOutline();
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    const d = stabOf(key);
    if (d) s.holes.push(rrPath(2 * d + 8.6 * MM, 18 * MM, 1.2 * MM, x, z + 1.2 * MM));
    else s.holes.push(rrPath(14.6 * MM, 14.6 * MM, 0.3 * MM, x, z));
  }
  return slab(s, Y.ixpeTop, Y.plateBottom);
}

/** Foglio IXPE: fori per perno centrale, piedini e perni del PCB di ogni interruttore. */
export function buildSwitchPad(): THREE.BufferGeometry {
  const s = plateOutline();
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    s.holes.push(circlePath(2.3 * MM, x, z));
    s.holes.push(circlePath(1.3 * MM, x - 3.81 * MM, z - 2.54 * MM));
    s.holes.push(circlePath(1.3 * MM, x + 2.54 * MM, z - 5.08 * MM));
    const d = stabOf(key);
    if (d) for (const sg of [-1, 1]) s.holes.push(rrPath(8 * MM, 16 * MM, 0.5 * MM, x + sg * d, z + 0.75 * MM));
  }
  return slab(s, Y.pcbTop, Y.ixpeTop);
}

/** Schiuma del fondo: scassi per batteria, schedina e borchie delle viti. */
export function buildBottomFoam(): THREE.BufferGeometry {
  const s = rrShape(KB.keyFieldWidth + 0.02, KB.keyFieldDepth + 0.02, 0.01);
  const b = KI.battery;
  // scasso della batteria allungato verso il retro: comprende cavi e connettore (fori separati lascerebbero un ponticello)
  const zBack = -0.472;
  const zFront = b.center[1] + (b.size[2] + 0.012) / 2;
  s.holes.push(rrPath(b.size[0] + 0.012, zFront - zBack, 2 * MM, b.center[0], (zFront + zBack) / 2));
  const db = KI.daughterboard;
  s.holes.push(rrPath(db.size[0] + 0.02, db.size[2] + 0.03, 2 * MM, db.center[0], db.center[1] - 0.01));
  return slab(s, Y.floor, Y.floor + KI.bottomFoamThickness);
}

// ------------------------------------------------------------------ circuito
export type PcbBuild = { board: THREE.BufferGeometry; texture: THREE.Texture; sockets: THREE.BufferGeometry; socketTabs: THREE.BufferGeometry; chips: THREE.BufferGeometry; leds: THREE.BufferGeometry; gold: THREE.BufferGeometry; connectors: THREE.BufferGeometry };

export function buildPcb(): PcbBuild {
  const W = KB.keyFieldWidth + 0.02;
  const D = KB.keyFieldDepth + 0.02;
  const s = rrShape(W, D, 0.01);
  const holes: [number, number, number][] = [];
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    holes.push([2.0 * MM, x, z], [0.875 * MM, x - 5.08 * MM, z], [0.875 * MM, x + 5.08 * MM, z],
      [1.5 * MM, x - 3.81 * MM, z - 2.54 * MM], [1.5 * MM, x + 2.54 * MM, z - 5.08 * MM]);
    const d = stabOf(key);
    if (d) for (const sg of [-1, 1]) holes.push([2.0 * MM, x + sg * d, z + 6.98 * MM], [1.55 * MM, x + sg * d, z - 8.24 * MM]);
  }
  for (const [r, x, z] of holes) s.holes.push(circlePath(r, x, z));
  const board = slab(s, Y.pcbBottom, Y.pcbTop, 0, 10);
  // UV dal riquadro del circuito
  const pa = board.attributes.position;
  const uv = new Float32Array(pa.count * 2);
  for (let i = 0; i < pa.count; i++) {
    uv[i * 2] = (pa.getX(i) + W / 2) / W;
    uv[i * 2 + 1] = 1 - (pa.getZ(i) + D / 2) / D;
  }
  board.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  // stampa: maschera nera, anelli dorati, piste, serigrafia
  const pxu = 1300; // px per unità (13 px/mm)
  const cw = Math.round(W * pxu);
  const chh = Math.round(D * pxu);
  const cv = document.createElement('canvas');
  cv.width = cw;
  cv.height = chh;
  const ctx = cv.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#17181a';
  ctx.fillRect(0, 0, cw, chh);
  const X = (x: number) => (x + W / 2) * pxu;
  const Z = (z: number) => (z + D / 2) * pxu;
  ctx.strokeStyle = '#212225';
  ctx.lineWidth = 0.32 * MM * pxu;
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    ctx.beginPath();
    ctx.moveTo(X(x + 5.08 * MM), Z(z));
    ctx.lineTo(X(x + 7 * MM), Z(z + 3 * MM));
    ctx.lineTo(X(x + 7 * MM), Z(z + 8.5 * MM));
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(X(x - 5.08 * MM), Z(z));
    ctx.lineTo(X(x - 8 * MM), Z(z - 3 * MM));
    ctx.lineTo(X(x - 8 * MM), Z(z - 8.5 * MM));
    ctx.stroke();
  }
  for (const [r, x, z] of holes) {
    ctx.fillStyle = '#c9a24b';
    ctx.beginPath();
    ctx.arc(X(x), Z(z), (r + 0.45 * MM) * pxu, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#e6e5df';
  ctx.font = `${Math.round(1.5 * MM * pxu)}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    ctx.fillText(`SW_${key.id.toUpperCase()}`, X(x), Z(z + 7.2 * MM));
    ctx.strokeStyle = '#e6e5df';
    ctx.lineWidth = 0.12 * MM * pxu;
    ctx.strokeRect(X(x - 7 * MM), Z(z - 7 * MM), 14 * MM * pxu, 14 * MM * pxu);
  }
  ctx.font = `bold ${Math.round(3 * MM * pxu)}px Helvetica, Arial, sans-serif`;
  ctx.fillText('DUDO 65 · GASKET · TRI-MODE · REV 1.0', X(0.55), Z(0.43));
  const texture = new THREE.CanvasTexture(cv);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  // prese hot-swap sotto il circuito (una per interruttore) e linguette metalliche
  const sockets: THREE.BufferGeometry[] = [];
  const tabs: THREE.BufferGeometry[] = [];
  const diodes: THREE.BufferGeometry[] = [];
  const leds: THREE.BufferGeometry[] = [];
  const gold: THREE.BufferGeometry[] = [];
  for (const key of LAYOUT) {
    const [x, z] = key.center;
    const y = Y.pcbBottom - 0.925 * MM;
    sockets.push(box(10.9 * MM, 1.85 * MM, 4.6 * MM, x - 0.65 * MM, y, z - 3.8 * MM, 0.4 * MM));
    sockets.push(box(4.8 * MM, 1.85 * MM, 2.6 * MM, x - 3.2 * MM, y, z - 1.6 * MM, 0.3 * MM));
    tabs.push(box(1.8 * MM, 1.2 * MM, 1.6 * MM, x - 6.9 * MM, Y.pcbBottom - 0.6 * MM, z - 2.54 * MM));
    tabs.push(box(1.8 * MM, 1.2 * MM, 1.6 * MM, x + 5.6 * MM, Y.pcbBottom - 0.6 * MM, z - 5.08 * MM));
    // diodo sotto (SOD-123) e LED rivolto a sud sopra
    diodes.push(box(2.7 * MM, 1.1 * MM, 1.6 * MM, x + 6.2 * MM, Y.pcbBottom - 0.55 * MM, z + 3.2 * MM));
    gold.push(box(0.6 * MM, 1.0 * MM, 1.2 * MM, x + 4.6 * MM, Y.pcbBottom - 0.5 * MM, z + 3.2 * MM), box(0.6 * MM, 1.0 * MM, 1.2 * MM, x + 7.8 * MM, Y.pcbBottom - 0.5 * MM, z + 3.2 * MM));
    leds.push(box(3.5 * MM, 0.7 * MM, 2.8 * MM, x, Y.pcbTop + 0.35 * MM, z + 5.05 * MM));
  }
  // microcontrollore, modulo radio con antenna, cristallo, connettori
  const chips: THREE.BufferGeometry[] = [...diodes];
  chips.push(box(7 * MM, 0.9 * MM, 7 * MM, 0.62, Y.pcbBottom - 0.45 * MM, -0.05));
  chips.push(box(12 * MM, 1.6 * MM, 16 * MM, -0.9, Y.pcbBottom - 0.8 * MM, 0.02, 0.4 * MM));
  gold.push(box(3.2 * MM, 0.8 * MM, 2.5 * MM, 0.7, Y.pcbBottom - 0.4 * MM, -0.05));
  const connectors = [
    box(6 * MM, 3 * MM, 4.4 * MM, 0.19, Y.pcbBottom - 1.5 * MM, -0.445, 0.3 * MM), // batteria (JST): dietro la cella, tra due prese
    box(14 * MM, 1.8 * MM, 4 * MM, -0.95, Y.pcbBottom - 0.9 * MM, -0.3, 0.3 * MM), // cavo della schedina
  ];
  return {
    board,
    texture,
    sockets: merge(sockets),
    socketTabs: merge(tabs),
    chips: merge(chips),
    leds: merge(leds),
    gold: merge(gold),
    connectors: merge(connectors),
  };
}

// ------------------------------------------------------------------ batteria e schedina USB-C
export function buildBattery(): { cell: THREE.BufferGeometry; red: THREE.BufferGeometry; black: THREE.BufferGeometry; seal: THREE.BufferGeometry } {
  const b = KI.battery;
  const [w, h, d] = b.size;
  const [cx, cz] = b.center;
  const y0 = Y.floor + 0.2 * MM;
  const cell = box(w, h, d - 4 * MM, cx, y0 + h / 2, cz + 2 * MM, 1.2 * MM);
  // aletta saldata della busta dal lato dei contatti
  const seal = box(w - 6 * MM, 0.5 * MM, 4 * MM, cx, y0 + h / 2, cz - d / 2 + 2 * MM, 0.2 * MM);
  const end = new THREE.Vector3(0.19, Y.pcbBottom - 1.5 * MM, -0.445);
  const lead = (dx: number) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(cx + dx, y0 + h / 2, cz - d / 2 - 0.5 * MM),
    new THREE.Vector3(cx + 0.025 + dx * 1.2, y0 + h / 2 + 0.6 * MM, cz - d / 2 - 2.5 * MM),
    new THREE.Vector3(end.x + dx * 0.3, end.y - 0.6 * MM, end.z + 1 * MM),
  ]), 24, 0.55 * MM, 8);
  return { cell, red: lead(2 * MM), black: lead(-2 * MM), seal };
}

export function buildDaughterboard(): { board: THREE.BufferGeometry; usb: THREE.BufferGeometry; switchBody: THREE.BufferGeometry; cable: THREE.BufferGeometry } {
  const db = KI.daughterboard;
  const [w, t, d] = db.size;
  const [cx, cz] = db.center;
  const yb = Y.floor + 1.6 * MM;
  const board = box(w, t, d, cx, yb + t / 2, cz, 0.6 * MM);
  // presa USB-C (guscio metallico ovale) rivolta verso il retro, centrata sull'apertura
  const usbS = new THREE.Shape();
  const uw = 8.94 * MM;
  const uh = 3.26 * MM;
  usbS.absarc(-uw / 2 + uh / 2, 0, uh / 2, Math.PI / 2, (3 * Math.PI) / 2, false);
  usbS.absarc(uw / 2 - uh / 2, 0, uh / 2, -Math.PI / 2, Math.PI / 2, false);
  const hole = new THREE.Path();
  hole.absarc(-uw / 2 + uh / 2, 0, uh / 2 - 0.35 * MM, Math.PI / 2, (3 * Math.PI) / 2, false);
  hole.absarc(uw / 2 - uh / 2, 0, uh / 2 - 0.35 * MM, -Math.PI / 2, Math.PI / 2, false);
  usbS.holes.push(hole);
  const usb = new THREE.ExtrudeGeometry(usbS, { depth: 7.3 * MM, bevelEnabled: false, curveSegments: 10 });
  const innerD = KB.keyFieldDepth + 0.024;
  usb.scale(1, 1, 5.6 / 7.3); // presa corta: resta sotto il bordo del circuito, prima delle prese hot-swap
  usb.translate(cx, db.usbY, -innerD / 2 - 1.2 * MM);
  const tongue = box(6.6 * MM, 0.7 * MM, 4.4 * MM, cx, db.usbY, -innerD / 2 + 1.6 * MM);
  const sw = box(7 * MM, 1.6 * MM, 3.4 * MM, cx + 9 * MM, yb + t + 0.8 * MM, cz - d / 2 + 2.2 * MM, 0.3 * MM);
  const knob = box(1.6 * MM, 1.2 * MM, 1.4 * MM, cx + 8 * MM, yb + t + 0.8 * MM, cz - d / 2 + 0.2 * MM);
  // cavo piatto verso il connettore sotto il circuito
  const path = new THREE.CatmullRomCurve3([
    new THREE.Vector3(cx, yb + t + 0.3 * MM, cz + d / 2 - 1 * MM),
    new THREE.Vector3(cx + 0.02, yb + t + 1.8 * MM, cz + d / 2 + 0.02),
    new THREE.Vector3(-0.95, Y.pcbBottom - 1.8 * MM, -0.3),
  ]);
  return { board, usb: merge([usb, tongue]), switchBody: merge([sw, knob]), cable: ribbon(path, 10 * MM, 0.15 * MM, 30) };
}

function ribbon(path: THREE.Curve<THREE.Vector3>, width: number, thick: number, n: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const side0 = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = path.getPoint(t);
    const tan = path.getTangent(t);
    const nrm = new THREE.Vector3().crossVectors(side0, tan).normalize();
    const side = new THREE.Vector3().crossVectors(tan, nrm).normalize().multiplyScalar(width / 2);
    nrm.multiplyScalar(thick / 2);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pos.push(p.x + side.x * a + nrm.x * b, p.y + side.y * a + nrm.y * b, p.z + side.z * a + nrm.z * b);
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) {
    const a = i * 4 + k;
    const b = i * 4 + ((k + 1) % 4);
    idx.push(a, b, b + 4, a, b + 4, a + 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return prep(g);
}

// ------------------------------------------------------------------ viti
export function buildScrews(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, z] of KI.screws) {
    const prof: THREE.Vector2[] = [new THREE.Vector2(0, 0), new THREE.Vector2(1.9 * MM, 0), new THREE.Vector2(1.9 * MM, 0.5 * MM),
      new THREE.Vector2(1.5 * MM, 1.2 * MM), new THREE.Vector2(1.0 * MM, 1.35 * MM)];
    for (let i = 0; i < 12; i++) {
      const y = 1.35 * MM + i * 0.4 * MM;
      prof.push(new THREE.Vector2(1.0 * MM, y + 0.05 * MM), new THREE.Vector2(0.76 * MM, y + 0.2 * MM));
    }
    prof.push(new THREE.Vector2(0.5 * MM, 6.3 * MM), new THREE.Vector2(0, 6.4 * MM));
    const s = new THREE.LatheGeometry(prof, 20);
    s.translate(x, -0.3 * MM, z);
    parts.push(s);
    for (const r of [0, Math.PI / 2]) {
      const slot = box(2.3 * MM, 0.5 * MM, 0.45 * MM, 0, 0, 0);
      slot.rotateY(r);
      slot.translate(x, -0.15 * MM, z);
      parts.push(slot);
    }
  }
  return merge(parts, true);
}

// ------------------------------------------------------------------ interruttori MX
/** Profilo di un parallelepipedo rastremato con angoli arrotondati (base b0, cima b1). */
function frustum(w0: number, d0: number, w1: number, d1: number, h: number, r0: number, r1: number, open = false): THREE.BufferGeometry {
  const n = 6;
  const ring = (w: number, d: number, r: number) => roundedOutline(w, d, r, n);
  const A = ring(w0, d0, r0);
  const B = ring(w1, d1, r1);
  const pos: number[] = [];
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => pos.push(...a.toArray(), ...b.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...d.toArray());
  for (let i = 0; i < A.length; i++) {
    const j = (i + 1) % A.length;
    quad(new THREE.Vector3(A[i].x, 0, A[i].y), new THREE.Vector3(B[i].x, h, B[i].y), new THREE.Vector3(B[j].x, h, B[j].y), new THREE.Vector3(A[j].x, 0, A[j].y));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const parts = [g];
  if (!open) {
    const top = new THREE.ShapeGeometry(toShape(B), 2);
    top.rotateX(-Math.PI / 2);
    top.translate(0, h, 0);
    parts.push(top);
  }
  return merge(parts);
}

export type SwitchGeoms = { top: THREE.BufferGeometry; stem: THREE.BufferGeometry; bottom: THREE.BufferGeometry; pins: THREE.BufferGeometry };
/** Un interruttore MX centrato in x-z = 0, con la base del guscio superiore sulla piastra (y locali assoluti). */
export function buildSwitchGeoms(): SwitchGeoms {
  const pt = Y.plateTop;
  // guscio superiore: corpo rastremato + piano superiore con apertura dello stelo e finestrella del LED
  const body = frustum(SW.topBase, SW.topBase, SW.topTop[0], SW.topTop[1], SW.topHeight - 0.6 * MM, 1.0 * MM, 1.6 * MM, true);
  body.translate(0, pt, 0);
  const lid = toShape(roundedOutline(SW.topTop[0], SW.topTop[1], 1.6 * MM, 6));
  lid.holes.push(toPath(roundedOutline(6.6 * MM, 6.6 * MM, 0.6 * MM, 3)));
  lid.holes.push(toPath(roundedOutline(4.2 * MM, 2.2 * MM, 0.4 * MM, 2).map((v) => new THREE.Vector2(v.x, v.y - 3.8 * MM))));
  const lidG = slab(lid, pt + SW.topHeight - 0.6 * MM, pt + SW.topHeight);
  const flange = slab(rrShape(SW.topBase, SW.topBase, 1.0 * MM), pt, pt + 0.8 * MM);
  const top = merge([body, lidG, flange]);
  // stelo: corpo interno che affiora nell'apertura + croce MX
  const [cl, cw] = SW.stemCross;
  const sBody = box(5.6 * MM, 4.2 * MM, 5.6 * MM, 0, Y.housingTop - 2.1 * MM, 0, 0.3 * MM);
  const crossA = box(cl, SW.stemAbove, cw, 0, Y.housingTop + SW.stemAbove / 2, 0);
  const crossB = box(cw, SW.stemAbove, cl, 0, Y.housingTop + SW.stemAbove / 2, 0);
  const stem = merge([sBody, crossA, crossB], true);
  // guscio inferiore sotto la piastra, perno centrale e perni di plastica (5 piedini)
  const bot = box(SW.bottom, pt - Y.pcbTop - 0.1 * MM, SW.bottom, 0, (pt + Y.pcbTop) / 2 - 0.05 * MM, 0, 0.6 * MM);
  const post = new THREE.CylinderGeometry(2.0 * MM, 1.9 * MM, 3.0 * MM, 20);
  post.translate(0, Y.pcbTop - 1.5 * MM, 0);
  const pegs = [-1, 1].map((sx) => {
    const c = new THREE.CylinderGeometry(0.85 * MM, 0.8 * MM, 3.0 * MM, 12);
    c.translate(sx * 5.08 * MM, Y.pcbTop - 1.5 * MM, 0);
    return c;
  });
  const bottom = merge([bot, post, ...pegs]);
  const pins = merge([
    box(1.5 * MM, SW.pin[1], 0.6 * MM, -3.81 * MM, Y.pcbTop - SW.pin[1] / 2, -2.54 * MM),
    box(1.5 * MM, SW.pin[1], 0.6 * MM, 2.54 * MM, Y.pcbTop - SW.pin[1] / 2, -5.08 * MM),
  ]);
  return { top, stem, bottom, pins };
}

// ------------------------------------------------------------------ stabilizzatori
export function buildStabilizers(): { housings: THREE.BufferGeometry; stems: THREE.BufferGeometry; wires: THREE.BufferGeometry } {
  const housings: THREE.BufferGeometry[] = [];
  const stems: THREE.BufferGeometry[] = [];
  const wires: THREE.BufferGeometry[] = [];
  for (const key of LAYOUT) {
    const d = stabOf(key);
    if (!d) continue;
    const [x, z] = key.center;
    for (const s of [-1, 1]) {
      const hx = x + s * d;
      // alloggiamento: sale dal circuito attraverso piastra e schiuma, con la feritoia dello stelo
      const hh = Y.housingTop - 1.6 * MM - Y.pcbTop;
      housings.push(box(6.4 * MM, hh, 11 * MM, hx, Y.pcbTop + hh / 2, z + 0.75 * MM, 0.8 * MM));
      housings.push(box(7.6 * MM, 1.2 * MM, 13.2 * MM, hx, Y.pcbTop + 0.6 * MM, z + 0.75 * MM, 0.5 * MM));
      // stelo con croce MX in cima
      stems.push(box(3.6 * MM, 6 * MM, 4.4 * MM, hx, Y.housingTop - 1.6 * MM + 1.2 * MM, z, 0.3 * MM));
      stems.push(box(4.1 * MM, SW.stemAbove, 1.17 * MM, hx, Y.housingTop + SW.stemAbove / 2, z));
      stems.push(box(1.17 * MM, SW.stemAbove, 4.1 * MM, hx, Y.housingTop + SW.stemAbove / 2, z));
    }
    // barra: a U sotto la piastra, dalle basi degli steli verso il retro e lungo il tasto
    const yw = Y.plateBottom - 1.4 * MM;
    const zw = z + 7.2 * MM;
    const pts = [
      new THREE.Vector3(x - d, yw + 2.2 * MM, z + 2.6 * MM), new THREE.Vector3(x - d, yw, zw),
      new THREE.Vector3(x - d + 2 * MM, yw, zw), new THREE.Vector3(x + d - 2 * MM, yw, zw),
      new THREE.Vector3(x + d, yw, zw), new THREE.Vector3(x + d, yw + 2.2 * MM, z + 2.6 * MM),
    ];
    wires.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.1), 64, 0.6 * MM, 10));
  }
  return { housings: merge(housings), stems: merge(stems, true), wires: merge(wires) };
}

/** Keycap: innesti cavi sotto il tasto (croce MX) per l'interruttore e gli stabilizzatori. Coordinate locali del tasto. */
export function buildKeycapSockets(key: Key, capHeight: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const ceil = capHeight - 1.5 * MM;
  const top = Y.stemTop - KB.keycapBottomY; // dove arriva lo stelo, in coordinate del tasto
  const xs = [0];
  const d = stabOf(key);
  if (d) xs.push(-d, d);
  for (const x of xs) {
    // tubo del innesto (dal soffitto fino a poco sotto la cima dello stelo), croce come fondo scuro
    const h = ceil - (top - 3.8 * MM);
    const tube = new THREE.CylinderGeometry(2.75 * MM, 2.75 * MM, h, 24, 1, false);
    tube.translate(x, top - 3.8 * MM + h / 2, 0);
    parts.push(tube);
  }
  return merge(parts);
}
export const KEY_CROSS = { depth: 3.8 * MM };

/** Interno del tasto: pareti interne e soffitto (il tasto è un guscio di 1.2 mm, aperto sotto). */
export function keycapShellInset(): number {
  return 1.2 * MM;
}
export { U };
