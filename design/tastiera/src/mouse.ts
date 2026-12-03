// Mouse v2 (rifatto sul riferimento il 2026-12-02). Spazio locale del nodo mouse-body: base al suolo
// (y = 0), fronte (tasti, presa) verso +Z, fianco del pollice (tasti laterali) verso +X.
// Una sola pelle analitica S(zn, θ): zn ∈ [-1, 1] lungo la lunghezza (fronte = +1), θ attorno alla
// sezione (0 = fianco del pollice alla cintura, π/2 = dorso, π = fianco del mignolo, 3π/2 = fondo).
// Ogni parte è la pelle ritagliata da campi impliciti esatti (linee di giunzione del riferimento) e
// ispessita in un guscio vero; le parti interne sono dedotte da smontaggi reali (approssimate).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MOUSE } from './deskSetData.ts';
import { curve, type Field, Skin, sdRoundRect, smoothstep, thicken } from './shellkit.ts';

const MM = 0.01;
/** Copia non indicizzata (senza avvisi se lo è già). */
const ni = (g: THREE.BufferGeometry) => (g.index ? g.toNonIndexed() : g);
const PR = MOUSE.profile;
const PT = MOUSE.parting;
const TH = MOUSE.thickness;
const MI = MOUSE.internals;
export const HALF_L = MOUSE.length / 2;
const prof = (tbl: readonly (readonly number[])[], zn: number) => curve(tbl, zn) * MM;

/** Ritocchi di forma usati solo durante la stima sul riferimento (poi riportati nella specifica). */
export const TUNE = {
  crestShift: 0, nUpThumb: 0, nUpPinky: 0, frontRise: 0, humpRise: 0, pinkyFrontW: 0, thumbFrontW: 0, nLoPinky: 0,
  lipCenter: 0, lipSlope: 0, thumbLift: 0, sbZn: 0, sbBelow: 0, sbHeight: 0, wheelZn: 0, ledZn: 0, dpiZn: 0, chWidth: 0, uEndZn: 0,
};
export function tune(t: Partial<typeof TUNE>) {
  Object.assign(TUNE, t);
  SKIN = null;
  recompute();
}

function planFactor(zn: number) {
  const m = zn >= 0 ? PR.planExpFront : PR.planExpRear;
  const a = Math.min(1, Math.abs(zn));
  return Math.pow(Math.max(0, 1 - Math.pow(a, m)), 1 / m);
}

