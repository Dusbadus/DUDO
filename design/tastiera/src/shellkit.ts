// Gusci veri da una superficie parametrica chiusa S(u, v) (v periodico in [0, 2π)).
// 1) la pelle è una griglia fitta di S; 2) ogni parte è la pelle RITAGLIATA da un campo implicito
//    (>= 0 dentro): il bordo si trova per bisezione SULLA superficie, quindi le linee di giunzione sono
//    esatte e lisce qualunque sia la griglia; 3) la parte viene ISPESSITA: faccia esterna, bordo (con una
//    fascia di raccordo per la luce) e faccia interna, come un guscio stampato vero.
import * as THREE from 'three';

export type SurfaceFn = (u: number, v: number, out: THREE.Vector3) => THREE.Vector3;
export type NormalFn = (u: number, v: number, out: THREE.Vector3) => THREE.Vector3;
/** Campo implicito: >= 0 dentro la regione. */
export type Field = (p: THREE.Vector3, u: number, v: number) => number;

const TAU = Math.PI * 2;
const tmp = new THREE.Vector3();

export class Skin {
  us: number[] = [];
  vs: number[] = [];
  ps: number[] = [];
  tris: number[] = [];
  surf: SurfaceFn;
  norm: NormalFn;
  constructor(surf: SurfaceFn, norm: NormalFn) {
    this.surf = surf;
    this.norm = norm;
  }

  add(u: number, v: number): number {
    const w = ((v % TAU) + TAU) % TAU;
    this.surf(u, w, tmp);
    this.us.push(u);
    this.vs.push(w);
    this.ps.push(tmp.x, tmp.y, tmp.z);
    return this.us.length - 1;
  }

  point(i: number, out = new THREE.Vector3()) {
    return out.set(this.ps[i * 3], this.ps[i * 3 + 1], this.ps[i * 3 + 2]);
  }

  /** Griglia chiusa: righe u (estremi inclusi), nv colonne uniformi in v. */
  static grid(surf: SurfaceFn, norm: NormalFn, rows: number[], nv: number): Skin {
    const s = new Skin(surf, norm);
    for (const u of rows) for (let j = 0; j < nv; j++) s.add(u, (TAU * j) / nv);
    for (let i = 0; i < rows.length - 1; i++) {
      for (let j = 0; j < nv; j++) {
        const a = i * nv + j;
        const b = i * nv + ((j + 1) % nv);
        const c = (i + 1) * nv + ((j + 1) % nv);
        const d = (i + 1) * nv + j;
        s.tris.push(a, b, c, a, c, d);
      }
    }
    // orientamento verso l'esterno, verificato con la normale analitica a metà griglia
    const mid = Math.floor(rows.length / 2) * nv * 6 + Math.floor(nv / 8) * 6;
    const [a, b, c] = [s.tris[mid], s.tris[mid + 1], s.tris[mid + 2]];
    const pa = s.point(a);
    const n = new THREE.Vector3().subVectors(s.point(b), pa).cross(new THREE.Vector3().subVectors(s.point(c), pa));
    if (n.dot(norm(s.us[a], s.vs[a], new THREE.Vector3())) < 0) {
      for (let t = 0; t < s.tris.length; t += 3) [s.tris[t + 1], s.tris[t + 2]] = [s.tris[t + 2], s.tris[t + 1]];
    }
    return s;
  }

