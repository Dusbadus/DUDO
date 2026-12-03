// Materiali dalla specifica (deskSetData.MATERIALS). Plastiche dielettriche satinate, metalness 0.
// Per i materiali "testurizzati" si generano mappe procedurali INDIPENDENTI (rugosità e normali da un
// campo di altezza a tre bande di frequenza), mai ricavate dall'albedo. I materiali dichiarati senza
// texture (crema dei tasti e del guscio) restano a colore pieno, come misurato sul riferimento.
import * as THREE from 'three';
import { MATERIALS } from './deskSetData.ts';

type MatId = keyof typeof MATERIALS;

function hash(x: number, y: number, seed: number) {
  let h = (x * 374761393 + y * 668265263 + seed * 982451653) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(u: number, v: number, period: number, seed: number) {
  const x = u * period;
  const y = v * period;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const p = (a: number, b: number) => hash(((a % period) + period) % period, ((b % period) + period) % period, seed);
  const a = p(xi, yi) + (p(xi + 1, yi) - p(xi, yi)) * sx;
  const b = p(xi, yi + 1) + (p(xi + 1, yi + 1) - p(xi, yi + 1)) * sx;
  return a + (b - a) * sy;
}

/** Campo di altezza a tre bande (macro / meso / micro) come nella specifica. */
function heightField(size: number, seed: number): Float32Array {
  const f = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      f[y * size + x] = 0.5 * valueNoise(u, v, 4, seed) + 0.35 * valueNoise(u, v, 48, seed + 1) + 0.15 * valueNoise(u, v, 192, seed + 2);
    }
  }
  return f;
}

function canvasTexture(size: number, fill: (data: Uint8ClampedArray) => void, colorSpace: THREE.ColorSpace) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  const img = ctx.createImageData(size, size);
  fill(img.data);
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = colorSpace;
  t.needsUpdate = true;
  return t;
}

const cache = new Map<string, THREE.Material>();