/** Punto della pelle. */
export function surface(zn: number, th: number, out = new THREE.Vector3()): THREE.Vector3 {
  const f = planFactor(zn);
  const top = prof(PR.top, zn) + (TUNE.frontRise * smoothstep(0.15, 1, zn) + TUNE.humpRise * Math.exp(-(((zn + 0.35) / 0.35) ** 2))) * MM;
  const belt = Math.min(prof(PR.belt, zn), top * 0.62);
  const wT = prof(PR.halfWidthThumb, zn) * f * (1 + TUNE.thumbFrontW * smoothstep(0.2, 1, zn));
  const wP = prof(PR.halfWidthPinky, zn) * f * (1 + TUNE.pinkyFrontW * smoothstep(0.2, 1, zn));
  const c = Math.cos(th);
  const s = Math.sin(th);
  let x: number;
  let y: number;
  if (s >= 0) {
    const n = c >= 0 ? PR.nUpThumb + TUNE.nUpThumb : PR.nUpPinky + TUNE.nUpPinky;
    const px = Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const py = Math.pow(s, 2 / n);
    x = (c >= 0 ? wT : wP) * px + (prof(PR.crestX, zn) + TUNE.crestShift * MM) * f * py;
    y = belt + (top - belt) * py;
  } else {
    const n = c >= 0 ? PR.nLo : ((PR as { nLoPinky?: number }).nLoPinky ?? PR.nLo) + TUNE.nLoPinky;
    const px = Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const py = Math.pow(-s, 2 / n);
    const a = c >= 0 ? wT + prof(PR.flare, zn) * f * py : wP;
    x = a * px;
    y = belt * (1 - py);
  }
  if (x > 0) {
    // incavo del pollice sopra la base svasata
    const sc = PR.scoop;
    const along = smoothstep(sc.zn[0], sc.zn[0] + 0.25, zn) * (1 - smoothstep(sc.zn[1] - 0.25, sc.zn[1], zn));
    const d = (y / MM - sc.y) / sc.w;
    x -= sc.depth * MM * along * Math.exp(-d * d) * f;
  }
  return out.set(x, y, zn * HALF_L);
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
/** Normale verso l'esterno (differenze centrali; ai poli si arretra di poco). */
export function surfaceNormal(zn: number, th: number, out = new THREE.Vector3()): THREE.Vector3 {
  const z = Math.max(-0.9995, Math.min(0.9995, zn));
  const hz = 2e-4;
  const ht = 1e-3;
  surface(z + hz, th, _a);
  surface(z - hz, th, _b);
  surface(z, th + ht, _c);
  surface(z, th - ht, _d);
  const dz = _a.sub(_b);
  const dt = _c.sub(_d);
  out.crossVectors(dt, dz);
  if (out.lengthSq() < 1e-20 || !Number.isFinite(out.x)) return out.set(0, 0, Math.sign(zn) || 1);
  return out.normalize();
}

/** θ sul lato richiesto alla quale la pelle raggiunge l'altezza y (bisezione). */
export function thetaAtHeight(zn: number, y: number, side: 1 | -1): number {
  // lato pollice: θ da -π/2 (fondo) a π/2 (dorso); lato mignolo: da 3π/2 a π/2
  let lo = side > 0 ? -Math.PI / 2 : (3 * Math.PI) / 2;
  let hi = Math.PI / 2;
  const p = new THREE.Vector3();
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (surface(zn, mid, p).y < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Punto della pelle sul dorso (θ = π/2) alla posizione zn. */
export const topPoint = (zn: number) => surface(zn, Math.PI / 2);

// ------------------------------------------------------------------ linee di giunzione (campi)
const G2 = (PT.gap * MM) / 2;
const zOf = (zn: number) => zn * HALF_L;
const yThumb = (zn: number) => prof(PT.thumb, zn) + TUNE.thumbLift * MM * smoothstep(-0.2, 0.15, zn) * (1 - smoothstep(0.75, 0.95, zn));
const yPinky = (zn: number) => prof(PT.pinky, zn);
const CH = PT.channel;
const LIP = (PT as { lip?: { center: number; slope: number } }).lip ?? { center: 13.6, slope: 0 };
/** Altezza del labbro frontale dei tasti (mm) in funzione di x (mm): pendenza verso il pollice. */
const lipY = (x: number) => (LIP.center + TUNE.lipCenter + (LIP.slope + TUNE.lipSlope) * (x / MM)) * MM;
const uEnd = () => CH.uEndZn + TUNE.uEndZn;
const chHalf = (zn: number) => curve(CH.halfWidth, Math.max(CH.uEndZn, zn - TUNE.uEndZn)) * MM * (1 + TUNE.chWidth);
let Z_U = 0;
let Z_DPI = 0;
let Z_WS = 0;
let HL_WS = 0;
let Z_LED = 0;
const zSeam = (x: number) => Z_DPI + zOf(PT.seamZn - PT.dpi.zn + PT.seamCurve * Math.pow(x / (30 * MM), 2));
const WS = PT.wheelSlot;
const Y_BLOCK = CH.blockBottomY * MM;
/** Ricalcola le posizioni delle parti (dati della specifica + ritocchi di stima). */
function recompute() {
  Z_U = zOf(uEnd());
  Z_DPI = zOf(PT.dpi.zn + TUNE.dpiZn);
  Z_WS = zOf((WS.zn[0] + WS.zn[1]) / 2 + TUNE.wheelZn);
  HL_WS = ((WS.zn[1] - WS.zn[0]) / 2) * HALF_L;
  Z_LED = zOf(PT.ledZn + TUNE.ledZn);
}
recompute();

/** Crema sopra le due linee di giunzione (miscelate al centro, dove coincidono). */
function creamField(p: THREE.Vector3, zn: number) {
  const w = smoothstep(-2 * MM, 2 * MM, p.x);
  const side = yPinky(zn) * (1 - w) + yThumb(zn) * w;
  // davanti la linea diventa il labbro dei tasti (inclinato come nel riferimento)
  const f = smoothstep(0.93, 0.985, zn);
  return p.y - (side * (1 - f) + lipY(p.x) * f);
}
/** Distanza (piano x-z) dall'unione di canale e fessura tra i tasti; > 0 fuori. */
function dChannelSplit(x: number, z: number) {
  const zn = z / HALF_L;
  const dCh = zn >= uEnd() ? Math.abs(x) - chHalf(zn) : Math.hypot(x, z - Z_U) - chHalf(uEnd());
  const dSplit = z >= Z_DPI && z <= Z_U ? Math.abs(x) : Math.hypot(Math.abs(x), z < Z_DPI ? Z_DPI - z : z - Z_U);
  return Math.min(dCh, dSplit);
}
const dDpiSlot = (x: number, z: number, grow: number) =>
  sdRoundRect(x, z - Z_DPI, (PT.dpi.w / 2) * MM + grow, (PT.dpi.d / 2) * MM + grow, PT.dpi.r * MM + grow);
function channelRaw(p: THREE.Vector3) {
  const zn = p.z / HALF_L;
  const dCh = zn >= uEnd() ? Math.abs(p.x) - chHalf(zn) : Math.hypot(p.x, p.z - Z_U) - chHalf(uEnd());
  return Math.min(-dCh, p.y - Y_BLOCK);
}
/** Finestra di un tasto laterale sul fianco del pollice (> 0 fuori). */
function dSideWindow(sb: (typeof MOUSE.sideButtons)[number], p: THREE.Vector3, grow: number) {
  if (p.x <= 0) return 1;
  const zn = p.z / HALF_L;
  const zc = zOf((sb.zn[0] + sb.zn[1]) / 2 + TUNE.sbZn);
  const hl = ((sb.zn[1] - sb.zn[0]) / 2) * HALF_L;
  const hh = ((sb.height + TUNE.sbHeight) / 2) * MM;
  const yc = yThumb(zn) - (sb.below + TUNE.sbBelow) * MM - hh;
  return sdRoundRect(p.z - zc, p.y - yc, hl + grow, hh + grow, sb.r * MM + grow);
}
const PORT = MOUSE.port;
const dPortPocket = (p: THREE.Vector3, grow: number) =>
  p.z < HALF_L * 0.8 ? 1 : sdRoundRect(p.x, p.y - PORT.y * MM, (PORT.pocket[0] / 2) * MM + grow, (PORT.pocket[1] / 2) * MM + grow, 1.8 * MM + grow);
const Z_SENSOR = zOf(MI.sensorZn);
const SCREWS = MI.screws.map(([x, zn]) => new THREE.Vector2(x * MM, zOf(zn)));
function baseOpenings(p: THREE.Vector3) {
  if (p.y > 0.4 * MM) return 1;
  let d = Math.hypot(p.x, p.z - Z_SENSOR) - 4.2 * MM;
  for (const s of SCREWS) d = Math.min(d, Math.hypot(p.x - s.x, p.z - s.y) - 2.0 * MM);
  return d;
}

// ------------------------------------------------------------------ pelle e parti
let SKIN: Skin | null = null;
/** Risoluzione della pelle (righe lungo la lunghezza, colonne attorno alla sezione). */
export const SKIN_RES = { nz: 170, nv: 176 };
function skin(): Skin {
  if (SKIN) return SKIN;
  const rows: number[] = [];
  const NZ = SKIN_RES.nz;
  for (let k = 0; k <= NZ; k++) rows.push(-Math.cos((Math.PI * k) / NZ));
  SKIN = Skin.grid(surface, surfaceNormal, rows, SKIN_RES.nv);
  return SKIN;
}

const uvOf = (p: THREE.Vector3): [number, number] => [(p.z + HALF_L) * 1.6, (p.x + 0.35) * 1.6 + p.y * 0.8];

export type MousePart = {
  id: string; // componente della specifica
  name: string;
  geometry: THREE.BufferGeometry;
  material: string; // id del materiale della specifica
  materials?: string[]; // per geometrie a gruppi
  detail?: boolean; // dettaglio di superficie: segue il genitore nell'esplosione
  label?: string;
};

function shell(field: Field, t: number, opts: Partial<Parameters<typeof thicken>[1]> = {}) {
  const part = skin().clip(field).clean();
  return thicken(part, { thickness: t, uv: uvOf, bevel: Math.min(0.45 * MM, t * 0.4), ...opts });
}

/** Gusci esterni: telaio, palmo, due tasti, canale, tasto DPI, tasti laterali. */
export function buildShellParts(): MousePart[] {
  const out: MousePart[] = [];
  const cream = TH.cream * MM;
  // tasto sinistro (lato pollice, +X) e destro (lato mignolo, -X): dal fronte alla giunzione del DPI
  for (const side of [1, -1] as const) {
    const f: Field = (p, zn) => Math.min(
      creamField(p, zn) - G2,
      dChannelSplit(p.x, p.z) - G2,
      p.z - zSeam(p.x) - G2,
      side * p.x,
      dDpiSlot(p.x, p.z, PT.dpi.gap * MM) - G2 * 0.5,
    );
    out.push({
      id: side > 0 ? 'mouse-button-left' : 'mouse-button-right',
      name: side > 0 ? 'Mouse left button (thumb side)' : 'Mouse right button (pinky side)',
      geometry: shell(f, cream, { innerAO: 0.55 }),
      material: 'mouse-cream',
    });
  }
  // palmo: dalla giunzione al retro
  const palm: Field = (p, zn) => Math.min(creamField(p, zn) - G2, zSeam(p.x) - p.z - G2, dDpiSlot(p.x, p.z, PT.dpi.gap * MM) - G2 * 0.5);
  out.push({ id: 'mouse-shell', name: 'Mouse palm shell', geometry: shell(palm, cream), material: 'mouse-cream' });
  // canale centrale incassato, con fessura della rotella e finestra del LED
  const chField: Field = (p) => Math.min(
    channelRaw(p) - G2,
    sdRoundRect(p.x, p.z - Z_WS, WS.halfWidth * MM, HL_WS, WS.r * MM),
    sdRoundRect(p.x, p.z - Z_LED, (PT.led[0] / 2) * MM + 0.25 * MM, (PT.led[1] / 2) * MM + 0.25 * MM, (PT.led[1] / 2) * MM + 0.25 * MM),
  );
  out.push({
    id: 'mouse-channel', name: 'Centre channel insert',
    geometry: shell(chField, TH.channel * MM, { lift: () => -CH.recess * MM, rimAO: 0.5 }),
    material: 'mouse-charcoal',
  });
  // telaio: tutto il resto (fondo, mento incassato, fianco del pollice, fascia del mignolo)
  const chassis: Field = (p, zn) => {
    let d = -Math.max(creamField(p, zn), channelRaw(p)) - G2;
    for (const sb of MOUSE.sideButtons) d = Math.min(d, dSideWindow(sb, p, 0));
    d = Math.min(d, dPortPocket(p, 0), baseOpenings(p));
    return d;
  };
  out.push({
    id: 'mouse-body', name: 'Mouse chassis',
    geometry: shell(chassis, TH.chassis * MM, {
      // il mento (faccia frontale sotto le labbra dei tasti) rientra
      lift: (_p, n) => -PT.chinRecess * MM * smoothstep(0.5, 0.82, n.z),
      innerAO: 0.45,
    }),
    material: 'mouse-charcoal',
  });
  // tasto DPI: cappuccio che segue la curvatura, sporgente
  const dpi: Field = (p) => Math.min(-dDpiSlot(p.x, p.z, 0), p.y - 15 * MM);
  out.push({
    id: 'mouse-dpi-button', name: 'DPI button',
    geometry: shell(dpi, (PT.dpi.h + 1.6) * MM, { lift: () => PT.dpi.h * MM, bevel: 0.9 * MM, innerAO: 0.6 }),
    material: 'mouse-orange',
  });
  // tasti laterali: blocchetti arrotondati e smussati, orientati sul fianco come nel riferimento
  for (const sb of MOUSE.sideButtons) {
    out.push({ id: `mouse-side-button-${sb.id}`, name: `Side button (${sb.id})`, geometry: sideButtonGeometry(sb), material: 'mouse-orange' });
  }
  return out;
}

/** Tasto laterale: rettangolo arrotondato estruso lungo la normale del fianco, metà dentro la finestra. */
function sideButtonGeometry(sb: (typeof MOUSE.sideButtons)[number]): THREE.BufferGeometry {
  const zn = (sb.zn[0] + sb.zn[1]) / 2 + TUNE.sbZn;
  const h = (sb.height + TUNE.sbHeight) * MM;
  const y = yThumb(zn) - (sb.below + TUNE.sbBelow) * MM - h / 2;
  const th = thetaAtHeight(zn, y, 1);
  const p = surface(zn, th);
  const n = surfaceNormal(zn, th);
  const along = surface(zn + 1e-3, th).sub(surface(zn - 1e-3, th)).normalize();
  along.addScaledVector(n, -along.dot(n)).normalize();
  // base destrorsa: along x (n x along) = n
  const up = new THREE.Vector3().crossVectors(n, along).normalize();
  const L = (sb.zn[1] - sb.zn[0]) * HALF_L - 0.6 * MM;
  const H = h - 0.6 * MM;
  const inside = 1.8 * MM;
  const D = sb.protrude * MM + inside;
  const r = Math.min(sb.r * MM, H / 2 - 1e-4);
  const shp = new THREE.Shape();
  const hw = L / 2;
  const hh = H / 2;
  shp.moveTo(-hw + r, -hh);
  shp.lineTo(hw - r, -hh);
  shp.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  shp.lineTo(hw, hh - r);
  shp.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  shp.lineTo(-hw + r, hh);
  shp.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  shp.lineTo(-hw, -hh + r);
  shp.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false);
  const bt = 0.75 * MM;
  const g = new THREE.ExtrudeGeometry(shp, { depth: D - 2 * bt, bevelEnabled: true, bevelThickness: bt, bevelSize: 0.65 * MM, bevelOffset: -0.65 * MM, bevelSegments: 6, curveSegments: 14 });
  g.translate(0, 0, bt);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(along, up, n));
  g.translate(p.x - n.x * inside, p.y - n.y * inside, p.z - n.z * inside);
  const ng = ni(g);
  ng.computeVertexNormals();
  const uv = new Float32Array(ng.attributes.position.count * 2);
  ng.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const col = new Float32Array(ng.attributes.position.count * 3).fill(1);
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return ng;
}

// ------------------------------------------------------------------ dettagli del telaio
/** Tasca della presa nel mento: pareti, fondo con la presa rotonda (anello chiaro, fondo scuro, perno). */
export function buildPortPocket(): { pocket: THREE.BufferGeometry; ring: THREE.BufferGeometry; hole: THREE.BufferGeometry } {
  const [pw, ph, pd] = PORT.pocket.map((v) => v * MM);
  const zFront = surface(1, -Math.PI / 2 + 0.9).z - PT.chinRecess * MM; // faccia del mento
  const y0 = PORT.y * MM;
  const r = 1.8 * MM;
  const outline = (w: number, h: number, rr: number) => {
    const s = new THREE.Shape();
    s.moveTo(-w / 2 + rr, -h / 2);
    s.lineTo(w / 2 - rr, -h / 2);
    s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + rr);
    s.lineTo(w / 2, h / 2 - rr);
    s.quadraticCurveTo(w / 2, h / 2, w / 2 - rr, h / 2);
    s.lineTo(-w / 2 + rr, h / 2);
    s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - rr);
    s.lineTo(-w / 2, -h / 2 + rr);
    s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + rr, -h / 2);
    return s;
  };
  // pareti della tasca (anello con spessore = profondità) + fondo forato al centro
  const wall = outline(pw + 1.2 * MM, ph + 1.2 * MM, r + 0.6 * MM);
  wall.holes.push(outline(pw, ph, r) as unknown as THREE.Path);
  const walls = new THREE.ExtrudeGeometry(wall, { depth: pd, bevelEnabled: false, curveSegments: 6 });
  const floorS = outline(pw, ph, r);
  const holeR = (PORT.diameter / 2) * MM;
  const hp = new THREE.Path();
  hp.absarc(0, 0, holeR, 0, Math.PI * 2, true);
  floorS.holes.push(hp);
  const floor = new THREE.ShapeGeometry(floorS, 12);
  floor.translate(0, 0, 0.001 * MM);
  const pocket = mergeGeometries([ni(walls), ni(floor)]) as THREE.BufferGeometry;
  pocket.computeVertexNormals();
  pocket.translate(0, y0, zFront - pd);
  // anello chiaro della presa (tubo corto) e fondo scuro con perno centrale
  const ringG = new THREE.CylinderGeometry(holeR, holeR, 2.2 * MM, 32, 1, true);
  ringG.rotateX(Math.PI / 2);
  ringG.translate(0, y0, zFront - pd - 1.1 * MM);
  const inner = new THREE.CircleGeometry(holeR, 32);
  inner.translate(0, y0, zFront - pd - 2.2 * MM);
  const pin = new THREE.CylinderGeometry(0.9 * MM, 0.9 * MM, 1.6 * MM, 16);
  pin.rotateX(Math.PI / 2);
  pin.translate(0, y0, zFront - pd - 1.4 * MM);
  return {
    pocket,
    ring: ringG,
    hole: mergeGeometries([ni(inner), ni(pin)]) as THREE.BufferGeometry,
  };
}