  /** Nuova pelle con la sola parte dove field >= 0; i bordi cadono esattamente su field = 0. */
  clip(field: Field): Skin {
    const out = new Skin(this.surf, this.norm);
    const n = this.us.length;
    const val = new Float64Array(n);
    const p = new THREE.Vector3();
    for (let i = 0; i < n; i++) val[i] = field(this.point(i, p), this.us[i], this.vs[i]);
    const remap = new Int32Array(n).fill(-1);
    const keep = (i: number) => {
      if (remap[i] < 0) {
        remap[i] = out.us.length;
        out.us.push(this.us[i]);
        out.vs.push(this.vs[i]);
        out.ps.push(this.ps[i * 3], this.ps[i * 3 + 1], this.ps[i * 3 + 2]);
      }
      return remap[i];
    };
    const cache = new Map<number, number>();
    const q = new THREE.Vector3();
    const cut = (i: number, j: number) => {
      const key = i * n + j;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const u0 = this.us[i];
      const v0 = this.vs[i];
      const du = this.us[j] - u0;
      let dv = this.vs[j] - v0;
      if (dv > Math.PI) dv -= TAU;
      if (dv < -Math.PI) dv += TAU;
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 12; k++) {
        const t = (lo + hi) / 2;
        const u = u0 + du * t;
        const v = v0 + dv * t;
        if (field(this.surf(u, v, q), u, v) >= 0) lo = t;
        else hi = t;
      }
      const t = (lo + hi) / 2;
      const id = out.add(u0 + du * t, v0 + dv * t);
      cache.set(key, id);
      return id;
    };
    const T = this.tris;
    for (let t = 0; t < T.length; t += 3) {
      let a = T[t];
      let b = T[t + 1];
      let c = T[t + 2];
      const ia = val[a] >= 0;
      const ib = val[b] >= 0;
      const ic = val[c] >= 0;
      const count = +ia + +ib + +ic;
      if (count === 0) continue;
      if (count === 3) {
        out.tris.push(keep(a), keep(b), keep(c));
        continue;
      }
      if (count === 1) {
        // ruota (conservando il verso) finché il vertice interno è a
        if (ib) [a, b, c] = [b, c, a];
        else if (ic) [a, b, c] = [c, a, b];
        out.tris.push(keep(a), cut(a, b), cut(a, c));
      } else {
        // due dentro: ruota finché quello fuori è c
        if (!ia) [a, b, c] = [b, c, a];
        else if (!ib) [a, b, c] = [c, a, b];
        const bc = cut(b, c);
        const ac = cut(a, c);
        out.tris.push(keep(a), keep(b), bc, keep(a), bc, ac);
      }
    }
    return out;
  }

  /** Rimuove i triangoli degeneri (area quasi nulla) lasciati dai ritagli. */
  clean(minArea = 1e-12): Skin {
    const pa = new THREE.Vector3();
    const pb = new THREE.Vector3();
    const pc = new THREE.Vector3();
    const keep: number[] = [];
    for (let t = 0; t < this.tris.length; t += 3) {
      this.point(this.tris[t], pa);
      this.point(this.tris[t + 1], pb);
      this.point(this.tris[t + 2], pc);
      const area = pb.sub(pa).cross(pc.sub(pa)).length() / 2;
      if (area > minArea) keep.push(this.tris[t], this.tris[t + 1], this.tris[t + 2]);
    }
    this.tris = keep;
    return this;
  }

  get triangleCount() {
    return this.tris.length / 3;
  }
}

export type ThickenOptions = {
  /** spessore del guscio (verso l'interno) */
  thickness: number;
  /** spostamento della faccia esterna lungo la normale (negativo = incassata) */
  lift?: (p: THREE.Vector3, n: THREE.Vector3, u: number, v: number) => number;
  /** coordinate UV dalla posizione */
  uv?: (p: THREE.Vector3) => [number, number];
  /** occlusione per vertice della faccia esterna (1 = nessuna) */
  ao?: (p: THREE.Vector3, u: number, v: number) => number;
  /** profondità della fascia di raccordo del bordo (solo luce, nessuno spostamento) */
  bevel?: number;
  rimAO?: number;
  innerAO?: number;
  /** salta la faccia interna (parti piene viste solo da fuori) */
  noInner?: boolean;
};

