import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ProceduralModelOptions = {
  wireframe?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  textureSize?: number;
  textureAnisotropy?: number;
  qualityPriority?: 'reference-fidelity' | 'balanced';
};

export type ProceduralModelRuntime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, THREE.Object3D[]>;
};

type SculptMaterialSpec = Record<string, any>;

// THREE.CapsuleGeometry duplicates every UV-seam vertex (measured: 194 boundary
// edges on the default radius/segments below) -- same benign pattern as box/
// cylinder/sphere/torus, all of which weld cleanly to 0 given a CORRECT weld.
// (A naive vertex-only mergeVertices() reports 64 'non-manifold' edges here, but
// that is a counting artifact, not a real defect: it double-counts a handful of
// near-pole triangles that become degenerate once two of their three corners
// coincide -- confirmed by replicating subdivideCatmullClark's own degenerate-
// triangle-aware vertex identity, which finds a perfectly ordinary 2-manifold.)
// A capsule is the primary shape for skinned limbs/torso (PLAN_1.5), and skinning
// weight computation is O(vertices x bones), so fewer, guaranteed-simple vertices
// is worth having regardless -- authored as a deterministic, closed-by-
// construction mesh instead: shared pole vertices, and
// the radial index taken `% radialSegments` so the seam is never a duplicate
// vertex in the first place, rather than something to weld away afterward.
// Adapted from forge/stage5_rig/emit_rig.py's buildWatertightCapsule (verified
// there: 0 boundary edges, 0 non-manifold edges, deterministic across repeated
// runs) -- ported here rather than imported because this factory and the rig
// emitter are separate generated-output surfaces with no shared runtime module;
// see forge/tests/test_primitive_watertightness.py for the measured proof, and
// coordinate with the rig owner before changing either copy independently.
function buildWatertightCapsule(
  radius: number,
  cylLength: number,
  capSegments: number,
  radialSegments: number,
  heightSegments: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const uvs: number[] = [];
  const halfCyl = cylLength / 2;
  const totalSpan = 2 * (Math.PI / 2 * radius) + Math.max(0, cylLength);
  const vOf = (fromBottom: number) => (totalSpan > 0 ? fromBottom / totalSpan : 0);

  const bottomPoleIndex = positions.length / 3;
  positions.push(0, -halfCyl - radius, 0);
  uvs.push(0.5, vOf(0));

  const ringStarts: number[] = [];
  const ringV: number[] = [];
  for (let ring = 1; ring <= capSegments; ring += 1) {
    const phi = (Math.PI / 2) * (ring / capSegments);
    const y = -halfCyl - radius * Math.cos(phi);
    const r = radius * Math.sin(phi);
    const start = positions.length / 3;
    ringStarts.push(start);
    ringV.push(vOf(radius * phi));
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const theta = (radial / radialSegments) * Math.PI * 2;
      positions.push(r * Math.cos(theta), y, r * Math.sin(theta));
      uvs.push(radial / radialSegments, vOf(radius * phi));
    }
  }

  const cylinderRingStarts: number[] = [];
  if (cylLength > 0) {
    for (let step = 1; step <= heightSegments; step += 1) {
      const y = -halfCyl + (cylLength * step) / heightSegments;
      const start = positions.length / 3;
      cylinderRingStarts.push(start);
      const v = vOf(radius * (Math.PI / 2) + halfCyl + y);
      for (let radial = 0; radial < radialSegments; radial += 1) {
        const theta = (radial / radialSegments) * Math.PI * 2;
        positions.push(radius * Math.cos(theta), y, radius * Math.sin(theta));
        uvs.push(radial / radialSegments, v);
      }
    }
  }

  const topRingStarts: number[] = [];
  for (let ring = capSegments - 1; ring >= 1; ring -= 1) {
    const phi = (Math.PI / 2) * (ring / capSegments);
    const y = halfCyl + radius * Math.cos(phi);
    const r = radius * Math.sin(phi);
    const start = positions.length / 3;
    topRingStarts.push(start);
    const v = vOf(radius * (Math.PI / 2) + Math.max(0, cylLength) + radius * (Math.PI / 2 - phi));
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const theta = (radial / radialSegments) * Math.PI * 2;
      positions.push(r * Math.cos(theta), y, r * Math.sin(theta));
      uvs.push(radial / radialSegments, v);
    }
  }

  const topPoleIndex = positions.length / 3;
  positions.push(0, halfCyl + radius, 0);
  uvs.push(0.5, vOf(totalSpan));

  const firstBottomRing = ringStarts[0];
  for (let radial = 0; radial < radialSegments; radial += 1) {
    const next = (radial + 1) % radialSegments;
    indices.push(bottomPoleIndex, firstBottomRing + radial, firstBottomRing + next);
  }

  const allRings = [...ringStarts, ...cylinderRingStarts, ...topRingStarts];
  for (let i = 0; i < allRings.length - 1; i += 1) {
    const a = allRings[i];
    const b = allRings[i + 1];
    for (let radial = 0; radial < radialSegments; radial += 1) {
      const next = (radial + 1) % radialSegments;
      indices.push(a + radial, a + next, b + next);
      indices.push(a + radial, b + next, b + radial);
    }
  }

  const lastRing = allRings[allRings.length - 1];
  for (let radial = 0; radial < radialSegments; radial += 1) {
    const next = (radial + 1) % radialSegments;
    indices.push(topPoleIndex, lastRing + next, lastRing + radial);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// bevelEnabled defaults to true on THREE.ExtrudeGeometry and rounds every
// corner — sharp/pointed profiles (blades, fork tines, spikes) need
// bevelEnabled: false plus lineTo()-only path segments near the tip, since a
// curve command cannot produce a true converging point.
function buildExtrudeShape(points: [number, number][], holes?: [number, number][][]): THREE.Shape {
  const shape = new THREE.Shape();
  if (points.length > 0) {
    shape.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) {
      shape.lineTo(points[i][0], points[i][1]);
    }
  }
  // Cutouts (e.g. an oval wire-cutter hole) as THREE.Path added to shape.holes —
  // dep-free boolean subtraction via the tessellator, no CSG library needed.
  for (const loop of holes ?? []) {
    if (loop.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(loop[0][0], loop[0][1]);
    for (let i = 1; i < loop.length; i += 1) path.lineTo(loop[i][0], loop[i][1]);
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

// Build an N-gon oval loop (for hole authoring from a compact {cx,cy,rx,ry} descriptor).
function ovalLoop(cx: number, cy: number, rx: number, ry: number, seg = 24): [number, number][] {
  const loop: [number, number][] = [];
  for (let i = 0; i < seg; i += 1) {
    const a = (i / seg) * Math.PI * 2;
    loop.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return loop;
}

function buildExtrudeGeometry(profile: { points: [number, number][]; depth: number; holes?: [number, number][][]; ovalHoles?: { cx: number; cy: number; rx: number; ry: number }[] }): THREE.ExtrudeGeometry {
  const holes = [...(profile.holes ?? []), ...((profile.ovalHoles ?? []).map((o) => ovalLoop(o.cx, o.cy, o.rx, o.ry)))];
  const shape = buildExtrudeShape(profile.points, holes);
  return new THREE.ExtrudeGeometry(shape, {
    depth: profile.depth,
    bevelEnabled: false,
    steps: 1,
  });
}

function buildLatheGeometry(profile: { points: [number, number][]; segments?: number }): THREE.LatheGeometry {
  const points = profile.points.map(([x, y]) => new THREE.Vector2(Math.max(0.0001, x), y));
  return new THREE.LatheGeometry(points, profile.segments ?? 24);
}

type TaperedStation = { position: [number, number, number]; rx: number; rz: number; twist?: number };

// Frames come from PARALLEL TRANSPORT, not from a Frenet frame. A Frenet frame is defined by
// the curve's normal, which flips sign wherever the path has an inflection or straightens out,
// and every flip twists the surface 180 degrees within one segment. Carrying the previous frame
// forward and removing only its along-path component keeps the twist continuous. THREE's own
// extrudePath and TubeGeometry do not expose this, which is why this is hand-built.
function buildTaperedSweepGeometry(
  sweep: { stations: TaperedStation[]; radialSegments?: number; capEnds?: boolean },
): THREE.BufferGeometry {
  const stations = sweep.stations;
  if (stations.length < 2) throw new Error('tapered-sweep needs at least two stations');
  const radial = Math.max(3, sweep.radialSegments ?? 10);
  const centres = stations.map((s) => new THREE.Vector3(...s.position));

  const tangents = centres.map((_, i) => {
    const prev = centres[Math.max(0, i - 1)];
    const next = centres[Math.min(centres.length - 1, i + 1)];
    const t = next.clone().sub(prev);
    // Coincident neighbours would normalise to NaN and poison every downstream vertex.
    return t.lengthSq() < 1e-12 ? new THREE.Vector3(0, 1, 0) : t.normalize();
  });

  // Seed a reference axis that is not parallel to the first tangent, or the first cross
  // product is degenerate and the whole sweep collapses to a line.
  let ref = new THREE.Vector3(0, 0, 1);
  if (Math.abs(tangents[0].dot(ref)) > 0.9) ref = new THREE.Vector3(1, 0, 0);

  const normals: THREE.Vector3[] = [];
  const binormals: THREE.Vector3[] = [];
  let carried = ref.clone().sub(tangents[0].clone().multiplyScalar(ref.dot(tangents[0]))).normalize();
  for (let i = 0; i < tangents.length; i += 1) {
    const t = tangents[i];
    // Project the carried frame back onto the plane perpendicular to this tangent.
    const n = carried.clone().sub(t.clone().multiplyScalar(carried.dot(t)));
    if (n.lengthSq() < 1e-12) {
      const fallback = Math.abs(t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      n.copy(fallback.sub(t.clone().multiplyScalar(fallback.dot(t))));
    }
    n.normalize();
    normals.push(n);
    binormals.push(new THREE.Vector3().crossVectors(t, n).normalize());
    carried = n;
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ringStart: number[] = [];
  const isPoint: boolean[] = [];

  for (let i = 0; i < stations.length; i += 1) {
    const st = stations[i];
    const v = i / (stations.length - 1);
    ringStart.push(positions.length / 3);
    // A station whose section has collapsed emits ONE vertex, not a ring of radius zero.
    // A degenerate ring still carries `radial` coincident vertices and `radial` zero-area
    // triangles, so the lock ends in a blunt cap the width of the floating-point noise
    // rather than at a point -- and a hair lock, a horn or a blade tip has to reach a point.
    if (st.rx <= 1e-6 && st.rz <= 1e-6) {
      isPoint.push(true);
      positions.push(centres[i].x, centres[i].y, centres[i].z);
      uvs.push(0.5, v);
      continue;
    }
    isPoint.push(false);
    const twist = ((st.twist ?? 0) * Math.PI) / 180;
    for (let j = 0; j <= radial; j += 1) {
      const theta = (j / radial) * Math.PI * 2 + twist;
      const offset = normals[i].clone().multiplyScalar(Math.cos(theta) * st.rx)
        .add(binormals[i].clone().multiplyScalar(Math.sin(theta) * st.rz));
      const p = centres[i].clone().add(offset);
      positions.push(p.x, p.y, p.z);
      uvs.push(j / radial, v);
    }
  }

  for (let i = 0; i < stations.length - 1; i += 1) {
    const a0 = ringStart[i];
    const b0 = ringStart[i + 1];
    if (isPoint[i] && isPoint[i + 1]) continue;   // two collapsed stations bound nothing
    for (let j = 0; j < radial; j += 1) {
      // Wound so the face normal points radially OUTWARD.
      //
      // Ring vertices advance from `normal` toward `binormal`, and binormal is
      // tangent x normal, so increasing theta runs counter-clockwise seen from the
      // far end of the segment. Taking the ring-to-ring edge first therefore puts
      // the cross product on the inside. Measured as signed volume on the built
      // mesh: every tapered-sweep came out negative -- a torso at -0.0674 and a
      // tail at -0.0044 against a positive ellipsoid head -- so every sweep this
      // generator has ever emitted rendered its back faces, with normals pointing
      // into the solid and every lighting judgement made on the wrong surface.
      if (isPoint[i]) indices.push(a0, b0 + j + 1, b0 + j);
      else if (isPoint[i + 1]) indices.push(a0 + j, a0 + j + 1, b0);
      else indices.push(a0 + j, a0 + j + 1, b0 + j, a0 + j + 1, b0 + j + 1, b0 + j);
    }
  }

  if (sweep.capEnds ?? true) {
    for (const end of [0, stations.length - 1]) {
      if (isPoint[end]) continue;   // a point end is already closed
      const centreIndex = positions.length / 3;
      positions.push(centres[end].x, centres[end].y, centres[end].z);
      uvs.push(0.5, end === 0 ? 0 : 1);
      const base = ringStart[end];
      for (let j = 0; j < radial; j += 1) {
        if (end === 0) indices.push(centreIndex, base + j + 1, base + j);
        else indices.push(centreIndex, base + j, base + j + 1);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value: unknown, keys: string[], fallback: number): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key] as number;
    }
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [clampAlbedoChannel((value >> 16) & 255), clampAlbedoChannel((value >> 8) & 255), clampAlbedoChannel(value & 255)];
}

function materialPalette(spec: SculptMaterialSpec): string[] {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value): value is string => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampAlbedoChannel(value: number): number {
  return Math.max(30, Math.min(240, Math.round(value)));
}

function clampPbrF0(value: number): number {
  return Math.max(0.02, Math.min(1, value));
}

function clampPbrIor(value: number): number {
  return Math.max(1, Math.min(2.5, value));
}

function clampPbrMetalness(value: number): number {
  return value >= 0.5 ? 1 : 0;
}

function clampedAlbedoColor(spec: SculptMaterialSpec): THREE.Color {
  const source = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  // setStyle with an explicit SRGBColorSpace, NOT the numeric constructor.
  //
  // `new THREE.Color(r, g, b)` treats its arguments as LINEAR working-space components,
  // while an authored `baseColor` hex is sRGB. Feeding one to the other skipped the
  // transfer function and lifted every dark albedo: #2e2a28, authored as a near-black
  // vinyl, rendered at roughly sRGB 0.46 — a mid grey. The error is largest exactly where
  // it matters most, because the transfer curve is steepest near black.
  return new THREE.Color().setStyle(source, THREE.SRGBColorSpace);
}

function smoothCurve(value: number): number {
  return value * value * (3 - 2 * value);
}

function periodicHash(x: number, y: number, seed: number, periodX: number, periodY: number): number {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, seed: number, periodX: number, periodY: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothCurve(x - x0);
  const ty = smoothCurve(y - y0);
  const a = periodicHash(x0, y0, seed, periodX, periodY);
  const b = periodicHash(x0 + 1, y0, seed, periodX, periodY);
  const c = periodicHash(x0, y0 + 1, seed, periodX, periodY);
  const d = periodicHash(x0 + 1, y0 + 1, seed, periodX, periodY);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, tx), THREE.MathUtils.lerp(c, d, tx), ty);
}

type SurfaceBand = {
  frequency: number;
  amplitude: number;
  stretchX: number;
  stretchY: number;
  ridge: boolean;
};

function surfaceBands(spec: SculptMaterialSpec): SurfaceBand[] {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const band = item as Record<string, unknown>;
    const frequency = typeof band.frequency === 'number' ? band.frequency : 0;
    const amplitude = typeof band.amplitude === 'number' ? band.amplitude : 0;
    if (frequency <= 0 || amplitude <= 0) return [];
    const stretch = Array.isArray(band.stretch) ? band.stretch : [1, 1];
    const description = `${String(band.pattern ?? '')} ${String(band.role ?? '')}`.toLowerCase();
    return [{
      frequency,
      amplitude,
      stretchX: typeof stretch[0] === 'number' ? Math.max(0.1, stretch[0]) : 1,
      stretchY: typeof stretch[1] === 'number' ? Math.max(0.1, stretch[1]) : 1,
      ridge: /(ridge|groove|grain|fiber|striated|crack)/.test(description),
    }];
  });
  return parsed.length > 0 ? parsed : [
    { frequency: 2, amplitude: 0.42, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 12, amplitude: 0.22, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 56, amplitude: 0.08, stretchX: 1, stretchY: 1, ridge: false },
  ];
}

function sampleSurface(u: number, v: number, bands: SurfaceBand[], seed: number): number {
  let value = 0;
  let weight = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index];
    const periodX = Math.max(1, Math.round(band.frequency * band.stretchX));
    const periodY = Math.max(1, Math.round(band.frequency * band.stretchY));
    let sample = periodicValueNoise(u, v, seed + index * 1013, periodX, periodY);
    if (band.ridge) sample = 1 - Math.abs(sample * 2 - 1);
    value += sample * band.amplitude;
    weight += band.amplitude;
  }
  return weight > 0 ? clamp01(value / weight) : 0.5;
}

function mixPalette(colors: [number, number, number][], value: number): [number, number, number] {
  if (colors.length === 1) return colors[0];
  const scaled = clamp01(value) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const mix = scaled - index;
  const a = colors[index];
  const b = colors[index + 1];
  return [
    Math.round(THREE.MathUtils.lerp(a[0], b[0], mix)),
    Math.round(THREE.MathUtils.lerp(a[1], b[1], mix)),
    Math.round(THREE.MathUtils.lerp(a[2], b[2], mix)),
  ];
}

type ColorGradientStop = { offset: number; color: string };
type ColorGradientSpec = {
  type: 'linear' | 'radial';
  axis: [number, number];
  stops: ColorGradientStop[];
};

function parseRgba(value: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [clampAlbedoChannel(Number(match[1])), clampAlbedoChannel(Number(match[2])), clampAlbedoChannel(Number(match[3]))];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient: ColorGradientSpec, u: number, v: number): [number, number, number] {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t: number;
  if (gradient.type === 'radial') {
    const [cx, cy] = gradient.axis;
    const dx = u - cx;
    const dy = v - cy;
    const maxRadius = Math.max(0.001, Math.hypot(Math.max(cx, 1 - cx), Math.max(cy, 1 - cy)));
    t = clamp01(Math.hypot(dx, dy) / maxRadius);
  } else {
    const [ax, ay] = gradient.axis;
    const projection = (u - 0.5) * ax + (v - 0.5) * ay;
    const maxProjection = 0.5 * (Math.abs(ax) + Math.abs(ay)) || 0.5;
    t = clamp01(projection / maxProjection + 0.5);
  }
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const mix = scaled - index;
  const a = parseRgba(stops[index].color);
  const b = parseRgba(stops[index + 1].color);
  return [
    THREE.MathUtils.lerp(a[0], b[0], mix),
    THREE.MathUtils.lerp(a[1], b[1], mix),
    THREE.MathUtils.lerp(a[2], b[2], mix),
  ];
}

function writePixel(data: Uint8ClampedArray, offset: number, red: number, green: number, blue: number): void {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [2, 2];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 2,
    typeof repeat[1] === 'number' ? repeat[1] : 2,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

type ProceduralTextureSet = {
  albedo: THREE.Texture;
  roughness: THREE.Texture;
  height: THREE.Texture;
  normal: THREE.Texture;
  ao: THREE.Texture;
  source: 'reference-pixel-extraction' | 'procedural';
};

function referenceMapUrl(spec: SculptMaterialSpec, channel: string): string | null {
  const reference = spec.referencePbr;
  if (!reference || typeof reference !== 'object') return null;
  if (reference.usable === false) return null;
  const confidence = typeof reference.confidence === 'number'
    ? reference.confidence
    : (typeof reference.estimatedFidelity === 'number' ? reference.estimatedFidelity : 0);
  const threshold = typeof reference.targetThreshold === 'number' ? reference.targetThreshold : 0.7;
  if (confidence < threshold) return null;
  const maps = reference.maps;
  if (!maps || typeof maps !== 'object') return null;
  const map = (maps as Record<string, unknown>)[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map as Record<string, unknown>;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url: string,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.Texture {
  const texture = new THREE.TextureLoader().load(url);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [1, 1];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 1,
    typeof repeat[1] === 'number' ? repeat[1] : 1,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

function makeReferenceTextureSet(spec: SculptMaterialSpec, options: ProceduralModelOptions): ProceduralTextureSet | null {
  const albedo = referenceMapUrl(spec, 'albedo');
  const roughness = referenceMapUrl(spec, 'roughness');
  const height = referenceMapUrl(spec, 'height');
  const normal = referenceMapUrl(spec, 'normal');
  const ao = referenceMapUrl(spec, 'ao');
  if (!albedo || !roughness || !height || !normal || !ao) return null;
  return {
    albedo: createLoadedMapTexture(albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createLoadedMapTexture(roughness, THREE.NoColorSpace, spec, options),
    height: createLoadedMapTexture(height, THREE.NoColorSpace, spec, options),
    normal: createLoadedMapTexture(normal, THREE.NoColorSpace, spec, options),
    ao: createLoadedMapTexture(ao, THREE.NoColorSpace, spec, options),
    source: 'reference-pixel-extraction',
  };
}

function makeProceduralTextureSet(
  id: string,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): ProceduralTextureSet | null {
  if (typeof document === 'undefined') return null;
  const qualityFirst = (options.qualityPriority ?? 'reference-fidelity') === 'reference-fidelity';
  const requested = options.textureSize ?? spec.textureResolution;
  const requestedSize = typeof requested === 'number' && Number.isFinite(requested)
    ? requested
    : (qualityFirst ? 1024 : 512);
  const size = Math.max(256, Math.min(2048, 2 ** Math.round(Math.log2(requestedSize))));
  const canvases = {
    albedo: makeCanvas(size),
    roughness: makeCanvas(size),
    height: makeCanvas(size),
    normal: makeCanvas(size),
    ao: makeCanvas(size),
  };
  const contexts = {
    albedo: canvases.albedo.getContext('2d'),
    roughness: canvases.roughness.getContext('2d'),
    height: canvases.height.getContext('2d'),
    normal: canvases.normal.getContext('2d'),
    ao: canvases.ao.getContext('2d'),
  };
  if (!contexts.albedo || !contexts.roughness || !contexts.height || !contexts.normal || !contexts.ao) return null;
  const images = {
    albedo: contexts.albedo.createImageData(size, size),
    roughness: contexts.roughness.createImageData(size, size),
    height: contexts.height.createImageData(size, size),
    normal: contexts.normal.createImageData(size, size),
    ao: contexts.ao.createImageData(size, size),
  };
  const seed = hashString(id);
  const bands = surfaceBands(spec);
  const heightField = new Float32Array(size * size);
  const roughnessField = new Float32Array(size * size);
  const palette = materialPalette(spec);
  const fallback = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  const colors = (palette.length >= 2 ? palette : [fallback, '#6E614B', '#A08F70']).map(hexToRgb);
  const baseRoughness = clamp01(readLayerNumber(spec.roughness, ['base'], 0.76));
  const roughnessVariation = clamp01(readLayerNumber(spec.roughness, ['variation'], 0.18));
  const colorAmplitude = clamp01(readLayerNumber(spec.colorVariation, ['amplitude', 'variation'], 0.18));
  const heightCorrelation = clamp01(readLayerNumber(spec.colorVariation, ['heightCorrelation'], 0.3));
  const colorGradient: ColorGradientSpec | undefined = spec.colorGradient;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const height = sampleSurface(u, v, bands, seed + 101);
      const roughNoise = sampleSurface(u, v, bands, seed + 7001);
      const colorNoise = sampleSurface(u, v, bands, seed + 15013);
      heightField[index] = height;
      roughnessField[index] = clamp01(baseRoughness + (roughNoise - 0.5) * roughnessVariation * 2);
      let color: [number, number, number];
      if (colorGradient) {
        // Evidence-derived spatial gradient (Plan 1.3 Workstream C) takes priority
        // over the noise-based palette blend below — it is a measured trend, not a guess.
        color = sampleColorGradient(colorGradient, u, v);
      } else {
        const paletteValue = clamp01(
          0.5 + (colorNoise - 0.5) * colorAmplitude * 2 + (height - 0.5) * heightCorrelation
        );
        color = mixPalette(colors, paletteValue);
      }
      writePixel(images.albedo.data, index * 4, color[0], color[1], color[2]);
    }
  }
  const normalStrength = Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35));
  const aoStrength = clamp01(readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35));
  for (let y = 0; y < size; y += 1) {
    const up = ((y - 1 + size) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const left = (x - 1 + size) % size;
      const right = (x + 1) % size;
      const index = y * size + x;
      const center = heightField[index];
      const dx = (heightField[y * size + right] - heightField[y * size + left]) * normalStrength * 6;
      const dy = (heightField[down + x] - heightField[up + x]) * normalStrength * 6;
      const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const normalX = -dx * inverseLength;
      const normalY = -dy * inverseLength;
      const normalZ = inverseLength;
      const neighborAverage = (
        heightField[y * size + left] + heightField[y * size + right]
        + heightField[up + x] + heightField[down + x]
      ) * 0.25;
      const cavity = Math.max(0, neighborAverage - center);
      const ao = clamp01(1 - aoStrength * (cavity * 12 + (1 - center) * 0.16));
      const offset = index * 4;
      const heightByte = center * 255;
      const roughnessByte = roughnessField[index] * 255;
      writePixel(images.height.data, offset, heightByte, heightByte, heightByte);
      writePixel(images.roughness.data, offset, roughnessByte, roughnessByte, roughnessByte);
      writePixel(
        images.normal.data, offset,
        (normalX * 0.5 + 0.5) * 255,
        (normalY * 0.5 + 0.5) * 255,
        (normalZ * 0.5 + 0.5) * 255,
      );
      writePixel(images.ao.data, offset, ao * 255, ao * 255, ao * 255);
    }
  }
  contexts.albedo.putImageData(images.albedo, 0, 0);
  contexts.roughness.putImageData(images.roughness, 0, 0);
  contexts.height.putImageData(images.height, 0, 0);
  contexts.normal.putImageData(images.normal, 0, 0);
  contexts.ao.putImageData(images.ao, 0, 0);
  return {
    albedo: createMapTexture(canvases.albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createMapTexture(canvases.roughness, THREE.NoColorSpace, spec, options),
    height: createMapTexture(canvases.height, THREE.NoColorSpace, spec, options),
    normal: createMapTexture(canvases.normal, THREE.NoColorSpace, spec, options),
    ao: createMapTexture(canvases.ao, THREE.NoColorSpace, spec, options),
    source: 'procedural',
  };
}

function createSculptMaterial(id: string, spec: SculptMaterialSpec, options: ProceduralModelOptions, denseComponent = false): THREE.MeshPhysicalMaterial {
  // A material that declares -- with evidence -- that its subject carries no texture
  // detail gets NO texture set. Synthesising one anyway is not a harmless default: the
  // branch below then forces color to white and roughness to 1 and reads both from the
  // generated maps, so the authored albedo and the reference-derived roughness are both
  // discarded, and the model gains mottling the reference does not have. Measured on the
  // tuxedo cat, whose black fur rendered as speckled grey-and-white from a palette that
  // only ever described two flat regions.
  const textureless = (spec.textureless as { declared?: boolean } | undefined)?.declared === true;
  const textures = textureless
    ? null
    : makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options);
  const material = new THREE.MeshPhysicalMaterial({
    color: textures ? 0xffffff : clampedAlbedoColor(spec),
    roughness: textures ? 1 : clamp01(readLayerNumber(spec.roughness, ['base'], 0.76)),
    metalness: clampPbrMetalness(readLayerNumber(spec.metalness, ['base'], 0.0)),
    clearcoat: clamp01(readLayerNumber(spec.clearcoat, ['base', 'amount'], 0)),
    clearcoatRoughness: clamp01(readLayerNumber(spec.clearcoatRoughness, ['base'], 0.25)),
    transmission: clamp01(readLayerNumber(spec.transmission, ['base', 'amount'], 0)),
    ior: clampPbrIor(readLayerNumber(spec.ior, ['base', 'value'], 1.5)),
    thickness: Math.max(0, readLayerNumber(spec.thickness, ['base', 'amount'], 0)),
    attenuationDistance: Math.max(0.001, readLayerNumber(spec.attenuationDistance, ['base', 'value'], Infinity)),
    attenuationColor: new THREE.Color(typeof spec.attenuationColor === 'string' ? spec.attenuationColor : '#ffffff'),
    sheen: clamp01(readLayerNumber(spec.sheen, ['base', 'amount'], 0)),
    sheenColor: new THREE.Color(typeof spec.sheenColor === 'string' ? spec.sheenColor : '#ffffff'),
    sheenRoughness: clamp01(readLayerNumber(spec.sheenRoughness, ['base'], 1.0)),
    iridescence: clamp01(readLayerNumber(spec.iridescence, ['base', 'amount'], 0)),
    iridescenceIOR: clampPbrIor(readLayerNumber(spec.iridescenceIOR, ['base', 'value'], 1.3)),
    anisotropy: clamp01(readLayerNumber(spec.anisotropy, ['base', 'amount'], 0)),
    anisotropyRotation: readLayerNumber(spec.anisotropy, ['rotation'], 0),
    specularIntensity: clampPbrF0(readLayerNumber(spec.specularF0 ?? spec.f0 ?? spec.specularIntensity, ['base', 'value'], 1.0)),
    specularColor: new THREE.Color(typeof spec.specularColor === 'string' ? spec.specularColor : '#ffffff'),
    emissive: new THREE.Color(typeof spec.emissive === 'string' ? spec.emissive : '#000000'),
    emissiveIntensity: Math.max(0, readLayerNumber(spec.emissiveIntensity, ['base'], 1.0)),
    opacity: clamp01(readLayerNumber(spec.opacity, ['base'], 1)),
    transparent: readLayerNumber(spec.transmission, ['base', 'amount'], 0) > 0 || readLayerNumber(spec.opacity, ['base'], 1) < 1,
    alphaTest: Math.max(0, readLayerNumber(spec.alpha, ['cutoff', 'alphaTest'], 0)),
    wireframe: options.wireframe ?? false,
    side: spec.doubleSided === true ? THREE.DoubleSide : THREE.FrontSide,
    flatShading: spec.flatShading === true,
  });
  if (textures) {
    material.map = textures.albedo;
    material.roughnessMap = textures.roughness;
    material.normalMap = textures.normal;
    material.normalScale.setScalar(Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35)));
    material.aoMap = textures.ao;
    material.aoMap.channel = 0;
    material.aoMapIntensity = readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35);
    const denseMesh = denseComponent || spec.denseMesh === true || spec.geometryDensity === 'dense' || spec.topologyClass === 'dense';
    const bumpScale = Math.max(0, readLayerNumber(spec.bump, ['amplitude', 'strength'], 0));
    const effectiveBumpScale = denseMesh ? Math.max(0.05, bumpScale) : bumpScale;
    if (effectiveBumpScale > 0) {
      material.bumpMap = textures.height;
      material.bumpScale = effectiveBumpScale;
    }
    const displacementScale = Math.max(0, readLayerNumber(spec.displacement, ['amplitude', 'strength'], 0));
    const effectiveDisplacementScale = denseMesh ? Math.max(0.005, displacementScale) : displacementScale;
    if (effectiveDisplacementScale > 0) {
      material.displacementMap = textures.height;
      material.displacementScale = effectiveDisplacementScale;
      material.displacementBias = -effectiveDisplacementScale * 0.5;
    }
  }
  material.envMapIntensity = readLayerNumber(spec, ['envMapIntensity'], 0.8);
  material.userData.sculptMaterial = spec;
  material.userData.proceduralMapsIndependent = true;
  material.userData.pbrConstraints = { albedoRange: [30, 240], binaryMetalness: true, f0Range: [0.02, 1], iorRange: [1, 2.5] };
  material.userData.pbrTextureSource = textures?.source ?? 'flat-fallback';
  material.userData.referencePbr = spec.referencePbr ?? null;
  material.userData.referenceMaterialId = spec.referenceMaterialId ?? spec.materialReference?.profileId ?? null;
  material.userData.materialEvidence = spec.materialEvidence ?? null;
  material.userData.validationViews = spec.materialReference?.validationViews ?? [];
  material.needsUpdate = true;
  return material;
}