/** Borchie delle viti e distanziali del circuito, dentro il telaio (seguono il telaio). */
export function buildChassisBosses(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const floor = TH.chassis * MM;
  const pcbBottom = MI.pcb.y * MM;
  for (const s of SCREWS) {
    const h = 9 * MM - floor;
    const boss = new THREE.CylinderGeometry(2.4 * MM, 2.7 * MM, h, 24, 1, true);
    boss.translate(s.x, floor + h / 2, s.y);
    const hole = new THREE.CylinderGeometry(0.95 * MM, 0.95 * MM, h, 16, 1, true);
    hole.scale(-1, 1, 1); // facce rivolte verso l'interno del foro
    hole.translate(s.x, floor + h / 2, s.y);
    const cap = new THREE.RingGeometry(0.95 * MM, 2.4 * MM, 24);
    cap.rotateX(-Math.PI / 2);
    cap.translate(s.x, floor + h, s.y);
    parts.push(boss, hole, cap);
  }
  const zs = [zOf(0.62), zOf(-0.18), zOf(0.25)];
  const xs = [-17 * MM, 17 * MM, -18 * MM];
  for (let i = 0; i < 3; i++) {
    const h = pcbBottom - floor;
    const st = new THREE.CylinderGeometry(1.5 * MM, 1.7 * MM, h, 16);
    st.translate(xs[i], floor + h / 2, zs[i]);
    parts.push(st);
  }
  // nervature della culla della batteria
  const b = MI.battery;
  for (const zn of b.zn) {
    const rib = new THREE.BoxGeometry((b.size[0] + 4) * MM, 2.2 * MM, 0.9 * MM);
    rib.translate(0, floor + 1.1 * MM, zOf(zn) + (zn === b.zn[0] ? -1.2 : 1.2) * MM);
    parts.push(rib);
  }
  const g = mergeGeometries(parts.map((p) => (p.index ? ni(p) : p))) as THREE.BufferGeometry;
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ rotella
export function wheelFrame() {
  const w = MOUSE.wheel;
  const zn = w.zn + TUNE.wheelZn;
  const z = zOf(zn);
  const yTop = topPoint(zn).y + w.protrude * MM;
  const R = w.radius * MM;
  return { z, y: yTop - R, R, width: w.width * MM };
}

/** Rotella con asse lungo X, centro nell'origine: battistrada, scaglie, mozzo, asse. */
export function buildWheel(): { tread: THREE.BufferGeometry; hub: THREE.BufferGeometry; axle: THREE.BufferGeometry } {
  const { R, width } = wheelFrame();
  const hw = width / 2;
  const prof: THREE.Vector2[] = [];
  const n = 18;
  const rIn = R * 0.74;
  // sezione chiusa: fianco interno, battistrada arrotondato, fianco interno
  prof.push(new THREE.Vector2(rIn, -hw * 0.92));
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / n;
    const rr = R - 1.4 * MM + 1.4 * MM * Math.pow(Math.cos(a), 0.4);
    prof.push(new THREE.Vector2(rr, hw * Math.sin(a)));
  }
  prof.push(new THREE.Vector2(rIn, hw * 0.92));
  const tread = new THREE.LatheGeometry(prof, 96);
  tread.rotateZ(Math.PI / 2);
  // scaglie: file sfalsate di piccole mezzelune in rilievo sul battistrada (come nel riferimento)
  const scales: THREE.BufferGeometry[] = [ni(tread)];
  const rows = MOUSE.wheel.scaleRows;
  const per = MOUSE.wheel.scalesPerRow;
  for (let r = 0; r < rows; r++) {
    const xr = (r - (rows - 1) / 2) * (width * 0.22);
    for (let i = 0; i < per; i++) {
      const ang = (2 * Math.PI * (i + (r % 2) * 0.5)) / per;
      const sc = new THREE.TorusGeometry(0.85 * MM, 0.26 * MM, 6, 12, Math.PI);
      sc.rotateX(-Math.PI / 2); // la mezzaluna giace sul battistrada e si apre lungo la rotazione
      sc.scale(1, 0.55, 1);
      sc.translate(xr, R - 0.1 * MM, 0.3 * MM);
      sc.applyMatrix4(new THREE.Matrix4().makeRotationX(-ang));
      scales.push(ni(sc));
    }
  }
  const treadAll = mergeGeometries(scales) as THREE.BufferGeometry;
  treadAll.computeVertexNormals();
  // mozzo scuro: disco incassato su entrambi i lati, con collare attorno all'asse
  const hubProf = [
    new THREE.Vector2(0.9 * MM, -hw * 0.86), new THREE.Vector2(rIn + 0.2 * MM, -hw * 0.86),
    new THREE.Vector2(rIn + 0.2 * MM, hw * 0.86), new THREE.Vector2(0.9 * MM, hw * 0.86),
  ];
  const hub = new THREE.LatheGeometry(hubProf, 64);
  hub.rotateZ(Math.PI / 2);
  const collar = new THREE.CylinderGeometry(2.0 * MM, 2.0 * MM, width + 1.2 * MM, 24);
  collar.rotateZ(Math.PI / 2);
  const hubAll = mergeGeometries([ni(hub), ni(collar)]) as THREE.BufferGeometry;
  hubAll.computeVertexNormals();
  const axle = new THREE.CylinderGeometry(0.9 * MM, 0.9 * MM, 17 * MM, 16);
  axle.rotateZ(Math.PI / 2);
  return { tread: treadAll, hub: hubAll, axle };
}

