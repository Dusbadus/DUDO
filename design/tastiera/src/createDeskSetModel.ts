// Factory finale della tastiera 65% + mouse, con parti interne e vista esplosa (2026-12-02).
// 1) costruisce l'albero generato dalla skill img2threejs (pivot, socket, collider, runtime) dal file
//    createDeskSetModel.generated.ts, che NON si modifica a mano (si rigenera a ogni passaggio);
// 2) sostituisce le geometrie segnaposto con quelle ricostruite (keyboard.ts, kbInternals.ts, mouse.ts,
//    legends.ts), guidate dai dati della specifica (deskSetData.ts);
// 3) registra ogni parte con un nome in root.userData.sculptRuntime, la rende esplodibile e cliccabile
//    con un'unica definizione di "parte" (userData.explodePart, explode.ts).
import * as THREE from 'three';
import { createKeyboard65AndMouseDeskSetModel } from './createDeskSetModel.generated.ts';
import { COMPONENTS, EXPLODE, LAYOUT, MOUSE } from './deskSetData.ts';
import { createExplode, type Explode } from './explode.ts';
import { buildFeetGeometry, buildKeycapGeometry, keyPlacement } from './keyboard.ts';
import {
  buildBattery, buildBottomCase, buildBottomFoam, buildDaughterboard, buildGaskets, buildPcb, buildPlate,
  buildPlateFoam, buildScrews, buildStabilizers, buildSwitchGeoms, buildSwitchPad, buildTopFrame,
} from './kbInternals.ts';
import { buildLegendAtlas } from './legends.ts';
import { makeLegendMaterial, makeMaterial, makeRimGlossMaterial, withVertexAO } from './materials.ts';
import {
  buildChassisBosses, buildInternals, buildLightPipe, buildPortPocket, buildShellParts, buildWheel, buttonHinge, wheelFrame,
} from './mouse.ts';

type Runtime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, THREE.Object3D[]>;
};
type CompId = keyof typeof COMPONENTS;
type MatId = Parameters<typeof makeMaterial>[0];

export type DeskSetOptions = { anisotropy?: number; textureSize?: number };

const CAP_MATERIAL = { cream: 'keycap-cream', grey: 'keycap-grey', orange: 'keycap-orange' } as const;
const LABELS = Object.fromEntries(Object.entries(EXPLODE.parts).map(([k, v]) => [k, (v as { label: string }).label]));

/** Posizione del pivot di un componente nello spazio del suo "prodotto" (case o telaio del mouse). */
function offsetWithin(id: CompId, stopAt: CompId): THREE.Vector3 {
  const v = new THREE.Vector3();
  let cur: string | null = id;
  while (cur && cur !== stopAt) {
    const c = COMPONENTS[cur as CompId];
    v.add(new THREE.Vector3(...(c.position as [number, number, number])));
    cur = c.parent;
  }
  return v;
}

