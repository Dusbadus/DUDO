// I due oggetti 3D della pagina tastiera-mouse-3d.html, usati così come sono (forme, materiali,
// scritte dei tasti). Il modello li costruisce insieme, nella posa della foto di partenza: qui
// vengono staccati, così ognuno può vivere nella sua schermata con la sua camera.
// Questo codice gira nel lavoratore (Web Worker) e, solo se il lavoratore non è disponibile,
// direttamente nella pagina.
import { createDeskSetModel } from '../../tastiera/src/createDeskSetModel.ts';

const CORSA_TASTO = 0.04; // 4 mm, la corsa completa di un interruttore meccanico (come nel modello)

/** @param {number} anisotropia filtro delle texture viste di sbieco (la scheda grafica lo limita da sé) */
export function creaModelli(anisotropia = 16) {
  const inizio = performance.now();
  const insieme = createDeskSetModel({ anisotropy: anisotropia });
  const { nodes } = insieme.userData.sculptRuntime;

  const tastiera = nodes['kb-case'];
  const mouse = nodes['mouse-body'];
  tastiera.removeFromParent();
  mouse.removeFromParent();

  // origine al centro della base, nessuna rotazione: pose e inclinazioni le decide ogni schermata
  tastiera.position.set(0, tastiera.position.y, 0); // y = altezza dei piedini
  mouse.position.set(0, 0, 0);
  mouse.rotation.set(0, 0, 0);

  // tutte le texture con il filtro anisotropo al massimo: grana e scritte restano nitide anche
  // quando le superfici sono viste di sbieco o in movimento
  for (const oggetto of [tastiera, mouse]) {
    oggetto.traverse((o) => {
      if (!o.isMesh) return;
      for (const materiale of Array.isArray(o.material) ? o.material : [o.material]) {
        for (const valore of Object.values(materiale)) if (valore && valore.isTexture) valore.anisotropy = anisotropia;
      }
    });
  }
  return { tastiera, mouse, millisecondi: performance.now() - inizio };
}