/** Guida luce del LED: pastiglia a filo del canale e asta fino al LED sul circuito. */
export function buildLightPipe(): THREE.BufferGeometry {
  const zn = PT.ledZn + TUNE.ledZn;
  const top = topPoint(zn).y - CH.recess * MM;
  const [lw, ld] = PT.led.map((v) => v * MM);
  const pill = new THREE.CapsuleGeometry(ld / 2, lw - ld, 6, 16);
  pill.rotateZ(Math.PI / 2);
  pill.scale(1, 0.9, 1);
  pill.translate(0, top - 0.6 * MM, Z_LED);
  const pcbTop = (MI.pcb.y + MI.pcb.t) * MM;
  const h = top - 1.2 * MM - (pcbTop + 1.4 * MM);
  const rod = new THREE.CylinderGeometry(1.1 * MM, 0.9 * MM, h, 16);
  rod.translate(0, pcbTop + 1.4 * MM + h / 2, Z_LED);
  const g = mergeGeometries([ni(pill), ni(rod)]) as THREE.BufferGeometry;
  g.computeVertexNormals();
  return g;
}

// ------------------------------------------------------------------ parti interne
/** Contorno del circuito: parete interna alla sua altezza, meno il margine. */
function pcbOutline(): THREE.Vector2[] {
  const y = (MI.pcb.y + MI.pcb.t / 2) * MM;
  const [z0, z1] = MI.pcb.zn;
  const inset = (TH.chassis + MI.pcb.inset) * MM;
  const n = 40;
  const right: THREE.Vector2[] = [];
  const left: THREE.Vector2[] = [];
  for (let i = 0; i <= n; i++) {
    const zn = z0 + ((z1 - z0) * i) / n;
    const xT = surface(zn, thetaAtHeight(zn, y, 1)).x - inset;
    const xP = surface(zn, thetaAtHeight(zn, y, -1)).x + inset;
    right.push(new THREE.Vector2(xT, zOf(zn)));
    left.push(new THREE.Vector2(xP, zOf(zn)));
  }
  return [...right, ...left.reverse()];
}