export function createDeskSetModel(options: DeskSetOptions = {}): THREE.Group {
  const root = createKeyboard65AndMouseDeskSetModel({ castShadow: true, receiveShadow: true });
  const rt = root.userData.sculptRuntime as Runtime;

  // --- via le geometrie segnaposto del generatore (i materiali veri vengono da materials.ts)
  const unused = new Set<THREE.Material>();
  for (const [id, mesh] of Object.entries(rt.meshes)) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) unused.add(m);
    delete rt.meshes[id];
  }
  for (const m of unused) {
    for (const value of Object.values(m)) if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
    m.dispose();
  }
  const leftovers: THREE.Object3D[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh || (o as THREE.InstancedMesh).isInstancedMesh) leftovers.push(o);
  });
  for (const o of leftovers) o.removeFromParent();

  // --- ogni componente della specifica ha il suo nodo pivot
  const ensureNode = (id: string): THREE.Object3D => {
    if (rt.nodes[id]) return rt.nodes[id];
    const comp = COMPONENTS[id as CompId];
    const node = new THREE.Group();
    node.name = `${comp.name}__pivot`;
    node.userData.sculptComponent = { id, name: comp.name, level: comp.level, addedBy: 'createDeskSetModel' };
    (comp.parent ? ensureNode(comp.parent) : root).add(node);
    rt.nodes[id] = node;
    return node;
  };
  for (const id of Object.keys(COMPONENTS)) ensureNode(id);
  for (const [id, comp] of Object.entries(COMPONENTS)) {
    const node = rt.nodes[id];
    if (!node || id === 'root') continue;
    node.position.set(...(comp.position as [number, number, number]));
    node.rotation.set(...(comp.rotation as [number, number, number]));
  }

  const mats = new Map<string, THREE.Material>();
  const M = (id: MatId, ao = false): THREE.Material => {
    const key = `${id}${ao ? '+ao' : ''}`;
    if (!mats.has(key)) mats.set(key, ao ? withVertexAO(makeMaterial(id)) : makeMaterial(id));
    return mats.get(key) as THREE.Material;
  };
  const productOf = (id: string): CompId => (id.startsWith('mouse') ? 'mouse-body' : 'kb-case');
  /** Mesh con geometria nello spazio del prodotto, appesa al pivot del componente. */
  const add = (partId: string, nodeId: CompId, name: string, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[],
    opts: { detail?: boolean; productSpace?: boolean; label?: string } = {}) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = !String(nodeId).startsWith('mouse');
    mesh.userData.componentId = nodeId;
    mesh.userData.partId = partId;
    if (opts.label) mesh.userData.partLabel = opts.label;
    if (opts.detail) mesh.userData.explodeWithParent = true;
    if (opts.productSpace !== false) mesh.position.sub(offsetWithin(nodeId, productOf(nodeId)));
    rt.nodes[nodeId].add(mesh);
    rt.meshes[partId] = mesh;
    return mesh;
  };
  /** Gruppo che si muove intero nell'esplosione (sottoassieme o insieme di parti uguali). */
  const part = (nodeId: CompId, name: string, explodeId = nodeId as string) => {
    const g = new THREE.Group();
    g.name = name;
    g.userData.explodePart = explodeId;
    g.userData.componentId = nodeId;
    g.position.sub(offsetWithin(nodeId, productOf(nodeId)));
    rt.nodes[nodeId].add(g);
    return g;
  };
  const into = (g: THREE.Group, partId: string, name: string, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], label?: string) => {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = true;
    m.receiveShadow = !String(g.userData.componentId).startsWith('mouse');
    m.userData.componentId = g.userData.componentId;
    m.userData.partId = partId;
    if (label) m.userData.partLabel = label;
    g.add(m);
    rt.meshes[partId] = m;
    return m;
  };

  // =============================== TASTIERA (spazio del nodo kb-case)
  const caseMat = M('case-charcoal').clone() as THREE.MeshStandardMaterial;
  caseMat.side = THREE.DoubleSide;
  const rimMat = makeRimGlossMaterial();
  rimMat.side = THREE.DoubleSide;
  const bottomCase = add('kb-case', 'kb-case', 'Keyboard bottom case', buildBottomCase(), caseMat);
  bottomCase.userData.explodePart = 'kb-case';
  const frame = add('kb-top-frame', 'kb-top-frame', 'Keyboard top frame', buildTopFrame(), [caseMat, rimMat]);
  frame.userData.explodePart = 'kb-top-frame';
  const feet = add('kb-feet', 'kb-feet', 'Rubber feet', buildFeetGeometry(), M('feet-rubber'));
  feet.userData.explodePart = 'kb-feet';
  const screws = add('kb-screws', 'kb-screws', 'Case screws', buildScrews(), M('metal-steel'));
  screws.userData.explodePart = 'kb-screws';
  const bfoam = add('kb-bottom-foam', 'kb-bottom-foam', 'Case foam', buildBottomFoam(), M('foam-bottom'));
  bfoam.userData.explodePart = 'kb-bottom-foam';
  // batteria con i suoi cavi
  const bat = buildBattery();
  const batG = part('kb-battery', 'Keyboard battery');
  into(batG, 'kb-battery-cell', 'Battery pouch', bat.cell, M('battery-pouch'));
  into(batG, 'kb-battery-seal', 'Battery seal', bat.seal, M('battery-pouch'));
  into(batG, 'kb-battery-red', 'Battery lead (+)', bat.red, M('wire-red'));
  into(batG, 'kb-battery-black', 'Battery lead (-)', bat.black, M('wire-black'));
  // schedina con USB-C, selettore e cavo
  const dbd = buildDaughterboard();
  const dbG = part('kb-daughterboard', 'USB-C daughterboard');
  into(dbG, 'kb-db-board', 'Daughterboard PCB', dbd.board, M('pcb-black'));
  into(dbG, 'kb-db-usb', 'USB-C receptacle', dbd.usb, M('metal-steel'));
  into(dbG, 'kb-db-switch', 'Mode switch', dbd.switchBody, M('switch-bottom'));
  into(dbG, 'kb-db-cable', 'Daughterboard cable', dbd.cable, M('fpc-amber'));
  // circuito con stampa, prese hot-swap e componenti
  const pcb = buildPcb();
  const pcbMat = (M('pcb-black') as THREE.MeshStandardMaterial).clone();
  pcbMat.map = pcb.texture;
  pcbMat.color = new THREE.Color(0xffffff);
  pcbMat.roughness = 0.42;
  const pcbG = part('kb-pcb', 'Keyboard PCB');
  into(pcbG, 'kb-pcb-board', 'PCB', pcb.board, pcbMat);
  into(pcbG, 'kb-pcb-sockets', 'Hot-swap sockets', pcb.sockets, M('switch-bottom'), 'Prese hot-swap (68)');
  into(pcbG, 'kb-pcb-tabs', 'Socket tabs', pcb.socketTabs, M('metal-steel'));
  into(pcbG, 'kb-pcb-chips', 'Chips and diodes', pcb.chips, M('ic-black'));
  into(pcbG, 'kb-pcb-leds', 'Per-key LEDs', pcb.leds, M('connector-white'));
  into(pcbG, 'kb-pcb-gold', 'Gold terminals', pcb.gold, M('pcb-gold'));
  into(pcbG, 'kb-pcb-connectors', 'Connectors', pcb.connectors, M('connector-white'));
  const pad = add('kb-switch-pad', 'kb-switch-pad', 'IXPE switch pad', buildSwitchPad(), M('foam-ixpe'));
  pad.userData.explodePart = 'kb-switch-pad';
  const pfoam = add('kb-plate-foam', 'kb-plate-foam', 'Plate foam', buildPlateFoam(), M('foam-poron'));
  pfoam.userData.explodePart = 'kb-plate-foam';
  // piastra con le strisce di gasket (le gasket la seguono)
  const plateG = part('kb-plate', 'Switch plate');
  into(plateG, 'kb-plate', 'Plate (FR4, switch cut-outs)', buildPlate(), M('plate-dark'));
  const gk = into(plateG, 'kb-gaskets', 'Gasket strips', buildGaskets(), M('silicone-gasket'), 'Gasket in Poron (12)');
  gk.userData.componentId = 'kb-gaskets';
  // stabilizzatori
  const st = buildStabilizers();
  const stG = part('kb-stabilizers', 'Stabilizers');
  into(stG, 'kb-stab-housings', 'Stabilizer housings', st.housings, M('stab-housing'));
  into(stG, 'kb-stab-stems', 'Stabilizer stems', st.stems, M('switch-stem'));
  into(stG, 'kb-stab-wires', 'Stabilizer wires', st.wires, M('stab-wire'));
  // interruttori: 68 interi, ognuno una copia della stessa forma (InstancedMesh); salgono come uno strato
  const sw = buildSwitchGeoms();
  const whole = LAYOUT;
  const swG = part('kb-switches', 'Switches');
  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, name: string) => {
    const im = new THREE.InstancedMesh(geo, mat, whole.length);
    im.name = name;
    im.castShadow = true;
    im.receiveShadow = true;
    im.userData.componentId = 'kb-switches';
    im.userData.instanceKeys = whole.map((k) => k.id);
    const m4 = new THREE.Matrix4();
    whole.forEach((k, i) => im.setMatrixAt(i, m4.makeTranslation(k.center[0], 0, k.center[1])));
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.computeBoundingBox();
    swG.add(im);
    return im;
  };
  instanced(sw.top, M('switch-top'), 'Switch top housings');
  const stemIM = instanced(sw.stem, M('switch-stem'), 'Switch stems');
  instanced(sw.bottom, M('switch-bottom'), 'Switch bottom housings');
  instanced(sw.pins, M('switch-leaf'), 'Switch pins');

  // tasti: gusci cavi con innesti, legende nell'atlante
  const atlas = buildLegendAtlas(options.anisotropy ?? 8);
  const legendMat = makeLegendMaterial(atlas.texture);
  // ogni gruppo di tasti (pivot della specifica) si esplode con lo strato dei tasti
  const clusters = new Set(LAYOUT.map((k) => k.cluster as CompId));
  for (const c of clusters) {
    rt.nodes[c].userData.explodePart = 'kb-keycaps';
    rt.nodes[c].userData.componentId = c;
  }
  for (const key of LAYOUT) {
    const cluster = key.cluster as CompId;
    const geo = buildKeycapGeometry(key, atlas.cells[key.id]);
    const body = M(CAP_MATERIAL[key.colour as keyof typeof CAP_MATERIAL], true);
    const mesh = new THREE.Mesh(geo, [body, legendMat]);
    mesh.name = `Key ${key.id}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // posizione nello spazio del pivot del suo gruppo
    mesh.position.copy(keyPlacement(key).sub(offsetWithin(cluster, 'kb-case')));
    mesh.userData.keyId = key.id;
    mesh.userData.legend = key.legend;
    mesh.userData.componentId = cluster;
    mesh.userData.partId = `key:${key.id}`;
    const lt = key.legend && 'text' in key.legend ? key.legend.text : key.id;
    mesh.userData.partLabel = `Tasto ${String(lt).replace(/\n/g, ' ')}`;
    rt.nodes[cluster].add(mesh);
    rt.meshes[`key:${key.id}`] = mesh;
  }
  root.userData.legendAtlas = atlas.canvas;

  // =============================== MOUSE (spazio del nodo mouse-body)
  const mCream = M('mouse-cream', true);
  const mDark = M('mouse-charcoal', true);
  const mOrange = M('mouse-orange', true);
  const matOf: Record<string, THREE.Material> = { 'mouse-cream': mCream, 'mouse-charcoal': mDark, 'mouse-orange': mOrange };
  // il mouse appoggia sui piedini in PTFE (sporgono di 0,6 mm)
  rt.nodes['mouse-body'].position.y += 0.006;
  const shells = buildShellParts();
  for (const p of shells) {
    const node = p.id as CompId;
    let mesh: THREE.Mesh;
    if (p.id === 'mouse-button-left' || p.id === 'mouse-button-right') {
      // pivot del tasto sulla cerniera (giunzione col palmo), la mesh resta nello spazio del mouse
      const hinge = buttonHinge(p.id.endsWith('left') ? 1 : -1);
      rt.nodes[node].position.copy(hinge.clone().sub(offsetWithin('mouse-shell', 'mouse-body')));
      mesh = add(p.id, node, p.name, p.geometry, matOf[p.material], { productSpace: false });
      mesh.position.copy(hinge).negate();
    } else {
      mesh = add(p.id, node, p.name, p.geometry, matOf[p.material]);
    }
    mesh.userData.explodePart = p.id;
  }
  const chassis = rt.meshes['mouse-body'];
  const bosses = add('mouse-bosses', 'mouse-body', 'Chassis bosses and ribs', buildChassisBosses(), M('mouse-charcoal'), { detail: true });
  bosses.userData.partLabel = 'Borchie e nervature del telaio';
  const port = buildPortPocket();
  const connMat = (M('metal-steel') as THREE.MeshStandardMaterial).clone();
  connMat.side = THREE.DoubleSide;
  for (const [gid, geo, mat] of [['mouse-port-pocket', port.pocket, M('mouse-charcoal')], ['mouse-port-ring', port.ring, connMat], ['mouse-port-hole', port.hole, M('ic-black')]] as const) {
    const m = add(gid, 'mouse-body', gid, geo, mat as THREE.Material, { detail: true });
    m.userData.partLabel = 'Presa di ricarica';
  }
  void chassis;
  // rotella: pivot sul suo asse
  const W = wheelFrame();
  const wheelNode = rt.nodes['mouse-wheel'];
  wheelNode.position.set(0, W.y, W.z).sub(offsetWithin('mouse-channel', 'mouse-body'));
  const wheel = buildWheel();
  // l'esplosione sposta il perno della rotella (che gira su se stesso): lo spostamento non ruota con lei
  wheelNode.userData.explodePart = 'mouse-wheel';
  wheelNode.userData.componentId = 'mouse-wheel';
  wheelNode.userData.partLabel = 'Rotella con asse';
  const wheelG = new THREE.Group();
  wheelG.name = 'Scroll wheel assembly';
  wheelG.userData.componentId = 'mouse-wheel';
  wheelNode.add(wheelG);
  into(wheelG, 'mouse-wheel', 'Scroll wheel tread', wheel.tread, M('wheel-rubber'));
  into(wheelG, 'mouse-wheel-hub', 'Scroll wheel hub', wheel.hub, M('mouse-charcoal'));
  into(wheelG, 'mouse-wheel-axle', 'Wheel axle', wheel.axle, M('metal-steel'));
  const led = add('mouse-led', 'mouse-led', 'LED light pipe', buildLightPipe(), M('mouse-led'));
  led.userData.explodePart = 'mouse-led';
  // parti interne del mouse
  const mi = buildInternals();
  const mpcbMat = (M('pcb-black') as THREE.MeshStandardMaterial).clone();
  mpcbMat.map = mi.pcb.texture;
  mpcbMat.color = new THREE.Color(0xffffff);
  const mpcbG = part('mouse-pcb', 'Mouse PCB');
  into(mpcbG, 'mouse-pcb-board', 'Mouse PCB board', mi.pcb.board, mpcbMat);
  const pcbMats: Record<string, MatId> = { body: 'switch-bottom', plunger: 'wire-red', pins: 'switch-leaf', ic: 'ic-black', steel: 'metal-steel', white: 'connector-white', gold: 'pcb-gold' };
  for (const [k, g] of Object.entries(mi.pcb.parts)) into(mpcbG, `mouse-pcb-${k}`, `Mouse PCB ${k}`, g, M(pcbMats[k]));
  const sbG = part('mouse-side-board', 'Side-button board');
  into(sbG, 'mouse-sb-board', 'Side board PCB', mi.sideBoard.board, M('pcb-black'));
  into(sbG, 'mouse-sb-switches', 'Side micro switches', mi.sideBoard.switches, M('switch-bottom'));
  into(sbG, 'mouse-sb-plungers', 'Side switch plungers', mi.sideBoard.plungers, M('wire-red'));
  into(sbG, 'mouse-sb-fpc', 'Flat cable', mi.sideBoard.fpc, M('fpc-amber'));
  const mbG = part('mouse-battery', 'Mouse battery');
  into(mbG, 'mouse-battery-cell', 'Mouse battery cell', mi.battery.cell, M('battery-tape'));
  into(mbG, 'mouse-battery-red', 'Mouse battery lead (+)', mi.battery.red, M('wire-red'));
  into(mbG, 'mouse-battery-black', 'Mouse battery lead (-)', mi.battery.black, M('wire-black'));
  const lens = add('mouse-lens', 'mouse-lens', 'Sensor lens', mi.lens, M('clear-lens'));
  lens.userData.explodePart = 'mouse-lens';
  const mscrews = add('mouse-screws', 'mouse-screws', 'Mouse screws', mi.screws, M('metal-steel'));
  mscrews.userData.explodePart = 'mouse-screws';
  const skates = add('mouse-skates', 'mouse-skates', 'PTFE skates', mi.skates, M('ptfe-white'));
  skates.userData.explodePart = 'mouse-skates';
  for (const id of ['mouse-side-button-front', 'mouse-side-button-rear', 'mouse-dpi-button', 'mouse-channel', 'mouse-shell', 'mouse-body']) {
    if (rt.meshes[id]) rt.meshes[id].userData.explodePart = id;
  }

  // nomi delle parti = nomi dei componenti della specifica (una sola definizione di "parte" per
  // esplosione, selezione e controllo di copertura)
  root.traverse((o) => {
    if (!o.userData.explodePart || o.userData.explodePiece) return;
    const id = (o.userData.componentId ?? o.userData.explodePart) as CompId;
    if (COMPONENTS[id]) o.name = COMPONENTS[id].name;
  });
  rt.nodes['kb-keycaps'].name = COMPONENTS['kb-keycaps'].name;
  rt.nodes['root'] = root;
  // etichette italiane delle parti (stessa definizione per esplosione e selezione)
  root.traverse((o) => {
    if (o.userData.explodePart && !o.userData.partLabel && !o.userData.explodePiece) o.userData.partLabel = LABELS[o.userData.explodePart];
  });

  // --- gruppi di distruzione (pubblicati per chi usa il modello)
  const groupOf = (prefix: string) => {
    const out: THREE.Object3D[] = [];
    root.traverse((o) => { if (o.userData.explodePart && String(o.userData.explodePart).startsWith(prefix) && !o.userData.explodePiece) out.push(o); });
    return out;
  };
  rt.destructionGroups['keyboard-layers'] = groupOf('kb');
  rt.destructionGroups['mouse-layers'] = groupOf('mouse');

  // --- vista esplosa
  const explode: Explode = createExplode(root, { kb: rt.nodes['kb-case'], mouse: rt.nodes['mouse-body'] });
  root.userData.explode = explode;

  // --- azioni (pose immediate): compongono la posa di riposo, l'esplosione e la pressione
  const press = new Map<string, number>();
  const capHome = new Map<string, number>();
  for (const key of LAYOUT) capHome.set(key.id, rt.meshes[`key:${key.id}`].position.y);
  const stemM = new THREE.Matrix4();
  const applyKey = (id: string) => {
    const a = press.get(id) ?? 0;
    const m = rt.meshes[`key:${id}`];
    if (!m) return;
    m.position.y = (capHome.get(id) as number) - 0.04 * a;
    m.userData.restY = capHome.get(id);
    const i = whole.findIndex((k) => k.id === id);
    if (i >= 0) {
      const k = whole[i];
      stemIM.setMatrixAt(i, stemM.makeTranslation(k.center[0], -0.04 * a, k.center[1]));
      stemIM.instanceMatrix.needsUpdate = true;
    }
  };
  const mouseNode = rt.nodes['mouse-body'];
  const mouseRest = { position: mouseNode.position.clone(), yaw: mouseNode.rotation.y };
  root.userData.actions = {
    /** Abbassa un tasto (0 = a riposo, 1 = fine corsa 4 mm); lo stelo dell'interruttore lo segue. */
    pressKey(id: string, amount = 1) {
      press.set(id, Math.max(0, Math.min(1, amount)));
      applyKey(id);
    },
    /** Ruota la rotella sul suo asse (radianti). */
    spinWheel(angle: number) {
      rt.nodes['mouse-wheel'].rotation.x = angle;
    },
    /** Clic su un tasto del mouse (0..1), cerniera alla giunzione col palmo. */
    clickMouseButton(side: 'left' | 'right', amount = 1) {
      rt.nodes[`mouse-button-${side}`].rotation.x = 0.012 * Math.max(0, Math.min(1, amount));
    },
    /** Sposta e ruota il mouse rispetto alla posa del riferimento (unità mondo, gradi). */
    moveMouse(dx = 0, dz = 0, dyawDeg = 0) {
      mouseNode.position.set(mouseRest.position.x + dx, mouseRest.position.y, mouseRest.position.z + dz);
      mouseNode.rotation.y = mouseRest.yaw + (dyawDeg * Math.PI) / 180;
    },
    /** Vista esplosa: 0 = assemblato, 1 = tutto esploso. */
    explode(p: number) {
      explode.set(p);
    },
    reset() {
      for (const key of LAYOUT) this.pressKey(key.id, 0);
      this.spinWheel(0);
      this.clickMouseButton('left', 0);
      this.clickMouseButton('right', 0);
      this.moveMouse(0, 0, 0);
      explode.set(0);
    },
  };

  root.userData.reconstruction = {
    units: '1 world unit = 100 mm',
    keys: LAYOUT.length,
    notes: [
      'Legends drawn from the exact strings of the layout table (no pixel tracing).',
      'Mouse v2 redone on the reference (2026-12-02): shells clipped by exact parting fields and thickened.',
      'Internal parts are inferred from teardowns of similar products, not observed in the reference.',
      `Mouse ${MOUSE.length * 100} mm long; keyboard internals: ${Object.keys(EXPLODE.parts).filter((k) => k.startsWith('kb')).length} exploded parts.`,
    ],
  };
  return root;
}
