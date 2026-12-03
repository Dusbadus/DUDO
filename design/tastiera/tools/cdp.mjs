// Piccolo aiuto per pilotare Chromium headless (protocollo DevTools, nessuna dipendenza).
// Serve la cartella design/tastiera su un server statico temporaneo e apre una pagina.
// Uso: const p = await apriPagina('tools/glb/esporta.html', { width: 1280, height: 800 });
//      await p.valuta('1 + 1'); await p.foto('x.png'); await p.chiudi();
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { extname, join, dirname, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png',
  '.json': 'application/json', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg',
};
const CHROME = process.env.CHROME_PATH ||
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function apriPagina(path, { width = 1280, height = 800, attesa = '__pronto', timeout = 60000, offline = false, radice = ROOT, scala = 1, mobile = false } = {}) {
  const server = createServer(async (req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try {
      const body = await readFile(join(radice, p));
      res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const dbg = 9300 + Math.floor(Math.random() * 500);
  const profile = await mkdtemp(join(tmpdir(), 'tastiera-cdp-'));
  const chrome = spawn(CHROME, [`--remote-debugging-port=${dbg}`, '--headless=new', '--hide-scrollbars',
    '--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=metal', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });

  let target;
  for (let i = 0; i < 75 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${dbg}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
    if (!target) await sleep(200);
  }
  if (!target) { chrome.kill(); server.close(); throw new Error('Chromium non risponde'); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const ascoltatori = []; // funzioni che ricevono ogni messaggio del protocollo (es. tracciamento)
  const log = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    for (const f of ascoltatori) f(m);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') log.push('ECCEZIONE ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      log.push(`${m.params.type === 'error' ? 'ERRORE' : 'AVVISO'} ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    }
    if (m.method === 'Network.requestWillBeSent') richieste.push(m.params.request.url);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') log.push(`LOG ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const d of ['Page', 'Runtime', 'Log', 'Network']) await send(`${d}.enable`);
  const richieste = [];
  // "offline": si bloccano tutti gli host esterni (resta solo il server locale della pagina)
  if (offline) await send('Network.setBlockedURLs', { urls: ['*.com*', '*.net*', '*.org*', '*.io*', '*.dev*', '*cdn*'] });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scala, mobile });

  const valuta = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  const vai = async (pagina) => {
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/${pagina}` });
    if (!attesa) return;
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      await sleep(150);
      try { if ((await valuta(`window.${attesa} === true`)) === true) return; } catch {}
    }
    throw new Error(`pagina non pronta: ${pagina}\n${log.join('\n')}`);
  };
  await vai(path);

  return {
    log,
    richieste,
    send,
    ascolta: (f) => ascoltatori.push(f),
    valuta,
    vai,
    async foto(file) {
      const s = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(file, Buffer.from(s.result.data, 'base64'));
    },
    async chiudi() {
      ws.close();
      chrome.kill();
      server.close();
    },
  };
}