export function makeMaterial(id: MatId, size = 1024): THREE.MeshStandardMaterial {
  const key = `${id}@${size}`;
  if (cache.has(key)) return cache.get(key) as THREE.MeshStandardMaterial;
  const spec = MATERIALS[id] as Record<string, any>;
  const mat = new THREE.MeshStandardMaterial({
    name: id,
    color: new THREE.Color(spec.color),
    roughness: spec.roughness,
    metalness: spec.metalness ?? 0,
  });
  if (spec.emissive) {
    mat.emissive = new THREE.Color(spec.emissive.color);
    mat.emissiveIntensity = spec.emissive.intensity;
  }
  if (typeof spec.opacity === 'number') {
    mat.transparent = true;
    mat.opacity = spec.opacity;
    mat.depthWrite = spec.opacity > 0.5;
  }
  if (spec.textured) {
    const seed = [...id].reduce((s, ch) => s + ch.charCodeAt(0), 0);
    const h = heightField(size, seed);
    const base = spec.roughness;
    const varr = Math.max(0.03, spec.roughnessVariation);
    // rugosità: campo indipendente (bande meso+micro), centrato sul valore della specifica
    mat.roughnessMap = canvasTexture(size, (d) => {
      for (let i = 0; i < size * size; i++) {
        const r = Math.max(0, Math.min(1, base + (h[i] - 0.5) * 2 * varr));
        d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = Math.round(r * 255);
        d[i * 4 + 3] = 255;
      }
    }, THREE.NoColorSpace);
    mat.roughness = 1; // la mappa porta il valore assoluto
    // normali dal gradiente del campo di altezza (grana stampata della plastica)
    mat.normalMap = canvasTexture(size, (d) => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x;
          const dx = h[y * size + ((x + 1) % size)] - h[y * size + ((x - 1 + size) % size)];
          const dy = h[((y + 1) % size) * size + x] - h[((y - 1 + size) % size) * size + x];
          const n = new THREE.Vector3(-dx * 6, -dy * 6, 1).normalize();
          d[i * 4] = Math.round((n.x * 0.5 + 0.5) * 255);
          d[i * 4 + 1] = Math.round((n.y * 0.5 + 0.5) * 255);
          d[i * 4 + 2] = Math.round((n.z * 0.5 + 0.5) * 255);
          d[i * 4 + 3] = 255;
        }
      }
    }, THREE.NoColorSpace);
    // grana più fine sulle plastiche crema (satinato pulito nel riferimento)
    const ns = id.includes('cream') ? 0.07 : 0.12;
    mat.normalScale = new THREE.Vector2(ns, ns);
    // albedo: colore della specifica con deriva di valore a bassa frequenza (banda macro) e una
    // leggera variazione meso; campo INDIPENDENTE da rugosità/normali (seme diverso)
    // valori sRGB letti dal codice esadecimale: THREE.Color li porterebbe nello spazio lineare,
    // e scritti in una texture sRGB scurirebbero due volte il colore
    const hex = String(spec.color).replace('#', '');
    const sr = parseInt(hex.slice(0, 2), 16);
    const sg = parseInt(hex.slice(2, 4), 16);
    const sb = parseInt(hex.slice(4, 6), 16);
    mat.map = canvasTexture(size, (d) => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x;
          // le plastiche crema del riferimento sono satinate e pulite: deriva di valore più bassa
          const amp = id.includes('cream') ? 0.4 : 1;
          const v = 1 + ((valueNoise(x / size, y / size, 3, seed + 101) - 0.5) * 0.05 + (valueNoise(x / size, y / size, 24, seed + 102) - 0.5) * 0.02) * amp;
          // colore sRGB della specifica moltiplicato per la variazione (la texture è in sRGB)
          d[i * 4] = Math.min(255, Math.round(sr * v));
          d[i * 4 + 1] = Math.min(255, Math.round(sg * v));
          d[i * 4 + 2] = Math.min(255, Math.round(sb * v));
          d[i * 4 + 3] = 255;
        }
      }
    }, THREE.SRGBColorSpace);
    mat.color = new THREE.Color(0xffffff);
    // occlusione ambientale: campo indipendente a bassa frequenza (cavità e zone di contatto morbide)
    mat.aoMap = canvasTexture(size, (d) => {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const i = y * size + x;
          const a = Math.round((0.86 + 0.14 * valueNoise(x / size, y / size, 6, seed + 201)) * 255);
          d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = a;
          d[i * 4 + 3] = 255;
        }
      }
    }, THREE.NoColorSpace);
    mat.aoMapIntensity = 1;
  }
  cache.set(key, mat);
  return mat;
}

/** Variante con colori per vertice (occlusione ambientale geometrica: base dei tasti, bordi del guscio). */
export function withVertexAO<T extends THREE.Material>(mat: T): T {
  const key = `${mat.name}#vertexAO`;
  if (cache.has(key)) return cache.get(key) as T;
  const c = mat.clone() as T;
  (c as unknown as THREE.MeshStandardMaterial).vertexColors = true;
  c.name = key;
  cache.set(key, c);
  return c;
}

/** Rugosità più bassa sul bordo superiore del case (linea chiara del riferimento: override "rim-edge-gloss"). */
export function makeRimGlossMaterial(): THREE.MeshStandardMaterial {
  const base = makeMaterial('case-charcoal');
  const m = new THREE.MeshStandardMaterial({ name: 'case-rim-gloss', color: new THREE.Color(MATERIALS['case-charcoal'].color), metalness: 0,
    roughness: MATERIALS['case-charcoal'].gloss?.['rim-edge-gloss'] ?? 0.25, normalMap: base.normalMap, normalScale: new THREE.Vector2(0.06, 0.06) });
  return m;
}

/** Materiale della faccia superiore dei tasti: atlante delle legende (colore del tasto + inchiostro). */
export function makeLegendMaterial(atlas: THREE.Texture): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ name: 'keycap-top-legends', map: atlas, roughness: 0.52, metalness: 0, vertexColors: true });
}
