// Ombra morbida sul tavolo, come sotto un softbox: si guarda l'oggetto dal basso, si annerisce
// di più dove è vicino al tavolo, si sfoca. Si calcola una sola volta e poi resta attaccata
// all'oggetto (è figlia del suo gruppo): quando l'oggetto si muove l'ombra lo segue senza alcun
// calcolo, quindi il movimento resta fluido e l'ombra non "trema" mai.
import * as THREE from 'three';

/**
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Scene} scena scena che contiene il gruppo (si disegna solo l'oggetto)
 * @param {THREE.Object3D} gruppo gruppo dell'oggetto: l'ombra diventa sua figlia
 * @param {object} o
 * @param {number} o.larghezza  lato del piano d'ombra lungo X (unità del modello, margini compresi)
 * @param {number} o.profondita lato lungo Z
 * @param {number} o.altezza    oltre questa altezza le superfici non fanno più ombra
 * @param {number} o.sfocatura  morbidezza del bordo (unità del modello)
 * @param {number} o.opacita    scurezza massima (0..1)
 * @param {number} [o.risoluzione] pixel sul lato lungo X
 */
export function creaOmbraMorbida(renderer, scena, gruppo, { larghezza, profondita, altezza, sfocatura, opacita, risoluzione = 512 }) {
  const rx = risoluzione;
  const ry = Math.max(16, Math.round((risoluzione * profondita) / larghezza));
  const opzioni = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
  const a = new THREE.WebGLRenderTarget(rx, ry, { ...opzioni, depthBuffer: true });
  const b = new THREE.WebGLRenderTarget(rx, ry, { ...opzioni, depthBuffer: false });

  // camera ortogonale appoggiata al tavolo che guarda in su (immagine: destra = +X, alto = +Z)
  const camera = new THREE.OrthographicCamera(-larghezza / 2, larghezza / 2, profondita / 2, -profondita / 2, 0, altezza + 0.02);
  camera.rotation.x = Math.PI / 2;
  camera.position.y = -0.01;
  gruppo.add(camera);

  // la superficie più bassa vista da sotto: nera piena a contatto col tavolo, più chiara salendo
  const sagoma = new THREE.ShaderMaterial({
    uniforms: { altezza: { value: altezza } },
    vertexShader: /* glsl */ `
      varying float vAltezza;
      void main() {
        vec4 mondo = modelMatrix * vec4(position, 1.0);
        vAltezza = mondo.y;
        gl_Position = projectionMatrix * viewMatrix * mondo;
      }`,
    fragmentShader: /* glsl */ `
      uniform float altezza;
      varying float vAltezza;
      void main() {
        float vicino = 1.0 - clamp(vAltezza / altezza, 0.0, 1.0);
        gl_FragColor = vec4(0.0, 0.0, 0.0, vicino * vicino);
      }`,
    side: THREE.DoubleSide,
  });

  // sfocatura gaussiana separabile (9 campioni in 5 letture, sfruttando il filtro lineare)
  const sfoca = new THREE.ShaderMaterial({
    uniforms: { mappa: { value: null }, passo: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D mappa;
      uniform vec2 passo;
      varying vec2 vUv;
      void main() {
        vec4 s = texture2D(mappa, vUv) * 0.2270270270;
        s += (texture2D(mappa, vUv + passo * 1.3846153846) + texture2D(mappa, vUv - passo * 1.3846153846)) * 0.3162162162;
        s += (texture2D(mappa, vUv + passo * 3.2307692308) + texture2D(mappa, vUv - passo * 3.2307692308)) * 0.0702702703;
        gl_FragColor = s;
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const quadro = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sfoca);
  quadro.frustumCulled = false;
  const cameraQuadro = new THREE.Camera();

  const piano = new THREE.Mesh(
    new THREE.PlaneGeometry(larghezza, profondita).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x000000, map: a.texture, transparent: true, opacity: opacita, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
  );
  piano.position.y = 0.0015;
  piano.renderOrder = -1;
  piano.name = 'Ombra morbida';
  gruppo.add(piano);

  // --- calcolo (una volta sola)
  const bersaglioPrima = renderer.getRenderTarget();
  const colorePrima = renderer.getClearColor(new THREE.Color());
  const alfaPrima = renderer.getClearAlpha();
  const altriVisibili = [];
  gruppo.traverse((o) => {
    if (o.isMesh && o.name === 'Ombra morbida' && o.visible) {
      altriVisibili.push(o);
      o.visible = false;
    }
  });
  renderer.setClearColor(0x000000, 0);
  scena.overrideMaterial = sagoma;
  renderer.setRenderTarget(a);
  renderer.clear();
  renderer.render(scena, camera);
  scena.overrideMaterial = null;

  // più passaggi piccoli = sfocatura più morbida e senza scalini
  const passaggi = 4;
  const texel = sfocatura / (larghezza / rx) / passaggi;
  for (let i = 0; i < passaggi; i++) {
    sfoca.uniforms.mappa.value = a.texture;
    sfoca.uniforms.passo.value.set(texel / rx, 0);
    renderer.setRenderTarget(b);
    renderer.clear();
    renderer.render(quadro, cameraQuadro);
    sfoca.uniforms.mappa.value = b.texture;
    sfoca.uniforms.passo.value.set(0, texel / ry);
    renderer.setRenderTarget(a);
    renderer.clear();
    renderer.render(quadro, cameraQuadro);
  }

  renderer.setRenderTarget(bersaglioPrima);
  renderer.setClearColor(colorePrima, alfaPrima);
  for (const o of altriVisibili) o.visible = true;
  gruppo.remove(camera);
  b.dispose();
  sagoma.dispose();
  sfoca.dispose();
  quadro.geometry.dispose();
  return piano;
}
