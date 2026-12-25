export function drawScope(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  trace: readonly number[],
  kind: 'pulse' | 'breath',
  muted: boolean,
): void {
  if (w < 1 || h < 1) return;
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  const inset = 7;
  const center = h * 0.56;
  const columns = Math.max(5, Math.round(w / 26));
  ctx.lineWidth = 1;
  for (let col = 1; col < columns; col += 1) {
    const x = Math.floor(w * col / columns) + 0.5;
    ctx.strokeStyle = col % 4 === 0 ? '#235142' : '#15342b';
    ctx.beginPath(); ctx.moveTo(x, inset); ctx.lineTo(x, h - inset); ctx.stroke();
  }
  for (let row = 1; row <= 5; row += 1) {
    const y = Math.floor(h * row / 6) + 0.5;
    ctx.strokeStyle = row === 3 ? '#235142' : '#15342b';
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  ctx.font = '8px monospace';
  ctx.fillStyle = '#83a79a';
  ctx.fillText(kind === 'pulse' ? 'PPG / mV' : 'CHEST / Δ', 5, 13);
  ctx.textAlign = 'right';
  ctx.fillText('NOW', w - 6, h - 5);

  if (!trace || trace.length < 2) {
    ctx.restore();
    return;
  }
  const color = muted ? '#71a199' : kind === 'pulse' ? '#59ffc5' : '#87e9f8';
  const xAt = (i: number) => 3 + (w - 13) * i / (trace.length - 1);
  const yAt = (value: number) => kind === 'pulse'
    ? h * 0.74 - value * h * 0.55
    : center - value * h * 0.35;
  const path = new Path2D();
  path.moveTo(xAt(0), yAt(trace[0] ?? 0));
  for (let i = 1; i < trace.length - 1; i += 1) {
    const y = yAt(trace[i] ?? 0);
    path.quadraticCurveTo(xAt(i), y, (xAt(i) + xAt(i + 1)) / 2, (y + yAt(trace[i + 1] ?? 0)) / 2);
  }
  const lastX = xAt(trace.length - 1);
  const lastY = yAt(trace[trace.length - 1] ?? 0);
  path.lineTo(lastX, lastY);
  const fill = new Path2D(path);
  fill.lineTo(lastX, h - inset);
  fill.lineTo(xAt(0), h - inset);
  fill.closePath();
  const shade = ctx.createLinearGradient(0, h * 0.24, 0, h);
  shade.addColorStop(0, `${color}30`);
  shade.addColorStop(1, `${color}03`);
  ctx.fillStyle = shade;
  ctx.fill(fill);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = `${color}32`;
  ctx.lineWidth = 4;
  ctx.stroke(path);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.55;
  if (muted) ctx.setLineDash([4, 4]);
  ctx.stroke(path);
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(lastX, lastY, 2.7, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
