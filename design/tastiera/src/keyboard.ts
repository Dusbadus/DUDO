// Geometria della tastiera 65% (68 tasti): case a vassoio, piastra, piedini e tasti scolpiti.
// Tutte le misure vengono da deskSetData.ts (copiato dalla specifica). Unità: 1 = 100 mm.
// Spazio locale del nodo kb-case: fondo del case a y = 0, fronte verso +Z, centro in X/Z = 0.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FEET, KB, LAYOUT, ROW_PROFILE, U } from './deskSetData.ts';
import { capTopSize, type AtlasCell } from './legends.ts';

type P2 = [number, number];
type Key = (typeof LAYOUT)[number];

/** Contorno di un rettangolo arrotondato nel piano XZ. Stesso numero di punti per qualsiasi misura,
 *  così due contorni si possono unire vertice a vertice (pareti dei tasti). */
export function roundedOutline(w: number, d: number, r: number, nc: number, nx: number, nz: number): P2[] {
  const hx = w / 2;
  const hz = d / 2;
  const rr = Math.max(0.0005, Math.min(r, hx - 1e-5, hz - 1e-5));
  const ex = hx - rr;
  const ez = hz - rr;
  const pts: P2[] = [];
  const edge = (a: P2, b: P2, n: number) => {
    for (let k = 0; k < n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  };
  const corner = (cx: number, cz: number, a0: number) => {
    for (let k = 0; k < nc; k++) {
      const a = a0 + ((Math.PI / 2) * k) / nc;
      pts.push([cx + rr * Math.cos(a), cz + rr * Math.sin(a)]);
    }
  };
  edge([hx, -ez], [hx, ez], nz);
  corner(ex, ez, 0);
  edge([ex, hz], [-ex, hz], nx);
  corner(-ex, ez, Math.PI / 2);
  edge([-hx, ez], [-hx, -ez], nz);
  corner(-ex, -ez, Math.PI);
  edge([-ex, -hz], [ex, -hz], nx);
  corner(ex, -ez, (3 * Math.PI) / 2);
  return pts;
}

function shapeFrom(points: P2[]): THREE.Shape {
  // Dopo rotateX(-90°) la y della forma diventa -z nel mondo: per questo si usa -z.
  return new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
}

function pathFrom(points: P2[]): THREE.Path {
  return new THREE.Path(points.map(([x, z]) => new THREE.Vector2(x, -z)));
}

function extrudeRing(outer: P2[], inner: P2[] | null, y0: number, y1: number, bevel = 0): THREE.BufferGeometry {
  const shape = shapeFrom(outer);
  if (inner) shape.holes.push(pathFrom(inner));
  const height = y1 - y0;
  const geo = new THREE.ExtrudeGeometry(shape, bevel > 0
    ? { depth: height - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 1 }
    : { depth: height, bevelEnabled: false, curveSegments: 1 });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y0 + (bevel > 0 ? bevel : 0), 0);
  return geo;
}

/** Case a vassoio: anello inferiore, solco di giunzione rientrato, anello superiore con smusso sul
 *  bordo (dentro e fuori), fondo pieno. Il pozzetto interno ospita piastra e tasti. */
export function buildCaseGeometry(): THREE.BufferGeometry {
  const W = KB.caseWidth;
  const D = KB.caseDepth;
  const R = KB.caseCornerRadius;
  const H = KB.caseHeight;
  const innerW = KB.keyFieldWidth + 0.024;
  const innerD = KB.keyFieldDepth + 0.024;
  const innerR = 0.012;
  const outer = roundedOutline(W, D, R, 10, 24, 8);
  const inner = roundedOutline(innerW, innerD, innerR, 6, 24, 8);
  const g = 0.0025; // profondità del solco
  const groove = roundedOutline(W - 2 * g, D - 2 * g, R - g, 10, 24, 8);
  const s0 = KB.splitSeamY - KB.splitSeamWidth / 2;
  const s1 = KB.splitSeamY + KB.splitSeamWidth / 2;
  const upper = extrudeRing(outer, inner, s1, H, KB.rimChamfer);
  const body = mergeGeometries([
    extrudeRing(outer, null, 0, 0.02),
    extrudeRing(outer, inner, 0.02, s0),
    extrudeRing(groove, inner, s0 - 0.001, s1 + 0.001),
    groupSlice(upper, 1), // pareti e smussi dell'anello superiore
  ].map((p) => (p.index ? p.toNonIndexed() : p)), false) as THREE.BufferGeometry;
  const rim = groupSlice(upper, 0); // facce piane del bordo: materiale più lucido (override rim-edge-gloss)
  const merged = mergeGeometries([body, rim], true) as THREE.BufferGeometry;
  merged.computeVertexNormals();
  return merged;
}

