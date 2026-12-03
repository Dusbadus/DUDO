// Fotografia di una pagina di design/schermate (es. prove/caratteri.html). Uso: node foto-pagina.mjs pagina.html uscita.png [w h]
import { fileURLToPath } from 'node:url';
import { apriPagina } from '../../tastiera/tools/cdp.mjs';
const radice = fileURLToPath(new URL('..', import.meta.url));
const [pagina, uscita, w = 1400, h = 900] = process.argv.slice(2);
const p = await apriPagina(pagina, { width: Number(w), height: Number(h), attesa: '__pronto', timeout: 60000, radice });
try { await new Promise((r) => setTimeout(r, 600)); await p.foto(uscita); } finally { await p.chiudi(); }
