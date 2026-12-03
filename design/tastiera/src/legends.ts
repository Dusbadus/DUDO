// Atlante delle legende: una cella per tasto, con le PROPORZIONI DELLA FACCIA SUPERIORE del tasto
// (non dell'ingombro), così le scritte non si stirano sui tasti larghi. Ogni cella ha il colore del
// tasto e la scritta esatta della tabella di layout (deskSetData.ts, copiata dalla specifica).
// Le icone (frecce, Invio, Shift) sono tracciati vettoriali: non dipendono dai font installati.
import * as THREE from 'three';
import { KB, LAYOUT, MATERIALS, U } from './deskSetData.ts';

export const PX_PER_DEPTH = 256; // altezza di ogni cella = profondità della faccia superiore

export type AtlasCell = { u0: number; v0: number; u1: number; v1: number };
type Key = (typeof LAYOUT)[number];
type Ctx = CanvasRenderingContext2D;

/** Dimensioni della faccia superiore del tasto (stessa formula usata dalla geometria). */
export function capTopSize(widthU: number): { w: number; d: number } {
  const inset = KB.keycapTopInsetPerSide;
  return { w: widthU * U - KB.keyGap - 2 * inset, d: U - KB.keyGap - 2 * inset };
}

const CAP_COLOUR: Record<string, string> = {
  cream: MATERIALS['keycap-cream'].color,
  grey: MATERIALS['keycap-grey'].color,
  orange: MATERIALS['keycap-orange'].color,
};
const INK_BLACK = MATERIALS['keycap-cream'].decals?.['legend-ink-black'] ?? '#151515';
const INK_WHITE = MATERIALS['keycap-grey'].decals?.['legend-ink-white'] ?? '#F4F4F2';
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

function arrow(ctx: Ctx, cx: number, cy: number, len: number, dir: 'left' | 'right' | 'up' | 'down', w: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate({ right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[dir]);
  const head = len * 0.42;
  ctx.lineWidth = w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-len / 2, 0);
  ctx.lineTo(len / 2 - head * 0.5, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(len / 2, 0);
  ctx.lineTo(len / 2 - head, -head * 0.62);
  ctx.lineTo(len / 2 - head, head * 0.62);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function returnArrow(ctx: Ctx, cx: number, cy: number, size: number, w: number) {
  const x1 = cx + size * 0.5;
  const y0 = cy - size * 0.4;
  const y1 = cy + size * 0.16;
  ctx.lineWidth = w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y0);
  ctx.lineTo(x1, y1);
  ctx.lineTo(cx - size * 0.3, y1);
  ctx.stroke();
  const head = size * 0.32;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.52, y1);
  ctx.lineTo(cx - size * 0.52 + head, y1 - head * 0.62);
  ctx.lineTo(cx - size * 0.52 + head, y1 + head * 0.62);
  ctx.closePath();
  ctx.fill();
}

function shiftOutline(ctx: Ctx, cx: number, cy: number, size: number, w: number) {
  const s = size;
  ctx.lineWidth = w;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.52);
  ctx.lineTo(cx + s * 0.5, cy + s * 0.02);
  ctx.lineTo(cx + s * 0.22, cy + s * 0.02);
  ctx.lineTo(cx + s * 0.22, cy + s * 0.46);
  ctx.lineTo(cx - s * 0.22, cy + s * 0.46);
  ctx.lineTo(cx - s * 0.22, cy + s * 0.02);
  ctx.lineTo(cx - s * 0.5, cy + s * 0.02);
  ctx.closePath();
  ctx.stroke();
}

function fitFont(ctx: Ctx, text: string, size: number, maxWidth: number, weight = 700): number {
  let s = size;
  ctx.font = `${weight} ${s}px ${FONT}`;
  while (ctx.measureText(text).width > maxWidth && s > 10) {
    s -= 2;
    ctx.font = `${weight} ${s}px ${FONT}`;
  }
  return s;
}