/** Stampa del circuito: maschera nera, piazzole dorate, piste, serigrafia bianca. */
function pcbTexture(w: number, d: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void, pxPerUnit = 2600) {
  const cw = Math.min(4096, Math.ceil(w * pxPerUnit));
  const chh = Math.min(4096, Math.ceil(d * pxPerUnit));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = chh;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#17181a';
  ctx.fillRect(0, 0, cw, chh);
  draw(ctx, cw / w);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export type MouseInternals = {
  pcb: { board: THREE.BufferGeometry; texture: THREE.Texture; parts: Record<string, THREE.BufferGeometry> };
  sideBoard: Record<string, THREE.BufferGeometry>;
  battery: Record<string, THREE.BufferGeometry>;
  lens: THREE.BufferGeometry;
  screws: THREE.BufferGeometry;
  skates: THREE.BufferGeometry;
};

function box(w: number, h: number, d: number, x: number, y: number, z: number, bevel = 0) {
  let g: THREE.BufferGeometry;
  if (bevel > 0) {
    const s = new THREE.Shape();
    const hw = w / 2;
    const hd = d / 2;
    const r = Math.min(bevel, hw, hd);
    s.moveTo(-hw + r, -hd);
    s.lineTo(hw - r, -hd);
    s.quadraticCurveTo(hw, -hd, hw, -hd + r);
    s.lineTo(hw, hd - r);
    s.quadraticCurveTo(hw, hd, hw - r, hd);
    s.lineTo(-hw + r, hd);
    s.quadraticCurveTo(-hw, hd, -hw, hd - r);
    s.lineTo(-hw, -hd + r);
    s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
    const b = Math.min(bevel, h / 3);
    g = new THREE.ExtrudeGeometry(s, { depth: h - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 4 });
    g.rotateX(-Math.PI / 2);
    g.translate(0, b - h / 2, 0);
  } else {
    g = new THREE.BoxGeometry(w, h, d);
  }
  g.translate(x, y, z);
  return g.index ? ni(g) : g;
}
const merge = (gs: THREE.BufferGeometry[]) => {
  const g = mergeGeometries(gs.map((x) => (x.index ? ni(x) : x)).map((x) => {
    for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') x.deleteAttribute(k);
    if (!x.attributes.uv) x.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(x.attributes.position.count * 2), 2));
    return x;
  })) as THREE.BufferGeometry;
  g.computeVertexNormals();
  return g;
};

/** Microinterruttore (tipo D2F): corpo nero smussato, pistoncino rosso, tre piedini. */
function microSwitch(x: number, y: number, z: number, along: 'z' | 'x', up: 'y' | 'x' = 'y') {
  const body = box(5.8 * MM, 6.4 * MM, 12.8 * MM, 0, 3.2 * MM, 0, 0.5 * MM);
  const plunger = box(2.2 * MM, 1.0 * MM, 2.6 * MM, 0, 6.9 * MM, -1.6 * MM, 0.3 * MM);
  const pins = [-5, 0, 5].map((dz) => box(0.5 * MM, 3.0 * MM, 0.8 * MM, 0, -1.4 * MM, dz * MM));
  const all = [body, plunger, ...pins];
  for (const g of all) {
    if (along === 'x') g.rotateY(Math.PI / 2);
    if (up === 'x') g.rotateZ(-Math.PI / 2);
    g.translate(x, y, z);
  }
  return { body: merge([body]), plunger: merge([plunger]), pins: merge(pins) };
}

