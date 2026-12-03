// Server statico minimo per provare le schermate nel pannello browser (legge solo design/schermate).
// Uso: node design/schermate/strumenti/server.mjs 8790
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const radice = fileURLToPath(new URL('..', import.meta.url));
const porta = Number(process.argv[2] ?? 8790);
const tipi = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};

createServer(async (richiesta, risposta) => {
  const percorso = decodeURIComponent(new URL(richiesta.url, 'http://x').pathname);
  const file = normalize(join(radice, percorso === '/' ? 'schermate.html' : percorso));
  if (!file.startsWith(radice)) {
    risposta.writeHead(403).end();
    return;
  }
  try {
    const corpo = await readFile(file);
    risposta.writeHead(200, { 'content-type': tipi[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    risposta.end(corpo);
  } catch {
    risposta.writeHead(404).end('non trovato');
  }
}).listen(porta, '127.0.0.1', () => console.log(`schermate su http://localhost:${porta}/`));