function drawLegend(ctx: Ctx, key: Key, x: number, y: number, w: number, h: number) {
  const ink = key.colour === 'grey' ? INK_WHITE : INK_BLACK;
  ctx.fillStyle = ink;
  ctx.strokeStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cx = x + w / 2;
  const cy = y + h / 2;
  const legend = key.legend as Record<string, string>;
  const lw = Math.max(7, h * 0.055);
  if (legend.kind === 'letter') {
    ctx.font = `800 ${Math.round(h * 0.62)}px ${FONT}`;
    ctx.fillText(legend.text, cx, cy + h * 0.02);
  } else if (legend.kind === 'stacked') {
    ctx.font = `800 ${Math.round(h * 0.42)}px ${FONT}`;
    ctx.fillText(legend.top, cx, cy - h * 0.2);
    ctx.fillText(legend.bottom, cx, cy + h * 0.22);
  } else if (legend.kind === 'word') {
    const icon = legend.icon;
    const text = legend.text ?? '';
    if (!text && icon?.startsWith('arrow-')) {
      arrow(ctx, cx, cy, h * 0.5, icon.slice(6) as 'left' | 'right' | 'up' | 'down', lw * 1.5);
      return;
    }
    const size = fitFont(ctx, text, Math.round(h * 0.4), w * 0.86, 800);
    const tw = ctx.measureText(text).width;
    if (icon === 'arrow-left') {
      const aw = size * 1.0;
      const gap = size * 0.4;
      const total = aw + gap + tw;
      arrow(ctx, cx - total / 2 + aw / 2, cy, aw, 'left', lw);
      ctx.textAlign = 'left';
      ctx.fillText(text, cx - total / 2 + aw + gap, cy + h * 0.015);
    } else if (icon === 'return') {
      const iw = size * 0.9;
      const gap = size * 0.4;
      const total = tw + gap + iw;
      ctx.textAlign = 'left';
      ctx.fillText(text, cx - total / 2, cy + h * 0.015);
      returnArrow(ctx, cx + total / 2 - iw / 2, cy, iw, lw);
    } else if (icon === 'shift-outline') {
      const iw = size * 0.9;
      const gap = size * 0.32;
      const total = iw + gap + tw;
      shiftOutline(ctx, cx - total / 2 + iw / 2, cy, iw, lw * 0.85);
      ctx.textAlign = 'left';
      ctx.fillText(text, cx - total / 2 + iw + gap, cy + h * 0.015);
    } else {
      ctx.fillText(text, cx, cy + h * 0.015);
    }
  } else if (legend.kind === 'homing-bar') {
    // barretta lunga 1,25u (misurata sul riferimento), convertita in pixel della cella
    const bar = ((1.25 * U) / capTopSize(1).d) * h;
    const bh = h * 0.06;
    ctx.fillStyle = '#1A1A1A';
    ctx.beginPath();
    ctx.roundRect(cx - bar / 2, cy - bh / 2 + h * 0.05, bar, bh, bh / 2);
    ctx.fill();
  }
}

/** Disegna l'atlante e restituisce la texture e la cella UV di ogni tasto (per id). */
export function buildLegendAtlas(maxAnisotropy = 8): { texture: THREE.CanvasTexture; cells: Record<string, AtlasCell>; canvas: HTMLCanvasElement } {
  const h = PX_PER_DEPTH;
  const rowWidths = [0, 0, 0, 0, 0];
  const widths: Record<string, number> = {};
  for (const key of LAYOUT) {
    const top = capTopSize(key.widthU);
    const w = Math.round((top.w / top.d) * h);
    widths[key.id] = w;
    rowWidths[key.row - 1] += w;
  }
  const atlasW = Math.ceil(Math.max(...rowWidths) / 64) * 64;
  const atlasH = 5 * h;
  const canvas = document.createElement('canvas');
  canvas.width = atlasW;
  canvas.height = atlasH;
  const ctx = canvas.getContext('2d') as Ctx;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, atlasW, atlasH);
  const cells: Record<string, AtlasCell> = {};
  const cursor = [0, 0, 0, 0, 0];
  for (const key of LAYOUT) {
    const row = key.row - 1;
    const w = widths[key.id];
    const x = cursor[row];
    const y = row * h;
    cursor[row] += w;
    ctx.fillStyle = CAP_COLOUR[key.colour];
    ctx.fillRect(x, y, w, h);
    drawLegend(ctx, key, x, y, w, h);
    // CanvasTexture usa flipY: la riga 0 del canvas corrisponde a v = 1. Mezzo pixel di margine
    // evita che il filtraggio prenda il colore della cella vicina.
    cells[key.id] = {
      u0: (x + 0.5) / atlasW,
      u1: (x + w - 0.5) / atlasW,
      v0: 1 - (y + h - 0.5) / atlasH,
      v1: 1 - (y + 0.5) / atlasH,
    };
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, cells, canvas };
}