export function buildInternals(): MouseInternals {
  const pcbY = MI.pcb.y * MM;
  const pcbT = MI.pcb.t * MM;
  const pcbTop = pcbY + pcbT;
  // ---------- circuito principale
  const outline = pcbOutline();
  const shape = new THREE.Shape(outline.map((v) => new THREE.Vector2(v.x, -v.y)));
  // foro ottico del sensore
  const hole = new THREE.Path();
  const sw = 3.2 * MM;
  const sd = 4.6 * MM;
  hole.moveTo(-sw, Z_SENSOR - sd);
  hole.lineTo(-sw, Z_SENSOR + sd);
  hole.lineTo(sw, Z_SENSOR + sd);
  hole.lineTo(sw, Z_SENSOR - sd);
  hole.lineTo(-sw, Z_SENSOR - sd);
  shape.holes.push(new THREE.Path(hole.getPoints().map((v) => new THREE.Vector2(v.x, -v.y))));
  const board = new THREE.ExtrudeGeometry(shape, { depth: pcbT, bevelEnabled: false, curveSegments: 8 });
  board.rotateX(-Math.PI / 2);
  board.translate(0, pcbY, 0);
  // UV del piano: x e z del mondo normalizzati sul riquadro del circuito
  const xs = outline.map((v) => v.x);
  const zs = outline.map((v) => v.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const posA = board.attributes.position;
  const uvA = new Float32Array(posA.count * 2);
  for (let i = 0; i < posA.count; i++) {
    uvA[i * 2] = (posA.getX(i) - minX) / (maxX - minX);
    uvA[i * 2 + 1] = 1 - (posA.getZ(i) - minZ) / (maxZ - minZ);
  }
  board.setAttribute('uv', new THREE.BufferAttribute(uvA, 2));
  board.computeVertexNormals();
  const W = maxX - minX;
  const D = maxZ - minZ;
  const px = (x: number) => x - minX;
  const pz = (z: number) => z - minZ;
  const texture = pcbTexture(W, D, (ctx, s) => {
    const X = (x: number) => px(x) * s;
    const Z = (z: number) => pz(z) * s;
    // piste
    ctx.strokeStyle = '#26282b';
    ctx.lineWidth = 0.35 * MM * s;
    for (let i = 0; i < 26; i++) {
      const x0 = minX + ((i * 0.37) % 1) * W;
      const z0 = minZ + ((i * 0.61) % 1) * D;
      ctx.beginPath();
      ctx.moveTo(X(x0), Z(z0));
      ctx.lineTo(X(x0 + (i % 2 ? 1 : -1) * 6 * MM), Z(z0 + 6 * MM));
      ctx.lineTo(X(x0 + (i % 2 ? 1 : -1) * 6 * MM), Z(z0 + 16 * MM));
      ctx.stroke();
    }
    // piazzole dorate e fori passanti
    const pad = (x: number, z: number, r: number) => {
      ctx.fillStyle = '#c9a24b';
      ctx.beginPath();
      ctx.arc(X(x), Z(z), r * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0c0c0d';
      ctx.beginPath();
      ctx.arc(X(x), Z(z), r * 0.45 * s, 0, Math.PI * 2);
      ctx.fill();
    };
    for (const sx of [-1, 1]) for (const dz of [-5, 0, 5]) pad(sx * MI.mainSwitchX * MM, zOf(MI.mainSwitchZn) + dz * MM, 0.9 * MM);
    for (let i = 0; i < 10; i++) pad(-12 * MM + i * 2.54 * MM * 0.5, Z_SENSOR - 9 * MM, 0.45 * MM);
    // serigrafia
    ctx.fillStyle = '#e8e8e2';
    ctx.font = `${Math.round(1.6 * MM * s)}px Helvetica, Arial, sans-serif`;
    ctx.fillText('SW_L', X(11 * MM), Z(zOf(MI.mainSwitchZn) - 8 * MM));
    ctx.fillText('SW_R', X(-15 * MM), Z(zOf(MI.mainSwitchZn) - 8 * MM));
    ctx.fillText('U1  SENSOR', X(-6 * MM), Z(Z_SENSOR + 7 * MM));
    ctx.fillText('DUDO-M1 REV 1.0', X(-10 * MM), Z(zOf(-0.2)));
    ctx.strokeStyle = '#e8e8e2';
    ctx.lineWidth = 0.15 * MM * s;
    ctx.strokeRect(X(-5 * MM), Z(Z_SENSOR - 8.6 * MM), 10 * MM * s, 17.2 * MM * s);
    // antenna a meandro sul bordo posteriore
    ctx.strokeStyle = '#c9a24b';
    ctx.lineWidth = 0.4 * MM * s;
    ctx.beginPath();
    let ax = -8 * MM;
    const az = zOf(MI.pcb.zn[0]) + 2.5 * MM;
    ctx.moveTo(X(ax), Z(az));
    for (let i = 0; i < 8; i++) {
      ctx.lineTo(X(ax), Z(az + (i % 2 ? 0 : 3 * MM)));
      ax += 2 * MM;
      ctx.lineTo(X(ax), Z(az + (i % 2 ? 0 : 3 * MM)));
    }
    ctx.stroke();
  });

  const parts: Record<string, THREE.BufferGeometry[]> = { body: [], plunger: [], pins: [], ic: [], steel: [], white: [], gold: [] };
  // tasti principali e centrale
  for (const sx of [1, -1]) {
    const sw2 = microSwitch(sx * MI.mainSwitchX * MM, pcbTop, zOf(MI.mainSwitchZn), 'z');
    parts.body.push(sw2.body);
    parts.plunger.push(sw2.plunger);
    parts.pins.push(sw2.pins);
  }
  // culla della rotella (plastica nera) con encoder metallico sul lato del mignolo
  const WHEEL = wheelFrame();
  const wy = WHEEL.y;
  const wz = WHEEL.z;
  const cradleH = wy - pcbTop + 2.2 * MM;
  for (const sx of [1, -1]) {
    parts.body.push(box(2.0 * MM, cradleH, 9 * MM, sx * (WHEEL.width / 2 + 2.6 * MM), pcbTop + cradleH / 2, wz, 0.4 * MM));
  }
  const encX = -(WHEEL.width / 2 + 5.2 * MM);
  // encoder: scatola metallica all'altezza dell'asse (resta sotto il guscio: 0,5 mm di margine)
  parts.steel.push(box(4.7 * MM, 7.0 * MM, 9.0 * MM, encX + 0.35 * MM, wy - 1.2 * MM, wz, 0.3 * MM));
  parts.body.push(box(4.4 * MM, wy - 4.7 * MM - pcbTop, 8 * MM, encX + 0.35 * MM, pcbTop + (wy - 4.7 * MM - pcbTop) / 2, wz, 0.3 * MM));
  // braccio della culla e tasto centrale sotto di esso (lato pollice)
  const mid = microSwitch(WHEEL.width / 2 + 7.2 * MM, pcbTop, wz + 2 * MM, 'z');
  parts.body.push(mid.body);
  parts.plunger.push(mid.plunger);
  parts.pins.push(mid.pins);
  // sensore ottico e microcontrollore
  parts.ic.push(box(9 * MM, 3.0 * MM, 16 * MM, 0, pcbTop + 1.5 * MM, Z_SENSOR, 0.4 * MM));
  parts.ic.push(box(6 * MM, 0.9 * MM, 6 * MM, 9 * MM, pcbTop + 0.45 * MM, Z_SENSOR + 14 * MM, 0.15 * MM));
  parts.steel.push(box(3.2 * MM, 0.8 * MM, 2.5 * MM, 14 * MM, pcbTop + 0.4 * MM, Z_SENSOR + 14 * MM, 0.2 * MM));
  parts.ic.push(box(3 * MM, 1.1 * MM, 1.6 * MM, -9 * MM, pcbTop + 0.55 * MM, Z_SENSOR + 10 * MM));
  // tasto DPI (tattile 6x6: base nera, copertura metallica, attuatore)
  const zd = zOf(MI.dpiSwitchZn);
  parts.body.push(box(6 * MM, 2.4 * MM, 6 * MM, 0, pcbTop + 1.2 * MM, zd, 0.3 * MM));
  parts.steel.push(box(6.2 * MM, 0.4 * MM, 6.2 * MM, 0, pcbTop + 2.6 * MM, zd));
  const act = new THREE.CylinderGeometry(1.75 * MM, 1.75 * MM, 1.6 * MM, 20);
  act.translate(0, pcbTop + 3.6 * MM, zd);
  parts.body.push(ni(act));
  // presa di ricarica allineata alla tasca del mento: guscio metallico cilindrico
  const zFront = surface(1, -Math.PI / 2 + 0.9).z - PT.chinRecess * MM - PORT.pocket[2] * MM;
  const jack = new THREE.CylinderGeometry((PORT.diameter / 2 + 0.6) * MM, (PORT.diameter / 2 + 0.6) * MM, 8 * MM, 28);
  jack.rotateX(Math.PI / 2);
  jack.translate(0, PORT.y * MM, zFront - 2.2 * MM - 4 * MM);
  parts.steel.push(ni(jack));
  parts.body.push(box(8 * MM, PORT.y * MM - pcbTop - 2.6 * MM + 0.4 * MM, 7 * MM, 0, pcbTop + (PORT.y * MM - pcbTop - 2.6 * MM) / 2, zFront - 6.2 * MM));
  // LED sotto la guida luce, connettori della batteria e del cavo piatto
  parts.white.push(box(2.0 * MM, 1.2 * MM, 1.6 * MM, 0, pcbTop + 0.6 * MM, Z_LED));
  parts.white.push(box(6 * MM, 3.0 * MM, 4.2 * MM, 0, pcbTop + 1.5 * MM, zOf(MI.pcb.zn[0]) + 3.2 * MM, 0.3 * MM));
  parts.body.push(box(3 * MM, 1.6 * MM, 9 * MM, 13 * MM, pcbTop + 0.8 * MM, zOf(0.05), 0.2 * MM));
  // condensatori e resistenze sparsi (piccoli blocchi con terminali dorati)
  for (let i = 0; i < 14; i++) {
    const x = (-14 + ((i * 7.3) % 28)) * MM;
    const z = zOf(-0.22 + ((i * 0.137) % 0.9));
    if (Math.abs(x) < 6 * MM && Math.abs(z - Z_SENSOR) < 10 * MM) continue;
    parts.ic.push(box(1.0 * MM, 0.5 * MM, 0.6 * MM, x, pcbTop + 0.25 * MM, z));
    parts.gold.push(box(1.1 * MM, 0.52 * MM, 0.12 * MM, x, pcbTop + 0.26 * MM, z + 0.3 * MM));
    parts.gold.push(box(1.1 * MM, 0.52 * MM, 0.12 * MM, x, pcbTop + 0.26 * MM, z - 0.3 * MM));
  }
  const pcbParts: Record<string, THREE.BufferGeometry> = {};
  for (const [k, v] of Object.entries(parts)) if (v.length) pcbParts[k] = merge(v);

  // ---------- schedina dei tasti laterali, dentro il fianco del pollice
  const sbs = MOUSE.sideButtons;
  const znA = Math.min(...sbs.map((s) => s.zn[0]));
  const znB = Math.max(...sbs.map((s) => s.zn[1]));
  const znC = (znA + znB) / 2;
  const sb0 = sbs[0];
  const yC = yThumb(znC) - (sb0.below + sb0.height / 2) * MM;
  const thC = thetaAtHeight(znC, yC, 1);
  const nC = surfaceNormal(znC, thC);
  const pC = surface(znC, thC).addScaledVector(nC, -7.0 * MM);
  const boardLen = (znB - znA) * HALF_L + 2 * MM;
  const sideBoard = box(1.0 * MM, 10 * MM, boardLen, 0, 0, 0);
  const sideSw: THREE.BufferGeometry[] = [];
  const sidePl: THREE.BufferGeometry[] = [];
  for (const s of sbs) {
    const dz = zOf((s.zn[0] + s.zn[1]) / 2) - pC.z;
    sideSw.push(box(3.4 * MM, 5.8 * MM, 6.0 * MM, 2.2 * MM, 0, dz, 0.3 * MM));
    sidePl.push(box(1.1 * MM, 2.0 * MM, 2.0 * MM, 4.45 * MM, 0, dz, 0.2 * MM));
  }
  const orient = new THREE.Matrix4().lookAt(new THREE.Vector3(), new THREE.Vector3(nC.z, 0, -nC.x), new THREE.Vector3(0, 1, 0));
  // la scheda guarda verso il fianco: ruota attorno a Y secondo la normale (solo la componente x-z)
  const yaw = Math.atan2(-nC.z, nC.x);
  const place = (g: THREE.BufferGeometry) => {
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw));
    g.translate(pC.x, pC.y - 1.5 * MM, pC.z);
    return g;
  };
  void orient;
  // cavo piatto dalla scheda al connettore sul circuito
  const fpcPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(pC.x - 0.6 * MM, pC.y - 6 * MM, pC.z),
    new THREE.Vector3(pC.x - 2.5 * MM, pC.y - 10 * MM, pC.z + 1 * MM),
    new THREE.Vector3(13 * MM + 1.5 * MM, pcbTop + 2.2 * MM, zOf(0.05)),
  ]);
  const sideParts = {
    board: place(sideBoard),
    switches: place(merge(sideSw)),
    plungers: place(merge(sidePl)),
    fpc: ribbon(fpcPath, 5 * MM, 0.15 * MM, 40),
  };

  // ---------- batteria nastrata sul fondo, dietro al circuito
  const bt = MI.battery;
  const bz0 = zOf(bt.zn[0]);
  const bz1 = zOf(bt.zn[1]);
  const bh = bt.size[1] * MM;
  const floor = TH.chassis * MM;
  const cell = box(bt.size[0] * MM, bh, bz1 - bz0, 0, floor + bh / 2 + 0.3 * MM, (bz0 + bz1) / 2, 1.6 * MM);
  const wireR = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(2 * MM, floor + bh * 0.6, bz1),
    new THREE.Vector3(2.5 * MM, floor + bh + 1.5 * MM, bz1 + 2 * MM),
    new THREE.Vector3(1 * MM, pcbTop + 1.6 * MM, zOf(MI.pcb.zn[0]) + 1.2 * MM),
  ]), 24, 0.45 * MM, 8);
  const wireB = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(-2 * MM, floor + bh * 0.6, bz1),
    new THREE.Vector3(-2.5 * MM, floor + bh + 1.5 * MM, bz1 + 2 * MM),
    new THREE.Vector3(-1 * MM, pcbTop + 1.6 * MM, zOf(MI.pcb.zn[0]) + 1.2 * MM),
  ]), 24, 0.45 * MM, 8);
  const battery = { cell, red: wireR, black: wireB };

  // ---------- lente del sensore, nella finestra del fondo
  const lens = merge([
    box(11 * MM, 1.2 * MM, 15 * MM, 0, pcbY - 0.6 * MM, Z_SENSOR, 0.4 * MM),
    (() => {
      const c = new THREE.CylinderGeometry(3.6 * MM, 3.9 * MM, pcbY - 0.8 * MM - 0.3 * MM, 28);
      c.translate(0, 0.3 * MM + (pcbY - 1.1 * MM) / 2, Z_SENSOR);
      return c;
    })(),
  ]);

  // ---------- viti a croce (testa bombata, gambo filettato)
  const screwParts: THREE.BufferGeometry[] = [];
  for (const s of SCREWS) {
    const profile: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
    profile.push(new THREE.Vector2(1.8 * MM, 0), new THREE.Vector2(1.8 * MM, 0.5 * MM), new THREE.Vector2(1.4 * MM, 1.15 * MM), new THREE.Vector2(0.95 * MM, 1.3 * MM));
    for (let i = 0; i < 14; i++) {
      const y = 1.3 * MM + i * 0.4 * MM;
      profile.push(new THREE.Vector2(0.95 * MM, y + 0.05 * MM), new THREE.Vector2(0.72 * MM, y + 0.2 * MM));
    }
    profile.push(new THREE.Vector2(0.5 * MM, 7.0 * MM), new THREE.Vector2(0, 7.1 * MM));
    const sc = new THREE.LatheGeometry(profile, 20);
    // la testa sta nel fondo, il gambo sale nella borchia
    sc.translate(s.x, 0.15 * MM, s.y);
    screwParts.push(ni(sc));
    for (const r of [0, Math.PI / 2]) {
      const slot = box(2.2 * MM, 0.5 * MM, 0.45 * MM, 0, 0, 0);
      slot.rotateY(r);
      slot.translate(s.x, 0.15 * MM + 0.1 * MM, s.y);
      screwParts.push(slot);
    }
  }
  const screws = merge(screwParts);

  // ---------- piedini in PTFE (bordi arrotondati), sotto il fondo
  const sk = MI.skates;
  const t = sk.t * MM;
  const pads = [
    box(sk.front[0] * MM, t, sk.front[1] * MM, 0, -t / 2 + 0.1 * MM, zOf(sk.front[2]), 2.6 * MM),
    box(sk.rear[0] * MM, t, sk.rear[1] * MM, 0, -t / 2 + 0.1 * MM, zOf(sk.rear[2]), 2.6 * MM),
  ];
  const ringS = new THREE.Shape();
  ringS.absarc(0, 0, sk.ring[0] * MM, 0, Math.PI * 2, false);
  const ringH = new THREE.Path();
  ringH.absarc(0, 0, sk.ring[1] * MM, 0, Math.PI * 2, true);
  ringS.holes.push(ringH);
  const ring = new THREE.ExtrudeGeometry(ringS, { depth: t, bevelEnabled: false, curveSegments: 32 });
  ring.rotateX(Math.PI / 2);
  ring.translate(0, 0.1 * MM, Z_SENSOR);
  pads.push(ni(ring));
  const skates = merge(pads);

  return {
    pcb: { board, texture, parts: pcbParts },
    sideBoard: sideParts,
    battery,
    lens,
    screws,
    skates,
  };
}

