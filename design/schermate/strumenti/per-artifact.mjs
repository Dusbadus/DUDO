// Versione della pagina costruita (schermate.html) da pubblicare come Artifact su claude.ai: il servizio
// aggiunge da sé <!doctype>, <html>, <head> e <body> con charset e viewport, quindi qui si tolgono, e il
// titolo diventa un nome ("Mockup DuDo"). Uscita: design/schermate/pubblica/mockup-dudo.html; a ogni
// modifica del mockup: costruisci.mjs, poi questo script, poi si ripubblica sullo stesso indirizzo.
// Uso: node design/schermate/strumenti/per-artifact.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const radice = fileURLToPath(new URL('..', import.meta.url));
let s = readFileSync(join(radice, 'schermate.html'), 'utf8');
const togli = (re) => {
  if (!re.test(s)) throw new Error(`non trovato: ${re}`);
  s = s.replace(re, '');
};
togli(/^<!doctype html>\s*/i);
togli(/<html[^>]*>\s*/);
togli(/<head>\s*/);
togli(/<meta charset="utf-8">\s*/);
togli(/<meta name="viewport"[^>]*>\s*/);
togli(/<meta name="color-scheme"[^>]*>\s*/);
togli(/<title>[^<]*<\/title>\s*/);
togli(/<\/head>\s*/);
togli(/<body[^>]*>\s*/);
togli(/\s*<\/html>\s*$/);
togli(/\s*<\/body>\s*$/);
for (const t of ['<html', '<head>', '</head>', '<body', '</body>', '</html>']) if (s.includes(t)) throw new Error(`resta ${t}`);
s = `<title>Mockup DuDo</title>\n${s}\n`;
mkdirSync(join(radice, 'pubblica'), { recursive: true });
writeFileSync(join(radice, 'pubblica', 'mockup-dudo.html'), s);
console.log(`scritto pubblica/mockup-dudo.html (${Math.round(s.length / 1024)} KB)`);