type AttachmentEndpoint = {
  start: THREE.Vector3;
  midpoint: THREE.Vector3;
  quaternion: THREE.Quaternion;
  length: number;
  baseRadius: number;
  endRadius: number;
};

function readVector3(value: unknown, fallback: [number, number, number]): THREE.Vector3 {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment: unknown): AttachmentEndpoint | null {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment as Record<string, unknown>;
  const start = readVector3(record.localStart, [0, 0, 0]);
  const end = readVector3(record.localEnd, [0, 1, 0]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length <= 0.0001) return null;
  const direction = delta.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const baseRadius = Math.max(0.005, readNumber(record.baseRadius, 0.06));
  const endRadius = Math.max(0.003, readNumber(record.endRadius, baseRadius * 0.55));
  return {
    start,
    midpoint: delta.multiplyScalar(0.5),
    quaternion,
    length,
    baseRadius,
    endRadius,
  };
}

// Generated from ObjectSculptSpec target: Keyboard 65% and mouse desk set
// Sculpt build pass: optimization-pass
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createKeyboard65AndMouseDeskSetModel(options: ProceduralModelOptions = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = "Keyboard 65% and mouse desk set";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0}, "positionHint": [0.0, 0.0, 3.0], "note": "To be fitted against the reference (keyboard front-left 3/4, elevated); recorded after the first render."}, "approximationNotes": []};
  root.userData.materialPipeline = {"schemaVersion": 1, "status": "proceed", "registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "analysisArtifact": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-analysis-8b.json", "targetThreshold": 0.7, "unresolvedNotObservedMaterials": [], "regions": [{"componentId": "kb-keycaps", "regionId": "keycap-orange-top", "specMaterialId": "keycap-orange", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "kb-keycaps", "regionId": "keycap-cream-backslash", "specMaterialId": "keycap-cream", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "kb-keycaps", "regionId": "keycap-grey-top", "specMaterialId": "keycap-grey", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "kb-case", "regionId": "case-front-wall", "specMaterialId": "case-charcoal", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "mouse-shell", "regionId": "mouse-shell-left-cover", "specMaterialId": "mouse-cream", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "mouse-body", "regionId": "mouse-body-flank", "specMaterialId": "mouse-charcoal", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "mouse-side-button-rear", "regionId": "mouse-accent", "specMaterialId": "mouse-orange", "profileId": "plastic.matte", "status": "proceed"}, {"componentId": "mouse-wheel", "regionId": "wheel-tread", "specMaterialId": "wheel-rubber", "profileId": "rubber.matte", "status": "proceed"}], "controlledViewsRequired": ["albedo-unlit", "grazing", "neutral-studio", "reference-beauty"]};
  root.userData.materialReferenceRegistry = "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json";

  const materialMap: Record<string, THREE.Material> = {};
  materialMap["keycap-cream"] = createSculptMaterial(
    "keycap-cream",
    {"id": "keycap-cream", "name": "Keycap plastic, cream", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#EAE0CD", "color": "#EAE0CD", "albedo": {"dominant": "#EAE0CD", "secondary": ["#E3D8C2", "#F3EBDA"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#EAE0CD", "#E3D8C2", "#F3EBDA"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.55, "variation": 0.05, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "legend-ink-black", "kind": "decal", "description": "Black legends on cream caps (letters, stacked symbols).", "region": "keycap tops", "mask": "canvas-texture atlas cell per key", "color": "#151515", "evidenceRefs": ["zone:keyboard-left"]}, {"id": "dish-shading", "kind": "ao", "description": "Cavity darkening toward the dish centre-front.", "region": "keycap tops", "strength": 0.1, "evidenceRefs": ["zone:keyboard-left"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/01-keycap-cream-backslash.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.843, "estimatedFidelity": 0.843, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_albedo.png", "url": "analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_roughness.png", "url": "analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_height.png", "url": "analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_normal.png", "url": "analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_ao.png", "url": "analisi/material-evidence-8b/pbr-01-keycap-cream-backslash/keycap-cream_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 70, "sourceHeight": 150, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 91, "width": 70, "height": 59}, "mask": {"backgroundColor": "#F0E3D3", "backgroundNoise": 139.864, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2624}, "mapStats": {"valueRange": 0.2164, "heightP90Gradient": 0.01927, "roughnessBase": 0.69, "roughnessVariation": 0.05, "normalStrength": 0.179, "blurRadius": 10}, "palette": ["#AC876A", "#BFA68F", "#BB9D82", "#CBBBA7", "#B49175"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "kb-keycaps", "regionId": "keycap-cream-backslash", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/01-keycap-cream-backslash.png", "bbox": {"x": 2385, "y": 920, "width": 70, "height": 150}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0013}, "observations": ["chromatic base-colour response", "strong image-space gradient; verify it is material pattern, not lighting", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "kb-keycaps", "regionId": "keycap-cream-backslash", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.843, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.843, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "painted-metal", "recipe": {"metalness": 0.0, "roughness": 0.5, "clearcoat": 1.0, "clearcoatRoughness": 0.05, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 1.0, "anisotropy": 0.0, "procedural": "flat-clearcoat"}, "palette": ["#EEE4D6", "#ECE2D3", "#C4AB93", "#B39378", "#A8856A"], "paletteHueRisk": [], "gradientAxis": "vertical", "stats": {"meanLum": 182.3, "meanSaturation": 0.242, "gradientStrength": 0.349, "mottle": 0.005, "streakRatio": 0.66, "hueSpread": 0.0, "specularFraction": 0.172}}},
    options
  );
  materialMap["keycap-grey"] = createSculptMaterial(
    "keycap-grey",
    {"id": "keycap-grey", "name": "Keycap plastic, grey", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#5E6066", "color": "#5E6066", "albedo": {"dominant": "#5E6066", "secondary": ["#54565B", "#6A6C72"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#5E6066", "#54565B", "#6A6C72"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.05, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "legend-ink-white", "kind": "decal", "description": "White legends on grey caps.", "region": "keycap tops", "mask": "canvas-texture atlas cell per key", "color": "#F4F4F2", "evidenceRefs": ["zone:keyboard-left"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/02-keycap-grey-top.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.706, "estimatedFidelity": 0.706, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_albedo.png", "url": "analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_roughness.png", "url": "analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_height.png", "url": "analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_normal.png", "url": "analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_ao.png", "url": "analisi/material-evidence-8b/pbr-02-keycap-grey-top/keycap-grey_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 45, "sourceHeight": 50, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 45, "height": 50}, "mask": {"backgroundColor": "#78797D", "backgroundNoise": 3.742, "transparentPixelFraction": 0.0, "foregroundCoverage": 1.0}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.01795, "roughnessBase": 0.693, "roughnessVariation": 0.05, "normalStrength": 0.177, "blurRadius": 10}, "palette": ["#75767A", "#78797D", "#77787C", "#797A7E", "#7A7B7F"]}, "warnings": ["foreground mask is tiny; material extraction is likely unreliable", "image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak", "single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "kb-keycaps", "regionId": "keycap-grey-top", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/02-keycap-grey-top.png", "bbox": {"x": 460, "y": 925, "width": 45, "height": 50}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}, "observations": ["near-neutral colour response", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "kb-keycaps", "regionId": "keycap-grey-top", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.706, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.706, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "plastic", "recipe": {"metalness": 0.05, "roughness": 0.6, "clearcoat": 0.2, "clearcoatRoughness": 0.3, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 0.7, "anisotropy": 0.0, "procedural": "flat-clearcoat"}, "palette": ["#7A7B7F", "#797A7E", "#77787C", "#76777B", "#747579"], "paletteHueRisk": [], "gradientAxis": "horizontal", "stats": {"meanLum": 120.8, "meanSaturation": 0.041, "gradientStrength": 0.023, "mottle": 0.001, "streakRatio": 0.91, "hueSpread": 0.0, "specularFraction": 0.0}}},
    options
  );
  materialMap["keycap-orange"] = createSculptMaterial(
    "keycap-orange",
    {"id": "keycap-orange", "name": "Keycap plastic, orange", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#F27A2C", "color": "#F27A2C", "albedo": {"dominant": "#F27A2C", "secondary": ["#E0702A", "#FA8D45"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#F27A2C", "#E0702A", "#FA8D45"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.05, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "legend-ink-black-orange", "kind": "decal", "description": "Black legends on Esc/Enter.", "region": "keycap tops", "mask": "canvas-texture atlas cell per key", "color": "#151515", "evidenceRefs": ["zone:keyboard-left"]}, {"id": "homing-bar-ink", "kind": "decal", "description": "Dark homing bar on the spacebar.", "region": "spacebar top", "mask": "canvas-texture atlas cell per key", "color": "#1A1A1A", "evidenceRefs": ["zone:keyboard-left"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/00-keycap-orange-top.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.722, "estimatedFidelity": 0.722, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_albedo.png", "url": "analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_roughness.png", "url": "analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_height.png", "url": "analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_normal.png", "url": "analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_ao.png", "url": "analisi/material-evidence-8b/pbr-00-keycap-orange-top/keycap-orange_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 200, "sourceHeight": 40, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 200, "height": 40}, "mask": {"backgroundColor": "#FE944E", "backgroundNoise": 19.416, "transparentPixelFraction": 0.0, "foregroundCoverage": 1.0}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.01575, "roughnessBase": 0.698, "roughnessVariation": 0.05, "normalStrength": 0.175, "blurRadius": 10}, "palette": ["#FE944D", "#FE9249", "#FE9852", "#FE8E44", "#FE9B58"]}, "warnings": ["image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak", "single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "kb-keycaps", "regionId": "keycap-orange-top", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/00-keycap-orange-top.png", "bbox": {"x": 750, "y": 1160, "width": 200, "height": 40}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.001}, "observations": ["chromatic base-colour response", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "kb-keycaps", "regionId": "keycap-orange-top", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.722, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.722, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "painted-metal", "recipe": {"metalness": 0.0, "roughness": 0.5, "clearcoat": 1.0, "clearcoatRoughness": 0.05, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 1.0, "anisotropy": 0.0, "procedural": "flat-clearcoat"}, "palette": ["#FD8E45", "#FE9148", "#FE944D", "#FE9751", "#FE9A56"], "paletteHueRisk": [], "gradientAxis": "vertical", "stats": {"meanLum": 172.3, "meanSaturation": 0.695, "gradientStrength": 0.034, "mottle": 0.002, "streakRatio": 1.57, "hueSpread": 0.0, "specularFraction": 0.0}}},
    options
  );
  materialMap["case-charcoal"] = createSculptMaterial(
    "case-charcoal",
    {"id": "case-charcoal", "name": "Case plastic, charcoal", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#232427", "color": "#232427", "albedo": {"dominant": "#232427", "secondary": ["#1E1F22", "#2E2F33"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#232427", "#1E1F22", "#2E2F33"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.45, "variation": 0.06, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "rim-edge-gloss", "kind": "gloss", "description": "Lower roughness along the chamfered rim edge (bright line).", "region": "rim chamfer", "roughness": 0.25, "evidenceRefs": ["zone:case-front-edge"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/03-case-front-wall.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.716, "estimatedFidelity": 0.716, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_albedo.png", "url": "analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_roughness.png", "url": "analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_height.png", "url": "analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_normal.png", "url": "analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_ao.png", "url": "analisi/material-evidence-8b/pbr-03-case-front-wall/case-charcoal_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 150, "sourceHeight": 20, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 150, "height": 20}, "mask": {"backgroundColor": "#292A2C", "backgroundNoise": 14.457, "transparentPixelFraction": 0.0, "foregroundCoverage": 1.0}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.02412, "roughnessBase": 0.709, "roughnessVariation": 0.05, "normalStrength": 0.185, "blurRadius": 10}, "palette": ["#292A2C", "#262829", "#2C2D2F", "#222425", "#2F3132"]}, "warnings": ["foreground mask is tiny; material extraction is likely unreliable", "image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak", "single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "kb-case", "regionId": "case-front-wall", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/03-case-front-wall.png", "bbox": {"x": 850, "y": 1390, "width": 150, "height": 20}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0004}, "observations": ["near-neutral colour response", "directional surface frequency", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "kb-case", "regionId": "case-front-wall", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.716, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.716, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "worn-composite", "recipe": {"metalness": 0.0, "roughness": 0.9, "clearcoat": 0.0, "clearcoatRoughness": 0.0, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 0.5, "anisotropy": 0.0, "procedural": "mottle"}, "palette": ["#232426", "#252728", "#27292A", "#2B2D2F", "#2D2F30"], "paletteHueRisk": [], "gradientAxis": "horizontal", "stats": {"meanLum": 41.7, "meanSaturation": 0.075, "gradientStrength": 0.041, "mottle": 0.002, "streakRatio": 2.73, "hueSpread": 0.0, "specularFraction": 0.0}}},
    options
  );
  materialMap["plate-dark"] = createSculptMaterial(
    "plate-dark",
    {"id": "plate-dark", "name": "Plate, near black", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#141416", "color": "#141416", "albedo": {"dominant": "#141416", "secondary": ["#101012"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#141416", "#101012"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.6, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "qualityTier": "utility"},
    options
  );
  materialMap["mouse-cream"] = createSculptMaterial(
    "mouse-cream",
    {"id": "mouse-cream", "name": "Mouse shell plastic, cream", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#EAE0CD", "color": "#EAE0CD", "albedo": {"dominant": "#EAE0CD", "secondary": ["#DED4C2", "#F4ECDE"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#EAE0CD", "#DED4C2", "#F4ECDE"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.05, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "button-seam-ao", "kind": "ao", "description": "Dark AO line along the button split and shell seam.", "region": "shell edges", "strength": 0.25, "evidenceRefs": ["zone:mouse"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/04-mouse-shell-left-cover.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_albedo.png", "url": "analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_roughness.png", "url": "analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_height.png", "url": "analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_normal.png", "url": "analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_ao.png", "url": "analisi/material-evidence-8b/pbr-04-mouse-shell-left-cover/mouse-cream_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 85, "sourceHeight": 190, "mapSize": 512, "cropBBoxPixels": {"x": 31, "y": 109, "width": 54, "height": 81}, "mask": {"backgroundColor": "#FBF3E5", "backgroundNoise": 27.477, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.1072}, "mapStats": {"valueRange": 0.5517, "heightP90Gradient": 0.06289, "roughnessBase": 0.682, "roughnessVariation": 0.116, "normalStrength": 0.23, "blurRadius": 10}, "palette": ["#6F6E6D", "#676666", "#D3C4B1", "#36312C", "#A99987"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "materialEvidence": {"componentId": "mouse-shell", "regionId": "mouse-shell-left-cover", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/04-mouse-shell-left-cover.png", "bbox": {"x": 2890, "y": 1180, "width": 85, "height": 190}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0019}, "observations": ["near-neutral colour response", "strong image-space gradient; verify it is material pattern, not lighting", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "mouse-shell", "regionId": "mouse-shell-left-cover", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.86, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.86, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "brushed-steel", "recipe": {"metalness": 1.0, "roughness": 0.35, "clearcoat": 0.0, "clearcoatRoughness": 0.0, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 1.0, "anisotropy": 1.0, "procedural": "brushed"}, "palette": ["#F9F1E3", "#EFE6D7", "#C9C1B5", "#A39D95", "#7E7B76"], "paletteHueRisk": [], "gradientAxis": "horizontal", "stats": {"meanLum": 192.1, "meanSaturation": 0.087, "gradientStrength": 0.465, "mottle": 0.02, "streakRatio": 1.01, "hueSpread": 0.002, "specularFraction": 0.455}}},
    options
  );
  materialMap["mouse-charcoal"] = createSculptMaterial(
    "mouse-charcoal",
    {"id": "mouse-charcoal", "name": "Mouse body plastic, charcoal", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#46474B", "color": "#46474B", "albedo": {"dominant": "#46474B", "secondary": ["#2D2E32", "#4A4B4F"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#46474B", "#2D2E32", "#4A4B4F"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.6, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "port-cavity-ao", "kind": "ao", "description": "Darkened USB-C cavity and channel slot.", "region": "front face port, wheel slot", "strength": 0.5, "evidenceRefs": ["zone:mouse"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/05-mouse-body-flank.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.716, "estimatedFidelity": 0.716, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_albedo.png", "url": "analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_roughness.png", "url": "analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_height.png", "url": "analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_normal.png", "url": "analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_ao.png", "url": "analisi/material-evidence-8b/pbr-05-mouse-body-flank/mouse-charcoal_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 100, "sourceHeight": 70, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 100, "height": 70}, "mask": {"backgroundColor": "#565656", "backgroundNoise": 15.588, "transparentPixelFraction": 0.0, "foregroundCoverage": 1.0}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.08801, "roughnessBase": 0.798, "roughnessVariation": 0.156, "normalStrength": 0.259, "blurRadius": 10}, "palette": ["#525252", "#555555", "#585858", "#4D4D4D", "#5B5B5B"]}, "warnings": ["foreground mask is tiny; material extraction is likely unreliable", "image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak", "single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "mouse-body", "regionId": "mouse-body-flank", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/05-mouse-body-flank.png", "bbox": {"x": 3420, "y": 1350, "width": 100, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0008}, "observations": ["near-neutral colour response", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "mouse-body", "regionId": "mouse-body-flank", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.716, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.716, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "worn-composite", "recipe": {"metalness": 0.0, "roughness": 0.9, "clearcoat": 0.0, "clearcoatRoughness": 0.0, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 0.5, "anisotropy": 0.0, "procedural": "mottle"}, "palette": ["#5A5A59", "#575656", "#545454", "#515151", "#4E4E4E"], "paletteHueRisk": [], "gradientAxis": "horizontal", "stats": {"meanLum": 84.3, "meanSaturation": 0.008, "gradientStrength": 0.047, "mottle": 0.008, "streakRatio": 0.97, "hueSpread": 0.0, "specularFraction": 0.0}}},
    options
  );
  materialMap["mouse-orange"] = createSculptMaterial(
    "mouse-orange",
    {"id": "mouse-orange", "name": "Mouse accent plastic, orange", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#F07F35", "color": "#F07F35", "albedo": {"dominant": "#F07F35", "secondary": ["#E0702A", "#FA8D45"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#F07F35", "#E0702A", "#FA8D45"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.05, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "button-edge-highlight", "kind": "gloss", "description": "Slightly glossier top edges of the side/DPI buttons.", "region": "button edges", "roughness": 0.35, "evidenceRefs": ["zone:mouse"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/06-mouse-accent.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.714, "estimatedFidelity": 0.714, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_albedo.png", "url": "analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_roughness.png", "url": "analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_height.png", "url": "analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_normal.png", "url": "analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_ao.png", "url": "analisi/material-evidence-8b/pbr-06-mouse-accent/mouse-orange_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 40, "sourceHeight": 25, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 40, "height": 25}, "mask": {"backgroundColor": "#F68848", "backgroundNoise": 14.213, "transparentPixelFraction": 0.0, "foregroundCoverage": 1.0}, "mapStats": {"valueRange": 0.08, "heightP90Gradient": 0.01473, "roughnessBase": 0.691, "roughnessVariation": 0.05, "normalStrength": 0.174, "blurRadius": 10}, "palette": ["#F88A4A", "#F68441", "#F88846", "#F5813D", "#F98D4D"]}, "warnings": ["image is not clearly isolated from background; using most pixels as material evidence", "object/background separation is weak", "single-image inverse rendering cannot prove true physical PBR; confidence is capped", "low value range weakens height/roughness inference"]}, "materialEvidence": {"componentId": "mouse-side-button-rear", "regionId": "mouse-accent", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/06-mouse-accent.png", "bbox": {"x": 3565, "y": 1170, "width": 40, "height": 25}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0001}, "observations": ["chromatic base-colour response", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "mouse-side-button-rear", "regionId": "mouse-accent", "materialId": null, "family": "plastic", "subtype": "generic-polymer", "finish": "matte", "aliases": [], "confidence": 0.714, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "plastic.matte", "method": "family-subtype-finish", "confidence": 0.714, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap"], "optionalMaps": ["normalMap", "aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing"]}, "referenceMaterialId": "plastic.matte", "materialFamily": "plastic", "materialSubtype": "generic-polymer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "painted-metal", "recipe": {"metalness": 0.0, "roughness": 0.5, "clearcoat": 1.0, "clearcoatRoughness": 0.05, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 1.0, "anisotropy": 0.0, "procedural": "flat-clearcoat"}, "palette": ["#F88D4E", "#F88949", "#F78745", "#F58340", "#F37F3B"], "paletteHueRisk": [], "gradientAxis": "vertical", "stats": {"meanLum": 161.1, "meanSaturation": 0.721, "gradientStrength": 0.047, "mottle": 0.001, "streakRatio": 1.2, "hueSpread": 0.0, "specularFraction": 0.0}}},
    options
  );
  materialMap["wheel-rubber"] = createSculptMaterial(
    "wheel-rubber",
    {"id": "wheel-rubber", "name": "Scroll wheel rubber, orange", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#E8722A", "color": "#E8722A", "albedo": {"dominant": "#E8722A", "secondary": ["#D96A25", "#FA8D45"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#E8722A", "#D96A25", "#FA8D45"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.75, "variation": 0.1, "map": "independent-procedural-field", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "tread-knurl-normal", "kind": "normal", "description": "Knurled lug relief on the tread (geometry + normal).", "region": "wheel tread", "strength": 0.4, "evidenceRefs": ["zone:mouse"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1, 1], "anisotropy": 8, "texelDensityIntent": "constant object-scale grain; never stretched with key width"}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.02, "role": "broad value drift across a part"}, {"id": "meso", "frequency": 40.0, "amplitude": 0.03, "role": "moulded stipple / PBT grain visible at grazing light"}, {"id": "micro", "frequency": 180.0, "amplitude": 0.015, "role": "highlight breakup"}], "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.08, "scale": 40.0, "space": "tangent"}, "bump": {"pattern": "stipple", "amplitude": 0.0005, "scale": 40.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "referencePbr": {"version": "1.0", "sourceImage": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/07-wheel-tread.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_albedo.png", "url": "analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_roughness.png", "url": "analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_height.png", "url": "analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_normal.png", "url": "analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_ao.png", "url": "analisi/material-evidence-8b/pbr-07-wheel-tread/wheel-rubber_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 35, "sourceHeight": 70, "mapSize": 512, "cropBBoxPixels": {"x": 0, "y": 0, "width": 35, "height": 70}, "mask": {"backgroundColor": "#EC7146", "backgroundNoise": 113.428, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7971}, "mapStats": {"valueRange": 0.3384, "heightP90Gradient": 0.07346, "roughnessBase": 0.692, "roughnessVariation": 0.13, "normalStrength": 0.242, "blurRadius": 10}, "palette": ["#FC8A44", "#F67C35", "#D4581B", "#FD944E", "#291C18"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "materialEvidence": {"componentId": "mouse-wheel", "regionId": "wheel-tread", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/07-wheel-tread.png", "bbox": {"x": 3080, "y": 1190, "width": 35, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}, "observations": ["chromatic base-colour response", "strong image-space gradient; verify it is material pattern, not lighting", "single-image PBR inference requires controlled render validation"], "hypothesis": {"componentId": "mouse-wheel", "regionId": "wheel-tread", "materialId": null, "family": "rubber", "subtype": "generic-elastomer", "finish": "matte", "aliases": [], "confidence": 0.86, "source": "vision"}, "alternatives": []}, "materialReference": {"registry": "/Users/dusi/Library/Application Support/Claude/local-agent-mode-sessions/68bf95d0-aceb-43ed-b95d-0a542186de4e/842830b0-d925-46f6-abca-fd70a8321a4b/rpm/plugin_01MYc7yCehdKyVqRW9remnjb/skills/img2threejs/docs/materials/material-reference.json", "profileId": "rubber.matte", "method": "family-subtype-finish", "confidence": 0.86, "sourceRefs": ["three.mesh-standard", "adobe.pbr-guide-1", "google.filament-pbr", "mit.material-recognition"], "requiredMaps": ["map", "roughnessMap", "normalMap"], "optionalMaps": ["aoMap"], "validationViews": ["albedo-unlit", "neutral-studio", "grazing", "reference-beauty"]}, "referenceMaterialId": "rubber.matte", "materialFamily": "rubber", "materialSubtype": "generic-elastomer", "materialFinish": "matte", "textureAnalysis": {"finishClass": "painted-metal", "recipe": {"metalness": 0.0, "roughness": 0.5, "clearcoat": 1.0, "clearcoatRoughness": 0.05, "transmission": 0.0, "ior": 1.5, "envMapIntensity": 1.0, "anisotropy": 0.0, "procedural": "flat-clearcoat"}, "palette": ["#F98844", "#FA8943", "#D6763F", "#A55F37", "#74452B"], "paletteHueRisk": [], "gradientAxis": "vertical", "stats": {"meanLum": 133.2, "meanSaturation": 0.61, "gradientStrength": 0.328, "mottle": 0.021, "streakRatio": 0.93, "hueSpread": 0.021, "specularFraction": 0.0}}},
    options
  );
  materialMap["mouse-led"] = createSculptMaterial(
    "mouse-led",
    {"id": "mouse-led", "name": "LED lens", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#E6E7E9", "color": "#E6E7E9", "albedo": {"dominant": "#E6E7E9", "secondary": ["#E6E7E9"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#E6E7E9"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.3, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "glow", "kind": "emissive", "description": "Faint cool-white glow of the indicator.", "region": "LED pill", "emissive": "#E6E7E9", "emissiveIntensity": 0.35, "evidenceRefs": ["zone:mouse"]}], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "emissive": {"color": "#E6E7E9", "intensity": 0.35}, "qualityTier": "utility"},
    options
  );
  materialMap["feet-rubber"] = createSculptMaterial(
    "feet-rubber",
    {"id": "feet-rubber", "name": "Rubber feet", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#111111", "color": "#111111", "albedo": {"dominant": "#111111", "secondary": ["#111111"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#111111"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.9, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "qualityTier": "utility"},
    options
  );
  materialMap["container-hidden"] = createSculptMaterial(
    "container-hidden",
    {"id": "container-hidden", "name": "Hidden container", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#FFFFFF", "color": "#FFFFFF", "albedo": {"dominant": "#FFFFFF", "secondary": ["#FFFFFF"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#FFFFFF"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 1.0, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "qualityTier": "utility", "opacity": 0.0, "transparent": true},
    options
  );
  materialMap["pcb-black"] = createSculptMaterial(
    "pcb-black",
    {"id": "pcb-black", "name": "PCB solder mask, black (canvas print with pads and silkscreen)", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#17181A", "color": "#17181A", "albedo": {"dominant": "#17181A", "secondary": ["#17181A"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#17181A"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.42, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["pcb-gold"] = createSculptMaterial(
    "pcb-gold",
    {"id": "pcb-gold", "name": "ENIG gold pads", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#C9A24B", "color": "#C9A24B", "albedo": {"dominant": "#C9A24B", "secondary": ["#C9A24B"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#C9A24B"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.3, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 1.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["metal-steel"] = createSculptMaterial(
    "metal-steel",
    {"id": "metal-steel", "name": "Steel (screws, connector shells, axle)", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#B9BCC0", "color": "#B9BCC0", "albedo": {"dominant": "#B9BCC0", "secondary": ["#B9BCC0"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#B9BCC0"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.35, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 1.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["metal-dark"] = createSculptMaterial(
    "metal-dark",
    {"id": "metal-dark", "name": "Dark plated steel", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#4A4D52", "color": "#4A4D52", "albedo": {"dominant": "#4A4D52", "secondary": ["#4A4D52"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#4A4D52"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.45, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.9, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["foam-poron"] = createSculptMaterial(
    "foam-poron",
    {"id": "foam-poron", "name": "Poron foam, grey", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#5C5F64", "color": "#5C5F64", "albedo": {"dominant": "#5C5F64", "secondary": ["#5C5F64"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#5C5F64"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.95, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["foam-ixpe"] = createSculptMaterial(
    "foam-ixpe",
    {"id": "foam-ixpe", "name": "IXPE foam, white", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#ECEBE6", "color": "#ECEBE6", "albedo": {"dominant": "#ECEBE6", "secondary": ["#ECEBE6"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#ECEBE6"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.9, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["foam-bottom"] = createSculptMaterial(
    "foam-bottom",
    {"id": "foam-bottom", "name": "Case foam, dark", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#2A2B2E", "color": "#2A2B2E", "albedo": {"dominant": "#2A2B2E", "secondary": ["#2A2B2E"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#2A2B2E"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.95, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["silicone-gasket"] = createSculptMaterial(
    "silicone-gasket",
    {"id": "silicone-gasket", "name": "Poron gasket strip", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#3A3C40", "color": "#3A3C40", "albedo": {"dominant": "#3A3C40", "secondary": ["#3A3C40"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#3A3C40"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.9, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["battery-pouch"] = createSculptMaterial(
    "battery-pouch",
    {"id": "battery-pouch", "name": "Li-Po pouch, aluminium laminate", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#AEB3B8", "color": "#AEB3B8", "albedo": {"dominant": "#AEB3B8", "secondary": ["#AEB3B8"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#AEB3B8"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.38, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.85, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["battery-tape"] = createSculptMaterial(
    "battery-tape",
    {"id": "battery-tape", "name": "Li-Po cell wrapped in black tape", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#24262A", "color": "#24262A", "albedo": {"dominant": "#24262A", "secondary": ["#24262A"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#24262A"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.55, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["wire-red"] = createSculptMaterial(
    "wire-red",
    {"id": "wire-red", "name": "Red insulated lead", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#B3261E", "color": "#B3261E", "albedo": {"dominant": "#B3261E", "secondary": ["#B3261E"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#B3261E"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["wire-black"] = createSculptMaterial(
    "wire-black",
    {"id": "wire-black", "name": "Black insulated lead", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#151515", "color": "#151515", "albedo": {"dominant": "#151515", "secondary": ["#151515"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#151515"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["fpc-amber"] = createSculptMaterial(
    "fpc-amber",
    {"id": "fpc-amber", "name": "Flexible flat cable (polyimide)", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#C98A2B", "color": "#C98A2B", "albedo": {"dominant": "#C98A2B", "secondary": ["#C98A2B"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#C98A2B"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.35, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["switch-top"] = createSculptMaterial(
    "switch-top",
    {"id": "switch-top", "name": "Switch top housing, milky", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#E9E5DA", "color": "#E9E5DA", "albedo": {"dominant": "#E9E5DA", "secondary": ["#E9E5DA"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#E9E5DA"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.4, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["switch-bottom"] = createSculptMaterial(
    "switch-bottom",
    {"id": "switch-bottom", "name": "Switch bottom housing / switch bodies, black", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#202124", "color": "#202124", "albedo": {"dominant": "#202124", "secondary": ["#202124"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#202124"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.45, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["switch-stem"] = createSculptMaterial(
    "switch-stem",
    {"id": "switch-stem", "name": "Switch stem, orange POM", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#F07F35", "color": "#F07F35", "albedo": {"dominant": "#F07F35", "secondary": ["#F07F35"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#F07F35"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.42, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["switch-spring"] = createSculptMaterial(
    "switch-spring",
    {"id": "switch-spring", "name": "Spring steel", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#C8CBCF", "color": "#C8CBCF", "albedo": {"dominant": "#C8CBCF", "secondary": ["#C8CBCF"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#C8CBCF"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.3, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 1.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["switch-leaf"] = createSculptMaterial(
    "switch-leaf",
    {"id": "switch-leaf", "name": "Copper contact leaves and pins", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#C58A4A", "color": "#C58A4A", "albedo": {"dominant": "#C58A4A", "secondary": ["#C58A4A"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#C58A4A"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.3, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 1.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["stab-housing"] = createSculptMaterial(
    "stab-housing",
    {"id": "stab-housing", "name": "Stabilizer housing, black", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#1E1F21", "color": "#1E1F21", "albedo": {"dominant": "#1E1F21", "secondary": ["#1E1F21"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#1E1F21"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.45, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["stab-wire"] = createSculptMaterial(
    "stab-wire",
    {"id": "stab-wire", "name": "Gold-plated stabilizer wire", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#C9A24B", "color": "#C9A24B", "albedo": {"dominant": "#C9A24B", "secondary": ["#C9A24B"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#C9A24B"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.28, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 1.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["ic-black"] = createSculptMaterial(
    "ic-black",
    {"id": "ic-black", "name": "IC packages, black epoxy", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#141416", "color": "#141416", "albedo": {"dominant": "#141416", "secondary": ["#141416"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#141416"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["clear-lens"] = createSculptMaterial(
    "clear-lens",
    {"id": "clear-lens", "name": "Clear polycarbonate (lens, light pipe)", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#DDE6EA", "color": "#DDE6EA", "albedo": {"dominant": "#DDE6EA", "secondary": ["#DDE6EA"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#DDE6EA"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.08, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility", "opacity": 0.55},
    options
  );
  materialMap["ptfe-white"] = createSculptMaterial(
    "ptfe-white",
    {"id": "ptfe-white", "name": "PTFE skates, white", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#F3F2EE", "color": "#F3F2EE", "albedo": {"dominant": "#F3F2EE", "secondary": ["#F3F2EE"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#F3F2EE"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.32, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["rubber-black"] = createSculptMaterial(
    "rubber-black",
    {"id": "rubber-black", "name": "Black rubber", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#151515", "color": "#151515", "albedo": {"dominant": "#151515", "secondary": ["#151515"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#151515"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.85, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );
  materialMap["connector-white"] = createSculptMaterial(
    "connector-white",
    {"id": "connector-white", "name": "White nylon connector", "type": "standard", "shaderModel": "MeshStandardMaterial", "baseColor": "#E8E6DF", "color": "#E8E6DF", "albedo": {"dominant": "#E8E6DF", "secondary": ["#E8E6DF"], "samplingNotes": "De-lit estimate from the material-evidence crop (lit palette is brighter on the key-lit tops)."}, "colorVariation": {"palette": ["#E8E6DF"], "pattern": "subtle value drift", "amplitude": 0.03, "heightCorrelation": 0.0}, "roughness": {"base": 0.55, "variation": 0.0, "map": "uniform", "localResponse": "slightly lower roughness on worn tops/edges"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken gaps between caps, seams and the port/slot cavities"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [], "shaderNotes": ["Dielectric satin plastic: metalness 0, no clearcoat unless noted."], "notes": "", "textureless": {"declared": true, "evidence": ["research:keyboard-teardowns / research:mouse-teardowns: hidden internal part, never visible in the reference image", "uniform industrial finish (solder mask, foam, steel, moulded ABS/POM) carried by colour, roughness and metalness only"]}, "qualityTier": "utility"},
    options
  );

  const nodes: Record<string, THREE.Object3D> = { root };
  const meshes: Record<string, THREE.Mesh> = {};
  const sockets: Record<string, THREE.Object3D> = {};
  const colliders: Record<string, unknown> = {};
  const destructionGroups: Record<string, THREE.Object3D[]> = {};

  const endpoint_root_0 = makeAttachmentEndpoint(null);
  const node_root_0 = new THREE.Group();
  node_root_0.name = "Desk set root__pivot";
  node_root_0.scale.set(1, 1, 1);
  if (endpoint_root_0) {
    node_root_0.position.copy(endpoint_root_0.start);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_root_0.position.set(0.0, 0.0, 0.0);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_root_0.userData.sculptComponent = {"id": "root", "name": "Desk set root", "level": "macro", "role": "assembly-root", "importance": 1.0, "confidence": 0.8, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Invisible container node that only groups the two independent products; it has no visible surface.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 4.2, "height": 0.45, "depth": 1.3, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keyboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-mount", "localPosition": [2.3068, 0.0, -0.2826], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "container-hidden", "materialLayers": ["container-hidden"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(255, 255, 255, 1.0)", "secondaryAlbedo": "rgba(255, 255, 255, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_root_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keyboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-mount", "localPosition": [2.3068, 0.0, -0.2826], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["root"] ?? root).add(node_root_0);
  nodes["root"] = node_root_0;
  const mesh_root_0Geometry = endpoint_root_0
    ? new THREE.CylinderGeometry(endpoint_root_0.endRadius, endpoint_root_0.baseRadius, endpoint_root_0.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_root_0) {
    mesh_root_0Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_root_0 = new THREE.Mesh(
    mesh_root_0Geometry,
    materialMap["container-hidden"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_root_0.name = "Desk set root";
  if (endpoint_root_0) {
    mesh_root_0.position.copy(endpoint_root_0.midpoint);
    mesh_root_0.quaternion.copy(endpoint_root_0.quaternion);
  }
  mesh_root_0.castShadow = options.castShadow ?? true;
  mesh_root_0.receiveShadow = options.receiveShadow ?? true;
  mesh_root_0.userData.sculptComponent = {"id": "root", "name": "Desk set root", "level": "macro", "role": "assembly-root", "importance": 1.0, "confidence": 0.8, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Invisible container node that only groups the two independent products; it has no visible surface.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 4.2, "height": 0.45, "depth": 1.3, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keyboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-mount", "localPosition": [2.3068, 0.0, -0.2826], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "container-hidden", "materialLayers": ["container-hidden"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(255, 255, 255, 1.0)", "secondaryAlbedo": "rgba(255, 255, 255, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_root_0.add(mesh_root_0);
  meshes["root"] = mesh_root_0;
  colliders["root"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_root_0);
  const socket_root_keyboard_mount_0 = new THREE.Object3D();
  socket_root_keyboard_mount_0.name = "keyboard-mount";
  socket_root_keyboard_mount_0.position.set(0.0, 0.0, 0.0);
  socket_root_keyboard_mount_0.rotation.set(0, 0, 0);
  socket_root_keyboard_mount_0.userData.socket = {"id": "keyboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_root_0.add(socket_root_keyboard_mount_0);
  sockets["root:keyboard-mount"] = socket_root_keyboard_mount_0;
  const socket_root_mouse_mount_1 = new THREE.Object3D();
  socket_root_mouse_mount_1.name = "mouse-mount";
  socket_root_mouse_mount_1.position.set(2.3068, 0.0, -0.2826);
  socket_root_mouse_mount_1.rotation.set(0, 0, 0);
  socket_root_mouse_mount_1.userData.socket = {"id": "mouse-mount", "localPosition": [2.3068, 0.0, -0.2826], "normal": [0, 1, 0]};
  node_root_0.add(socket_root_mouse_mount_1);
  sockets["root:mouse-mount"] = socket_root_mouse_mount_1;

  const endpoint_kb_case_1 = makeAttachmentEndpoint(null);
  const node_kb_case_1 = new THREE.Group();
  node_kb_case_1.name = "Keyboard case tray__pivot";
  node_kb_case_1.scale.set(1, 1, 1);
  if (endpoint_kb_case_1) {
    node_kb_case_1.position.copy(endpoint_kb_case_1.start);
    node_kb_case_1.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_case_1.position.set(0.0, 0.012, 0.0);
    node_kb_case_1.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_case_1.userData.sculptComponent = {"id": "kb-case", "name": "Keyboard case tray", "level": "macro", "role": "body", "importance": 0.95, "confidence": 0.85, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Rigid tray with flat walls, flat top rim and rounded vertical corners seen on the front-left and front-right corners.", "geometryDescriptor": {"topologyIntent": "rounded-rectangle tray: outer wall extruded from a rounded rect, inner well cut", "edgeTreatment": {"type": "chamfer", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tray": {"keyFieldWidth": 3.048, "keyFieldDepth": 0.9525, "keyGap": 0.0105, "bezel": 0.07, "caseHeight": 0.19, "caseCornerRadius": 0.06, "rimChamfer": 0.006, "plateTopY": 0.135, "keycapBottomY": 0.18, "feetHeight": 0.012, "keycapTopInsetPerSide": 0.02, "keycapCornerRadius": 0.016, "dishDepth": 0.006, "splitSeamY": 0.08, "splitSeamWidth": 0.004, "caseWidth": 3.188, "caseDepth": 1.0925}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "keyboard-mount", "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactType": "rests-on-ground", "embedDepth": 0.001, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.188, "height": 0.19, "depth": 1.0925, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0.012, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "keyboard-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "plate-mount", "localPosition": [0, 0.135, 0], "normal": [0, 1, 0]}, {"id": "feet-mount", "localPosition": [0, 0, 0], "normal": [0, -1, 0]}, {"id": "kb-top-frame-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-plate-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-switch-pad-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-bottom-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-daughterboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [3.188, 0.27, 1.0925], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "case-charcoal", "materialLayers": ["case-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-chamfer", "kind": "bevel", "description": "Top rim with small chamfer and bright edge line; rounded outer corners.", "geometryEffect": "edgeTreatment", "parameters": {"type": "chamfer", "bevelRadius": 0.006, "segments": 2, "cornerRadius": 0.06}, "evidenceRefs": ["zone:case-front-edge"]}, {"id": "split-seam", "kind": "seam", "description": "Horizontal parting line on the outer walls (top case / bottom case).", "geometryEffect": "groove", "parameters": {"y": 0.08, "width": 0.004, "depth": 0.002}, "evidenceRefs": ["zone:case-front-edge"]}, {"id": "key-well", "kind": "hole", "description": "Recessed well inside the rim holding plate and keycaps.", "geometryEffect": "cut", "parameters": {"inset": 0.05800000000000001, "depth": 0.05499999999999999}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.0005, "normalPattern": "moulded stipple ~40 cycles/unit (procedural normalMap, strength 0.12)", "displacementPattern": "none: rim chamfer and parting seam are real geometry", "occlusionPattern": "AO map + recessed seam groove geometry", "edgeWearPattern": "none: new product, no wear observed", "notes": "rim top faces use the glossier rim-edge-gloss material (bright edge line in the reference)"}, "evidenceRefs": ["full-object", "zone:case-front-edge"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(35, 36, 39, 1.0)", "secondaryAlbedo": "rgba(46, 47, 51, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(30, 31, 34, 1.0)"}, {"position": 1.0, "color": "rgba(46, 47, 51, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "case-charcoal"}, "materialRegions": [{"regionId": "case-front-wall", "materialId": "case-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/02-case-front-wall.png", "bbox": {"x": 850, "y": 1390, "width": 150, "height": 20}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0004}}, {"regionId": "case-front-wall", "materialId": "case-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/03-case-front-wall.png", "bbox": {"x": 850, "y": 1390, "width": 150, "height": 20}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0004}}]};
  node_kb_case_1.userData.actionProfile = {"animationRole": "keyboard-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "plate-mount", "localPosition": [0, 0.135, 0], "normal": [0, 1, 0]}, {"id": "feet-mount", "localPosition": [0, 0, 0], "normal": [0, -1, 0]}, {"id": "kb-top-frame-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-plate-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-switch-pad-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-bottom-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-daughterboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [3.188, 0.27, 1.0925], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["root"] ?? root).add(node_kb_case_1);
  nodes["kb-case"] = node_kb_case_1;
  const mesh_kb_case_1Geometry = endpoint_kb_case_1
    ? new THREE.CylinderGeometry(endpoint_kb_case_1.endRadius, endpoint_kb_case_1.baseRadius, endpoint_kb_case_1.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_case_1) {
    mesh_kb_case_1Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_case_1 = new THREE.Mesh(
    mesh_kb_case_1Geometry,
    materialMap["case-charcoal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_case_1.name = "Keyboard case tray";
  if (endpoint_kb_case_1) {
    mesh_kb_case_1.position.copy(endpoint_kb_case_1.midpoint);
    mesh_kb_case_1.quaternion.copy(endpoint_kb_case_1.quaternion);
  }
  mesh_kb_case_1.castShadow = options.castShadow ?? true;
  mesh_kb_case_1.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_case_1.userData.sculptComponent = {"id": "kb-case", "name": "Keyboard case tray", "level": "macro", "role": "body", "importance": 0.95, "confidence": 0.85, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Rigid tray with flat walls, flat top rim and rounded vertical corners seen on the front-left and front-right corners.", "geometryDescriptor": {"topologyIntent": "rounded-rectangle tray: outer wall extruded from a rounded rect, inner well cut", "edgeTreatment": {"type": "chamfer", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tray": {"keyFieldWidth": 3.048, "keyFieldDepth": 0.9525, "keyGap": 0.0105, "bezel": 0.07, "caseHeight": 0.19, "caseCornerRadius": 0.06, "rimChamfer": 0.006, "plateTopY": 0.135, "keycapBottomY": 0.18, "feetHeight": 0.012, "keycapTopInsetPerSide": 0.02, "keycapCornerRadius": 0.016, "dishDepth": 0.006, "splitSeamY": 0.08, "splitSeamWidth": 0.004, "caseWidth": 3.188, "caseDepth": 1.0925}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "keyboard-mount", "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactType": "rests-on-ground", "embedDepth": 0.001, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.188, "height": 0.19, "depth": 1.0925, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0.012, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "keyboard-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "plate-mount", "localPosition": [0, 0.135, 0], "normal": [0, 1, 0]}, {"id": "feet-mount", "localPosition": [0, 0, 0], "normal": [0, -1, 0]}, {"id": "kb-top-frame-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-plate-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-switch-pad-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-bottom-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-daughterboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [3.188, 0.27, 1.0925], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "case-charcoal", "materialLayers": ["case-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-chamfer", "kind": "bevel", "description": "Top rim with small chamfer and bright edge line; rounded outer corners.", "geometryEffect": "edgeTreatment", "parameters": {"type": "chamfer", "bevelRadius": 0.006, "segments": 2, "cornerRadius": 0.06}, "evidenceRefs": ["zone:case-front-edge"]}, {"id": "split-seam", "kind": "seam", "description": "Horizontal parting line on the outer walls (top case / bottom case).", "geometryEffect": "groove", "parameters": {"y": 0.08, "width": 0.004, "depth": 0.002}, "evidenceRefs": ["zone:case-front-edge"]}, {"id": "key-well", "kind": "hole", "description": "Recessed well inside the rim holding plate and keycaps.", "geometryEffect": "cut", "parameters": {"inset": 0.05800000000000001, "depth": 0.05499999999999999}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.0005, "normalPattern": "moulded stipple ~40 cycles/unit (procedural normalMap, strength 0.12)", "displacementPattern": "none: rim chamfer and parting seam are real geometry", "occlusionPattern": "AO map + recessed seam groove geometry", "edgeWearPattern": "none: new product, no wear observed", "notes": "rim top faces use the glossier rim-edge-gloss material (bright edge line in the reference)"}, "evidenceRefs": ["full-object", "zone:case-front-edge"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(35, 36, 39, 1.0)", "secondaryAlbedo": "rgba(46, 47, 51, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(30, 31, 34, 1.0)"}, {"position": 1.0, "color": "rgba(46, 47, 51, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "case-charcoal"}, "materialRegions": [{"regionId": "case-front-wall", "materialId": "case-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/02-case-front-wall.png", "bbox": {"x": 850, "y": 1390, "width": 150, "height": 20}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0004}}, {"regionId": "case-front-wall", "materialId": "case-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/03-case-front-wall.png", "bbox": {"x": 850, "y": 1390, "width": 150, "height": 20}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0004}}]};
  node_kb_case_1.add(mesh_kb_case_1);
  meshes["kb-case"] = mesh_kb_case_1;
  colliders["kb-case"] = {"type": "box", "offset": [0, 0, 0], "scale": [3.188, 0.27, 1.0925], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keyboard"] ??= [];
  destructionGroups["keyboard"].push(node_kb_case_1);
  const socket_kb_case_plate_mount_0 = new THREE.Object3D();
  socket_kb_case_plate_mount_0.name = "plate-mount";
  socket_kb_case_plate_mount_0.position.set(0.0, 0.135, 0.0);
  socket_kb_case_plate_mount_0.rotation.set(0, 0, 0);
  socket_kb_case_plate_mount_0.userData.socket = {"id": "plate-mount", "localPosition": [0, 0.135, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_plate_mount_0);
  sockets["kb-case:plate-mount"] = socket_kb_case_plate_mount_0;
  const socket_kb_case_feet_mount_1 = new THREE.Object3D();
  socket_kb_case_feet_mount_1.name = "feet-mount";
  socket_kb_case_feet_mount_1.position.set(0.0, 0.0, 0.0);
  socket_kb_case_feet_mount_1.rotation.set(0, 0, 0);
  socket_kb_case_feet_mount_1.userData.socket = {"id": "feet-mount", "localPosition": [0, 0, 0], "normal": [0, -1, 0]};
  node_kb_case_1.add(socket_kb_case_feet_mount_1);
  sockets["kb-case:feet-mount"] = socket_kb_case_feet_mount_1;
  const socket_kb_case_kb_top_frame_mount_2 = new THREE.Object3D();
  socket_kb_case_kb_top_frame_mount_2.name = "kb-top-frame-mount";
  socket_kb_case_kb_top_frame_mount_2.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_top_frame_mount_2.rotation.set(0, 0, 0);
  socket_kb_case_kb_top_frame_mount_2.userData.socket = {"id": "kb-top-frame-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_top_frame_mount_2);
  sockets["kb-case:kb-top-frame-mount"] = socket_kb_case_kb_top_frame_mount_2;
  const socket_kb_case_kb_plate_foam_mount_3 = new THREE.Object3D();
  socket_kb_case_kb_plate_foam_mount_3.name = "kb-plate-foam-mount";
  socket_kb_case_kb_plate_foam_mount_3.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_plate_foam_mount_3.rotation.set(0, 0, 0);
  socket_kb_case_kb_plate_foam_mount_3.userData.socket = {"id": "kb-plate-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_plate_foam_mount_3);
  sockets["kb-case:kb-plate-foam-mount"] = socket_kb_case_kb_plate_foam_mount_3;
  const socket_kb_case_kb_switch_pad_mount_4 = new THREE.Object3D();
  socket_kb_case_kb_switch_pad_mount_4.name = "kb-switch-pad-mount";
  socket_kb_case_kb_switch_pad_mount_4.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_switch_pad_mount_4.rotation.set(0, 0, 0);
  socket_kb_case_kb_switch_pad_mount_4.userData.socket = {"id": "kb-switch-pad-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_switch_pad_mount_4);
  sockets["kb-case:kb-switch-pad-mount"] = socket_kb_case_kb_switch_pad_mount_4;
  const socket_kb_case_kb_pcb_mount_5 = new THREE.Object3D();
  socket_kb_case_kb_pcb_mount_5.name = "kb-pcb-mount";
  socket_kb_case_kb_pcb_mount_5.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_pcb_mount_5.rotation.set(0, 0, 0);
  socket_kb_case_kb_pcb_mount_5.userData.socket = {"id": "kb-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_pcb_mount_5);
  sockets["kb-case:kb-pcb-mount"] = socket_kb_case_kb_pcb_mount_5;
  const socket_kb_case_kb_bottom_foam_mount_6 = new THREE.Object3D();
  socket_kb_case_kb_bottom_foam_mount_6.name = "kb-bottom-foam-mount";
  socket_kb_case_kb_bottom_foam_mount_6.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_bottom_foam_mount_6.rotation.set(0, 0, 0);
  socket_kb_case_kb_bottom_foam_mount_6.userData.socket = {"id": "kb-bottom-foam-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_bottom_foam_mount_6);
  sockets["kb-case:kb-bottom-foam-mount"] = socket_kb_case_kb_bottom_foam_mount_6;
  const socket_kb_case_kb_battery_mount_7 = new THREE.Object3D();
  socket_kb_case_kb_battery_mount_7.name = "kb-battery-mount";
  socket_kb_case_kb_battery_mount_7.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_battery_mount_7.rotation.set(0, 0, 0);
  socket_kb_case_kb_battery_mount_7.userData.socket = {"id": "kb-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_battery_mount_7);
  sockets["kb-case:kb-battery-mount"] = socket_kb_case_kb_battery_mount_7;
  const socket_kb_case_kb_daughterboard_mount_8 = new THREE.Object3D();
  socket_kb_case_kb_daughterboard_mount_8.name = "kb-daughterboard-mount";
  socket_kb_case_kb_daughterboard_mount_8.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_daughterboard_mount_8.rotation.set(0, 0, 0);
  socket_kb_case_kb_daughterboard_mount_8.userData.socket = {"id": "kb-daughterboard-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_daughterboard_mount_8);
  sockets["kb-case:kb-daughterboard-mount"] = socket_kb_case_kb_daughterboard_mount_8;
  const socket_kb_case_kb_screws_mount_9 = new THREE.Object3D();
  socket_kb_case_kb_screws_mount_9.name = "kb-screws-mount";
  socket_kb_case_kb_screws_mount_9.position.set(0.0, 0.0, 0.0);
  socket_kb_case_kb_screws_mount_9.rotation.set(0, 0, 0);
  socket_kb_case_kb_screws_mount_9.userData.socket = {"id": "kb-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_case_1.add(socket_kb_case_kb_screws_mount_9);
  sockets["kb-case:kb-screws-mount"] = socket_kb_case_kb_screws_mount_9;

  const attachment_kb_feet_2 = {"parentId": "kb-case", "parentSocket": "feet-mount", "localStart": [0, 0, 0], "localEnd": [0, -0.012, 0], "contactType": "embed", "embedDepth": 0.003, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]};
  const endpoint_kb_feet_2 = makeAttachmentEndpoint(attachment_kb_feet_2);
  const node_kb_feet_2 = new THREE.Group();
  node_kb_feet_2.name = "Rubber feet (hidden)__pivot";
  node_kb_feet_2.scale.set(1, 1, 1);
  if (endpoint_kb_feet_2) {
    node_kb_feet_2.position.copy(endpoint_kb_feet_2.start);
    node_kb_feet_2.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_feet_2.position.set(0.0, 0.0, 0.0);
    node_kb_feet_2.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_feet_2.userData.sculptComponent = {"id": "kb-feet", "name": "Rubber feet (hidden)", "level": "meso", "role": "support", "importance": 0.2, "confidence": 0.4, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Hidden underside; four low rubber pads inferred so the tray rests on the ground plane.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "feet-mount", "localStart": [0, 0, 0], "localEnd": [0, -0.012, 0], "contactType": "embed", "embedDepth": 0.003, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.12, "height": 0.012, "depth": 0.12, "units": "world (1 = 100 mm)", "confidence": 0.4}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-support", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "feet-rubber", "materialLayers": ["feet-rubber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(17, 17, 17, 1.0)", "secondaryAlbedo": "rgba(26, 26, 26, 1.0)", "materialClass": "rubber", "materialClassConfidence": 0.5}};
  node_kb_feet_2.userData.actionProfile = {"animationRole": "static-support", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_feet_2);
  nodes["kb-feet"] = node_kb_feet_2;
  const mesh_kb_feet_2Geometry = endpoint_kb_feet_2
    ? new THREE.CylinderGeometry(endpoint_kb_feet_2.endRadius, endpoint_kb_feet_2.baseRadius, endpoint_kb_feet_2.length, 32, 12)
    : new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 16);
  if (!endpoint_kb_feet_2) {
    mesh_kb_feet_2Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_feet_2 = new THREE.Mesh(
    mesh_kb_feet_2Geometry,
    materialMap["feet-rubber"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_feet_2.name = "Rubber feet (hidden)";
  if (endpoint_kb_feet_2) {
    mesh_kb_feet_2.position.copy(endpoint_kb_feet_2.midpoint);
    mesh_kb_feet_2.quaternion.copy(endpoint_kb_feet_2.quaternion);
  }
  mesh_kb_feet_2.castShadow = options.castShadow ?? true;
  mesh_kb_feet_2.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_feet_2.userData.sculptComponent = {"id": "kb-feet", "name": "Rubber feet (hidden)", "level": "meso", "role": "support", "importance": 0.2, "confidence": 0.4, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Hidden underside; four low rubber pads inferred so the tray rests on the ground plane.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "feet-mount", "localStart": [0, 0, 0], "localEnd": [0, -0.012, 0], "contactType": "embed", "embedDepth": 0.003, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.12, "height": 0.012, "depth": 0.12, "units": "world (1 = 100 mm)", "confidence": 0.4}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-support", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "feet-rubber", "materialLayers": ["feet-rubber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(17, 17, 17, 1.0)", "secondaryAlbedo": "rgba(26, 26, 26, 1.0)", "materialClass": "rubber", "materialClassConfidence": 0.5}};
  node_kb_feet_2.add(mesh_kb_feet_2);
  meshes["kb-feet"] = mesh_kb_feet_2;
  colliders["kb-feet"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keyboard"] ??= [];
  destructionGroups["keyboard"].push(node_kb_feet_2);

  const endpoint_kb_plate_3 = makeAttachmentEndpoint(null);
  const node_kb_plate_3 = new THREE.Group();
  node_kb_plate_3.name = "Switch plate__pivot";
  node_kb_plate_3.scale.set(1, 1, 1);
  if (endpoint_kb_plate_3) {
    node_kb_plate_3.position.copy(endpoint_kb_plate_3.start);
    node_kb_plate_3.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_plate_3.position.set(0.0, 0.1275, 0.0);
    node_kb_plate_3.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_plate_3.userData.sculptComponent = {"id": "kb-plate", "name": "Switch plate", "level": "macro", "role": "plate", "importance": 0.4, "confidence": 0.7, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Flat dark plate inside the well, visible only through the gaps between keycaps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "plate-mount", "localStart": [0, -0.0075, 0], "localEnd": [0, 0.0075, 0], "contactType": "embed", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.068, "height": 0.015, "depth": 0.9725, "units": "world (1 = 100 mm)", "confidence": 0.7}, "transform": {"position": [0, 0.1275, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keycap-mount", "localPosition": [0, 0.052499999999999984, 0], "normal": [0, 1, 0]}, {"id": "kb-switches-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-gaskets-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "plate-dark", "materialLayers": ["plate-dark"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.6, "bumpAmplitude": 0.0, "normalPattern": "none (hidden plate)", "displacementPattern": "none", "occlusionPattern": "seen only through key gaps; in shadow", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 22, 1.0)", "secondaryAlbedo": "rgba(26, 26, 28, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_plate_3.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keycap-mount", "localPosition": [0, 0.052499999999999984, 0], "normal": [0, 1, 0]}, {"id": "kb-switches-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-gaskets-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_plate_3);
  nodes["kb-plate"] = node_kb_plate_3;
  const mesh_kb_plate_3Geometry = endpoint_kb_plate_3
    ? new THREE.CylinderGeometry(endpoint_kb_plate_3.endRadius, endpoint_kb_plate_3.baseRadius, endpoint_kb_plate_3.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_plate_3) {
    mesh_kb_plate_3Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_plate_3 = new THREE.Mesh(
    mesh_kb_plate_3Geometry,
    materialMap["plate-dark"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_plate_3.name = "Switch plate";
  if (endpoint_kb_plate_3) {
    mesh_kb_plate_3.position.copy(endpoint_kb_plate_3.midpoint);
    mesh_kb_plate_3.quaternion.copy(endpoint_kb_plate_3.quaternion);
  }
  mesh_kb_plate_3.castShadow = options.castShadow ?? true;
  mesh_kb_plate_3.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_plate_3.userData.sculptComponent = {"id": "kb-plate", "name": "Switch plate", "level": "macro", "role": "plate", "importance": 0.4, "confidence": 0.7, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Flat dark plate inside the well, visible only through the gaps between keycaps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "plate-mount", "localStart": [0, -0.0075, 0], "localEnd": [0, 0.0075, 0], "contactType": "embed", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.068, "height": 0.015, "depth": 0.9725, "units": "world (1 = 100 mm)", "confidence": 0.7}, "transform": {"position": [0, 0.1275, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": false, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "keycap-mount", "localPosition": [0, 0.052499999999999984, 0], "normal": [0, 1, 0]}, {"id": "kb-switches-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "kb-gaskets-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keyboard", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "plate-dark", "materialLayers": ["plate-dark"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.6, "bumpAmplitude": 0.0, "normalPattern": "none (hidden plate)", "displacementPattern": "none", "occlusionPattern": "seen only through key gaps; in shadow", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 22, 1.0)", "secondaryAlbedo": "rgba(26, 26, 28, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_plate_3.add(mesh_kb_plate_3);
  meshes["kb-plate"] = mesh_kb_plate_3;
  colliders["kb-plate"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keyboard"] ??= [];
  destructionGroups["keyboard"].push(node_kb_plate_3);
  const socket_kb_plate_keycap_mount_0 = new THREE.Object3D();
  socket_kb_plate_keycap_mount_0.name = "keycap-mount";
  socket_kb_plate_keycap_mount_0.position.set(0.0, 0.052499999999999984, 0.0);
  socket_kb_plate_keycap_mount_0.rotation.set(0, 0, 0);
  socket_kb_plate_keycap_mount_0.userData.socket = {"id": "keycap-mount", "localPosition": [0, 0.052499999999999984, 0], "normal": [0, 1, 0]};
  node_kb_plate_3.add(socket_kb_plate_keycap_mount_0);
  sockets["kb-plate:keycap-mount"] = socket_kb_plate_keycap_mount_0;
  const socket_kb_plate_kb_switches_mount_1 = new THREE.Object3D();
  socket_kb_plate_kb_switches_mount_1.name = "kb-switches-mount";
  socket_kb_plate_kb_switches_mount_1.position.set(0.0, 0.0, 0.0);
  socket_kb_plate_kb_switches_mount_1.rotation.set(0, 0, 0);
  socket_kb_plate_kb_switches_mount_1.userData.socket = {"id": "kb-switches-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_plate_3.add(socket_kb_plate_kb_switches_mount_1);
  sockets["kb-plate:kb-switches-mount"] = socket_kb_plate_kb_switches_mount_1;
  const socket_kb_plate_kb_gaskets_mount_2 = new THREE.Object3D();
  socket_kb_plate_kb_gaskets_mount_2.name = "kb-gaskets-mount";
  socket_kb_plate_kb_gaskets_mount_2.position.set(0.0, 0.0, 0.0);
  socket_kb_plate_kb_gaskets_mount_2.rotation.set(0, 0, 0);
  socket_kb_plate_kb_gaskets_mount_2.userData.socket = {"id": "kb-gaskets-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_plate_3.add(socket_kb_plate_kb_gaskets_mount_2);
  sockets["kb-plate:kb-gaskets-mount"] = socket_kb_plate_kb_gaskets_mount_2;

  const endpoint_kb_keycaps_4 = makeAttachmentEndpoint(null);
  const node_kb_keycaps_4 = new THREE.Group();
  node_kb_keycaps_4.name = "Keycap set (68)__pivot";
  node_kb_keycaps_4.scale.set(1, 1, 1);
  if (endpoint_kb_keycaps_4) {
    node_kb_keycaps_4.position.copy(endpoint_kb_keycaps_4.start);
    node_kb_keycaps_4.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_keycaps_4.position.set(0.0, 0.052499999999999984, 0.0);
    node_kb_keycaps_4.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_keycaps_4.userData.sculptComponent = {"id": "kb-keycaps", "name": "Keycap set (68)", "level": "macro", "role": "keycap-set", "importance": 1.0, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "68 discrete rigid caps with countable flat walls and a dished top; repeated on the layout grid.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "round", "bevelRadius": 0.016, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "instancedBase": "box", "repetitionSystem": "keycap-grid"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "keycap-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0.052499999999999984, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "keycap-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "cluster-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream", "keycap-grey", "keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "legend-letters", "kind": "decal", "description": "Bold sans-serif uppercase letter centred on each alpha keycap top.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "capHeightOfTop": 0.3}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "legend-stacked", "kind": "decal", "description": "Shifted symbol above the main character on number/punctuation keys.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "lines": 2, "capHeightOfTop": 0.22}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "legend-words", "kind": "decal", "description": "Word and icon legends on modifiers, nav and arrow keys.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "capHeightOfTop": 0.24}, "evidenceRefs": ["zone:keyboard-right"]}, {"id": "keycap-dish", "kind": "groove", "description": "Concave cylindrical dish on every keycap top.", "geometryEffect": "displacement", "parameters": {"depth": 0.006, "axis": "x"}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "keycap-taper-radius", "kind": "bevel", "description": "Tapered walls (top inset per side) and rounded corners on every keycap.", "geometryEffect": "edgeTreatment", "parameters": {"topInsetPerSide": 0.02, "cornerRadius": 0.016, "segments": 3}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["full-object", "zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(227, 216, 194, 1.0)"}, {"position": 1.0, "color": "rgba(243, 235, 218, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "keycap-orange"}, "materialRegions": [{"regionId": "keycap-orange-top", "materialId": "keycap-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/00-keycap-orange-top.png", "bbox": {"x": 750, "y": 1160, "width": 200, "height": 40}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.001}}, {"regionId": "keycap-grey-top", "materialId": "keycap-grey", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/01-keycap-grey-top.png", "bbox": {"x": 460, "y": 925, "width": 45, "height": 50}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}, {"regionId": "keycap-orange-top", "materialId": "keycap-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/00-keycap-orange-top.png", "bbox": {"x": 750, "y": 1160, "width": 200, "height": 40}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.001}}, {"regionId": "keycap-cream-backslash", "materialId": "keycap-cream", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/01-keycap-cream-backslash.png", "bbox": {"x": 2385, "y": 920, "width": 70, "height": 150}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0013}}, {"regionId": "keycap-grey-top", "materialId": "keycap-grey", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/02-keycap-grey-top.png", "bbox": {"x": 460, "y": 925, "width": 45, "height": 50}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}]};
  node_kb_keycaps_4.userData.actionProfile = {"animationRole": "keycap-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "cluster-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-plate"] ?? root).add(node_kb_keycaps_4);
  nodes["kb-keycaps"] = node_kb_keycaps_4;
  const mesh_kb_keycaps_4Geometry = endpoint_kb_keycaps_4
    ? new THREE.CylinderGeometry(endpoint_kb_keycaps_4.endRadius, endpoint_kb_keycaps_4.baseRadius, endpoint_kb_keycaps_4.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_keycaps_4) {
    mesh_kb_keycaps_4Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_keycaps_4 = new THREE.Mesh(
    mesh_kb_keycaps_4Geometry,
    materialMap["keycap-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_keycaps_4.name = "Keycap set (68)";
  if (endpoint_kb_keycaps_4) {
    mesh_kb_keycaps_4.position.copy(endpoint_kb_keycaps_4.midpoint);
    mesh_kb_keycaps_4.quaternion.copy(endpoint_kb_keycaps_4.quaternion);
  }
  mesh_kb_keycaps_4.castShadow = options.castShadow ?? true;
  mesh_kb_keycaps_4.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_keycaps_4.userData.sculptComponent = {"id": "kb-keycaps", "name": "Keycap set (68)", "level": "macro", "role": "keycap-set", "importance": 1.0, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "68 discrete rigid caps with countable flat walls and a dished top; repeated on the layout grid.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "round", "bevelRadius": 0.016, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "instancedBase": "box", "repetitionSystem": "keycap-grid"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "keycap-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0.052499999999999984, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "keycap-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "cluster-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream", "keycap-grey", "keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "legend-letters", "kind": "decal", "description": "Bold sans-serif uppercase letter centred on each alpha keycap top.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "capHeightOfTop": 0.3}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "legend-stacked", "kind": "decal", "description": "Shifted symbol above the main character on number/punctuation keys.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "lines": 2, "capHeightOfTop": 0.22}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "legend-words", "kind": "decal", "description": "Word and icon legends on modifiers, nav and arrow keys.", "geometryEffect": "decal", "parameters": {"canvasAtlas": "legends", "capHeightOfTop": 0.24}, "evidenceRefs": ["zone:keyboard-right"]}, {"id": "keycap-dish", "kind": "groove", "description": "Concave cylindrical dish on every keycap top.", "geometryEffect": "displacement", "parameters": {"depth": 0.006, "axis": "x"}, "evidenceRefs": ["zone:keyboard-left"]}, {"id": "keycap-taper-radius", "kind": "bevel", "description": "Tapered walls (top inset per side) and rounded corners on every keycap.", "geometryEffect": "edgeTreatment", "parameters": {"topInsetPerSide": 0.02, "cornerRadius": 0.016, "segments": 3}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["full-object", "zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(227, 216, 194, 1.0)"}, {"position": 1.0, "color": "rgba(243, 235, 218, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "keycap-orange"}, "materialRegions": [{"regionId": "keycap-orange-top", "materialId": "keycap-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/00-keycap-orange-top.png", "bbox": {"x": 750, "y": 1160, "width": 200, "height": 40}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.001}}, {"regionId": "keycap-grey-top", "materialId": "keycap-grey", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/01-keycap-grey-top.png", "bbox": {"x": 460, "y": 925, "width": 45, "height": 50}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}, {"regionId": "keycap-orange-top", "materialId": "keycap-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/00-keycap-orange-top.png", "bbox": {"x": 750, "y": 1160, "width": 200, "height": 40}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.001}}, {"regionId": "keycap-cream-backslash", "materialId": "keycap-cream", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/01-keycap-cream-backslash.png", "bbox": {"x": 2385, "y": 920, "width": 70, "height": 150}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0013}}, {"regionId": "keycap-grey-top", "materialId": "keycap-grey", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/02-keycap-grey-top.png", "bbox": {"x": 460, "y": 925, "width": 45, "height": 50}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}]};
  node_kb_keycaps_4.add(mesh_kb_keycaps_4);
  meshes["kb-keycaps"] = mesh_kb_keycaps_4;
  colliders["kb-keycaps"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_keycaps_4);
  const socket_kb_keycaps_cluster_mount_0 = new THREE.Object3D();
  socket_kb_keycaps_cluster_mount_0.name = "cluster-mount";
  socket_kb_keycaps_cluster_mount_0.position.set(0.0, 0.0, 0.0);
  socket_kb_keycaps_cluster_mount_0.rotation.set(0, 0, 0);
  socket_kb_keycaps_cluster_mount_0.userData.socket = {"id": "cluster-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_keycaps_4.add(socket_kb_keycaps_cluster_mount_0);
  sockets["kb-keycaps:cluster-mount"] = socket_kb_keycaps_cluster_mount_0;

  const endpoint_kb_esc_5 = makeAttachmentEndpoint(null);
  const node_kb_esc_5 = new THREE.Group();
  node_kb_esc_5.name = "Esc key__pivot";
  node_kb_esc_5.scale.set(1, 1, 1);
  if (endpoint_kb_esc_5) {
    node_kb_esc_5.position.copy(endpoint_kb_esc_5.start);
    node_kb_esc_5.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_esc_5.position.set(0.0, 0.0, 0.0);
    node_kb_esc_5.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_esc_5.userData.sculptComponent = {"id": "kb-esc", "name": "Esc key", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Single orange 1u cap at the back-left corner. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-orange", "materialLayers": ["keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 122, 44, 1.0)", "secondaryAlbedo": "rgba(21, 21, 21, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_esc_5.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_esc_5);
  nodes["kb-esc"] = node_kb_esc_5;
  const mesh_kb_esc_5Geometry = endpoint_kb_esc_5
    ? new THREE.CylinderGeometry(endpoint_kb_esc_5.endRadius, endpoint_kb_esc_5.baseRadius, endpoint_kb_esc_5.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_esc_5) {
    mesh_kb_esc_5Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_esc_5 = new THREE.Mesh(
    mesh_kb_esc_5Geometry,
    materialMap["keycap-orange"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_esc_5.name = "Esc key";
  if (endpoint_kb_esc_5) {
    mesh_kb_esc_5.position.copy(endpoint_kb_esc_5.midpoint);
    mesh_kb_esc_5.quaternion.copy(endpoint_kb_esc_5.quaternion);
  }
  mesh_kb_esc_5.castShadow = options.castShadow ?? true;
  mesh_kb_esc_5.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_esc_5.userData.sculptComponent = {"id": "kb-esc", "name": "Esc key", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Single orange 1u cap at the back-left corner. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-orange", "materialLayers": ["keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 122, 44, 1.0)", "secondaryAlbedo": "rgba(21, 21, 21, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_esc_5.add(mesh_kb_esc_5);
  meshes["kb-esc"] = mesh_kb_esc_5;
  colliders["kb-esc"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_esc_5);

  const endpoint_kb_number_row_6 = makeAttachmentEndpoint(null);
  const node_kb_number_row_6 = new THREE.Group();
  node_kb_number_row_6.name = "Number row__pivot";
  node_kb_number_row_6.scale.set(1, 1, 1);
  if (endpoint_kb_number_row_6) {
    node_kb_number_row_6.position.copy(endpoint_kb_number_row_6.start);
    node_kb_number_row_6.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_number_row_6.position.set(0.0, 0.0, 0.0);
    node_kb_number_row_6.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_number_row_6.userData.sculptComponent = {"id": "kb-number-row", "name": "Number row", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Twelve 1u caps, cream with a grey 5-8 block, tallest row. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_number_row_6.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_number_row_6);
  nodes["kb-number-row"] = node_kb_number_row_6;
  const mesh_kb_number_row_6Geometry = endpoint_kb_number_row_6
    ? new THREE.CylinderGeometry(endpoint_kb_number_row_6.endRadius, endpoint_kb_number_row_6.baseRadius, endpoint_kb_number_row_6.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_number_row_6) {
    mesh_kb_number_row_6Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_number_row_6 = new THREE.Mesh(
    mesh_kb_number_row_6Geometry,
    materialMap["keycap-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_number_row_6.name = "Number row";
  if (endpoint_kb_number_row_6) {
    mesh_kb_number_row_6.position.copy(endpoint_kb_number_row_6.midpoint);
    mesh_kb_number_row_6.quaternion.copy(endpoint_kb_number_row_6.quaternion);
  }
  mesh_kb_number_row_6.castShadow = options.castShadow ?? true;
  mesh_kb_number_row_6.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_number_row_6.userData.sculptComponent = {"id": "kb-number-row", "name": "Number row", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Twelve 1u caps, cream with a grey 5-8 block, tallest row. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_number_row_6.add(mesh_kb_number_row_6);
  meshes["kb-number-row"] = mesh_kb_number_row_6;
  colliders["kb-number-row"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_number_row_6);

  const endpoint_kb_alpha_block_7 = makeAttachmentEndpoint(null);
  const node_kb_alpha_block_7 = new THREE.Group();
  node_kb_alpha_block_7.name = "Alpha block__pivot";
  node_kb_alpha_block_7.scale.set(1, 1, 1);
  if (endpoint_kb_alpha_block_7) {
    node_kb_alpha_block_7.position.copy(endpoint_kb_alpha_block_7.start);
    node_kb_alpha_block_7.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_alpha_block_7.position.set(0.0, 0.0, 0.0);
    node_kb_alpha_block_7.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_alpha_block_7.userData.sculptComponent = {"id": "kb-alpha-block", "name": "Alpha block", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Cream letter and punctuation caps on rows 2-4. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_alpha_block_7.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_alpha_block_7);
  nodes["kb-alpha-block"] = node_kb_alpha_block_7;
  const mesh_kb_alpha_block_7Geometry = endpoint_kb_alpha_block_7
    ? new THREE.CylinderGeometry(endpoint_kb_alpha_block_7.endRadius, endpoint_kb_alpha_block_7.baseRadius, endpoint_kb_alpha_block_7.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_alpha_block_7) {
    mesh_kb_alpha_block_7Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_alpha_block_7 = new THREE.Mesh(
    mesh_kb_alpha_block_7Geometry,
    materialMap["keycap-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_alpha_block_7.name = "Alpha block";
  if (endpoint_kb_alpha_block_7) {
    mesh_kb_alpha_block_7.position.copy(endpoint_kb_alpha_block_7.midpoint);
    mesh_kb_alpha_block_7.quaternion.copy(endpoint_kb_alpha_block_7.quaternion);
  }
  mesh_kb_alpha_block_7.castShadow = options.castShadow ?? true;
  mesh_kb_alpha_block_7.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_alpha_block_7.userData.sculptComponent = {"id": "kb-alpha-block", "name": "Alpha block", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Cream letter and punctuation caps on rows 2-4. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-cream", "materialLayers": ["keycap-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(94, 96, 102, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_alpha_block_7.add(mesh_kb_alpha_block_7);
  meshes["kb-alpha-block"] = mesh_kb_alpha_block_7;
  colliders["kb-alpha-block"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_alpha_block_7);

  const endpoint_kb_modifier_left_8 = makeAttachmentEndpoint(null);
  const node_kb_modifier_left_8 = new THREE.Group();
  node_kb_modifier_left_8.name = "Left modifiers__pivot";
  node_kb_modifier_left_8.scale.set(1, 1, 1);
  if (endpoint_kb_modifier_left_8) {
    node_kb_modifier_left_8.position.copy(endpoint_kb_modifier_left_8.start);
    node_kb_modifier_left_8.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_modifier_left_8.position.set(0.0, 0.0, 0.0);
    node_kb_modifier_left_8.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_modifier_left_8.userData.sculptComponent = {"id": "kb-modifier-left", "name": "Left modifiers", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Grey Tab/Caps/Shift/Ctrl/Win/Alt caps of growing width. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_modifier_left_8.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_modifier_left_8);
  nodes["kb-modifier-left"] = node_kb_modifier_left_8;
  const mesh_kb_modifier_left_8Geometry = endpoint_kb_modifier_left_8
    ? new THREE.CylinderGeometry(endpoint_kb_modifier_left_8.endRadius, endpoint_kb_modifier_left_8.baseRadius, endpoint_kb_modifier_left_8.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_modifier_left_8) {
    mesh_kb_modifier_left_8Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_modifier_left_8 = new THREE.Mesh(
    mesh_kb_modifier_left_8Geometry,
    materialMap["keycap-grey"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_modifier_left_8.name = "Left modifiers";
  if (endpoint_kb_modifier_left_8) {
    mesh_kb_modifier_left_8.position.copy(endpoint_kb_modifier_left_8.midpoint);
    mesh_kb_modifier_left_8.quaternion.copy(endpoint_kb_modifier_left_8.quaternion);
  }
  mesh_kb_modifier_left_8.castShadow = options.castShadow ?? true;
  mesh_kb_modifier_left_8.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_modifier_left_8.userData.sculptComponent = {"id": "kb-modifier-left", "name": "Left modifiers", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Grey Tab/Caps/Shift/Ctrl/Win/Alt caps of growing width. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_modifier_left_8.add(mesh_kb_modifier_left_8);
  meshes["kb-modifier-left"] = mesh_kb_modifier_left_8;
  colliders["kb-modifier-left"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_modifier_left_8);

  const endpoint_kb_modifier_right_9 = makeAttachmentEndpoint(null);
  const node_kb_modifier_right_9 = new THREE.Group();
  node_kb_modifier_right_9.name = "Right modifiers__pivot";
  node_kb_modifier_right_9.scale.set(1, 1, 1);
  if (endpoint_kb_modifier_right_9) {
    node_kb_modifier_right_9.position.copy(endpoint_kb_modifier_right_9.start);
    node_kb_modifier_right_9.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_modifier_right_9.position.set(0.0, 0.0, 0.0);
    node_kb_modifier_right_9.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_modifier_right_9.userData.sculptComponent = {"id": "kb-modifier-right", "name": "Right modifiers", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Back, backslash, Enter, right Shift, Alt/Fn/Ctrl. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_modifier_right_9.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_modifier_right_9);
  nodes["kb-modifier-right"] = node_kb_modifier_right_9;
  const mesh_kb_modifier_right_9Geometry = endpoint_kb_modifier_right_9
    ? new THREE.CylinderGeometry(endpoint_kb_modifier_right_9.endRadius, endpoint_kb_modifier_right_9.baseRadius, endpoint_kb_modifier_right_9.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_modifier_right_9) {
    mesh_kb_modifier_right_9Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_modifier_right_9 = new THREE.Mesh(
    mesh_kb_modifier_right_9Geometry,
    materialMap["keycap-grey"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_modifier_right_9.name = "Right modifiers";
  if (endpoint_kb_modifier_right_9) {
    mesh_kb_modifier_right_9.position.copy(endpoint_kb_modifier_right_9.midpoint);
    mesh_kb_modifier_right_9.quaternion.copy(endpoint_kb_modifier_right_9.quaternion);
  }
  mesh_kb_modifier_right_9.castShadow = options.castShadow ?? true;
  mesh_kb_modifier_right_9.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_modifier_right_9.userData.sculptComponent = {"id": "kb-modifier-right", "name": "Right modifiers", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Back, backslash, Enter, right Shift, Alt/Fn/Ctrl. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_modifier_right_9.add(mesh_kb_modifier_right_9);
  meshes["kb-modifier-right"] = mesh_kb_modifier_right_9;
  colliders["kb-modifier-right"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_modifier_right_9);

  const endpoint_kb_nav_column_10 = makeAttachmentEndpoint(null);
  const node_kb_nav_column_10 = new THREE.Group();
  node_kb_nav_column_10.name = "Navigation column__pivot";
  node_kb_nav_column_10.scale.set(1, 1, 1);
  if (endpoint_kb_nav_column_10) {
    node_kb_nav_column_10.position.copy(endpoint_kb_nav_column_10.start);
    node_kb_nav_column_10.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_nav_column_10.position.set(0.0, 0.0, 0.0);
    node_kb_nav_column_10.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_nav_column_10.userData.sculptComponent = {"id": "kb-nav-column", "name": "Navigation column", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Home/Del/PgUp/PgDn stacked flush right. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_nav_column_10.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_nav_column_10);
  nodes["kb-nav-column"] = node_kb_nav_column_10;
  const mesh_kb_nav_column_10Geometry = endpoint_kb_nav_column_10
    ? new THREE.CylinderGeometry(endpoint_kb_nav_column_10.endRadius, endpoint_kb_nav_column_10.baseRadius, endpoint_kb_nav_column_10.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_nav_column_10) {
    mesh_kb_nav_column_10Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_nav_column_10 = new THREE.Mesh(
    mesh_kb_nav_column_10Geometry,
    materialMap["keycap-grey"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_nav_column_10.name = "Navigation column";
  if (endpoint_kb_nav_column_10) {
    mesh_kb_nav_column_10.position.copy(endpoint_kb_nav_column_10.midpoint);
    mesh_kb_nav_column_10.quaternion.copy(endpoint_kb_nav_column_10.quaternion);
  }
  mesh_kb_nav_column_10.castShadow = options.castShadow ?? true;
  mesh_kb_nav_column_10.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_nav_column_10.userData.sculptComponent = {"id": "kb-nav-column", "name": "Navigation column", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Home/Del/PgUp/PgDn stacked flush right. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_nav_column_10.add(mesh_kb_nav_column_10);
  meshes["kb-nav-column"] = mesh_kb_nav_column_10;
  colliders["kb-nav-column"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_nav_column_10);

  const endpoint_kb_arrow_cluster_11 = makeAttachmentEndpoint(null);
  const node_kb_arrow_cluster_11 = new THREE.Group();
  node_kb_arrow_cluster_11.name = "Arrow cluster__pivot";
  node_kb_arrow_cluster_11.scale.set(1, 1, 1);
  if (endpoint_kb_arrow_cluster_11) {
    node_kb_arrow_cluster_11.position.copy(endpoint_kb_arrow_cluster_11.start);
    node_kb_arrow_cluster_11.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_arrow_cluster_11.position.set(0.0, 0.0, 0.0);
    node_kb_arrow_cluster_11.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_arrow_cluster_11.userData.sculptComponent = {"id": "kb-arrow-cluster", "name": "Arrow cluster", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Inverted-T arrows under right Shift. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_arrow_cluster_11.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_arrow_cluster_11);
  nodes["kb-arrow-cluster"] = node_kb_arrow_cluster_11;
  const mesh_kb_arrow_cluster_11Geometry = endpoint_kb_arrow_cluster_11
    ? new THREE.CylinderGeometry(endpoint_kb_arrow_cluster_11.endRadius, endpoint_kb_arrow_cluster_11.baseRadius, endpoint_kb_arrow_cluster_11.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_arrow_cluster_11) {
    mesh_kb_arrow_cluster_11Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_arrow_cluster_11 = new THREE.Mesh(
    mesh_kb_arrow_cluster_11Geometry,
    materialMap["keycap-grey"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_arrow_cluster_11.name = "Arrow cluster";
  if (endpoint_kb_arrow_cluster_11) {
    mesh_kb_arrow_cluster_11.position.copy(endpoint_kb_arrow_cluster_11.midpoint);
    mesh_kb_arrow_cluster_11.quaternion.copy(endpoint_kb_arrow_cluster_11.quaternion);
  }
  mesh_kb_arrow_cluster_11.castShadow = options.castShadow ?? true;
  mesh_kb_arrow_cluster_11.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_arrow_cluster_11.userData.sculptComponent = {"id": "kb-arrow-cluster", "name": "Arrow cluster", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Inverted-T arrows under right Shift. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-grey", "materialLayers": ["keycap-grey"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(94, 96, 102, 1.0)", "secondaryAlbedo": "rgba(244, 244, 242, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_arrow_cluster_11.add(mesh_kb_arrow_cluster_11);
  meshes["kb-arrow-cluster"] = mesh_kb_arrow_cluster_11;
  colliders["kb-arrow-cluster"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_arrow_cluster_11);

  const endpoint_kb_spacebar_12 = makeAttachmentEndpoint(null);
  const node_kb_spacebar_12 = new THREE.Group();
  node_kb_spacebar_12.name = "Spacebar__pivot";
  node_kb_spacebar_12.scale.set(1, 1, 1);
  if (endpoint_kb_spacebar_12) {
    node_kb_spacebar_12.position.copy(endpoint_kb_spacebar_12.start);
    node_kb_spacebar_12.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_spacebar_12.position.set(0.0, 0.0, 0.0);
    node_kb_spacebar_12.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_spacebar_12.userData.sculptComponent = {"id": "kb-spacebar", "name": "Spacebar", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "6.25u orange bar with a dark homing line. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-orange", "materialLayers": ["keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "homing-bar", "kind": "linework", "description": "Short dark painted bar centred on the spacebar top.", "geometryEffect": "decal", "parameters": {"lengthU": 1.25, "thickness": 0.05, "note": "measured on the reference: ~75 px of a 59 px/u spacebar"}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 122, 44, 1.0)", "secondaryAlbedo": "rgba(21, 21, 21, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_spacebar_12.userData.actionProfile = {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-keycaps"] ?? root).add(node_kb_spacebar_12);
  nodes["kb-spacebar"] = node_kb_spacebar_12;
  const mesh_kb_spacebar_12Geometry = endpoint_kb_spacebar_12
    ? new THREE.CylinderGeometry(endpoint_kb_spacebar_12.endRadius, endpoint_kb_spacebar_12.baseRadius, endpoint_kb_spacebar_12.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_spacebar_12) {
    mesh_kb_spacebar_12Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_spacebar_12 = new THREE.Mesh(
    mesh_kb_spacebar_12Geometry,
    materialMap["keycap-orange"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_spacebar_12.name = "Spacebar";
  if (endpoint_kb_spacebar_12) {
    mesh_kb_spacebar_12.position.copy(endpoint_kb_spacebar_12.midpoint);
    mesh_kb_spacebar_12.quaternion.copy(endpoint_kb_spacebar_12.quaternion);
  }
  mesh_kb_spacebar_12.castShadow = options.castShadow ?? true;
  mesh_kb_spacebar_12.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_spacebar_12.userData.sculptComponent = {"id": "kb-spacebar", "name": "Spacebar", "level": "meso", "role": "keycap-cluster", "importance": 0.85, "confidence": 0.85, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "6.25u orange bar with a dark homing line. Countable rigid caps.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-keycaps", "attachment": {"parentId": "kb-keycaps", "parentSocket": "cluster-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "stem-on-switch", "embedDepth": 0.045, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.11, "depth": 0.1905, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "press-group", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0.0, "max": 0.04}], "destruction": {"breakable": false, "fractureGroup": "keycaps", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "keycap-orange", "materialLayers": ["keycap-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "homing-bar", "kind": "linework", "description": "Short dark painted bar centred on the spacebar top.", "geometryEffect": "decal", "parameters": {"lengthU": 1.25, "thickness": 0.05, "note": "measured on the reference: ~75 px of a 59 px/u spacebar"}, "evidenceRefs": ["zone:keyboard-left"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.55, "bumpAmplitude": 0.0004, "normalPattern": "PBT-like stipple ~40 cycles/unit on walls; legends in the albedo atlas", "displacementPattern": "cylindrical dish 0.6 mm and rounded top edge are geometry", "occlusionPattern": "vertex AO from 0.58 at the wall base to 1.0 at the top edge", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:keyboard-left", "zone:keyboard-right"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 122, 44, 1.0)", "secondaryAlbedo": "rgba(21, 21, 21, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_kb_spacebar_12.add(mesh_kb_spacebar_12);
  meshes["kb-spacebar"] = mesh_kb_spacebar_12;
  colliders["kb-spacebar"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["keycaps"] ??= [];
  destructionGroups["keycaps"].push(node_kb_spacebar_12);

  const endpoint_kb_top_frame_13 = makeAttachmentEndpoint(null);
  const node_kb_top_frame_13 = new THREE.Group();
  node_kb_top_frame_13.name = "Top case frame__pivot";
  node_kb_top_frame_13.scale.set(1, 1, 1);
  if (endpoint_kb_top_frame_13) {
    node_kb_top_frame_13.position.copy(endpoint_kb_top_frame_13.start);
    node_kb_top_frame_13.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_top_frame_13.position.set(0.0, 0.0, 0.0);
    node_kb_top_frame_13.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_top_frame_13.userData.sculptComponent = {"id": "kb-top-frame", "name": "Top case frame", "level": "macro", "role": "shell", "importance": 0.8, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Upper ring of the two-piece case above the visible parting line, with the chamfered rim and the key well. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-top-frame-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.11, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.188, "height": 0.11, "depth": 1.0925, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "case-charcoal", "materialLayers": ["case-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "frame-bosses", "kind": "boss", "description": "Screw bosses under the frame walls.", "geometryEffect": "socket", "parameters": {"count": 6}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(35, 36, 39, 1.0)", "secondaryAlbedo": "rgba(35, 36, 39, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_top_frame_13.userData.actionProfile = {"animationRole": "detachable-shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_top_frame_13);
  nodes["kb-top-frame"] = node_kb_top_frame_13;
  const mesh_kb_top_frame_13Geometry = endpoint_kb_top_frame_13
    ? new THREE.CylinderGeometry(endpoint_kb_top_frame_13.endRadius, endpoint_kb_top_frame_13.baseRadius, endpoint_kb_top_frame_13.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_kb_top_frame_13) {
    mesh_kb_top_frame_13Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_top_frame_13 = new THREE.Mesh(
    mesh_kb_top_frame_13Geometry,
    materialMap["case-charcoal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_top_frame_13.name = "Top case frame";
  if (endpoint_kb_top_frame_13) {
    mesh_kb_top_frame_13.position.copy(endpoint_kb_top_frame_13.midpoint);
    mesh_kb_top_frame_13.quaternion.copy(endpoint_kb_top_frame_13.quaternion);
  }
  mesh_kb_top_frame_13.castShadow = options.castShadow ?? true;
  mesh_kb_top_frame_13.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_top_frame_13.userData.sculptComponent = {"id": "kb-top-frame", "name": "Top case frame", "level": "macro", "role": "shell", "importance": 0.8, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Upper ring of the two-piece case above the visible parting line, with the chamfered rim and the key well. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-top-frame-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.11, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.188, "height": 0.11, "depth": 1.0925, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "case-charcoal", "materialLayers": ["case-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "frame-bosses", "kind": "boss", "description": "Screw bosses under the frame walls.", "geometryEffect": "socket", "parameters": {"count": 6}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(35, 36, 39, 1.0)", "secondaryAlbedo": "rgba(35, 36, 39, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_top_frame_13.add(mesh_kb_top_frame_13);
  meshes["kb-top-frame"] = mesh_kb_top_frame_13;
  colliders["kb-top-frame"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_top_frame_13);

  const endpoint_kb_switches_14 = makeAttachmentEndpoint(null);
  const node_kb_switches_14 = new THREE.Group();
  node_kb_switches_14.name = "Switches (68)__pivot";
  node_kb_switches_14.scale.set(1, 1, 1);
  if (endpoint_kb_switches_14) {
    node_kb_switches_14.position.copy(endpoint_kb_switches_14.start);
    node_kb_switches_14.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_switches_14.position.set(0.0, 0.0, 0.0);
    node_kb_switches_14.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_switches_14.userData.sculptComponent = {"id": "kb-switches", "name": "Switches (68)", "level": "macro", "role": "switch-set", "importance": 0.85, "confidence": 0.6, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "MX-style switches clipped into the plate: top housing, cross stem, bottom housing, copper pins; they lift as one whole layer. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "kb-switches-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.116, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.116, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "switch-top", "materialLayers": ["switch-top", "switch-stem", "switch-bottom", "switch-leaf"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cross-stem", "kind": "ridge", "description": "MX cross stem 4.1 x 1.17 mm above the top housing.", "geometryEffect": "geometry", "parameters": {"cross": [0.041, 0.0117]}, "evidenceRefs": ["research:keyboard-teardowns"]}, {"id": "led-window", "kind": "hole", "description": "Rectangular LED window on the north side of the top housing.", "geometryEffect": "cut", "parameters": {}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 229, 218, 1.0)", "secondaryAlbedo": "rgba(233, 229, 218, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_switches_14.userData.actionProfile = {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-plate"] ?? root).add(node_kb_switches_14);
  nodes["kb-switches"] = node_kb_switches_14;
  const mesh_kb_switches_14Geometry = endpoint_kb_switches_14
    ? new THREE.CylinderGeometry(endpoint_kb_switches_14.endRadius, endpoint_kb_switches_14.baseRadius, endpoint_kb_switches_14.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_switches_14) {
    mesh_kb_switches_14Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_switches_14 = new THREE.Mesh(
    mesh_kb_switches_14Geometry,
    materialMap["switch-top"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_switches_14.name = "Switches (68)";
  if (endpoint_kb_switches_14) {
    mesh_kb_switches_14.position.copy(endpoint_kb_switches_14.midpoint);
    mesh_kb_switches_14.quaternion.copy(endpoint_kb_switches_14.quaternion);
  }
  mesh_kb_switches_14.castShadow = options.castShadow ?? true;
  mesh_kb_switches_14.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_switches_14.userData.sculptComponent = {"id": "kb-switches", "name": "Switches (68)", "level": "macro", "role": "switch-set", "importance": 0.85, "confidence": 0.6, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "MX-style switches clipped into the plate: top housing, cross stem, bottom housing, copper pins; they lift as one whole layer. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "kb-switches-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.116, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.116, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "switch-top", "materialLayers": ["switch-top", "switch-stem", "switch-bottom", "switch-leaf"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cross-stem", "kind": "ridge", "description": "MX cross stem 4.1 x 1.17 mm above the top housing.", "geometryEffect": "geometry", "parameters": {"cross": [0.041, 0.0117]}, "evidenceRefs": ["research:keyboard-teardowns"]}, {"id": "led-window", "kind": "hole", "description": "Rectangular LED window on the north side of the top housing.", "geometryEffect": "cut", "parameters": {}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(233, 229, 218, 1.0)", "secondaryAlbedo": "rgba(233, 229, 218, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_switches_14.add(mesh_kb_switches_14);
  meshes["kb-switches"] = mesh_kb_switches_14;
  colliders["kb-switches"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_switches_14);

  const endpoint_kb_pcb_15 = makeAttachmentEndpoint(null);
  const node_kb_pcb_15 = new THREE.Group();
  node_kb_pcb_15.name = "PCB with hot-swap sockets__pivot";
  node_kb_pcb_15.scale.set(1, 1, 1);
  if (endpoint_kb_pcb_15) {
    node_kb_pcb_15.position.copy(endpoint_kb_pcb_15.start);
    node_kb_pcb_15.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_pcb_15.position.set(0.0, 0.0, 0.0);
    node_kb_pcb_15.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_pcb_15.userData.sculptComponent = {"id": "kb-pcb", "name": "PCB with hot-swap sockets", "level": "macro", "role": "circuit-board", "importance": 0.75, "confidence": 0.6, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "1.6 mm FR4 board: switch footprints, per-key LEDs, MCU and 2.4 GHz module on top, hot-swap sockets underneath. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-pcb-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.016, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.068, "height": 0.016, "depth": 0.9725, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "kb-stabilizers-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "pcb-gold", "ic-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hotswap-sockets", "kind": "boss", "description": "Black hot-swap sockets under every switch footprint.", "geometryEffect": "instanced-relief", "parameters": {"count": 68}, "evidenceRefs": ["research:keyboard-teardowns"]}, {"id": "pcb-print", "kind": "decal", "description": "Gold pads, traces and white silkscreen on the black solder mask.", "geometryEffect": "decal", "parameters": {"atlas": "pcb canvas"}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_pcb_15.userData.actionProfile = {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "kb-stabilizers-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_pcb_15);
  nodes["kb-pcb"] = node_kb_pcb_15;
  const mesh_kb_pcb_15Geometry = endpoint_kb_pcb_15
    ? new THREE.CylinderGeometry(endpoint_kb_pcb_15.endRadius, endpoint_kb_pcb_15.baseRadius, endpoint_kb_pcb_15.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_kb_pcb_15) {
    mesh_kb_pcb_15Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_pcb_15 = new THREE.Mesh(
    mesh_kb_pcb_15Geometry,
    materialMap["pcb-black"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_pcb_15.name = "PCB with hot-swap sockets";
  if (endpoint_kb_pcb_15) {
    mesh_kb_pcb_15.position.copy(endpoint_kb_pcb_15.midpoint);
    mesh_kb_pcb_15.quaternion.copy(endpoint_kb_pcb_15.quaternion);
  }
  mesh_kb_pcb_15.castShadow = options.castShadow ?? true;
  mesh_kb_pcb_15.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_pcb_15.userData.sculptComponent = {"id": "kb-pcb", "name": "PCB with hot-swap sockets", "level": "macro", "role": "circuit-board", "importance": 0.75, "confidence": 0.6, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "1.6 mm FR4 board: switch footprints, per-key LEDs, MCU and 2.4 GHz module on top, hot-swap sockets underneath. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-pcb-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.016, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.068, "height": 0.016, "depth": 0.9725, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "kb-stabilizers-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "pcb-gold", "ic-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hotswap-sockets", "kind": "boss", "description": "Black hot-swap sockets under every switch footprint.", "geometryEffect": "instanced-relief", "parameters": {"count": 68}, "evidenceRefs": ["research:keyboard-teardowns"]}, {"id": "pcb-print", "kind": "decal", "description": "Gold pads, traces and white silkscreen on the black solder mask.", "geometryEffect": "decal", "parameters": {"atlas": "pcb canvas"}, "evidenceRefs": ["research:keyboard-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_pcb_15.add(mesh_kb_pcb_15);
  meshes["kb-pcb"] = mesh_kb_pcb_15;
  colliders["kb-pcb"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_pcb_15);
  const socket_kb_pcb_kb_stabilizers_mount_0 = new THREE.Object3D();
  socket_kb_pcb_kb_stabilizers_mount_0.name = "kb-stabilizers-mount";
  socket_kb_pcb_kb_stabilizers_mount_0.position.set(0.0, 0.0, 0.0);
  socket_kb_pcb_kb_stabilizers_mount_0.rotation.set(0, 0, 0);
  socket_kb_pcb_kb_stabilizers_mount_0.userData.socket = {"id": "kb-stabilizers-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_kb_pcb_15.add(socket_kb_pcb_kb_stabilizers_mount_0);
  sockets["kb-pcb:kb-stabilizers-mount"] = socket_kb_pcb_kb_stabilizers_mount_0;

  const endpoint_kb_stabilizers_16 = makeAttachmentEndpoint(null);
  const node_kb_stabilizers_16 = new THREE.Group();
  node_kb_stabilizers_16.name = "Stabilizers (4)__pivot";
  node_kb_stabilizers_16.scale.set(1, 1, 1);
  if (endpoint_kb_stabilizers_16) {
    node_kb_stabilizers_16.position.copy(endpoint_kb_stabilizers_16.start);
    node_kb_stabilizers_16.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_stabilizers_16.position.set(0.0, 0.0, 0.0);
    node_kb_stabilizers_16.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_stabilizers_16.userData.sculptComponent = {"id": "kb-stabilizers", "name": "Stabilizers (4)", "level": "meso", "role": "stabilizer-set", "importance": 0.6, "confidence": 0.6, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "PCB-mounted stabilizers under Space (6.25u), Backspace (2u), Enter and left Shift (2.25u): housings, stems, wire. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-pcb", "attachment": {"parentId": "kb-pcb", "parentSocket": "kb-stabilizers-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.12, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.12, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "stab-housing", "materialLayers": ["stab-housing", "switch-stem", "stab-wire"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(30, 31, 33, 1.0)", "secondaryAlbedo": "rgba(30, 31, 33, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_stabilizers_16.userData.actionProfile = {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-pcb"] ?? root).add(node_kb_stabilizers_16);
  nodes["kb-stabilizers"] = node_kb_stabilizers_16;
  const mesh_kb_stabilizers_16Geometry = endpoint_kb_stabilizers_16
    ? new THREE.CylinderGeometry(endpoint_kb_stabilizers_16.endRadius, endpoint_kb_stabilizers_16.baseRadius, endpoint_kb_stabilizers_16.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_stabilizers_16) {
    mesh_kb_stabilizers_16Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_stabilizers_16 = new THREE.Mesh(
    mesh_kb_stabilizers_16Geometry,
    materialMap["stab-housing"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_stabilizers_16.name = "Stabilizers (4)";
  if (endpoint_kb_stabilizers_16) {
    mesh_kb_stabilizers_16.position.copy(endpoint_kb_stabilizers_16.midpoint);
    mesh_kb_stabilizers_16.quaternion.copy(endpoint_kb_stabilizers_16.quaternion);
  }
  mesh_kb_stabilizers_16.castShadow = options.castShadow ?? true;
  mesh_kb_stabilizers_16.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_stabilizers_16.userData.sculptComponent = {"id": "kb-stabilizers", "name": "Stabilizers (4)", "level": "meso", "role": "stabilizer-set", "importance": 0.6, "confidence": 0.6, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "PCB-mounted stabilizers under Space (6.25u), Backspace (2u), Enter and left Shift (2.25u): housings, stems, wire. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-pcb", "attachment": {"parentId": "kb-pcb", "parentSocket": "kb-stabilizers-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.12, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.12, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "stab-housing", "materialLayers": ["stab-housing", "switch-stem", "stab-wire"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(30, 31, 33, 1.0)", "secondaryAlbedo": "rgba(30, 31, 33, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_stabilizers_16.add(mesh_kb_stabilizers_16);
  meshes["kb-stabilizers"] = mesh_kb_stabilizers_16;
  colliders["kb-stabilizers"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_stabilizers_16);

  const endpoint_kb_gaskets_17 = makeAttachmentEndpoint(null);
  const node_kb_gaskets_17 = new THREE.Group();
  node_kb_gaskets_17.name = "Gasket strips (12)__pivot";
  node_kb_gaskets_17.scale.set(1, 1, 1);
  if (endpoint_kb_gaskets_17) {
    node_kb_gaskets_17.position.copy(endpoint_kb_gaskets_17.start);
    node_kb_gaskets_17.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_gaskets_17.position.set(0.0, 0.0, 0.0);
    node_kb_gaskets_17.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_gaskets_17.userData.sculptComponent = {"id": "kb-gaskets", "name": "Gasket strips (12)", "level": "micro", "role": "gasket", "importance": 0.4, "confidence": 0.5, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Poron gasket strips on the plate edges that float it between frame and case. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "kb-gaskets-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.2, "height": 0.03, "depth": 0.04, "units": "world (1 = 100 mm)", "confidence": 0.5}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "rides-parent", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "silicone-gasket", "materialLayers": ["silicone-gasket"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 60, 64, 1.0)", "secondaryAlbedo": "rgba(58, 60, 64, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_gaskets_17.userData.actionProfile = {"animationRole": "rides-parent", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-plate"] ?? root).add(node_kb_gaskets_17);
  nodes["kb-gaskets"] = node_kb_gaskets_17;
  const mesh_kb_gaskets_17Geometry = endpoint_kb_gaskets_17
    ? new THREE.CylinderGeometry(endpoint_kb_gaskets_17.endRadius, endpoint_kb_gaskets_17.baseRadius, endpoint_kb_gaskets_17.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_gaskets_17) {
    mesh_kb_gaskets_17Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_gaskets_17 = new THREE.Mesh(
    mesh_kb_gaskets_17Geometry,
    materialMap["silicone-gasket"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_gaskets_17.name = "Gasket strips (12)";
  if (endpoint_kb_gaskets_17) {
    mesh_kb_gaskets_17.position.copy(endpoint_kb_gaskets_17.midpoint);
    mesh_kb_gaskets_17.quaternion.copy(endpoint_kb_gaskets_17.quaternion);
  }
  mesh_kb_gaskets_17.castShadow = options.castShadow ?? true;
  mesh_kb_gaskets_17.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_gaskets_17.userData.sculptComponent = {"id": "kb-gaskets", "name": "Gasket strips (12)", "level": "micro", "role": "gasket", "importance": 0.4, "confidence": 0.5, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Poron gasket strips on the plate edges that float it between frame and case. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-plate", "attachment": {"parentId": "kb-plate", "parentSocket": "kb-gaskets-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.2, "height": 0.03, "depth": 0.04, "units": "world (1 = 100 mm)", "confidence": 0.5}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "rides-parent", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "silicone-gasket", "materialLayers": ["silicone-gasket"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 60, 64, 1.0)", "secondaryAlbedo": "rgba(58, 60, 64, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_gaskets_17.add(mesh_kb_gaskets_17);
  meshes["kb-gaskets"] = mesh_kb_gaskets_17;
  colliders["kb-gaskets"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_gaskets_17);

  const endpoint_kb_plate_foam_18 = makeAttachmentEndpoint(null);
  const node_kb_plate_foam_18 = new THREE.Group();
  node_kb_plate_foam_18.name = "Plate foam (Poron)__pivot";
  node_kb_plate_foam_18.scale.set(1, 1, 1);
  if (endpoint_kb_plate_foam_18) {
    node_kb_plate_foam_18.position.copy(endpoint_kb_plate_foam_18.start);
    node_kb_plate_foam_18.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_plate_foam_18.position.set(0.0, 0.0, 0.0);
    node_kb_plate_foam_18.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_plate_foam_18.userData.sculptComponent = {"id": "kb-plate-foam", "name": "Plate foam (Poron)", "level": "meso", "role": "foam", "importance": 0.5, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Foam sheet between plate and PCB with the same switch cut-outs as the plate. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-plate-foam-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.03, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-poron", "materialLayers": ["foam-poron"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(92, 95, 100, 1.0)", "secondaryAlbedo": "rgba(92, 95, 100, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_plate_foam_18.userData.actionProfile = {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_plate_foam_18);
  nodes["kb-plate-foam"] = node_kb_plate_foam_18;
  const mesh_kb_plate_foam_18Geometry = endpoint_kb_plate_foam_18
    ? new THREE.CylinderGeometry(endpoint_kb_plate_foam_18.endRadius, endpoint_kb_plate_foam_18.baseRadius, endpoint_kb_plate_foam_18.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_kb_plate_foam_18) {
    mesh_kb_plate_foam_18Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_plate_foam_18 = new THREE.Mesh(
    mesh_kb_plate_foam_18Geometry,
    materialMap["foam-poron"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_plate_foam_18.name = "Plate foam (Poron)";
  if (endpoint_kb_plate_foam_18) {
    mesh_kb_plate_foam_18.position.copy(endpoint_kb_plate_foam_18.midpoint);
    mesh_kb_plate_foam_18.quaternion.copy(endpoint_kb_plate_foam_18.quaternion);
  }
  mesh_kb_plate_foam_18.castShadow = options.castShadow ?? true;
  mesh_kb_plate_foam_18.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_plate_foam_18.userData.sculptComponent = {"id": "kb-plate-foam", "name": "Plate foam (Poron)", "level": "meso", "role": "foam", "importance": 0.5, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Foam sheet between plate and PCB with the same switch cut-outs as the plate. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-plate-foam-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.03, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-poron", "materialLayers": ["foam-poron"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(92, 95, 100, 1.0)", "secondaryAlbedo": "rgba(92, 95, 100, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_plate_foam_18.add(mesh_kb_plate_foam_18);
  meshes["kb-plate-foam"] = mesh_kb_plate_foam_18;
  colliders["kb-plate-foam"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_plate_foam_18);

  const endpoint_kb_switch_pad_19 = makeAttachmentEndpoint(null);
  const node_kb_switch_pad_19 = new THREE.Group();
  node_kb_switch_pad_19.name = "Switch pad (IXPE)__pivot";
  node_kb_switch_pad_19.scale.set(1, 1, 1);
  if (endpoint_kb_switch_pad_19) {
    node_kb_switch_pad_19.position.copy(endpoint_kb_switch_pad_19.start);
    node_kb_switch_pad_19.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_switch_pad_19.position.set(0.0, 0.0, 0.0);
    node_kb_switch_pad_19.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_switch_pad_19.userData.sculptComponent = {"id": "kb-switch-pad", "name": "Switch pad (IXPE)", "level": "meso", "role": "foam", "importance": 0.45, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thin IXPE sheet on the PCB under the switches, holes for pins and centre posts. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-switch-pad-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.005, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.005, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-ixpe", "materialLayers": ["foam-ixpe"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(236, 235, 230, 1.0)", "secondaryAlbedo": "rgba(236, 235, 230, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_switch_pad_19.userData.actionProfile = {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_switch_pad_19);
  nodes["kb-switch-pad"] = node_kb_switch_pad_19;
  const mesh_kb_switch_pad_19Geometry = endpoint_kb_switch_pad_19
    ? new THREE.CylinderGeometry(endpoint_kb_switch_pad_19.endRadius, endpoint_kb_switch_pad_19.baseRadius, endpoint_kb_switch_pad_19.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_kb_switch_pad_19) {
    mesh_kb_switch_pad_19Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_switch_pad_19 = new THREE.Mesh(
    mesh_kb_switch_pad_19Geometry,
    materialMap["foam-ixpe"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_switch_pad_19.name = "Switch pad (IXPE)";
  if (endpoint_kb_switch_pad_19) {
    mesh_kb_switch_pad_19.position.copy(endpoint_kb_switch_pad_19.midpoint);
    mesh_kb_switch_pad_19.quaternion.copy(endpoint_kb_switch_pad_19.quaternion);
  }
  mesh_kb_switch_pad_19.castShadow = options.castShadow ?? true;
  mesh_kb_switch_pad_19.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_switch_pad_19.userData.sculptComponent = {"id": "kb-switch-pad", "name": "Switch pad (IXPE)", "level": "meso", "role": "foam", "importance": 0.45, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thin IXPE sheet on the PCB under the switches, holes for pins and centre posts. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-switch-pad-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.005, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.005, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-ixpe", "materialLayers": ["foam-ixpe"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(236, 235, 230, 1.0)", "secondaryAlbedo": "rgba(236, 235, 230, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_switch_pad_19.add(mesh_kb_switch_pad_19);
  meshes["kb-switch-pad"] = mesh_kb_switch_pad_19;
  colliders["kb-switch-pad"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_switch_pad_19);

  const endpoint_kb_bottom_foam_20 = makeAttachmentEndpoint(null);
  const node_kb_bottom_foam_20 = new THREE.Group();
  node_kb_bottom_foam_20.name = "Case foam__pivot";
  node_kb_bottom_foam_20.scale.set(1, 1, 1);
  if (endpoint_kb_bottom_foam_20) {
    node_kb_bottom_foam_20.position.copy(endpoint_kb_bottom_foam_20.start);
    node_kb_bottom_foam_20.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_bottom_foam_20.position.set(0.0, 0.0, 0.0);
    node_kb_bottom_foam_20.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_bottom_foam_20.userData.sculptComponent = {"id": "kb-bottom-foam", "name": "Case foam", "level": "meso", "role": "foam", "importance": 0.45, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Dampening foam on the case floor with cut-outs for battery and daughterboard. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-bottom-foam-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.03, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-bottom", "materialLayers": ["foam-bottom"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(42, 43, 46, 1.0)", "secondaryAlbedo": "rgba(42, 43, 46, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_bottom_foam_20.userData.actionProfile = {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_bottom_foam_20);
  nodes["kb-bottom-foam"] = node_kb_bottom_foam_20;
  const mesh_kb_bottom_foam_20Geometry = endpoint_kb_bottom_foam_20
    ? new THREE.CylinderGeometry(endpoint_kb_bottom_foam_20.endRadius, endpoint_kb_bottom_foam_20.baseRadius, endpoint_kb_bottom_foam_20.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_kb_bottom_foam_20) {
    mesh_kb_bottom_foam_20Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_bottom_foam_20 = new THREE.Mesh(
    mesh_kb_bottom_foam_20Geometry,
    materialMap["foam-bottom"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_bottom_foam_20.name = "Case foam";
  if (endpoint_kb_bottom_foam_20) {
    mesh_kb_bottom_foam_20.position.copy(endpoint_kb_bottom_foam_20.midpoint);
    mesh_kb_bottom_foam_20.quaternion.copy(endpoint_kb_bottom_foam_20.quaternion);
  }
  mesh_kb_bottom_foam_20.castShadow = options.castShadow ?? true;
  mesh_kb_bottom_foam_20.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_bottom_foam_20.userData.sculptComponent = {"id": "kb-bottom-foam", "name": "Case foam", "level": "meso", "role": "foam", "importance": 0.45, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Dampening foam on the case floor with cut-outs for battery and daughterboard. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-bottom-foam-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.048, "height": 0.03, "depth": 0.9525, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-sheet", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "foam-bottom", "materialLayers": ["foam-bottom"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(42, 43, 46, 1.0)", "secondaryAlbedo": "rgba(42, 43, 46, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_bottom_foam_20.add(mesh_kb_bottom_foam_20);
  meshes["kb-bottom-foam"] = mesh_kb_bottom_foam_20;
  colliders["kb-bottom-foam"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_bottom_foam_20);

  const endpoint_kb_battery_21 = makeAttachmentEndpoint(null);
  const node_kb_battery_21 = new THREE.Group();
  node_kb_battery_21.name = "Battery (Li-Po pouch)__pivot";
  node_kb_battery_21.scale.set(1, 1, 1);
  if (endpoint_kb_battery_21) {
    node_kb_battery_21.position.copy(endpoint_kb_battery_21.start);
    node_kb_battery_21.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_battery_21.position.set(0.0, 0.0, 0.0);
    node_kb_battery_21.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_battery_21.userData.sculptComponent = {"id": "kb-battery", "name": "Battery (Li-Po pouch)", "level": "meso", "role": "battery", "importance": 0.55, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Flat pouch cell on the case floor with its lead and connector. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-battery-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.028, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 0.028, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "battery-pouch", "materialLayers": ["battery-pouch", "wire-red", "wire-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(174, 179, 184, 1.0)", "secondaryAlbedo": "rgba(174, 179, 184, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_battery_21.userData.actionProfile = {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_battery_21);
  nodes["kb-battery"] = node_kb_battery_21;
  const mesh_kb_battery_21Geometry = endpoint_kb_battery_21
    ? new THREE.CylinderGeometry(endpoint_kb_battery_21.endRadius, endpoint_kb_battery_21.baseRadius, endpoint_kb_battery_21.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_battery_21) {
    mesh_kb_battery_21Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_battery_21 = new THREE.Mesh(
    mesh_kb_battery_21Geometry,
    materialMap["battery-pouch"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_battery_21.name = "Battery (Li-Po pouch)";
  if (endpoint_kb_battery_21) {
    mesh_kb_battery_21.position.copy(endpoint_kb_battery_21.midpoint);
    mesh_kb_battery_21.quaternion.copy(endpoint_kb_battery_21.quaternion);
  }
  mesh_kb_battery_21.castShadow = options.castShadow ?? true;
  mesh_kb_battery_21.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_battery_21.userData.sculptComponent = {"id": "kb-battery", "name": "Battery (Li-Po pouch)", "level": "meso", "role": "battery", "importance": 0.55, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Flat pouch cell on the case floor with its lead and connector. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-battery-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.028, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 0.028, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "battery-pouch", "materialLayers": ["battery-pouch", "wire-red", "wire-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(174, 179, 184, 1.0)", "secondaryAlbedo": "rgba(174, 179, 184, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_battery_21.add(mesh_kb_battery_21);
  meshes["kb-battery"] = mesh_kb_battery_21;
  colliders["kb-battery"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_battery_21);

  const endpoint_kb_daughterboard_22 = makeAttachmentEndpoint(null);
  const node_kb_daughterboard_22 = new THREE.Group();
  node_kb_daughterboard_22.name = "USB-C daughterboard__pivot";
  node_kb_daughterboard_22.scale.set(1, 1, 1);
  if (endpoint_kb_daughterboard_22) {
    node_kb_daughterboard_22.position.copy(endpoint_kb_daughterboard_22.start);
    node_kb_daughterboard_22.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_daughterboard_22.position.set(0.0, 0.0, 0.0);
    node_kb_daughterboard_22.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_daughterboard_22.userData.sculptComponent = {"id": "kb-daughterboard", "name": "USB-C daughterboard", "level": "meso", "role": "circuit-board", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Small board at the back wall carrying the USB-C receptacle and the 2.4G/BT/USB mode switch, with its cable. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-daughterboard-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.012, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.3, "height": 0.012, "depth": 0.16, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "metal-steel", "fpc-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_daughterboard_22.userData.actionProfile = {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_daughterboard_22);
  nodes["kb-daughterboard"] = node_kb_daughterboard_22;
  const mesh_kb_daughterboard_22Geometry = endpoint_kb_daughterboard_22
    ? new THREE.CylinderGeometry(endpoint_kb_daughterboard_22.endRadius, endpoint_kb_daughterboard_22.baseRadius, endpoint_kb_daughterboard_22.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_kb_daughterboard_22) {
    mesh_kb_daughterboard_22Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_daughterboard_22 = new THREE.Mesh(
    mesh_kb_daughterboard_22Geometry,
    materialMap["pcb-black"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_daughterboard_22.name = "USB-C daughterboard";
  if (endpoint_kb_daughterboard_22) {
    mesh_kb_daughterboard_22.position.copy(endpoint_kb_daughterboard_22.midpoint);
    mesh_kb_daughterboard_22.quaternion.copy(endpoint_kb_daughterboard_22.quaternion);
  }
  mesh_kb_daughterboard_22.castShadow = options.castShadow ?? true;
  mesh_kb_daughterboard_22.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_daughterboard_22.userData.sculptComponent = {"id": "kb-daughterboard", "name": "USB-C daughterboard", "level": "meso", "role": "circuit-board", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Small board at the back wall carrying the USB-C receptacle and the 2.4G/BT/USB mode switch, with its cable. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-daughterboard-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.012, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.3, "height": 0.012, "depth": 0.16, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "metal-steel", "fpc-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_daughterboard_22.add(mesh_kb_daughterboard_22);
  meshes["kb-daughterboard"] = mesh_kb_daughterboard_22;
  colliders["kb-daughterboard"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_daughterboard_22);

  const endpoint_kb_screws_23 = makeAttachmentEndpoint(null);
  const node_kb_screws_23 = new THREE.Group();
  node_kb_screws_23.name = "Case screws (6)__pivot";
  node_kb_screws_23.scale.set(1, 1, 1);
  if (endpoint_kb_screws_23) {
    node_kb_screws_23.position.copy(endpoint_kb_screws_23.start);
    node_kb_screws_23.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_kb_screws_23.position.set(0.0, 0.0, 0.0);
    node_kb_screws_23.rotation.set(0.0, 0.0, 0.0);
  }
  node_kb_screws_23.userData.sculptComponent = {"id": "kb-screws", "name": "Case screws (6)", "level": "micro", "role": "fastener", "importance": 0.35, "confidence": 0.55, "primitive": "lathe", "topologyClass": "assembled-solid", "topologyRationale": "Phillips screws from the underside into the frame bosses. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-screws-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.06, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.035, "height": 0.06, "depth": 0.035, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "metal-steel", "materialLayers": ["metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(185, 188, 192, 1.0)", "secondaryAlbedo": "rgba(185, 188, 192, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_screws_23.userData.actionProfile = {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["kb-case"] ?? root).add(node_kb_screws_23);
  nodes["kb-screws"] = node_kb_screws_23;
  const mesh_kb_screws_23Geometry = endpoint_kb_screws_23
    ? new THREE.CylinderGeometry(endpoint_kb_screws_23.endRadius, endpoint_kb_screws_23.baseRadius, endpoint_kb_screws_23.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  if (!endpoint_kb_screws_23) {
    mesh_kb_screws_23Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_kb_screws_23 = new THREE.Mesh(
    mesh_kb_screws_23Geometry,
    materialMap["metal-steel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_kb_screws_23.name = "Case screws (6)";
  if (endpoint_kb_screws_23) {
    mesh_kb_screws_23.position.copy(endpoint_kb_screws_23.midpoint);
    mesh_kb_screws_23.quaternion.copy(endpoint_kb_screws_23.quaternion);
  }
  mesh_kb_screws_23.castShadow = options.castShadow ?? true;
  mesh_kb_screws_23.receiveShadow = options.receiveShadow ?? true;
  mesh_kb_screws_23.userData.sculptComponent = {"id": "kb-screws", "name": "Case screws (6)", "level": "micro", "role": "fastener", "importance": 0.35, "confidence": 0.55, "primitive": "lathe", "topologyClass": "assembled-solid", "topologyRationale": "Phillips screws from the underside into the frame bosses. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "kb-case", "attachment": {"parentId": "kb-case", "parentSocket": "kb-screws-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.06, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.035, "height": 0.06, "depth": 0.035, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "kb", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "metal-steel", "materialLayers": ["metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:keyboard-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(185, 188, 192, 1.0)", "secondaryAlbedo": "rgba(185, 188, 192, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_kb_screws_23.add(mesh_kb_screws_23);
  meshes["kb-screws"] = mesh_kb_screws_23;
  colliders["kb-screws"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["kb"] ??= [];
  destructionGroups["kb"].push(node_kb_screws_23);

  const endpoint_mouse_body_24 = makeAttachmentEndpoint(null);
  const node_mouse_body_24 = new THREE.Group();
  node_mouse_body_24.name = "Mouse chassis (dark base, chin and thumb flank)__pivot";
  node_mouse_body_24.scale.set(1, 1, 1);
  if (endpoint_mouse_body_24) {
    node_mouse_body_24.position.copy(endpoint_mouse_body_24.start);
    node_mouse_body_24.rotation.set(0.0, -0.46321, 0.0);
  } else {
    node_mouse_body_24.position.set(2.3068, 0.0, -0.2826);
    node_mouse_body_24.rotation.set(0.0, -0.46321, 0.0);
  }
  node_mouse_body_24.userData.sculptComponent = {"id": "mouse-body", "name": "Mouse chassis (dark base, chin and thumb flank)", "level": "macro", "role": "body", "importance": 0.95, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "continuous-sculpt", "topologyRationale": "One continuous lofted shell: flat base, near-vertical pinky strip, flared thumb flank rising to the rear, recessed chin; 1.8 mm wall.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "sectionSweep": {"axis": "z", "param": "zn in [-1,1], theta around the section", "profiles": "mouse.profile (mm)"}, "mouse": {"length": 1.24, "width": 0.64, "height": 0.41, "position": [2.3068, 0.0, -0.2826], "yawDeg": -26.54, "frontFacing": "+Z (buttons towards the reference camera, as in the reference)", "profile": {"top": [[-1.0, 13], [-0.95, 21.8], [-0.85, 30.3], [-0.65, 35.9], [-0.42, 35.9], [-0.25, 35.7], [-0.05, 35.2], [0.2, 32.4], [0.45, 27.6], [0.7, 22.4], [0.85, 18.8], [0.94, 16.6], [1.0, 15.8]], "belt": [[-1.0, 9], [-0.6, 12], [0.6, 12], [1.0, 11]], "halfWidthThumb": [[-1.0, 27.0], [-0.55, 29.8], [-0.1, 29.5], [0.4, 28.2], [0.7, 29.0], [1.0, 28.6]], "halfWidthPinky": [[-1.0, 27.0], [-0.45, 30.2], [0.15, 29.0], [0.6, 26.2], [1.0, 22.8]], "flare": [[-1.0, 0.0], [-0.7, 3.0], [-0.2, 4.0], [0.35, 2.8], [0.75, 0.8], [1.0, 0.0]], "crestX": [[-1.0, 0.0], [-0.4, 0.8], [0.3, 1.2], [1.0, 0.0]], "planExpFront": 6.0, "planExpRear": 2.7, "nUpThumb": 2.3, "nUpPinky": 3.0, "nLo": 5.0, "nLoPinky": 3.3, "scoop": {"depth": 1.7, "y": 17.5, "w": 6.5, "zn": [-0.4, 0.55]}}, "parting": {"thumb": [[-1.0, 10], [-0.92, 15], [-0.78, 24], [-0.6, 29.5], [-0.35, 30.8], [-0.05, 28.0], [0.25, 25.2], [0.55, 22.4], [0.8, 17.8], [0.93, 14.4], [1.0, 13.0]], "pinky": [[-1.0, 10], [-0.9, 8.6], [-0.6, 7.2], [0.55, 7.4], [0.82, 9.4], [0.9, 11.6], [0.95, 13.2], [1.0, 14.2]], "lip": {"center": 13.4, "slope": -0.06}, "seamZn": -0.094, "seamCurve": 0.07, "gap": 0.5, "channel": {"halfWidth": [[0.226, 3.9], [0.36, 5.0], [0.44, 6.3], [0.66, 6.4], [1.0, 6.0]], "uEndZn": 0.226, "recess": 1.3, "blockBottomY": 11.4}, "wheelSlot": {"zn": [0.405, 0.645], "halfWidth": 5.7, "r": 3.0}, "ledZn": 0.23, "led": [5.6, 1.9], "dpi": {"zn": -0.094, "w": 9.2, "d": 6.4, "h": 2.8, "r": 1.8, "gap": 0.55}, "chinRecess": 1.4}, "thickness": {"cream": 1.6, "chassis": 1.8, "channel": 1.4}, "wheel": {"radius": 10.4, "width": 8.2, "zn": 0.525, "protrude": 3.8, "scaleRows": 4, "scalesPerRow": 30}, "sideButtons": [{"id": "front", "zn": [0.276, 0.486], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0}, {"id": "rear", "zn": [0.046, 0.256], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0}], "port": {"y": 7.6, "pocket": [10.2, 7.4, 2.6], "diameter": 5.6}, "internals": {"pcb": {"y": 3.8, "t": 1.6, "zn": [-0.3, 0.9], "inset": 3.0}, "mainSwitchZn": 0.8, "mainSwitchX": 12.0, "sensorZn": 0.09, "dpiSwitchZn": 0.02, "battery": {"zn": [-0.66, -0.34], "size": [22, 5.0], "capacityMah": 350}, "screws": [[19, 0.83], [-19, 0.83], [14, -0.83], [-14, -0.83]], "skates": {"front": [42, 6.5, 0.83], "rear": [40, 7.0, -0.83], "ring": [7.0, 4.6], "t": 0.7}}}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "mouse-mount", "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactType": "rests-on-ground", "embedDepth": 0.001, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.64, "height": 0.41, "depth": 1.24, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [2.3068, 0.0, -0.2826], "rotation": [0, -0.46321, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "mouse-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "shell-mount", "localPosition": [0, 0.2, 0], "normal": [0, 1, 0]}, {"id": "channel-mount", "localPosition": [0, 0.3, 0.3], "normal": [0, 1, 0]}, {"id": "side-button-front", "localPosition": [0.29, 0.18, 0.2], "normal": [1, 0, 0]}, {"id": "side-button-rear", "localPosition": [0.3, 0.19, 0.08], "normal": [1, 0, 0]}, {"id": "mouse-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-side-board-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-lens-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-skates-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "capsule", "offset": [0, 0, 0], "scale": [0.64, 0.41, 1.24], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-charcoal", "materialLayers": ["mouse-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "side-buttons", "kind": "ridge", "description": "Two raised orange buttons on the mouse's left (thumb) flank, +X, image-right in the reference.", "geometryEffect": "socket", "parameters": {"count": 2, "zn": [[0.276, 0.486], [0.046, 0.256]]}, "evidenceRefs": ["zone:mouse"]}, {"id": "usb-c-port", "kind": "hole", "description": "Charging port: round opening with a light ring inside a rounded-rectangle pocket in the chin.", "geometryEffect": "cut", "parameters": {"pocket": [10.2, 7.4, 2.6], "diameter": 5.6, "y": 7.6}, "evidenceRefs": ["zone:mouse"]}, {"id": "shell-seam", "kind": "seam", "description": "Parting lines between chassis, cream shells and channel (0.5 mm gaps).", "geometryEffect": "groove", "parameters": {"width": 0.005, "depth": 0.016}, "evidenceRefs": ["zone:mouse"]}, {"id": "thumb-flank", "kind": "seam", "description": "Dark thumb flank whose upper edge climbs from the front lip to ~30 mm at the rear.", "geometryEffect": "cut", "parameters": {"parting": [[-1.0, 10], [-0.92, 15], [-0.78, 24], [-0.6, 29.5], [-0.35, 30.8], [-0.05, 28.0], [0.25, 25.2], [0.55, 22.4], [0.8, 17.8], [0.93, 14.4], [1.0, 13.0]]}, "evidenceRefs": ["zone:mouse"]}, {"id": "chin-recess", "kind": "groove", "description": "Chin set back under the overhanging button lips.", "geometryEffect": "cut", "parameters": {"recess_mm": 1.4}, "evidenceRefs": ["zone:mouse"]}, {"id": "base-openings", "kind": "hole", "description": "Sensor window and four screw holes in the base (hidden).", "geometryEffect": "cut", "parameters": {"screws": 4}, "evidenceRefs": ["research:mouse-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.65, "bumpAmplitude": 0.0005, "normalPattern": "matte stipple ~40 cycles/unit", "displacementPattern": "thumb groove and front face are geometry", "occlusionPattern": "port cavity and shell overlap shadow; body yields in depth (polygonOffset) under the shell", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(70, 71, 75, 1.0)", "secondaryAlbedo": "rgba(45, 46, 50, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(42, 43, 47, 1.0)"}, {"position": 1.0, "color": "rgba(70, 71, 75, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-charcoal"}, "materialRegions": [{"regionId": "mouse-body-flank", "materialId": "mouse-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/03-mouse-body-flank.png", "bbox": {"x": 3420, "y": 1350, "width": 100, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0008}}, {"regionId": "mouse-body-flank", "materialId": "mouse-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/05-mouse-body-flank.png", "bbox": {"x": 3420, "y": 1350, "width": 100, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0008}}]};
  node_mouse_body_24.userData.actionProfile = {"animationRole": "mouse-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "shell-mount", "localPosition": [0, 0.2, 0], "normal": [0, 1, 0]}, {"id": "channel-mount", "localPosition": [0, 0.3, 0.3], "normal": [0, 1, 0]}, {"id": "side-button-front", "localPosition": [0.29, 0.18, 0.2], "normal": [1, 0, 0]}, {"id": "side-button-rear", "localPosition": [0.3, 0.19, 0.08], "normal": [1, 0, 0]}, {"id": "mouse-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-side-board-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-lens-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-skates-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "capsule", "offset": [0, 0, 0], "scale": [0.64, 0.41, 1.24], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["root"] ?? root).add(node_mouse_body_24);
  nodes["mouse-body"] = node_mouse_body_24;
  const mesh_mouse_body_24Geometry = endpoint_mouse_body_24
    ? new THREE.CylinderGeometry(endpoint_mouse_body_24.endRadius, endpoint_mouse_body_24.baseRadius, endpoint_mouse_body_24.length, 32, 12)
    : buildTaperedSweepGeometry({"stations": [{"position": [0.0, -0.5, 0.0], "rx": 0.06, "rz": 0.04, "twist": 0.0}, {"position": [0.0, -0.1, 0.0], "rx": 0.048, "rz": 0.03, "twist": 0.0}, {"position": [0.0, 0.25, 0.0], "rx": 0.024, "rz": 0.014, "twist": 0.0}, {"position": [0.0, 0.5, 0.0], "rx": 0.0, "rz": 0.0, "twist": 0.0}], "radialSegments": 10, "capEnds": true});
  if (!endpoint_mouse_body_24) {
    mesh_mouse_body_24Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_body_24 = new THREE.Mesh(
    mesh_mouse_body_24Geometry,
    materialMap["mouse-charcoal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_body_24.name = "Mouse chassis (dark base, chin and thumb flank)";
  if (endpoint_mouse_body_24) {
    mesh_mouse_body_24.position.copy(endpoint_mouse_body_24.midpoint);
    mesh_mouse_body_24.quaternion.copy(endpoint_mouse_body_24.quaternion);
  }
  mesh_mouse_body_24.castShadow = options.castShadow ?? true;
  mesh_mouse_body_24.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_body_24.userData.sculptComponent = {"id": "mouse-body", "name": "Mouse chassis (dark base, chin and thumb flank)", "level": "macro", "role": "body", "importance": 0.95, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "continuous-sculpt", "topologyRationale": "One continuous lofted shell: flat base, near-vertical pinky strip, flared thumb flank rising to the rear, recessed chin; 1.8 mm wall.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "sectionSweep": {"axis": "z", "param": "zn in [-1,1], theta around the section", "profiles": "mouse.profile (mm)"}, "mouse": {"length": 1.24, "width": 0.64, "height": 0.41, "position": [2.3068, 0.0, -0.2826], "yawDeg": -26.54, "frontFacing": "+Z (buttons towards the reference camera, as in the reference)", "profile": {"top": [[-1.0, 13], [-0.95, 21.8], [-0.85, 30.3], [-0.65, 35.9], [-0.42, 35.9], [-0.25, 35.7], [-0.05, 35.2], [0.2, 32.4], [0.45, 27.6], [0.7, 22.4], [0.85, 18.8], [0.94, 16.6], [1.0, 15.8]], "belt": [[-1.0, 9], [-0.6, 12], [0.6, 12], [1.0, 11]], "halfWidthThumb": [[-1.0, 27.0], [-0.55, 29.8], [-0.1, 29.5], [0.4, 28.2], [0.7, 29.0], [1.0, 28.6]], "halfWidthPinky": [[-1.0, 27.0], [-0.45, 30.2], [0.15, 29.0], [0.6, 26.2], [1.0, 22.8]], "flare": [[-1.0, 0.0], [-0.7, 3.0], [-0.2, 4.0], [0.35, 2.8], [0.75, 0.8], [1.0, 0.0]], "crestX": [[-1.0, 0.0], [-0.4, 0.8], [0.3, 1.2], [1.0, 0.0]], "planExpFront": 6.0, "planExpRear": 2.7, "nUpThumb": 2.3, "nUpPinky": 3.0, "nLo": 5.0, "nLoPinky": 3.3, "scoop": {"depth": 1.7, "y": 17.5, "w": 6.5, "zn": [-0.4, 0.55]}}, "parting": {"thumb": [[-1.0, 10], [-0.92, 15], [-0.78, 24], [-0.6, 29.5], [-0.35, 30.8], [-0.05, 28.0], [0.25, 25.2], [0.55, 22.4], [0.8, 17.8], [0.93, 14.4], [1.0, 13.0]], "pinky": [[-1.0, 10], [-0.9, 8.6], [-0.6, 7.2], [0.55, 7.4], [0.82, 9.4], [0.9, 11.6], [0.95, 13.2], [1.0, 14.2]], "lip": {"center": 13.4, "slope": -0.06}, "seamZn": -0.094, "seamCurve": 0.07, "gap": 0.5, "channel": {"halfWidth": [[0.226, 3.9], [0.36, 5.0], [0.44, 6.3], [0.66, 6.4], [1.0, 6.0]], "uEndZn": 0.226, "recess": 1.3, "blockBottomY": 11.4}, "wheelSlot": {"zn": [0.405, 0.645], "halfWidth": 5.7, "r": 3.0}, "ledZn": 0.23, "led": [5.6, 1.9], "dpi": {"zn": -0.094, "w": 9.2, "d": 6.4, "h": 2.8, "r": 1.8, "gap": 0.55}, "chinRecess": 1.4}, "thickness": {"cream": 1.6, "chassis": 1.8, "channel": 1.4}, "wheel": {"radius": 10.4, "width": 8.2, "zn": 0.525, "protrude": 3.8, "scaleRows": 4, "scalesPerRow": 30}, "sideButtons": [{"id": "front", "zn": [0.276, 0.486], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0}, {"id": "rear", "zn": [0.046, 0.256], "height": 7.6, "below": 0.5, "protrude": 3.3, "r": 2.0}], "port": {"y": 7.6, "pocket": [10.2, 7.4, 2.6], "diameter": 5.6}, "internals": {"pcb": {"y": 3.8, "t": 1.6, "zn": [-0.3, 0.9], "inset": 3.0}, "mainSwitchZn": 0.8, "mainSwitchX": 12.0, "sensorZn": 0.09, "dpiSwitchZn": 0.02, "battery": {"zn": [-0.66, -0.34], "size": [22, 5.0], "capacityMah": 350}, "screws": [[19, 0.83], [-19, 0.83], [14, -0.83], [-14, -0.83]], "skates": {"front": [42, 6.5, 0.83], "rear": [40, 7.0, -0.83], "ring": [7.0, 4.6], "t": 0.7}}}}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "mouse-mount", "localStart": [0, 0, 0], "localEnd": [0, 0, 0], "contactType": "rests-on-ground", "embedDepth": 0.001, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.64, "height": 0.41, "depth": 1.24, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [2.3068, 0.0, -0.2826], "rotation": [0, -0.46321, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "mouse-root", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "shell-mount", "localPosition": [0, 0.2, 0], "normal": [0, 1, 0]}, {"id": "channel-mount", "localPosition": [0, 0.3, 0.3], "normal": [0, 1, 0]}, {"id": "side-button-front", "localPosition": [0.29, 0.18, 0.2], "normal": [1, 0, 0]}, {"id": "side-button-rear", "localPosition": [0.3, 0.19, 0.08], "normal": [1, 0, 0]}, {"id": "mouse-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-side-board-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-lens-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}, {"id": "mouse-skates-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]}], "collider": {"type": "capsule", "offset": [0, 0, 0], "scale": [0.64, 0.41, 1.24], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-charcoal", "materialLayers": ["mouse-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "side-buttons", "kind": "ridge", "description": "Two raised orange buttons on the mouse's left (thumb) flank, +X, image-right in the reference.", "geometryEffect": "socket", "parameters": {"count": 2, "zn": [[0.276, 0.486], [0.046, 0.256]]}, "evidenceRefs": ["zone:mouse"]}, {"id": "usb-c-port", "kind": "hole", "description": "Charging port: round opening with a light ring inside a rounded-rectangle pocket in the chin.", "geometryEffect": "cut", "parameters": {"pocket": [10.2, 7.4, 2.6], "diameter": 5.6, "y": 7.6}, "evidenceRefs": ["zone:mouse"]}, {"id": "shell-seam", "kind": "seam", "description": "Parting lines between chassis, cream shells and channel (0.5 mm gaps).", "geometryEffect": "groove", "parameters": {"width": 0.005, "depth": 0.016}, "evidenceRefs": ["zone:mouse"]}, {"id": "thumb-flank", "kind": "seam", "description": "Dark thumb flank whose upper edge climbs from the front lip to ~30 mm at the rear.", "geometryEffect": "cut", "parameters": {"parting": [[-1.0, 10], [-0.92, 15], [-0.78, 24], [-0.6, 29.5], [-0.35, 30.8], [-0.05, 28.0], [0.25, 25.2], [0.55, 22.4], [0.8, 17.8], [0.93, 14.4], [1.0, 13.0]]}, "evidenceRefs": ["zone:mouse"]}, {"id": "chin-recess", "kind": "groove", "description": "Chin set back under the overhanging button lips.", "geometryEffect": "cut", "parameters": {"recess_mm": 1.4}, "evidenceRefs": ["zone:mouse"]}, {"id": "base-openings", "kind": "hole", "description": "Sensor window and four screw holes in the base (hidden).", "geometryEffect": "cut", "parameters": {"screws": 4}, "evidenceRefs": ["research:mouse-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.65, "bumpAmplitude": 0.0005, "normalPattern": "matte stipple ~40 cycles/unit", "displacementPattern": "thumb groove and front face are geometry", "occlusionPattern": "port cavity and shell overlap shadow; body yields in depth (polygonOffset) under the shell", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(70, 71, 75, 1.0)", "secondaryAlbedo": "rgba(45, 46, 50, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85, "colorGradient": {"type": "linear", "stops": [{"position": 0.0, "color": "rgba(42, 43, 47, 1.0)"}, {"position": 1.0, "color": "rgba(70, 71, 75, 1.0)"}]}}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-charcoal"}, "materialRegions": [{"regionId": "mouse-body-flank", "materialId": "mouse-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/03-mouse-body-flank.png", "bbox": {"x": 3420, "y": 1350, "width": 100, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0008}}, {"regionId": "mouse-body-flank", "materialId": "mouse-charcoal", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/05-mouse-body-flank.png", "bbox": {"x": 3420, "y": 1350, "width": 100, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0008}}]};
  node_mouse_body_24.add(mesh_mouse_body_24);
  meshes["mouse-body"] = mesh_mouse_body_24;
  colliders["mouse-body"] = {"type": "capsule", "offset": [0, 0, 0], "scale": [0.64, 0.41, 1.24], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_body_24);
  const socket_mouse_body_shell_mount_0 = new THREE.Object3D();
  socket_mouse_body_shell_mount_0.name = "shell-mount";
  socket_mouse_body_shell_mount_0.position.set(0.0, 0.2, 0.0);
  socket_mouse_body_shell_mount_0.rotation.set(0, 0, 0);
  socket_mouse_body_shell_mount_0.userData.socket = {"id": "shell-mount", "localPosition": [0, 0.2, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_shell_mount_0);
  sockets["mouse-body:shell-mount"] = socket_mouse_body_shell_mount_0;
  const socket_mouse_body_channel_mount_1 = new THREE.Object3D();
  socket_mouse_body_channel_mount_1.name = "channel-mount";
  socket_mouse_body_channel_mount_1.position.set(0.0, 0.3, 0.3);
  socket_mouse_body_channel_mount_1.rotation.set(0, 0, 0);
  socket_mouse_body_channel_mount_1.userData.socket = {"id": "channel-mount", "localPosition": [0, 0.3, 0.3], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_channel_mount_1);
  sockets["mouse-body:channel-mount"] = socket_mouse_body_channel_mount_1;
  const socket_mouse_body_side_button_front_2 = new THREE.Object3D();
  socket_mouse_body_side_button_front_2.name = "side-button-front";
  socket_mouse_body_side_button_front_2.position.set(0.29, 0.18, 0.2);
  socket_mouse_body_side_button_front_2.rotation.set(0, 0, 0);
  socket_mouse_body_side_button_front_2.userData.socket = {"id": "side-button-front", "localPosition": [0.29, 0.18, 0.2], "normal": [1, 0, 0]};
  node_mouse_body_24.add(socket_mouse_body_side_button_front_2);
  sockets["mouse-body:side-button-front"] = socket_mouse_body_side_button_front_2;
  const socket_mouse_body_side_button_rear_3 = new THREE.Object3D();
  socket_mouse_body_side_button_rear_3.name = "side-button-rear";
  socket_mouse_body_side_button_rear_3.position.set(0.3, 0.19, 0.08);
  socket_mouse_body_side_button_rear_3.rotation.set(0, 0, 0);
  socket_mouse_body_side_button_rear_3.userData.socket = {"id": "side-button-rear", "localPosition": [0.3, 0.19, 0.08], "normal": [1, 0, 0]};
  node_mouse_body_24.add(socket_mouse_body_side_button_rear_3);
  sockets["mouse-body:side-button-rear"] = socket_mouse_body_side_button_rear_3;
  const socket_mouse_body_mouse_pcb_mount_4 = new THREE.Object3D();
  socket_mouse_body_mouse_pcb_mount_4.name = "mouse-pcb-mount";
  socket_mouse_body_mouse_pcb_mount_4.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_pcb_mount_4.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_pcb_mount_4.userData.socket = {"id": "mouse-pcb-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_pcb_mount_4);
  sockets["mouse-body:mouse-pcb-mount"] = socket_mouse_body_mouse_pcb_mount_4;
  const socket_mouse_body_mouse_side_board_mount_5 = new THREE.Object3D();
  socket_mouse_body_mouse_side_board_mount_5.name = "mouse-side-board-mount";
  socket_mouse_body_mouse_side_board_mount_5.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_side_board_mount_5.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_side_board_mount_5.userData.socket = {"id": "mouse-side-board-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_side_board_mount_5);
  sockets["mouse-body:mouse-side-board-mount"] = socket_mouse_body_mouse_side_board_mount_5;
  const socket_mouse_body_mouse_battery_mount_6 = new THREE.Object3D();
  socket_mouse_body_mouse_battery_mount_6.name = "mouse-battery-mount";
  socket_mouse_body_mouse_battery_mount_6.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_battery_mount_6.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_battery_mount_6.userData.socket = {"id": "mouse-battery-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_battery_mount_6);
  sockets["mouse-body:mouse-battery-mount"] = socket_mouse_body_mouse_battery_mount_6;
  const socket_mouse_body_mouse_lens_mount_7 = new THREE.Object3D();
  socket_mouse_body_mouse_lens_mount_7.name = "mouse-lens-mount";
  socket_mouse_body_mouse_lens_mount_7.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_lens_mount_7.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_lens_mount_7.userData.socket = {"id": "mouse-lens-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_lens_mount_7);
  sockets["mouse-body:mouse-lens-mount"] = socket_mouse_body_mouse_lens_mount_7;
  const socket_mouse_body_mouse_screws_mount_8 = new THREE.Object3D();
  socket_mouse_body_mouse_screws_mount_8.name = "mouse-screws-mount";
  socket_mouse_body_mouse_screws_mount_8.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_screws_mount_8.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_screws_mount_8.userData.socket = {"id": "mouse-screws-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_screws_mount_8);
  sockets["mouse-body:mouse-screws-mount"] = socket_mouse_body_mouse_screws_mount_8;
  const socket_mouse_body_mouse_skates_mount_9 = new THREE.Object3D();
  socket_mouse_body_mouse_skates_mount_9.name = "mouse-skates-mount";
  socket_mouse_body_mouse_skates_mount_9.position.set(0.0, 0.0, 0.0);
  socket_mouse_body_mouse_skates_mount_9.rotation.set(0, 0, 0);
  socket_mouse_body_mouse_skates_mount_9.userData.socket = {"id": "mouse-skates-mount", "localPosition": [0, 0, 0], "normal": [0, 1, 0]};
  node_mouse_body_24.add(socket_mouse_body_mouse_skates_mount_9);
  sockets["mouse-body:mouse-skates-mount"] = socket_mouse_body_mouse_skates_mount_9;

  const endpoint_mouse_shell_25 = makeAttachmentEndpoint(null);
  const node_mouse_shell_25 = new THREE.Group();
  node_mouse_shell_25.name = "Mouse palm shell__pivot";
  node_mouse_shell_25.scale.set(1, 1, 1);
  if (endpoint_mouse_shell_25) {
    node_mouse_shell_25.position.copy(endpoint_mouse_shell_25.start);
    node_mouse_shell_25.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_shell_25.position.set(0.0, 0.0, 0.0);
    node_mouse_shell_25.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_shell_25.userData.sculptComponent = {"id": "mouse-shell", "name": "Mouse palm shell", "level": "macro", "role": "shell", "importance": 0.9, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Cream 1.6 mm shell over the rear half, from the DPI seam to the back, down to the parting lines.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "shell-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.4, 0], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.002, "evidenceRefs": ["full-object"], "overlap": 0.002}, "dimensions": {"width": 0.608, "height": 0.3, "depth": 0.682, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "dpi-slot", "localPosition": [0, 0.39, 0.0], "normal": [0, 1, 0]}, {"id": "button-left-hinge", "localPosition": [0.08, 0.37, 0.0], "normal": [0, 1, 0]}, {"id": "button-right-hinge", "localPosition": [-0.08, 0.37, 0.0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "centre-channel", "kind": "groove", "description": "Dark channel between the buttons, wide at the wheel, ending in a U before the DPI.", "geometryEffect": "cut", "parameters": {"halfWidth_mm": [[0.226, 3.9], [0.36, 5.0], [0.44, 6.3], [0.66, 6.4], [1.0, 6.0]], "uEndZn": 0.226}, "evidenceRefs": ["zone:mouse"]}, {"id": "dpi-slot", "kind": "seam", "description": "Slot at the junction of buttons and palm holding the orange DPI button.", "geometryEffect": "cut", "parameters": {"zn": -0.094, "w": 9.2, "d": 6.4, "h": 2.8, "r": 1.8, "gap": 0.55}, "evidenceRefs": ["zone:mouse"]}, {"id": "dpi-seam", "kind": "seam", "description": "Curved seams from the DPI slot down both sides (rear edge of the buttons).", "geometryEffect": "groove", "parameters": {"seamZn": -0.094, "curve": 0.07}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-cream"}, "materialRegions": [{"regionId": "mouse-shell-left-cover", "materialId": "mouse-cream", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/04-mouse-shell-left-cover.png", "bbox": {"x": 2890, "y": 1180, "width": 85, "height": 190}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0019}}]};
  node_mouse_shell_25.userData.actionProfile = {"animationRole": "shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "dpi-slot", "localPosition": [0, 0.39, 0.0], "normal": [0, 1, 0]}, {"id": "button-left-hinge", "localPosition": [0.08, 0.37, 0.0], "normal": [0, 1, 0]}, {"id": "button-right-hinge", "localPosition": [-0.08, 0.37, 0.0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_shell_25);
  nodes["mouse-shell"] = node_mouse_shell_25;
  const mesh_mouse_shell_25Geometry = endpoint_mouse_shell_25
    ? new THREE.CylinderGeometry(endpoint_mouse_shell_25.endRadius, endpoint_mouse_shell_25.baseRadius, endpoint_mouse_shell_25.length, 32, 12)
    : buildTaperedSweepGeometry({"stations": [{"position": [0.0, -0.5, 0.0], "rx": 0.06, "rz": 0.04, "twist": 0.0}, {"position": [0.0, -0.1, 0.0], "rx": 0.048, "rz": 0.03, "twist": 0.0}, {"position": [0.0, 0.25, 0.0], "rx": 0.024, "rz": 0.014, "twist": 0.0}, {"position": [0.0, 0.5, 0.0], "rx": 0.0, "rz": 0.0, "twist": 0.0}], "radialSegments": 10, "capEnds": true});
  if (!endpoint_mouse_shell_25) {
    mesh_mouse_shell_25Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_shell_25 = new THREE.Mesh(
    mesh_mouse_shell_25Geometry,
    materialMap["mouse-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_shell_25.name = "Mouse palm shell";
  if (endpoint_mouse_shell_25) {
    mesh_mouse_shell_25.position.copy(endpoint_mouse_shell_25.midpoint);
    mesh_mouse_shell_25.quaternion.copy(endpoint_mouse_shell_25.quaternion);
  }
  mesh_mouse_shell_25.castShadow = options.castShadow ?? true;
  mesh_mouse_shell_25.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_shell_25.userData.sculptComponent = {"id": "mouse-shell", "name": "Mouse palm shell", "level": "macro", "role": "shell", "importance": 0.9, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Cream 1.6 mm shell over the rear half, from the DPI seam to the back, down to the parting lines.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "shell-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.4, 0], "contactType": "overlap", "embedDepth": 0.002, "gapTolerance": 0.002, "evidenceRefs": ["full-object"], "overlap": 0.002}, "dimensions": {"width": 0.608, "height": 0.3, "depth": 0.682, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "shell", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "dpi-slot", "localPosition": [0, 0.39, 0.0], "normal": [0, 1, 0]}, {"id": "button-left-hinge", "localPosition": [0.08, 0.37, 0.0], "normal": [0, 1, 0]}, {"id": "button-right-hinge", "localPosition": [-0.08, 0.37, 0.0], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "centre-channel", "kind": "groove", "description": "Dark channel between the buttons, wide at the wheel, ending in a U before the DPI.", "geometryEffect": "cut", "parameters": {"halfWidth_mm": [[0.226, 3.9], [0.36, 5.0], [0.44, 6.3], [0.66, 6.4], [1.0, 6.0]], "uEndZn": 0.226}, "evidenceRefs": ["zone:mouse"]}, {"id": "dpi-slot", "kind": "seam", "description": "Slot at the junction of buttons and palm holding the orange DPI button.", "geometryEffect": "cut", "parameters": {"zn": -0.094, "w": 9.2, "d": 6.4, "h": 2.8, "r": 1.8, "gap": 0.55}, "evidenceRefs": ["zone:mouse"]}, {"id": "dpi-seam", "kind": "seam", "description": "Curved seams from the DPI slot down both sides (rear edge of the buttons).", "geometryEffect": "groove", "parameters": {"seamZn": -0.094, "curve": 0.07}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-cream"}, "materialRegions": [{"regionId": "mouse-shell-left-cover", "materialId": "mouse-cream", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/04-mouse-shell-left-cover.png", "bbox": {"x": 2890, "y": 1180, "width": 85, "height": 190}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0019}}]};
  node_mouse_shell_25.add(mesh_mouse_shell_25);
  meshes["mouse-shell"] = mesh_mouse_shell_25;
  colliders["mouse-shell"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_shell_25);
  const socket_mouse_shell_dpi_slot_0 = new THREE.Object3D();
  socket_mouse_shell_dpi_slot_0.name = "dpi-slot";
  socket_mouse_shell_dpi_slot_0.position.set(0.0, 0.39, 0.0);
  socket_mouse_shell_dpi_slot_0.rotation.set(0, 0, 0);
  socket_mouse_shell_dpi_slot_0.userData.socket = {"id": "dpi-slot", "localPosition": [0, 0.39, 0.0], "normal": [0, 1, 0]};
  node_mouse_shell_25.add(socket_mouse_shell_dpi_slot_0);
  sockets["mouse-shell:dpi-slot"] = socket_mouse_shell_dpi_slot_0;
  const socket_mouse_shell_button_left_hinge_1 = new THREE.Object3D();
  socket_mouse_shell_button_left_hinge_1.name = "button-left-hinge";
  socket_mouse_shell_button_left_hinge_1.position.set(0.08, 0.37, 0.0);
  socket_mouse_shell_button_left_hinge_1.rotation.set(0, 0, 0);
  socket_mouse_shell_button_left_hinge_1.userData.socket = {"id": "button-left-hinge", "localPosition": [0.08, 0.37, 0.0], "normal": [0, 1, 0]};
  node_mouse_shell_25.add(socket_mouse_shell_button_left_hinge_1);
  sockets["mouse-shell:button-left-hinge"] = socket_mouse_shell_button_left_hinge_1;
  const socket_mouse_shell_button_right_hinge_2 = new THREE.Object3D();
  socket_mouse_shell_button_right_hinge_2.name = "button-right-hinge";
  socket_mouse_shell_button_right_hinge_2.position.set(-0.08, 0.37, 0.0);
  socket_mouse_shell_button_right_hinge_2.rotation.set(0, 0, 0);
  socket_mouse_shell_button_right_hinge_2.userData.socket = {"id": "button-right-hinge", "localPosition": [-0.08, 0.37, 0.0], "normal": [0, 1, 0]};
  node_mouse_shell_25.add(socket_mouse_shell_button_right_hinge_2);
  sockets["mouse-shell:button-right-hinge"] = socket_mouse_shell_button_right_hinge_2;

  const endpoint_mouse_button_left_26 = makeAttachmentEndpoint(null);
  const node_mouse_button_left_26 = new THREE.Group();
  node_mouse_button_left_26.name = "Mouse left button__pivot";
  node_mouse_button_left_26.scale.set(1, 1, 1);
  if (endpoint_mouse_button_left_26) {
    node_mouse_button_left_26.position.copy(endpoint_mouse_button_left_26.start);
    node_mouse_button_left_26.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_button_left_26.position.set(0.0, 0.0, 0.0);
    node_mouse_button_left_26.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_button_left_26.userData.sculptComponent = {"id": "mouse-button-left", "name": "Mouse left button", "level": "meso", "role": "button", "importance": 0.85, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Front left cream cover, 1.6 mm, thick overhanging front lip, plunger underneath; hinged at the DPI seam.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "button-left-hinge", "localStart": [0, 0, 0], "localEnd": [0, -0.05, 0.5], "contactType": "hinge-overlap", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.27, "height": 0.12, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "button-lip-left", "kind": "bevel", "description": "Thick front lip overhanging the chin with a dark gap.", "geometryEffect": "edgeTreatment", "parameters": {"thickness_mm": 1.6}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_button_left_26.userData.actionProfile = {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-shell"] ?? root).add(node_mouse_button_left_26);
  nodes["mouse-button-left"] = node_mouse_button_left_26;
  const mesh_mouse_button_left_26Geometry = endpoint_mouse_button_left_26
    ? new THREE.CylinderGeometry(endpoint_mouse_button_left_26.endRadius, endpoint_mouse_button_left_26.baseRadius, endpoint_mouse_button_left_26.length, 32, 12)
    : buildTaperedSweepGeometry({"stations": [{"position": [0.0, -0.5, 0.0], "rx": 0.06, "rz": 0.04, "twist": 0.0}, {"position": [0.0, -0.1, 0.0], "rx": 0.048, "rz": 0.03, "twist": 0.0}, {"position": [0.0, 0.25, 0.0], "rx": 0.024, "rz": 0.014, "twist": 0.0}, {"position": [0.0, 0.5, 0.0], "rx": 0.0, "rz": 0.0, "twist": 0.0}], "radialSegments": 10, "capEnds": true});
  if (!endpoint_mouse_button_left_26) {
    mesh_mouse_button_left_26Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_button_left_26 = new THREE.Mesh(
    mesh_mouse_button_left_26Geometry,
    materialMap["mouse-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_button_left_26.name = "Mouse left button";
  if (endpoint_mouse_button_left_26) {
    mesh_mouse_button_left_26.position.copy(endpoint_mouse_button_left_26.midpoint);
    mesh_mouse_button_left_26.quaternion.copy(endpoint_mouse_button_left_26.quaternion);
  }
  mesh_mouse_button_left_26.castShadow = options.castShadow ?? true;
  mesh_mouse_button_left_26.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_button_left_26.userData.sculptComponent = {"id": "mouse-button-left", "name": "Mouse left button", "level": "meso", "role": "button", "importance": 0.85, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Front left cream cover, 1.6 mm, thick overhanging front lip, plunger underneath; hinged at the DPI seam.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "button-left-hinge", "localStart": [0, 0, 0], "localEnd": [0, -0.05, 0.5], "contactType": "hinge-overlap", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.27, "height": 0.12, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "button-lip-left", "kind": "bevel", "description": "Thick front lip overhanging the chin with a dark gap.", "geometryEffect": "edgeTreatment", "parameters": {"thickness_mm": 1.6}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_button_left_26.add(mesh_mouse_button_left_26);
  meshes["mouse-button-left"] = mesh_mouse_button_left_26;
  colliders["mouse-button-left"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_button_left_26);

  const endpoint_mouse_button_right_27 = makeAttachmentEndpoint(null);
  const node_mouse_button_right_27 = new THREE.Group();
  node_mouse_button_right_27.name = "Mouse right button__pivot";
  node_mouse_button_right_27.scale.set(1, 1, 1);
  if (endpoint_mouse_button_right_27) {
    node_mouse_button_right_27.position.copy(endpoint_mouse_button_right_27.start);
    node_mouse_button_right_27.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_button_right_27.position.set(0.0, 0.0, 0.0);
    node_mouse_button_right_27.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_button_right_27.userData.sculptComponent = {"id": "mouse-button-right", "name": "Mouse right button", "level": "meso", "role": "button", "importance": 0.85, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Front right cream cover, 1.6 mm, thick overhanging front lip, plunger underneath; hinged at the DPI seam.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "button-right-hinge", "localStart": [0, 0, 0], "localEnd": [0, -0.05, 0.5], "contactType": "hinge-overlap", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.27, "height": 0.12, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "button-lip-right", "kind": "bevel", "description": "Thick front lip overhanging the chin with a dark gap.", "geometryEffect": "edgeTreatment", "parameters": {"thickness_mm": 1.6}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_button_right_27.userData.actionProfile = {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-shell"] ?? root).add(node_mouse_button_right_27);
  nodes["mouse-button-right"] = node_mouse_button_right_27;
  const mesh_mouse_button_right_27Geometry = endpoint_mouse_button_right_27
    ? new THREE.CylinderGeometry(endpoint_mouse_button_right_27.endRadius, endpoint_mouse_button_right_27.baseRadius, endpoint_mouse_button_right_27.length, 32, 12)
    : buildTaperedSweepGeometry({"stations": [{"position": [0.0, -0.5, 0.0], "rx": 0.06, "rz": 0.04, "twist": 0.0}, {"position": [0.0, -0.1, 0.0], "rx": 0.048, "rz": 0.03, "twist": 0.0}, {"position": [0.0, 0.25, 0.0], "rx": 0.024, "rz": 0.014, "twist": 0.0}, {"position": [0.0, 0.5, 0.0], "rx": 0.0, "rz": 0.0, "twist": 0.0}], "radialSegments": 10, "capEnds": true});
  if (!endpoint_mouse_button_right_27) {
    mesh_mouse_button_right_27Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_button_right_27 = new THREE.Mesh(
    mesh_mouse_button_right_27Geometry,
    materialMap["mouse-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_button_right_27.name = "Mouse right button";
  if (endpoint_mouse_button_right_27) {
    mesh_mouse_button_right_27.position.copy(endpoint_mouse_button_right_27.midpoint);
    mesh_mouse_button_right_27.quaternion.copy(endpoint_mouse_button_right_27.quaternion);
  }
  mesh_mouse_button_right_27.castShadow = options.castShadow ?? true;
  mesh_mouse_button_right_27.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_button_right_27.userData.sculptComponent = {"id": "mouse-button-right", "name": "Mouse right button", "level": "meso", "role": "button", "importance": 0.85, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Front right cream cover, 1.6 mm, thick overhanging front lip, plunger underneath; hinged at the DPI seam.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "button-right-hinge", "localStart": [0, 0, 0], "localEnd": [0, -0.05, 0.5], "contactType": "hinge-overlap", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.27, "height": 0.12, "depth": 0.6, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "hinge", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "rotate-limit", "axis": [1, 0, 0], "minDeg": 0, "maxDeg": 2.5}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-cream", "materialLayers": ["mouse-cream"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "button-lip-right", "kind": "bevel", "description": "Thick front lip overhanging the chin with a dark gap.", "geometryEffect": "edgeTreatment", "parameters": {"thickness_mm": 1.6}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple, low albedo drift (clean cream)", "displacementPattern": "none: thin conforming skin 1.5 mm proud of the body", "occlusionPattern": "vertex AO along the patch borders (button-seam-ao) and the 6 mm skirt into the body", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(234, 224, 205, 1.0)", "secondaryAlbedo": "rgba(217, 207, 190, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_button_right_27.add(mesh_mouse_button_right_27);
  meshes["mouse-button-right"] = mesh_mouse_button_right_27;
  colliders["mouse-button-right"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_button_right_27);

  const endpoint_mouse_channel_28 = makeAttachmentEndpoint(null);
  const node_mouse_channel_28 = new THREE.Group();
  node_mouse_channel_28.name = "Centre channel insert__pivot";
  node_mouse_channel_28.scale.set(1, 1, 1);
  if (endpoint_mouse_channel_28) {
    node_mouse_channel_28.position.copy(endpoint_mouse_channel_28.start);
    node_mouse_channel_28.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_channel_28.position.set(0.0, 0.0, 0.0);
    node_mouse_channel_28.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_channel_28.userData.sculptComponent = {"id": "mouse-channel", "name": "Centre channel insert", "level": "meso", "role": "channel", "importance": 0.75, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Dark 1.4 mm insert recessed 1.3 mm below the buttons; front block above the chin pocket; wheel slot and LED window.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "channel-mount", "localStart": [0, -0.02, -0.25], "localEnd": [0, -0.02, 0.25], "contactType": "embed", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.13, "height": 0.25, "depth": 0.55, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "wheel-slot", "localPosition": [0, 0.25, 0.37], "normal": [0, 1, 0]}, {"id": "led-slot", "localPosition": [0, 0.28, 0.2], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-charcoal", "materialLayers": ["mouse-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "channel-u-end", "kind": "bevel", "description": "U-shaped rear end of the channel before the DPI.", "geometryEffect": "cut", "parameters": {"zn": 0.226}, "evidenceRefs": ["zone:mouse"]}, {"id": "wheel-slot", "kind": "hole", "description": "Rounded slot around the wheel.", "geometryEffect": "cut", "parameters": {"zn": [0.405, 0.645], "halfWidth": 5.7, "r": 3.0}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.6, "bumpAmplitude": 0.0004, "normalPattern": "matte stipple", "displacementPattern": "recessed 1.1 mm below the button skins", "occlusionPattern": "vertex AO at the strip edges", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(70, 71, 75, 1.0)", "secondaryAlbedo": "rgba(45, 46, 50, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_channel_28.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "wheel-slot", "localPosition": [0, 0.25, 0.37], "normal": [0, 1, 0]}, {"id": "led-slot", "localPosition": [0, 0.28, 0.2], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_channel_28);
  nodes["mouse-channel"] = node_mouse_channel_28;
  const mesh_mouse_channel_28Geometry = endpoint_mouse_channel_28
    ? new THREE.CylinderGeometry(endpoint_mouse_channel_28.endRadius, endpoint_mouse_channel_28.baseRadius, endpoint_mouse_channel_28.length, 32, 12)
    : buildTaperedSweepGeometry({"stations": [{"position": [0.0, -0.5, 0.0], "rx": 0.06, "rz": 0.04, "twist": 0.0}, {"position": [0.0, -0.1, 0.0], "rx": 0.048, "rz": 0.03, "twist": 0.0}, {"position": [0.0, 0.25, 0.0], "rx": 0.024, "rz": 0.014, "twist": 0.0}, {"position": [0.0, 0.5, 0.0], "rx": 0.0, "rz": 0.0, "twist": 0.0}], "radialSegments": 10, "capEnds": true});
  if (!endpoint_mouse_channel_28) {
    mesh_mouse_channel_28Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_channel_28 = new THREE.Mesh(
    mesh_mouse_channel_28Geometry,
    materialMap["mouse-charcoal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_channel_28.name = "Centre channel insert";
  if (endpoint_mouse_channel_28) {
    mesh_mouse_channel_28.position.copy(endpoint_mouse_channel_28.midpoint);
    mesh_mouse_channel_28.quaternion.copy(endpoint_mouse_channel_28.quaternion);
  }
  mesh_mouse_channel_28.castShadow = options.castShadow ?? true;
  mesh_mouse_channel_28.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_channel_28.userData.sculptComponent = {"id": "mouse-channel", "name": "Centre channel insert", "level": "meso", "role": "channel", "importance": 0.75, "confidence": 0.8, "primitive": "tapered-sweep", "topologyClass": "conforming-shell", "topologyRationale": "Dark 1.4 mm insert recessed 1.3 mm below the buttons; front block above the chin pocket; wheel slot and LED window.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "channel-mount", "localStart": [0, -0.02, -0.25], "localEnd": [0, -0.02, 0.25], "contactType": "embed", "embedDepth": 0.02, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.13, "height": 0.25, "depth": 0.55, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "wheel-slot", "localPosition": [0, 0.25, 0.37], "normal": [0, 1, 0]}, {"id": "led-slot", "localPosition": [0, 0.28, 0.2], "normal": [0, 1, 0]}], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-charcoal", "materialLayers": ["mouse-charcoal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "channel-u-end", "kind": "bevel", "description": "U-shaped rear end of the channel before the DPI.", "geometryEffect": "cut", "parameters": {"zn": 0.226}, "evidenceRefs": ["zone:mouse"]}, {"id": "wheel-slot", "kind": "hole", "description": "Rounded slot around the wheel.", "geometryEffect": "cut", "parameters": {"zn": [0.405, 0.645], "halfWidth": 5.7, "r": 3.0}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.6, "bumpAmplitude": 0.0004, "normalPattern": "matte stipple", "displacementPattern": "recessed 1.1 mm below the button skins", "occlusionPattern": "vertex AO at the strip edges", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(70, 71, 75, 1.0)", "secondaryAlbedo": "rgba(45, 46, 50, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_channel_28.add(mesh_mouse_channel_28);
  meshes["mouse-channel"] = mesh_mouse_channel_28;
  colliders["mouse-channel"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_channel_28);
  const socket_mouse_channel_wheel_slot_0 = new THREE.Object3D();
  socket_mouse_channel_wheel_slot_0.name = "wheel-slot";
  socket_mouse_channel_wheel_slot_0.position.set(0.0, 0.25, 0.37);
  socket_mouse_channel_wheel_slot_0.rotation.set(0, 0, 0);
  socket_mouse_channel_wheel_slot_0.userData.socket = {"id": "wheel-slot", "localPosition": [0, 0.25, 0.37], "normal": [0, 1, 0]};
  node_mouse_channel_28.add(socket_mouse_channel_wheel_slot_0);
  sockets["mouse-channel:wheel-slot"] = socket_mouse_channel_wheel_slot_0;
  const socket_mouse_channel_led_slot_1 = new THREE.Object3D();
  socket_mouse_channel_led_slot_1.name = "led-slot";
  socket_mouse_channel_led_slot_1.position.set(0.0, 0.28, 0.2);
  socket_mouse_channel_led_slot_1.rotation.set(0, 0, 0);
  socket_mouse_channel_led_slot_1.userData.socket = {"id": "led-slot", "localPosition": [0, 0.28, 0.2], "normal": [0, 1, 0]};
  node_mouse_channel_28.add(socket_mouse_channel_led_slot_1);
  sockets["mouse-channel:led-slot"] = socket_mouse_channel_led_slot_1;

  const attachment_mouse_wheel_29 = {"parentId": "mouse-channel", "parentSocket": "wheel-slot", "localStart": [-0.04, 0, 0], "localEnd": [0.04, 0, 0], "contactType": "axle", "embedDepth": 0.03, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]};
  const endpoint_mouse_wheel_29 = makeAttachmentEndpoint(attachment_mouse_wheel_29);
  const node_mouse_wheel_29 = new THREE.Group();
  node_mouse_wheel_29.name = "Scroll wheel__pivot";
  node_mouse_wheel_29.scale.set(1, 1, 1);
  if (endpoint_mouse_wheel_29) {
    node_mouse_wheel_29.position.copy(endpoint_mouse_wheel_29.start);
    node_mouse_wheel_29.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_wheel_29.position.set(0.0, 0.0, 0.0);
    node_mouse_wheel_29.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_wheel_29.userData.sculptComponent = {"id": "mouse-wheel", "name": "Scroll wheel", "level": "macro", "role": "wheel", "importance": 0.85, "confidence": 0.8, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Rigid wheel: orange rubber tread with scale-like knurls, dark hub, steel axle; spins on a transverse axle.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-channel", "attachment": {"parentId": "mouse-channel", "parentSocket": "wheel-slot", "localStart": [-0.04, 0, 0], "localEnd": [0.04, 0, 0], "contactType": "axle", "embedDepth": 0.03, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.08199999999999999, "height": 0.20800000000000002, "depth": 0.20800000000000002, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "spin", "pivot": {"mode": "axle", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "wheel-rubber", "materialLayers": ["wheel-rubber", "mouse-charcoal", "metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "knurl", "kind": "ridge", "description": "Scale-like knurls on the rubber tread (rows of crescents).", "geometryEffect": "instanced-relief", "parameters": {"rows": 4, "perRow": 30}, "evidenceRefs": ["zone:mouse"]}, {"id": "dark-hub", "kind": "ridge", "description": "Dark grey hub visible on the side of the wheel.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.75, "microRoughness": 0.8, "bumpAmplitude": 0.004, "normalPattern": "rubber stipple", "displacementPattern": "24 knurl lugs per side are geometry", "occlusionPattern": "dark hub inside the tread", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 114, 42, 1.0)", "secondaryAlbedo": "rgba(42, 43, 47, 1.0)", "materialClass": "rubber", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "wheel-rubber"}, "materialRegions": [{"regionId": "wheel-tread", "materialId": "wheel-rubber", "profileId": "rubber.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/05-wheel-tread.png", "bbox": {"x": 3080, "y": 1190, "width": 35, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}, {"regionId": "wheel-tread", "materialId": "wheel-rubber", "profileId": "rubber.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/07-wheel-tread.png", "bbox": {"x": 3080, "y": 1190, "width": 35, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}]};
  node_mouse_wheel_29.userData.actionProfile = {"animationRole": "spin", "pivot": {"mode": "axle", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-channel"] ?? root).add(node_mouse_wheel_29);
  nodes["mouse-wheel"] = node_mouse_wheel_29;
  const mesh_mouse_wheel_29Geometry = endpoint_mouse_wheel_29
    ? new THREE.CylinderGeometry(endpoint_mouse_wheel_29.endRadius, endpoint_mouse_wheel_29.baseRadius, endpoint_mouse_wheel_29.length, 32, 12)
    : new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 16);
  if (!endpoint_mouse_wheel_29) {
    mesh_mouse_wheel_29Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_wheel_29 = new THREE.Mesh(
    mesh_mouse_wheel_29Geometry,
    materialMap["wheel-rubber"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_wheel_29.name = "Scroll wheel";
  if (endpoint_mouse_wheel_29) {
    mesh_mouse_wheel_29.position.copy(endpoint_mouse_wheel_29.midpoint);
    mesh_mouse_wheel_29.quaternion.copy(endpoint_mouse_wheel_29.quaternion);
  }
  mesh_mouse_wheel_29.castShadow = options.castShadow ?? true;
  mesh_mouse_wheel_29.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_wheel_29.userData.sculptComponent = {"id": "mouse-wheel", "name": "Scroll wheel", "level": "macro", "role": "wheel", "importance": 0.85, "confidence": 0.8, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Rigid wheel: orange rubber tread with scale-like knurls, dark hub, steel axle; spins on a transverse axle.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-channel", "attachment": {"parentId": "mouse-channel", "parentSocket": "wheel-slot", "localStart": [-0.04, 0, 0], "localEnd": [0.04, 0, 0], "contactType": "axle", "embedDepth": 0.03, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.08199999999999999, "height": 0.20800000000000002, "depth": 0.20800000000000002, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "spin", "pivot": {"mode": "axle", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "wheel-rubber", "materialLayers": ["wheel-rubber", "mouse-charcoal", "metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "knurl", "kind": "ridge", "description": "Scale-like knurls on the rubber tread (rows of crescents).", "geometryEffect": "instanced-relief", "parameters": {"rows": 4, "perRow": 30}, "evidenceRefs": ["zone:mouse"]}, {"id": "dark-hub", "kind": "ridge", "description": "Dark grey hub visible on the side of the wheel.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["zone:mouse"]}], "surfaceDetail": {"macroRoughness": 0.75, "microRoughness": 0.8, "bumpAmplitude": 0.004, "normalPattern": "rubber stipple", "displacementPattern": "24 knurl lugs per side are geometry", "occlusionPattern": "dark hub inside the tread", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 114, 42, 1.0)", "secondaryAlbedo": "rgba(42, 43, 47, 1.0)", "materialClass": "rubber", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "wheel-rubber"}, "materialRegions": [{"regionId": "wheel-tread", "materialId": "wheel-rubber", "profileId": "rubber.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/05-wheel-tread.png", "bbox": {"x": 3080, "y": 1190, "width": 35, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}, {"regionId": "wheel-tread", "materialId": "wheel-rubber", "profileId": "rubber.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/07-wheel-tread.png", "bbox": {"x": 3080, "y": 1190, "width": 35, "height": 70}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0003}}]};
  node_mouse_wheel_29.add(mesh_mouse_wheel_29);
  meshes["mouse-wheel"] = mesh_mouse_wheel_29;
  colliders["mouse-wheel"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_wheel_29);

  const attachment_mouse_led_30 = {"parentId": "mouse-channel", "parentSocket": "led-slot", "localStart": [0, -0.2, 0], "localEnd": [0, 0.004, 0], "contactType": "embed", "embedDepth": 0.004, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]};
  const endpoint_mouse_led_30 = makeAttachmentEndpoint(attachment_mouse_led_30);
  const node_mouse_led_30 = new THREE.Group();
  node_mouse_led_30.name = "LED light pipe__pivot";
  node_mouse_led_30.scale.set(1, 1, 1);
  if (endpoint_mouse_led_30) {
    node_mouse_led_30.position.copy(endpoint_mouse_led_30.start);
    node_mouse_led_30.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_led_30.position.set(0.0, 0.0, 0.0);
    node_mouse_led_30.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_led_30.userData.sculptComponent = {"id": "mouse-led", "name": "LED light pipe", "level": "micro", "role": "indicator", "importance": 0.45, "confidence": 0.7, "primitive": "capsule", "topologyClass": "assembled-solid", "topologyRationale": "Pill-shaped light pipe top in the channel window behind the wheel, rod down to the LED on the PCB.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-channel", "attachment": {"parentId": "mouse-channel", "parentSocket": "led-slot", "localStart": [0, -0.2, 0], "localEnd": [0, 0.004, 0], "contactType": "embed", "embedDepth": 0.004, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.056, "height": 0.2, "depth": 0.019, "units": "world (1 = 100 mm)", "confidence": 0.7}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "indicator", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-led", "materialLayers": ["mouse-led"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.3, "microRoughness": 0.3, "bumpAmplitude": 0.0, "normalPattern": "smooth lens", "displacementPattern": "none", "occlusionPattern": "none", "edgeWearPattern": "none: new product, no wear observed", "notes": "faint emissive glow"}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(230, 231, 233, 1.0)", "secondaryAlbedo": "rgba(191, 192, 194, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6}};
  node_mouse_led_30.userData.actionProfile = {"animationRole": "indicator", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-channel"] ?? root).add(node_mouse_led_30);
  nodes["mouse-led"] = node_mouse_led_30;
  const mesh_mouse_led_30Geometry = endpoint_mouse_led_30
    ? new THREE.CylinderGeometry(endpoint_mouse_led_30.endRadius, endpoint_mouse_led_30.baseRadius, endpoint_mouse_led_30.length, 32, 12)
    : buildWatertightCapsule(0.35, 0.7, 16, 32, 1);
  if (!endpoint_mouse_led_30) {
    mesh_mouse_led_30Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_led_30 = new THREE.Mesh(
    mesh_mouse_led_30Geometry,
    materialMap["mouse-led"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_led_30.name = "LED light pipe";
  if (endpoint_mouse_led_30) {
    mesh_mouse_led_30.position.copy(endpoint_mouse_led_30.midpoint);
    mesh_mouse_led_30.quaternion.copy(endpoint_mouse_led_30.quaternion);
  }
  mesh_mouse_led_30.castShadow = options.castShadow ?? true;
  mesh_mouse_led_30.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_led_30.userData.sculptComponent = {"id": "mouse-led", "name": "LED light pipe", "level": "micro", "role": "indicator", "importance": 0.45, "confidence": 0.7, "primitive": "capsule", "topologyClass": "assembled-solid", "topologyRationale": "Pill-shaped light pipe top in the channel window behind the wheel, rod down to the LED on the PCB.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-channel", "attachment": {"parentId": "mouse-channel", "parentSocket": "led-slot", "localStart": [0, -0.2, 0], "localEnd": [0, 0.004, 0], "contactType": "embed", "embedDepth": 0.004, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.056, "height": 0.2, "depth": 0.019, "units": "world (1 = 100 mm)", "confidence": 0.7}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "indicator", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-led", "materialLayers": ["mouse-led"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.3, "microRoughness": 0.3, "bumpAmplitude": 0.0, "normalPattern": "smooth lens", "displacementPattern": "none", "occlusionPattern": "none", "edgeWearPattern": "none: new product, no wear observed", "notes": "faint emissive glow"}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(230, 231, 233, 1.0)", "secondaryAlbedo": "rgba(191, 192, 194, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6}};
  node_mouse_led_30.add(mesh_mouse_led_30);
  meshes["mouse-led"] = mesh_mouse_led_30;
  colliders["mouse-led"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_led_30);

  const endpoint_mouse_dpi_button_31 = makeAttachmentEndpoint(null);
  const node_mouse_dpi_button_31 = new THREE.Group();
  node_mouse_dpi_button_31.name = "DPI button__pivot";
  node_mouse_dpi_button_31.scale.set(1, 1, 1);
  if (endpoint_mouse_dpi_button_31) {
    node_mouse_dpi_button_31.position.copy(endpoint_mouse_dpi_button_31.start);
    node_mouse_dpi_button_31.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_dpi_button_31.position.set(0.0, 0.0, 0.0);
    node_mouse_dpi_button_31.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_dpi_button_31.userData.sculptComponent = {"id": "mouse-dpi-button", "name": "DPI button", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.85, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Orange rounded-rectangle cap proud of the shell by 3 mm, long plunger to the tact switch.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "dpi-slot", "localStart": [0, -0.015, 0], "localEnd": [0, 0.015, 0], "contactType": "embed", "embedDepth": 0.012, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.092, "height": 0.027999999999999997, "depth": 0.064, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box", "occlusionPattern": "contact shadow in the shell slot", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_dpi_button_31.userData.actionProfile = {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-shell"] ?? root).add(node_mouse_dpi_button_31);
  nodes["mouse-dpi-button"] = node_mouse_dpi_button_31;
  const mesh_mouse_dpi_button_31Geometry = endpoint_mouse_dpi_button_31
    ? new THREE.CylinderGeometry(endpoint_mouse_dpi_button_31.endRadius, endpoint_mouse_dpi_button_31.baseRadius, endpoint_mouse_dpi_button_31.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_mouse_dpi_button_31) {
    mesh_mouse_dpi_button_31Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_dpi_button_31 = new THREE.Mesh(
    mesh_mouse_dpi_button_31Geometry,
    materialMap["mouse-orange"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_dpi_button_31.name = "DPI button";
  if (endpoint_mouse_dpi_button_31) {
    mesh_mouse_dpi_button_31.position.copy(endpoint_mouse_dpi_button_31.midpoint);
    mesh_mouse_dpi_button_31.quaternion.copy(endpoint_mouse_dpi_button_31.quaternion);
  }
  mesh_mouse_dpi_button_31.castShadow = options.castShadow ?? true;
  mesh_mouse_dpi_button_31.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_dpi_button_31.userData.sculptComponent = {"id": "mouse-dpi-button", "name": "DPI button", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.85, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Orange rounded-rectangle cap proud of the shell by 3 mm, long plunger to the tact switch.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-shell", "attachment": {"parentId": "mouse-shell", "parentSocket": "dpi-slot", "localStart": [0, -0.015, 0], "localEnd": [0, 0.015, 0], "contactType": "embed", "embedDepth": 0.012, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.092, "height": 0.027999999999999997, "depth": 0.064, "units": "world (1 = 100 mm)", "confidence": 0.85}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, -1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [0, -1, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box", "occlusionPattern": "contact shadow in the shell slot", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_dpi_button_31.add(mesh_mouse_dpi_button_31);
  meshes["mouse-dpi-button"] = mesh_mouse_dpi_button_31;
  colliders["mouse-dpi-button"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_dpi_button_31);

  const endpoint_mouse_side_button_front_32 = makeAttachmentEndpoint(null);
  const node_mouse_side_button_front_32 = new THREE.Group();
  node_mouse_side_button_front_32.name = "Side button (front)__pivot";
  node_mouse_side_button_front_32.scale.set(1, 1, 1);
  if (endpoint_mouse_side_button_front_32) {
    node_mouse_side_button_front_32.position.copy(endpoint_mouse_side_button_front_32.start);
    node_mouse_side_button_front_32.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_side_button_front_32.position.set(0.0, 0.0, 0.0);
    node_mouse_side_button_front_32.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_side_button_front_32.userData.sculptComponent = {"id": "mouse-side-button-front", "name": "Side button (front)", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thick orange cap proud of the thumb flank, following its curvature, just under the cream edge.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "side-button-front", "localStart": [-0.01, 0, 0], "localEnd": [0.01, 0, 0], "contactType": "embed", "embedDepth": 0.01, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.033, "height": 0.076, "depth": 0.13, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box proud of the flank", "occlusionPattern": "contact shadow on the dark flank", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_side_button_front_32.userData.actionProfile = {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_side_button_front_32);
  nodes["mouse-side-button-front"] = node_mouse_side_button_front_32;
  const mesh_mouse_side_button_front_32Geometry = endpoint_mouse_side_button_front_32
    ? new THREE.CylinderGeometry(endpoint_mouse_side_button_front_32.endRadius, endpoint_mouse_side_button_front_32.baseRadius, endpoint_mouse_side_button_front_32.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_mouse_side_button_front_32) {
    mesh_mouse_side_button_front_32Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_side_button_front_32 = new THREE.Mesh(
    mesh_mouse_side_button_front_32Geometry,
    materialMap["mouse-orange"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_side_button_front_32.name = "Side button (front)";
  if (endpoint_mouse_side_button_front_32) {
    mesh_mouse_side_button_front_32.position.copy(endpoint_mouse_side_button_front_32.midpoint);
    mesh_mouse_side_button_front_32.quaternion.copy(endpoint_mouse_side_button_front_32.quaternion);
  }
  mesh_mouse_side_button_front_32.castShadow = options.castShadow ?? true;
  mesh_mouse_side_button_front_32.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_side_button_front_32.userData.sculptComponent = {"id": "mouse-side-button-front", "name": "Side button (front)", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thick orange cap proud of the thumb flank, following its curvature, just under the cream edge.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "side-button-front", "localStart": [-0.01, 0, 0], "localEnd": [0.01, 0, 0], "contactType": "embed", "embedDepth": 0.01, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.033, "height": 0.076, "depth": 0.13, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box proud of the flank", "occlusionPattern": "contact shadow on the dark flank", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}};
  node_mouse_side_button_front_32.add(mesh_mouse_side_button_front_32);
  meshes["mouse-side-button-front"] = mesh_mouse_side_button_front_32;
  colliders["mouse-side-button-front"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_side_button_front_32);

  const endpoint_mouse_side_button_rear_33 = makeAttachmentEndpoint(null);
  const node_mouse_side_button_rear_33 = new THREE.Group();
  node_mouse_side_button_rear_33.name = "Side button (rear)__pivot";
  node_mouse_side_button_rear_33.scale.set(1, 1, 1);
  if (endpoint_mouse_side_button_rear_33) {
    node_mouse_side_button_rear_33.position.copy(endpoint_mouse_side_button_rear_33.start);
    node_mouse_side_button_rear_33.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_side_button_rear_33.position.set(0.0, 0.0, 0.0);
    node_mouse_side_button_rear_33.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_side_button_rear_33.userData.sculptComponent = {"id": "mouse-side-button-rear", "name": "Side button (rear)", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thick orange cap proud of the thumb flank, following its curvature, just under the cream edge.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "side-button-rear", "localStart": [-0.01, 0, 0], "localEnd": [0.01, 0, 0], "contactType": "embed", "embedDepth": 0.01, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.033, "height": 0.076, "depth": 0.13, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box proud of the flank", "occlusionPattern": "contact shadow on the dark flank", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-orange"}, "materialRegions": [{"regionId": "mouse-accent", "materialId": "mouse-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/04-mouse-accent.png", "bbox": {"x": 3565, "y": 1170, "width": 40, "height": 25}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0001}}, {"regionId": "mouse-accent", "materialId": "mouse-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/06-mouse-accent.png", "bbox": {"x": 3565, "y": 1170, "width": 40, "height": 25}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0001}}]};
  node_mouse_side_button_rear_33.userData.actionProfile = {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_side_button_rear_33);
  nodes["mouse-side-button-rear"] = node_mouse_side_button_rear_33;
  const mesh_mouse_side_button_rear_33Geometry = endpoint_mouse_side_button_rear_33
    ? new THREE.CylinderGeometry(endpoint_mouse_side_button_rear_33.endRadius, endpoint_mouse_side_button_rear_33.baseRadius, endpoint_mouse_side_button_rear_33.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_mouse_side_button_rear_33) {
    mesh_mouse_side_button_rear_33Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_side_button_rear_33 = new THREE.Mesh(
    mesh_mouse_side_button_rear_33Geometry,
    materialMap["mouse-orange"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_side_button_rear_33.name = "Side button (rear)";
  if (endpoint_mouse_side_button_rear_33) {
    mesh_mouse_side_button_rear_33.position.copy(endpoint_mouse_side_button_rear_33.midpoint);
    mesh_mouse_side_button_rear_33.quaternion.copy(endpoint_mouse_side_button_rear_33.quaternion);
  }
  mesh_mouse_side_button_rear_33.castShadow = options.castShadow ?? true;
  mesh_mouse_side_button_rear_33.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_side_button_rear_33.userData.sculptComponent = {"id": "mouse-side-button-rear", "name": "Side button (rear)", "level": "meso", "role": "button", "importance": 0.75, "confidence": 0.8, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Thick orange cap proud of the thumb flank, following its curvature, just under the cream edge.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "side-button-rear", "localStart": [-0.01, 0, 0], "localEnd": [0.01, 0, 0], "contactType": "embed", "embedDepth": 0.01, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.033, "height": 0.076, "depth": 0.13, "units": "world (1 = 100 mm)", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "click-button", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [{"type": "translate-limit", "axis": [-1, 0, 0], "min": 0, "max": 0.006}], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "mouse-orange", "materialLayers": ["mouse-orange"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.5, "microRoughness": 0.5, "bumpAmplitude": 0.0004, "normalPattern": "satin stipple", "displacementPattern": "bevelled rounded box proud of the flank", "occlusionPattern": "contact shadow on the dark flank", "edgeWearPattern": "none: new product, no wear observed", "notes": ""}, "evidenceRefs": ["zone:mouse"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 127, 53, 1.0)", "secondaryAlbedo": "rgba(201, 98, 31, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.85}, "uvContract": {"status": "unwrapped", "strategy": "generated procedural coordinates", "materialId": "mouse-orange"}, "materialRegions": [{"regionId": "mouse-accent", "materialId": "mouse-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-6/04-mouse-accent.png", "bbox": {"x": 3565, "y": 1170, "width": 40, "height": 25}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0001}}, {"regionId": "mouse-accent", "materialId": "mouse-orange", "profileId": "plastic.matte", "crop": {"path": "/Users/dusi/Desktop/DUDO/design/tastiera/analisi/material-evidence-8b/06-mouse-accent.png", "bbox": {"x": 3565, "y": 1170, "width": 40, "height": 25}, "sourceWidth": 3840, "sourceHeight": 2160, "loaderWarnings": [], "coverage": 0.0001}}]};
  node_mouse_side_button_rear_33.add(mesh_mouse_side_button_rear_33);
  meshes["mouse-side-button-rear"] = mesh_mouse_side_button_rear_33;
  colliders["mouse-side-button-rear"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_side_button_rear_33);

  const endpoint_mouse_pcb_34 = makeAttachmentEndpoint(null);
  const node_mouse_pcb_34 = new THREE.Group();
  node_mouse_pcb_34.name = "Mouse main PCB__pivot";
  node_mouse_pcb_34.scale.set(1, 1, 1);
  if (endpoint_mouse_pcb_34) {
    node_mouse_pcb_34.position.copy(endpoint_mouse_pcb_34.start);
    node_mouse_pcb_34.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_pcb_34.position.set(0.0, 0.0, 0.0);
    node_mouse_pcb_34.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_pcb_34.userData.sculptComponent = {"id": "mouse-pcb", "name": "Mouse main PCB", "level": "macro", "role": "circuit-board", "importance": 0.75, "confidence": 0.6, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Board on standoffs: two main micro switches, middle switch, wheel encoder and bracket, optical sensor, radio MCU, charging port. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-pcb-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.016, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.5, "height": 0.016, "depth": 0.74, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "pcb-gold", "ic-black", "metal-steel", "switch-bottom"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "micro-switches", "kind": "boss", "description": "Three micro switches (left, right, middle) with red plungers.", "geometryEffect": "geometry", "parameters": {"count": 3}, "evidenceRefs": ["research:mouse-teardowns"]}, {"id": "wheel-encoder", "kind": "boss", "description": "Mechanical encoder holding the wheel axle.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["research:mouse-teardowns"]}, {"id": "optical-sensor", "kind": "boss", "description": "Optical sensor package over the lens.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["research:mouse-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_pcb_34.userData.actionProfile = {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_pcb_34);
  nodes["mouse-pcb"] = node_mouse_pcb_34;
  const mesh_mouse_pcb_34Geometry = endpoint_mouse_pcb_34
    ? new THREE.CylinderGeometry(endpoint_mouse_pcb_34.endRadius, endpoint_mouse_pcb_34.baseRadius, endpoint_mouse_pcb_34.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_mouse_pcb_34) {
    mesh_mouse_pcb_34Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_pcb_34 = new THREE.Mesh(
    mesh_mouse_pcb_34Geometry,
    materialMap["pcb-black"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_pcb_34.name = "Mouse main PCB";
  if (endpoint_mouse_pcb_34) {
    mesh_mouse_pcb_34.position.copy(endpoint_mouse_pcb_34.midpoint);
    mesh_mouse_pcb_34.quaternion.copy(endpoint_mouse_pcb_34.quaternion);
  }
  mesh_mouse_pcb_34.castShadow = options.castShadow ?? true;
  mesh_mouse_pcb_34.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_pcb_34.userData.sculptComponent = {"id": "mouse-pcb", "name": "Mouse main PCB", "level": "macro", "role": "circuit-board", "importance": 0.75, "confidence": 0.6, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "Board on standoffs: two main micro switches, middle switch, wheel encoder and bracket, optical sensor, radio MCU, charging port. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-pcb-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.016, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.5, "height": 0.016, "depth": 0.74, "units": "world (1 = 100 mm)", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "pcb-gold", "ic-black", "metal-steel", "switch-bottom"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "micro-switches", "kind": "boss", "description": "Three micro switches (left, right, middle) with red plungers.", "geometryEffect": "geometry", "parameters": {"count": 3}, "evidenceRefs": ["research:mouse-teardowns"]}, {"id": "wheel-encoder", "kind": "boss", "description": "Mechanical encoder holding the wheel axle.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["research:mouse-teardowns"]}, {"id": "optical-sensor", "kind": "boss", "description": "Optical sensor package over the lens.", "geometryEffect": "geometry", "parameters": {}, "evidenceRefs": ["research:mouse-teardowns"]}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_pcb_34.add(mesh_mouse_pcb_34);
  meshes["mouse-pcb"] = mesh_mouse_pcb_34;
  colliders["mouse-pcb"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_pcb_34);

  const endpoint_mouse_side_board_35 = makeAttachmentEndpoint(null);
  const node_mouse_side_board_35 = new THREE.Group();
  node_mouse_side_board_35.name = "Side-button board__pivot";
  node_mouse_side_board_35.scale.set(1, 1, 1);
  if (endpoint_mouse_side_board_35) {
    node_mouse_side_board_35.position.copy(endpoint_mouse_side_board_35.start);
    node_mouse_side_board_35.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_side_board_35.position.set(0.0, 0.0, 0.0);
    node_mouse_side_board_35.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_side_board_35.userData.sculptComponent = {"id": "mouse-side-board", "name": "Side-button board", "level": "meso", "role": "circuit-board", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Small board inside the thumb flank with two side micro switches and a flat cable to the main PCB. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-side-board-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.012, "height": 0.1, "depth": 0.3, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "switch-bottom", "fpc-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_side_board_35.userData.actionProfile = {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_side_board_35);
  nodes["mouse-side-board"] = node_mouse_side_board_35;
  const mesh_mouse_side_board_35Geometry = endpoint_mouse_side_board_35
    ? new THREE.CylinderGeometry(endpoint_mouse_side_board_35.endRadius, endpoint_mouse_side_board_35.baseRadius, endpoint_mouse_side_board_35.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_mouse_side_board_35) {
    mesh_mouse_side_board_35Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_side_board_35 = new THREE.Mesh(
    mesh_mouse_side_board_35Geometry,
    materialMap["pcb-black"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_side_board_35.name = "Side-button board";
  if (endpoint_mouse_side_board_35) {
    mesh_mouse_side_board_35.position.copy(endpoint_mouse_side_board_35.midpoint);
    mesh_mouse_side_board_35.quaternion.copy(endpoint_mouse_side_board_35.quaternion);
  }
  mesh_mouse_side_board_35.castShadow = options.castShadow ?? true;
  mesh_mouse_side_board_35.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_side_board_35.userData.sculptComponent = {"id": "mouse-side-board", "name": "Side-button board", "level": "meso", "role": "circuit-board", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Small board inside the thumb flank with two side micro switches and a flat cable to the main PCB. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-side-board-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.1, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.012, "height": 0.1, "depth": 0.3, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-board", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "pcb-black", "materialLayers": ["pcb-black", "switch-bottom", "fpc-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(23, 24, 26, 1.0)", "secondaryAlbedo": "rgba(23, 24, 26, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_side_board_35.add(mesh_mouse_side_board_35);
  meshes["mouse-side-board"] = mesh_mouse_side_board_35;
  colliders["mouse-side-board"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_side_board_35);

  const endpoint_mouse_battery_36 = makeAttachmentEndpoint(null);
  const node_mouse_battery_36 = new THREE.Group();
  node_mouse_battery_36.name = "Mouse battery (Li-Po)__pivot";
  node_mouse_battery_36.scale.set(1, 1, 1);
  if (endpoint_mouse_battery_36) {
    node_mouse_battery_36.position.copy(endpoint_mouse_battery_36.start);
    node_mouse_battery_36.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_battery_36.position.set(0.0, 0.0, 0.0);
    node_mouse_battery_36.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_battery_36.userData.sculptComponent = {"id": "mouse-battery", "name": "Mouse battery (Li-Po)", "level": "meso", "role": "battery", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Taped pouch cell on the floor behind the PCB, red/black lead to the board. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-battery-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.05, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.05, "depth": 0.24, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "battery-tape", "materialLayers": ["battery-tape", "wire-red", "wire-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(36, 38, 42, 1.0)", "secondaryAlbedo": "rgba(36, 38, 42, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_battery_36.userData.actionProfile = {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_battery_36);
  nodes["mouse-battery"] = node_mouse_battery_36;
  const mesh_mouse_battery_36Geometry = endpoint_mouse_battery_36
    ? new THREE.CylinderGeometry(endpoint_mouse_battery_36.endRadius, endpoint_mouse_battery_36.baseRadius, endpoint_mouse_battery_36.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_mouse_battery_36) {
    mesh_mouse_battery_36Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_battery_36 = new THREE.Mesh(
    mesh_mouse_battery_36Geometry,
    materialMap["battery-tape"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_battery_36.name = "Mouse battery (Li-Po)";
  if (endpoint_mouse_battery_36) {
    mesh_mouse_battery_36.position.copy(endpoint_mouse_battery_36.midpoint);
    mesh_mouse_battery_36.quaternion.copy(endpoint_mouse_battery_36.quaternion);
  }
  mesh_mouse_battery_36.castShadow = options.castShadow ?? true;
  mesh_mouse_battery_36.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_battery_36.userData.sculptComponent = {"id": "mouse-battery", "name": "Mouse battery (Li-Po)", "level": "meso", "role": "battery", "importance": 0.5, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Taped pouch cell on the floor behind the PCB, red/black lead to the board. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-battery-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.05, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.05, "depth": 0.24, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "battery-tape", "materialLayers": ["battery-tape", "wire-red", "wire-black"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(36, 38, 42, 1.0)", "secondaryAlbedo": "rgba(36, 38, 42, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_battery_36.add(mesh_mouse_battery_36);
  meshes["mouse-battery"] = mesh_mouse_battery_36;
  colliders["mouse-battery"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_battery_36);

  const endpoint_mouse_lens_37 = makeAttachmentEndpoint(null);
  const node_mouse_lens_37 = new THREE.Group();
  node_mouse_lens_37.name = "Sensor lens__pivot";
  node_mouse_lens_37.scale.set(1, 1, 1);
  if (endpoint_mouse_lens_37) {
    node_mouse_lens_37.position.copy(endpoint_mouse_lens_37.start);
    node_mouse_lens_37.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_lens_37.position.set(0.0, 0.0, 0.0);
    node_mouse_lens_37.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_lens_37.userData.sculptComponent = {"id": "mouse-lens", "name": "Sensor lens", "level": "micro", "role": "lens", "importance": 0.35, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Clear lens under the sensor, seated in the base window. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-lens-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.14, "height": 0.03, "depth": 0.2, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "clear-lens", "materialLayers": ["clear-lens"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(221, 230, 234, 1.0)", "secondaryAlbedo": "rgba(221, 230, 234, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_lens_37.userData.actionProfile = {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_lens_37);
  nodes["mouse-lens"] = node_mouse_lens_37;
  const mesh_mouse_lens_37Geometry = endpoint_mouse_lens_37
    ? new THREE.CylinderGeometry(endpoint_mouse_lens_37.endRadius, endpoint_mouse_lens_37.baseRadius, endpoint_mouse_lens_37.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_mouse_lens_37) {
    mesh_mouse_lens_37Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_lens_37 = new THREE.Mesh(
    mesh_mouse_lens_37Geometry,
    materialMap["clear-lens"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_lens_37.name = "Sensor lens";
  if (endpoint_mouse_lens_37) {
    mesh_mouse_lens_37.position.copy(endpoint_mouse_lens_37.midpoint);
    mesh_mouse_lens_37.quaternion.copy(endpoint_mouse_lens_37.quaternion);
  }
  mesh_mouse_lens_37.castShadow = options.castShadow ?? true;
  mesh_mouse_lens_37.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_lens_37.userData.sculptComponent = {"id": "mouse-lens", "name": "Sensor lens", "level": "micro", "role": "lens", "importance": 0.35, "confidence": 0.55, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Clear lens under the sensor, seated in the base window. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-lens-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.03, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.14, "height": 0.03, "depth": 0.2, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-part", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "clear-lens", "materialLayers": ["clear-lens"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(221, 230, 234, 1.0)", "secondaryAlbedo": "rgba(221, 230, 234, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_lens_37.add(mesh_mouse_lens_37);
  meshes["mouse-lens"] = mesh_mouse_lens_37;
  colliders["mouse-lens"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_lens_37);

  const endpoint_mouse_screws_38 = makeAttachmentEndpoint(null);
  const node_mouse_screws_38 = new THREE.Group();
  node_mouse_screws_38.name = "Mouse screws (4)__pivot";
  node_mouse_screws_38.scale.set(1, 1, 1);
  if (endpoint_mouse_screws_38) {
    node_mouse_screws_38.position.copy(endpoint_mouse_screws_38.start);
    node_mouse_screws_38.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_screws_38.position.set(0.0, 0.0, 0.0);
    node_mouse_screws_38.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_screws_38.userData.sculptComponent = {"id": "mouse-screws", "name": "Mouse screws (4)", "level": "micro", "role": "fastener", "importance": 0.3, "confidence": 0.55, "primitive": "lathe", "topologyClass": "assembled-solid", "topologyRationale": "Small Phillips screws hidden under the PTFE skates. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-screws-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.05, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.02, "height": 0.05, "depth": 0.02, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "metal-steel", "materialLayers": ["metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(185, 188, 192, 1.0)", "secondaryAlbedo": "rgba(185, 188, 192, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_screws_38.userData.actionProfile = {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_screws_38);
  nodes["mouse-screws"] = node_mouse_screws_38;
  const mesh_mouse_screws_38Geometry = endpoint_mouse_screws_38
    ? new THREE.CylinderGeometry(endpoint_mouse_screws_38.endRadius, endpoint_mouse_screws_38.baseRadius, endpoint_mouse_screws_38.length, 32, 12)
    : buildLatheGeometry({"points": [[0.3, -0.5], [0.15, 0.0], [0.3, 0.5]], "segments": 24});
  if (!endpoint_mouse_screws_38) {
    mesh_mouse_screws_38Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_screws_38 = new THREE.Mesh(
    mesh_mouse_screws_38Geometry,
    materialMap["metal-steel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_screws_38.name = "Mouse screws (4)";
  if (endpoint_mouse_screws_38) {
    mesh_mouse_screws_38.position.copy(endpoint_mouse_screws_38.midpoint);
    mesh_mouse_screws_38.quaternion.copy(endpoint_mouse_screws_38.quaternion);
  }
  mesh_mouse_screws_38.castShadow = options.castShadow ?? true;
  mesh_mouse_screws_38.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_screws_38.userData.sculptComponent = {"id": "mouse-screws", "name": "Mouse screws (4)", "level": "micro", "role": "fastener", "importance": 0.3, "confidence": 0.55, "primitive": "lathe", "topologyClass": "assembled-solid", "topologyRationale": "Small Phillips screws hidden under the PTFE skates. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-screws-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.05, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.02, "height": 0.05, "depth": 0.02, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "metal-steel", "materialLayers": ["metal-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(185, 188, 192, 1.0)", "secondaryAlbedo": "rgba(185, 188, 192, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_screws_38.add(mesh_mouse_screws_38);
  meshes["mouse-screws"] = mesh_mouse_screws_38;
  colliders["mouse-screws"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_screws_38);

  const endpoint_mouse_skates_39 = makeAttachmentEndpoint(null);
  const node_mouse_skates_39 = new THREE.Group();
  node_mouse_skates_39.name = "PTFE skates__pivot";
  node_mouse_skates_39.scale.set(1, 1, 1);
  if (endpoint_mouse_skates_39) {
    node_mouse_skates_39.position.copy(endpoint_mouse_skates_39.start);
    node_mouse_skates_39.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouse_skates_39.position.set(0.0, 0.0, 0.0);
    node_mouse_skates_39.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouse_skates_39.userData.sculptComponent = {"id": "mouse-skates", "name": "PTFE skates", "level": "micro", "role": "glide-pad", "importance": 0.35, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "White PTFE pads: front and rear strips and a ring around the sensor window. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-skates-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.007, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.42, "height": 0.007, "depth": 1.1, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "ptfe-white", "materialLayers": ["ptfe-white"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(243, 242, 238, 1.0)", "secondaryAlbedo": "rgba(243, 242, 238, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_skates_39.userData.actionProfile = {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}};
  (nodes["mouse-body"] ?? root).add(node_mouse_skates_39);
  nodes["mouse-skates"] = node_mouse_skates_39;
  const mesh_mouse_skates_39Geometry = endpoint_mouse_skates_39
    ? new THREE.CylinderGeometry(endpoint_mouse_skates_39.endRadius, endpoint_mouse_skates_39.baseRadius, endpoint_mouse_skates_39.length, 32, 12)
    : buildExtrudeGeometry({"points": [[-0.3, -0.3], [0.3, -0.3], [0.3, 0.3], [-0.3, 0.3]], "depth": 0.1});
  if (!endpoint_mouse_skates_39) {
    mesh_mouse_skates_39Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouse_skates_39 = new THREE.Mesh(
    mesh_mouse_skates_39Geometry,
    materialMap["ptfe-white"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouse_skates_39.name = "PTFE skates";
  if (endpoint_mouse_skates_39) {
    mesh_mouse_skates_39.position.copy(endpoint_mouse_skates_39.midpoint);
    mesh_mouse_skates_39.quaternion.copy(endpoint_mouse_skates_39.quaternion);
  }
  mesh_mouse_skates_39.castShadow = options.castShadow ?? true;
  mesh_mouse_skates_39.receiveShadow = options.receiveShadow ?? true;
  mesh_mouse_skates_39.userData.sculptComponent = {"id": "mouse-skates", "name": "PTFE skates", "level": "micro", "role": "glide-pad", "importance": 0.35, "confidence": 0.55, "primitive": "extrude", "topologyClass": "assembled-solid", "topologyRationale": "White PTFE pads: front and rear strips and a ring around the sensor window. Not visible in the reference: inferred from teardowns.", "geometryDescriptor": {"topologyIntent": "", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouse-body", "attachment": {"parentId": "mouse-body", "parentSocket": "mouse-skates-mount", "localStart": [0, 0, 0], "localEnd": [0, 0.007, 0], "contactType": "rests-on", "embedDepth": 0.0005, "gapTolerance": 0.002, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.42, "height": 0.007, "depth": 1.1, "units": "world (1 = 100 mm)", "confidence": 0.55}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "detachable-set", "pivot": {"mode": "base-center", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": false, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "mouse", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "none"}}, "material": "ptfe-white", "materialLayers": ["ptfe-white"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["research:mouse-teardowns"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(243, 242, 238, 1.0)", "secondaryAlbedo": "rgba(243, 242, 238, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.5}};
  node_mouse_skates_39.add(mesh_mouse_skates_39);
  meshes["mouse-skates"] = mesh_mouse_skates_39;
  colliders["mouse-skates"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "simplified proxy, not the visual mesh"};
  destructionGroups["mouse"] ??= [];
  destructionGroups["mouse"].push(node_mouse_skates_39);

  // repetition system: keycap-grid (InstancedMesh, layout-table, count=68, level=meso)
  {
    const parent = nodes["kb-keycaps"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["keycap-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 68);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 68; i++) {
      const ang = ((0.0) + (i * 360) / 68) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "keycap-grid";
    parent.add(cluster);
  }

  // repetition system: legend-glyphs (InstancedMesh, per-keycap-top, count=67, level=micro)
  {
    const parent = nodes["kb-keycaps"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["keycap-cream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 67);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 67; i++) {
      const ang = ((0.0) + (i * 360) / 67) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "legend-glyphs";
    parent.add(cluster);
  }

  // repetition system: wheel-knurl-lugs (InstancedMesh, radial-rows, count=120, level=micro)
  {
    const parent = nodes["mouse-wheel"] ?? root;
    const geo = new THREE.SphereGeometry(0.5, 64, 40);
    const mat = materialMap["wheel-rubber"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(1.0, 0.0, 0.0).normalize();
    const radius = 0.10400000000000001;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 120);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 120; i++) {
      const ang = ((0.0) + (i * 360) / 120) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "wheel-knurl-lugs";
    parent.add(cluster);
  }

  // repetition system: switch-grid (InstancedMesh, layout-table, count=68, level=meso)
  {
    const parent = nodes["kb-switches"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["switch-top"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 68);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 68; i++) {
      const ang = ((0.0) + (i * 360) / 68) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "switch-grid";
    parent.add(cluster);
  }

  // repetition system: hotswap-sockets (InstancedMesh, layout-table, count=68, level=micro)
  {
    const parent = nodes["kb-pcb"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["switch-bottom"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 68);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 68; i++) {
      const ang = ((0.0) + (i * 360) / 68) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "hotswap-sockets";
    parent.add(cluster);
  }

  // repetition system: plate-gaskets (InstancedMesh, perimeter, count=12, level=micro)
  {
    const parent = nodes["kb-gaskets"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["silicone-gasket"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 12);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 12; i++) {
      const ang = ((0.0) + (i * 360) / 12) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "plate-gaskets";
    parent.add(cluster);
  }

  // repetition system: keyboard-feet (InstancedMesh, corners, count=4, level=meso)
  {
    const parent = nodes["kb-feet"] ?? root;
    const geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 16);
    const mat = materialMap["feet-rubber"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 4);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 4; i++) {
      const ang = ((0.0) + (i * 360) / 4) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "keyboard-feet";
    parent.add(cluster);
  }

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups } satisfies ProceduralModelRuntime;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createKeyboard65AndMouseDeskSetLookDevLights(
  mode: 'neutral' | 'grazing' | 'reference' = 'neutral',
): THREE.Group {
  const lights = new THREE.Group();
  lights.name = "Keyboard 65% and mouse desk set look-dev lights";
  const hemi = new THREE.HemisphereLight(
    mode === 'reference' ? 0xfff0d6 : 0xf2f4ff,
    0x363b42,
    mode === 'grazing' ? 0.28 : mode === 'reference' ? 0.72 : 0.85,
  );
  lights.add(hemi);
  const key = new THREE.DirectionalLight(
    mode === 'reference' ? 0xffcf8a : 0xfff4e8,
    mode === 'grazing' ? 4.2 : mode === 'reference' ? 2.6 : 2.15,
  );
  if (mode === 'grazing') key.position.set(7.5, 1.1, 4.0);
  else if (mode === 'reference') key.position.set(-4.5, 7.5, 5.0);
  else key.position.set(-4.0, 6.0, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  key.shadow.blurSamples = 24;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.updateProjectionMatrix();
  lights.add(key);
  const fill = new THREE.DirectionalLight(0xa8c4ff, mode === 'grazing' ? 0.12 : 0.42);
  fill.position.set(4.0, 3.0, 3.5);
  lights.add(fill);
  const rim = new THREE.DirectionalLight(0xfff1c4, mode === 'grazing' ? 0.28 : 0.85);
  rim.position.set(0.5, 4.5, -6.0);
  lights.add(rim);
  lights.userData.reviewMode = mode;
  lights.userData.lightingFromPhoto = ["key light: DirectionalLight #FFFFFF intensity 2.4 from almost overhead and slightly in front (position 0.4, 10, 2.6 -> target 0.8, 0, 0.1): even highlight on keycap tops and the bright line on the case rim, short shadows under the objects as in the reference", "fill light: HemisphereLight sky #FFFFFF / ground #DEDEDE intensity 0.5 plus RoomEnvironment PMREM environment at intensity 0.55 (ambient colour neutral white), keeping charcoal case and mouse body readable", "rim/environment light: DirectionalLight #FFFFFF intensity 0.7 from back-right (4, 3, -5) separating keycap back edges and the mouse silhouette from the white background", "exposure 1.0 with Khronos PBR Neutral tone mapping (keeps the orange hue and saturation; ACES desaturated it), sRGB output, solid white background #FFFFFF", "shadows: PCF soft shadow map 4096 px, radius 10, bias -0.0003, normalBias 0.003 (no peter-panning, no acne); mouse parts do not receive self-shadow", "contact shadow: ground ShadowMaterial plane at y=0 with opacity 0.13, shadow attached to the base of keyboard feet and mouse", "validation lighting modes: light=neutral (environment 1.0 + hemisphere 0.9, no key) and light=grazing (key at 7 units left, 0.9 high, intensity 3.2) to separate material from lighting errors"];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createKeyboard65AndMouseDeskSetEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return texture;
}

// Plan 1.3 §3.2 — auto-framing by bounding box. The Divine Eye can only compare a
// render to the reference if the object is FRAMED consistently (an object framed
// differently scores as wrong even when its shape is right). This positions the camera
// deterministically from the object's bounding box so it fills the frame at a stable
// margin, and sets near/far to the object scale. Call after adding the model to the
// scene, and again on resize (after updating camera.aspect).
export function frameKeyboard65AndMouseDeskSetCamera(
  camera: THREE.PerspectiveCamera,
  object: THREE.Object3D,
  options: { margin?: number; azimuthDeg?: number; elevationDeg?: number } = {},
): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const margin = options.margin ?? 1.15;
  const maxDim = Math.max(size.x, size.y, size.z) * margin;
  const fov = (camera.fov * Math.PI) / 180;
  // distance so the largest object dimension fits vertically in the frame
  const distance = (maxDim / 2) / Math.tan(fov / 2);
  const az = ((options.azimuthDeg ?? 0) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 0) * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  );
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.near = Math.max(0.01, distance - maxDim);
  camera.far = distance + maxDim * 2;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

// Plan 1.3 §3.2c — PRESENTATION composer (DOF + bloom). CRITICAL (R-POSTFX): this is
// for the showcase/hero render ONLY. The Divine Eye's EVALUATION render MUST use a
// plain renderer with NO composer — bloom blows highlights and DOF blurs edges, which
// would corrupt the deterministic IoU/DCD/edge/blowout signals. Enable dof/bloom ONLY
// when the reference photo actually exhibits them (detect_reference_effects.py authorizes).
export function createKeyboard65AndMouseDeskSetPresentationComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: { dof?: boolean; bloom?: boolean; bloomStrength?: number; dofFocus?: number; dofAperture?: number } = {},
): EffectComposer {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (options.dof) {
    composer.addPass(new BokehPass(scene, camera, {
      focus: options.dofFocus ?? 10.0,
      aperture: options.dofAperture ?? 0.0002,
      maxblur: 0.01,
    }));
  }
  if (options.bloom) {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    composer.addPass(new UnrealBloomPass(size, options.bloomStrength ?? 0.4, 0.4, 0.85));
  }
  return composer;
}

export function configureKeyboard65AndMouseDeskSetRenderer(renderer: THREE.WebGLRenderer): void {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createKeyboard65AndMouseDeskSetInspectControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): OrbitControls {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