/** Estrae il gruppo `index` di una geometria (non indicizzata) come geometria a sé. */
function groupSlice(geo: THREE.BufferGeometry, index: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const out = new THREE.BufferGeometry();
  const ranges = g.groups.filter((gr) => (gr.materialIndex ?? 0) === index);
  for (const name of Object.keys(g.attributes)) {
    const attr = g.attributes[name] as THREE.BufferAttribute;
    const items: number[] = [];
    for (const r of ranges) {
      for (let i = r.start; i < r.start + r.count; i++) {
        for (let k = 0; k < attr.itemSize; k++) items.push(attr.array[i * attr.itemSize + k]);
      }
    }
    out.setAttribute(name, new THREE.Float32BufferAttribute(items, attr.itemSize));
  }
  return out;
}

export function buildPlateGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(KB.keyFieldWidth + 0.022, 0.012, KB.keyFieldDepth + 0.022);
  geo.translate(0, KB.plateTopY - 0.006, 0);
  return geo;
}

export function buildFeetGeometry(): THREE.BufferGeometry {
  const [ix, iz] = FEET.placement.inset;
  const h = KB.feetHeight;
  const feet = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const f = new THREE.CylinderGeometry(0.05, 0.055, h + 0.002, 24);
      f.translate(sx * (KB.caseWidth / 2 - ix), -h / 2 + 0.001, sz * (KB.caseDepth / 2 - iz));
      feet.push(f);
    }
  }
  return mergeGeometries(feet, false) as THREE.BufferGeometry;
}

/** Centro del tasto nello spazio del case (x, z) e altezza della sua base. */
export function keyPlacement(key: Key): THREE.Vector3 {
  return new THREE.Vector3(key.center[0], KB.keycapBottomY, key.center[1]);
}

/** Tasto scolpito: pareti rastremate, bordo superiore arrotondato, conca cilindrica (curvatura sul
 *  fronte-retro), inclinazione per fila. Gruppo 0 = corpo (colore del tasto), gruppo 1 = faccia
 *  superiore con la cella dell'atlante delle legende. Origine: centro della base del tasto. */