/** Ispessisce una pelle ritagliata: faccia esterna + bordo + faccia interna, in un'unica geometria. */
export function thicken(skin: Skin, o: ThickenOptions): THREE.BufferGeometry {
  // vertici usati
  const used = new Int32Array(skin.us.length).fill(-1);
  const ids: number[] = [];
  for (const i of skin.tris) if (used[i] < 0) { used[i] = ids.length; ids.push(i); }
  const V = ids.length;
  const P = new Float32Array(V * 3);
  const N = new Float32Array(V * 3);
  const O = new Float32Array(V * 3);
  const p = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const isPole = new Uint8Array(V);
  for (let k = 0; k < V; k++) {
    const i = ids[k];
    skin.point(i, p);
    skin.norm(skin.us[i], skin.vs[i], nrm);
    if (!(nrm.lengthSq() > 0.25) || !Number.isFinite(nrm.x)) nrm.set(0, 0, 0);
    P.set([p.x, p.y, p.z], k * 3);
    N.set([nrm.x, nrm.y, nrm.z], k * 3);
    if (Math.abs(skin.us[i]) >= 0.999999) isPole[k] = 1;
  }
  const tris = skin.tris.map((i) => used[i]);
  // normali mancanti (poli): media pesata dei triangoli vicini
  const acc = new Float32Array(V * 3);
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  for (let t = 0; t < tris.length; t += 3) {
    va.fromArray(P, tris[t] * 3);
    vb.fromArray(P, tris[t + 1] * 3);
    vc.fromArray(P, tris[t + 2] * 3);
    const fn = vb.sub(va).cross(vc.sub(va));
    for (let k = 0; k < 3; k++) {
      acc[tris[t + k] * 3] += fn.x;
      acc[tris[t + k] * 3 + 1] += fn.y;
      acc[tris[t + k] * 3 + 2] += fn.z;
    }
  }
  for (let k = 0; k < V; k++) {
    if (N[k * 3] === 0 && N[k * 3 + 1] === 0 && N[k * 3 + 2] === 0) {
      nrm.fromArray(acc, k * 3).normalize();
      N.set([nrm.x, nrm.y, nrm.z], k * 3);
    }
  }
  for (let k = 0; k < V; k++) {
    p.fromArray(P, k * 3);
    nrm.fromArray(N, k * 3);
    const i = ids[k];
    const l = o.lift ? o.lift(p, nrm, skin.us[i], skin.vs[i]) : 0;
    O.set([p.x + nrm.x * l, p.y + nrm.y * l, p.z + nrm.z * l], k * 3);
  }

  const pos: number[] = [];
  const nor: number[] = [];
  const uvs: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const q = new THREE.Vector3();
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, ao: number) => {
    pos.push(x, y, z);
    nor.push(nx, ny, nz);
    q.set(x, y, z);
    const uv = o.uv ? o.uv(q) : [0, 0];
    uvs.push(uv[0], uv[1]);
    col.push(ao, ao, ao);
    return pos.length / 3 - 1;
  };
  // --- faccia esterna
  const outer = new Int32Array(V);
  for (let k = 0; k < V; k++) {
    const i = ids[k];
    p.fromArray(O, k * 3);
    const ao = o.ao ? o.ao(p, skin.us[i], skin.vs[i]) : 1;
    outer[k] = put(O[k * 3], O[k * 3 + 1], O[k * 3 + 2], N[k * 3], N[k * 3 + 1], N[k * 3 + 2], ao);
  }
  for (const t of tris) idx.push(outer[t]);
  // --- faccia interna (verso opposto)
  const t0 = o.thickness;
  if (!o.noInner) {
    const inner = new Int32Array(V);
    for (let k = 0; k < V; k++) {
      inner[k] = put(O[k * 3] - N[k * 3] * t0, O[k * 3 + 1] - N[k * 3 + 1] * t0, O[k * 3 + 2] - N[k * 3 + 2] * t0,
        -N[k * 3], -N[k * 3 + 1], -N[k * 3 + 2], o.innerAO ?? 0.5);
    }
    for (let t = 0; t < tris.length; t += 3) idx.push(inner[tris[t]], inner[tris[t + 2]], inner[tris[t + 1]]);
  }
  // --- bordo: spigoli usati da un solo triangolo (nel verso del triangolo: interno a sinistra)
  const directed = new Set<number>();
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) directed.add(tris[t + e] * V + tris[t + ((e + 1) % 3)]);
  }
  const edges: [number, number][] = [];
  for (const key of directed) {
    const a = Math.floor(key / V);
    const b = key % V;
    if (directed.has(b * V + a)) continue;
    if (isPole[a] && isPole[b]) continue;
    edges.push([a, b]);
  }
  if (edges.length) {
    // normale del bordo per vertice: media delle facce del bordo (rivolte fuori dalla regione)
    const rimN = new Map<number, THREE.Vector3>();
    const ea = new THREE.Vector3();
    const eb = new THREE.Vector3();
    const na = new THREE.Vector3();
    for (const [a, b] of edges) {
      ea.fromArray(O, a * 3);
      eb.fromArray(O, b * 3);
      na.fromArray(N, a * 3).add(nrm.fromArray(N, b * 3)).normalize();
      const out = new THREE.Vector3().subVectors(eb, ea).cross(na).normalize(); // = -(n x e)
      for (const v of [a, b]) {
        const r = rimN.get(v);
        if (r) r.add(out);
        else rimN.set(v, out.clone());
      }
    }
    const bevel = Math.min(o.bevel ?? t0 * 0.35, t0 * 0.9);
    const top = new Map<number, number>();
    const midA = new Map<number, number>();
    const midB = new Map<number, number>();
    const bot = new Map<number, number>();
    const rimAO = o.rimAO ?? 0.62;
    for (const [v, r] of rimN) {
      r.normalize();
      const x = O[v * 3];
      const y = O[v * 3 + 1];
      const z = O[v * 3 + 2];
      const nx = N[v * 3];
      const ny = N[v * 3 + 1];
      const nz = N[v * 3 + 2];
      top.set(v, put(x, y, z, nx, ny, nz, 0.9));
      const mx = x - nx * bevel;
      const my = y - ny * bevel;
      const mz = z - nz * bevel;
      // fascia di raccordo: la normale passa da quella della faccia a quella del bordo
      const bn = new THREE.Vector3(nx * 0.35 + r.x, ny * 0.35 + r.y, nz * 0.35 + r.z).normalize();
      midA.set(v, put(mx, my, mz, bn.x, bn.y, bn.z, (0.9 + rimAO) / 2));
      midB.set(v, put(mx, my, mz, r.x, r.y, r.z, rimAO));
      bot.set(v, put(x - nx * t0, y - ny * t0, z - nz * t0, r.x, r.y, r.z, rimAO * 0.8));
    }
    for (const [a, b] of edges) {
      const ta = top.get(a) as number;
      const tb = top.get(b) as number;
      const ma = midA.get(a) as number;
      const mb = midA.get(b) as number;
      const ma2 = midB.get(a) as number;
      const mb2 = midB.get(b) as number;
      const ba = bot.get(a) as number;
      const bb = bot.get(b) as number;
      idx.push(ta, ma, mb, ta, mb, tb);
      idx.push(ma2, ba, bb, ma2, bb, mb2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

/** Distanza con segno da un rettangolo arrotondato centrato nell'origine (negativa dentro). */
export function sdRoundRect(x: number, y: number, hw: number, hh: number, r: number) {
  const qx = Math.abs(x) - (hw - r);
  const qy = Math.abs(y) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

export const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Interpolazione Catmull-Rom su campioni [x, y] con x crescente (estremi tenuti fermi). */
export function curve(samples: readonly (readonly number[])[], x: number): number {
  const s = samples;
  if (x <= s[0][0]) return s[0][1];
  if (x >= s[s.length - 1][0]) return s[s.length - 1][1];
  let i = 0;
  while (x > s[i + 1][0]) i++;
  const p0 = s[Math.max(0, i - 1)];
  const p1 = s[i];
  const p2 = s[i + 1];
  const p3 = s[Math.min(s.length - 1, i + 2)];
  const t = (x - p1[0]) / (p2[0] - p1[0]);
  const m1 = ((p2[1] - p0[1]) / (p2[0] - p0[0] || 1)) * (p2[0] - p1[0]);
  const m2 = ((p3[1] - p1[1]) / (p3[0] - p1[0] || 1)) * (p2[0] - p1[0]);
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1[1] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2[1] + (t3 - t2) * m2;
}
