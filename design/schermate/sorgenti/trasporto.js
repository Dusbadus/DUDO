// Passaggio dei modelli dal lavoratore (Web Worker) alla pagina. Il lavoratore costruisce tastiera
// e mouse in parallelo, senza mai bloccare la pagina; qui li si impacchetta in dati semplici
// (forme, materiali, texture, gerarchia) e li si ricostruisce dall'altra parte. I blocchi di numeri
// più grandi (vertici, pixel) passano senza copia: vengono "trasferiti".
import * as THREE from 'three';

// proprietà dei materiali del modello (tutti MeshStandardMaterial) che ne determinano l'aspetto
const VALORI = [
  'name', 'roughness', 'metalness', 'emissiveIntensity', 'transparent', 'opacity', 'depthWrite', 'depthTest', 'side',
  'vertexColors', 'flatShading', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'aoMapIntensity',
  'envMapIntensity', 'alphaTest', 'toneMapped', 'visible', 'bumpScale',
];
const COLORI = ['color', 'emissive'];
const MAPPE = ['map', 'normalMap', 'roughnessMap', 'aoMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'bumpMap'];
// dei tanti dati di lavoro attaccati alle parti servono solo questi (tasti e nomi delle parti)
// (2026-12-02) anche i dati della vista esplosa: quale parte si muove, pezzo dell'interruttore aperto, nome
const DATI_UTILI = ['keyId', 'restY', 'componentId', 'partId', 'explodePart', 'explodePiece', 'partLabel', 'explodeWithParent'];

/** Nel lavoratore: modelli -> dati semplici + elenco dei blocchi da trasferire. */
export function impacchetta({ tastiera, mouse, millisecondi }) {
  const trasferibili = new Set();
  const geometrie = new Map();
  const materiali = new Map();
  const texture = new Map();

  const texturePer = (t) => {
    if (!texture.has(t.uuid)) texture.set(t.uuid, impacchettaTexture(t, trasferibili));
    return t.uuid;
  };
  const materialePer = (m) => {
    if (!materiali.has(m.uuid)) {
      const d = { id: m.uuid, tipo: m.type };
      for (const k of VALORI) if (m[k] !== undefined) d[k] = m[k];
      for (const k of COLORI) if (m[k]?.isColor) d[k] = m[k].toArray(); // componenti lineari, senza conversioni
      for (const k of MAPPE) if (m[k]?.isTexture) d[k] = texturePer(m[k]);
      if (m.normalScale) d.normalScale = m.normalScale.toArray();
      materiali.set(m.uuid, d);
    }
    return m.uuid;
  };
  const geometriaPer = (g) => {
    if (!geometrie.has(g.uuid)) geometrie.set(g.uuid, impacchettaGeometria(g, trasferibili));
    return g.uuid;
  };
  const nodo = (o) => {
    const dati = {};
    for (const k of DATI_UTILI) if (o.userData[k] !== undefined) dati[k] = o.userData[k];
    // interruttori: una sola forma ripetuta (InstancedMesh), si passano le matrici delle copie
    const istanze = o.isInstancedMesh ? { matrici: o.instanceMatrix.array.slice(), conto: o.count } : null;
    if (istanze) trasferibili.add(istanze.matrici.buffer);
    return {
      mesh: o.isMesh === true,
      istanze,
      nome: o.name,
      posizione: o.position.toArray(),
      quaternione: o.quaternion.toArray(),
      scala: o.scale.toArray(),
      visibile: o.visible,
      ombre: [o.castShadow, o.receiveShadow],
      ordine: o.renderOrder,
      dati,
      geometria: o.isMesh ? geometriaPer(o.geometry) : null,
      materiale: o.isMesh ? (Array.isArray(o.material) ? o.material.map(materialePer) : materialePer(o.material)) : null,
      figli: o.children.map(nodo),
    };
  };

  const dati = {
    tastiera: nodo(tastiera),
    mouse: nodo(mouse),
    geometrie: [...geometrie.values()],
    materiali: [...materiali.values()],
    texture: [...texture.values()],
    millisecondi,
  };
  return { dati, trasferibili: [...trasferibili] };
}

function impacchettaGeometria(g, trasferibili) {
  const attributi = {};
  for (const [nome, a0] of Object.entries(g.attributes)) {
    const a = a0.isInterleavedBufferAttribute ? a0.clone() : a0; // clone() separa i dati intrecciati
    attributi[nome] = { array: a.array, itemSize: a.itemSize, normalized: a.normalized };
    trasferibili.add(a.array.buffer);
  }
  let indice = null;
  if (g.index) {
    indice = g.index.array;
    trasferibili.add(indice.buffer);
  }
  return { id: g.uuid, nome: g.name, attributi, indice, gruppi: g.groups.map((x) => ({ ...x })) };
}

function impacchettaTexture(t, trasferibili) {
  const tela = t.image;
  const w = tela.width;
  const h = tela.height;
  const pixel = tela.getContext('2d').getImageData(0, 0, w, h).data;
  // le texture da tela vengono capovolte al caricamento (flipY): lo si fa qui, una volta sola
  if (t.flipY) {
    const riga = w * 4;
    const tmp = new Uint8ClampedArray(riga);
    for (let y = 0; y < h >> 1; y++) {
      const a = y * riga;
      const b = (h - 1 - y) * riga;
      tmp.set(pixel.subarray(a, a + riga));
      pixel.copyWithin(a, b, b + riga);
      pixel.set(tmp, b);
    }
  }
  trasferibili.add(pixel.buffer);
  return {
    id: t.uuid,
    nome: t.name,
    pixel,
    w,
    h,
    colorSpace: t.colorSpace,
    wrapS: t.wrapS,
    wrapT: t.wrapT,
    repeat: t.repeat.toArray(),
    offset: t.offset.toArray(),
    anisotropy: t.anisotropy,
    generateMipmaps: t.generateMipmaps,
    minFilter: t.minFilter,
    magFilter: t.magFilter,
    channel: t.channel,
  };
}

/** Nella pagina: dati semplici -> oggetti three.js pronti da mettere in scena. */
export function ricostruisci(dati) {
  const texture = new Map();
  for (const t of dati.texture) {
    const tex = new THREE.DataTexture(new Uint8Array(t.pixel.buffer), t.w, t.h, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.name = t.nome;
    tex.colorSpace = t.colorSpace;
    tex.wrapS = t.wrapS;
    tex.wrapT = t.wrapT;
    tex.repeat.fromArray(t.repeat);
    tex.offset.fromArray(t.offset);
    tex.anisotropy = t.anisotropy;
    tex.generateMipmaps = t.generateMipmaps;
    tex.minFilter = t.minFilter;
    tex.magFilter = t.magFilter;
    tex.channel = t.channel;
    tex.flipY = false; // già capovolta nel lavoratore
    tex.needsUpdate = true;
    texture.set(t.id, tex);
  }

  const materiali = new Map();
  for (const d of dati.materiali) {
    if (d.tipo !== 'MeshStandardMaterial') throw new Error(`materiale inatteso: ${d.tipo}`);
    const m = new THREE.MeshStandardMaterial();
    for (const k of VALORI) if (d[k] !== undefined) m[k] = d[k];
    for (const k of COLORI) if (d[k]) m[k].fromArray(d[k]);
    for (const k of MAPPE) if (d[k]) m[k] = texture.get(d[k]);
    if (d.normalScale) m.normalScale.fromArray(d.normalScale);
    materiali.set(d.id, m);
  }

  const geometrie = new Map();
  for (const d of dati.geometrie) {
    const g = new THREE.BufferGeometry();
    g.name = d.nome;
    for (const [nome, a] of Object.entries(d.attributi)) g.setAttribute(nome, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
    if (d.indice) g.setIndex(new THREE.BufferAttribute(d.indice, 1));
    for (const x of d.gruppi) g.addGroup(x.start, x.count, x.materialIndex);
    geometrie.set(d.id, g);
  }

  const nodo = (n) => {
    const mat = n.mesh ? (Array.isArray(n.materiale) ? n.materiale.map((id) => materiali.get(id)) : materiali.get(n.materiale)) : null;
    let o;
    if (n.istanze) {
      o = new THREE.InstancedMesh(geometrie.get(n.geometria), mat, n.istanze.conto);
      o.instanceMatrix.array.set(n.istanze.matrici);
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingBox();
      o.computeBoundingSphere();
    } else o = n.mesh ? new THREE.Mesh(geometrie.get(n.geometria), mat) : new THREE.Group();
    o.name = n.nome;
    o.position.fromArray(n.posizione);
    o.quaternion.fromArray(n.quaternione);
    o.scale.fromArray(n.scala);
    o.visible = n.visibile;
    [o.castShadow, o.receiveShadow] = n.ombre;
    o.renderOrder = n.ordine;
    Object.assign(o.userData, n.dati);
    for (const f of n.figli) o.add(nodo(f));
    return o;
  };
  return { tastiera: nodo(dati.tastiera), mouse: nodo(dati.mouse), millisecondi: dati.millisecondi };
}