export function buildKeycapGeometry(key: Key, cell: AtlasCell): THREE.BufferGeometry {
  const profile = ROW_PROFILE[key.row - 1];
  const h = profile.capHeight;
  const tilt = (profile.topTiltDeg * Math.PI) / 180;
  const wb = key.widthU * U - KB.keyGap;
  const db = U - KB.keyGap;
  const top = capTopSize(key.widthU);
  const wt = top.w;
  const dt = top.d;
  const rt = KB.keycapCornerRadius;
  const rb = 0.012;
  const nc = 5;
  const nz = 4;
  const nx = Math.max(4, Math.round(key.widthU * 5));
  const dish = KB.dishDepth;

  const topY = (x: number, z: number) => {
    const zz = Math.max(-1, Math.min(1, z / (dt / 2)));
    return h - z * Math.tan(tilt) - dish * (1 - zz * zz);
  };

  const bottom = roundedOutline(wb, db, rb, nc, nx, nz);
  const topO = roundedOutline(wt, dt, rt, nc, nx, nz);
  const e = 0.0035;
  const edgeO = roundedOutline(wt + 2 * e, dt + 2 * e, rt + e, nc, nx, nz);
  const N = bottom.length;

  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idxSides: number[] = [];
  const idxTop: number[] = [];
  // ao = occlusione ambientale per vertice: la base delle pareti, tra tasto e tasto, è in ombra
  const add = (x: number, y: number, z: number, u: number, v: number, ao = 1) => {
    pos.push(x, y, z);
    uv.push(u, v);
    col.push(ao, ao, ao);
    return pos.length / 3 - 1;
  };
  const perim = (i: number) => i / N;

  // --- corpo: base, metà parete, anello del bordo arrotondato
  const ringB: number[] = [];
  const ringM: number[] = [];
  const ringE: number[] = [];
  for (let i = 0; i < N; i++) {
    const [bx, bz] = bottom[i];
    const [ex, ez] = edgeO[i];
    ringB.push(add(bx, 0, bz, perim(i), 0, 0.58));
    const mx = bx + (ex - bx) * 0.55;
    const mz = bz + (ez - bz) * 0.55;
    ringM.push(add(mx, h * 0.55 + (topY(ex, ez) - 0.008 - h) * 0.55, mz, perim(i), 0.55, 0.86));
    ringE.push(add(ex, topY(ex, ez) - 0.0075, ez, perim(i), 0.95));
  }
  const wall = (a: number[], b: number[], out: number[]) => {
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      out.push(a[i], b[i], b[j], a[i], b[j], a[j]);
    }
  };
  wall(ringB, ringM, idxSides);
  wall(ringM, ringE, idxSides);
  // --- interno cavo (visibile nella vista esplosa): bordo inferiore, pareti interne, soffitto, innesto a croce
  const T = 0.012; // spessore delle pareti (1.2 mm)
  const ceil = Math.min(...topO.map(([x, z]) => topY(x, z))) - 0.014;
  const inB = roundedOutline(wb - 2 * T, db - 2 * T, Math.max(0.002, rb - T), nc, nx, nz);
  const inT = roundedOutline(wt - 2 * T, dt - 2 * T, Math.max(0.002, rt - T), nc, nx, nz);
  const ringIB: number[] = [];
  const ringIT: number[] = [];
  for (let i = 0; i < N; i++) {
    ringIB.push(add(inB[i][0], 0, inB[i][1], perim(i), 0, 0.35));
    ringIT.push(add(inT[i][0], ceil, inT[i][1], perim(i), 0.5, 0.25));
  }
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    idxSides.push(ringB[i], ringIB[j], ringIB[i], ringB[i], ringB[j], ringIB[j]); // bordo inferiore (verso il basso)
    idxSides.push(ringIB[i], ringIB[j], ringIT[j], ringIB[i], ringIT[j], ringIT[i]); // pareti interne (verso l'interno)
  }
  const cc = add(0, ceil, 0, 0.5, 0.5, 0.2);
  for (let i = 0; i < N; i++) idxSides.push(cc, ringIT[i], ringIT[(i + 1) % N]); // soffitto (verso il basso)
  // innesti: tubi dal soffitto in giù con la croce MX scura sul fondo (centro + stabilizzatori)
  const stemTop = 0.135 + 0.066 + 0.036 - KB.keycapBottomY; // cima dello stelo nelle coordinate del tasto
  const sockets = [0];
  const stabD: Record<string, number> = { space: 0.5, backspace: 0.11938, enter: 0.11938, lshift: 0.11938 };
  if (stabD[key.id]) sockets.push(-stabD[key.id], stabD[key.id]);
  for (const sx of sockets) {
    const y0 = stemTop - 0.038;
    const segs = 20;
    const r = 0.0275;
    const tb: number[] = [];
    const tt: number[] = [];
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      tb.push(add(sx + r * Math.cos(a), y0, r * Math.sin(a), k / segs, 0, 0.45));
      tt.push(add(sx + r * Math.cos(a), ceil, r * Math.sin(a), k / segs, 1, 0.3));
    }
    for (let k = 0; k < segs; k++) {
      const l = (k + 1) % segs;
      idxSides.push(tb[k], tt[k], tt[l], tb[k], tt[l], tb[l]); // parete esterna del tubo
    }
    const c0 = add(sx, y0, 0, 0.5, 0.5, 0.45);
    for (let k = 0; k < segs; k++) idxSides.push(c0, tb[k], tb[(k + 1) % segs]); // fondo verso il basso
    // croce: due rettangoli scuri appena sotto il fondo dell'innesto
    for (const [hx, hz] of [[0.0205, 0.00585], [0.00585, 0.0205]]) {
      const yc = y0 - 0.0002;
      const q = [add(sx - hx, yc, -hz, 0, 0, 0.08), add(sx + hx, yc, -hz, 1, 0, 0.08), add(sx + hx, yc, hz, 1, 1, 0.08), add(sx - hx, yc, hz, 0, 1, 0.08)];
      idxSides.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  }

  // --- faccia superiore: striscia dal bordo arrotondato al contorno, poi anelli concentrici
  const atlasUV = (x: number, z: number): [number, number] => {
    const s = Math.max(0, Math.min(1, x / wt + 0.5));
    const t = Math.max(0, Math.min(1, 0.5 - z / dt));
    return [cell.u0 + s * (cell.u1 - cell.u0), cell.v0 + t * (cell.v1 - cell.v0)];
  };
  const ringE2: number[] = [];
  for (let i = 0; i < N; i++) {
    const [ex, ez] = edgeO[i];
    const [u, v] = atlasUV(ex, ez);
    ringE2.push(add(ex, topY(ex, ez) - 0.0075, ez, u, v));
  }
  const K = 6;
  const rings: number[][] = [ringE2];
  for (let k = 0; k < K; k++) {
    const s = 1 - k / K;
    const ring: number[] = [];
    for (let i = 0; i < N; i++) {
      const x = topO[i][0] * s;
      const z = topO[i][1] * s;
      const [u, v] = atlasUV(x, z);
      ring.push(add(x, topY(x, z), z, u, v));
    }
    rings.push(ring);
  }
  for (let r = 0; r < rings.length - 1; r++) {
    const o = rings[r];
    const n = rings[r + 1];
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      idxTop.push(o[i], n[i], n[j], o[i], n[j], o[j]);
    }
  }
  const [cu, cv] = atlasUV(0, 0);
  const c = add(0, topY(0, 0), 0, cu, cv);
  const last = rings[rings.length - 1];
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    idxTop.push(last[i], c, last[j]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex([...idxSides, ...idxTop]);
  geo.addGroup(0, idxSides.length, 0);
  geo.addGroup(idxSides.length, idxTop.length, 1);
  geo.computeVertexNormals();
  return geo;
}
