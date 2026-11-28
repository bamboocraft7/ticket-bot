import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';

export interface CardData {
  username: string;
  avatarUrl: string;
  level: number;
  rank: number;
  current: number;
  needed: number;
  totalXp: number;
  accent?: string;
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

/** Rendert eine Levelkarte (PNG) mit Profilbild, Rang und Fortschrittsbalken. */
export async function renderRankCard(d: CardData): Promise<Buffer> {
  const W = 934, H = 282;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const accent = d.accent ?? '#7c5cff';

  // Hintergrund
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0f1117');
  bg.addColorStop(1, '#1b1630');
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(W - 80, -40, 220, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Avatar
  const ax = 48, ay = 51, as = 180;
  try {
    const img = await loadImage(d.avatarUrl);
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax + as / 2, ay + as / 2, as / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, ax, ay, as, as);
    ctx.restore();
  } catch {
    ctx.fillStyle = '#2b2d31';
    ctx.beginPath();
    ctx.arc(ax + as / 2, ay + as / 2, as / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(ax + as / 2, ay + as / 2, as / 2 + 4, 0, Math.PI * 2);
  ctx.stroke();

  // Texte
  const tx = 270;
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px sans-serif';
  const name = d.username.length > 20 ? `${d.username.slice(0, 19)}…` : d.username;
  ctx.fillText(name, tx, 135);

  // Kopfzeile rechts: "RANG #3   LEVEL 12" – von rechts nach links anhand gemessener Breiten
  ctx.textAlign = 'right';
  let x = W - 48;
  const pair = (label: string, value: string, color: string) => {
    ctx.font = 'bold 52px sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(value, x, 82);
    x -= ctx.measureText(value).width + 12;
    ctx.font = 'bold 24px sans-serif';
    ctx.fillStyle = '#9ca3af';
    ctx.fillText(label, x, 82);
    x -= ctx.measureText(label).width + 36;
  };
  pair('LEVEL', String(d.level), accent);
  pair('RANG', d.rank > 0 ? `#${d.rank}` : '–', '#ffffff');

  ctx.font = '26px sans-serif';
  ctx.fillStyle = '#d1d5db';
  ctx.fillText(`${fmt(d.current)} / ${fmt(d.needed)} XP`, W - 48, 172);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9ca3af';
  ctx.fillText(`Gesamt: ${fmt(d.totalXp)} XP`, tx, 172);

  // Fortschrittsbalken
  const bx = tx, by = 192, bw = W - tx - 48, bh = 40;
  roundRect(ctx, bx, by, bw, bh, bh / 2);
  ctx.fillStyle = '#2a2d3a';
  ctx.fill();
  const ratio = Math.max(0, Math.min(1, d.needed ? d.current / d.needed : 0));
  if (ratio > 0) {
    const grad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    grad.addColorStop(0, accent);
    grad.addColorStop(1, '#22d3ee');
    roundRect(ctx, bx, by, Math.max(bh, bw * ratio), bh, bh / 2);
    ctx.fillStyle = grad;
    ctx.fill();
  }
  return canvas.toBuffer('image/png');
}