/** Nastro piatto (cavo flessibile) lungo una curva. */
function ribbon(path: THREE.Curve<THREE.Vector3>, width: number, thick: number, n: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const up = new THREE.Vector3(0, 0, 1);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = path.getPoint(t);
    const tan = path.getTangent(t);
    const side = new THREE.Vector3().crossVectors(tan, up).normalize().multiplyScalar(width / 2);
    const nrm = new THREE.Vector3().crossVectors(side, tan).normalize().multiplyScalar(thick / 2);
    for (const [s, h] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(p.x + side.x * s + nrm.x * h, p.y + side.y * s + nrm.y * h, p.z + side.z * s + nrm.z * h);
    }
  }
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      const a = i * 4 + k;
      const b = i * 4 + ((k + 1) % 4);
      const c = (i + 1) * 4 + ((k + 1) % 4);
      const d = (i + 1) * 4 + k;
      idx.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const ng = ni(g);
  ng.computeVertexNormals();
  ng.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(ng.attributes.position.count * 2), 2));
  return ng;
}

/** Cerniera dei tasti principali: sul dorso, alla giunzione del DPI. */
export function buttonHinge(side: 1 | -1): THREE.Vector3 {
  const x = side * 12 * MM;
  const zn = (zSeam(x) + G2) / HALF_L;
  const th = thetaAtHeight(zn, topPoint(zn).y - 4 * MM, side);
  return surface(zn, th);
}

/** Posizione e normale al centro di un tasto laterale (per l'esplosione e le azioni). */
export function sideButtonFrame(id: string): { p: THREE.Vector3; n: THREE.Vector3 } {
  const sb = MOUSE.sideButtons.find((s) => s.id === id) ?? MOUSE.sideButtons[0];
  const zn = (sb.zn[0] + sb.zn[1]) / 2 + TUNE.sbZn;
  const y = yThumb(zn) - (sb.below + TUNE.sbBelow + (sb.height + TUNE.sbHeight) / 2) * MM;
  const th = thetaAtHeight(zn, y, 1);
  return { p: surface(zn, th), n: surfaceNormal(zn, th) };
}

export const MOUSE_GEOM = { MM };
/** Posizioni attuali delle parti (per punti di riscontro ed esplosione). */
export function featureFrame() {
  return { zDpi: Z_DPI, zLed: Z_LED, zU: Z_U, zWheelSlot: Z_WS, zSensor: Z_SENSOR, chHalfFront: chHalf(1), lipY, uEnd: uEnd(),
    dpiZn: PT.dpi.zn + TUNE.dpiZn, ledZn: PT.ledZn + TUNE.ledZn, wheelZn: MOUSE.wheel.zn + TUNE.wheelZn };
}
