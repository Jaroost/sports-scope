// Poignée d'une borne de sélection sur un graphique Chart.js : une pastille arrondie à
// mi-hauteur, centrée sur la borne, pour montrer qu'on peut l'attraper et la tirer.
// Partagée par la comparaison d'activités et l'analyse d'une activité.
export function drawSelectionGrip(
  ctx: CanvasRenderingContext2D,
  area: { top: number; bottom: number },
  x: number,
  fill: string,
  stroke = 'rgba(0,0,0,.45)',
) {
  const h = Math.min(26, (area.bottom - area.top) * 0.4)
  const y = (area.top + area.bottom - h) / 2
  ctx.save()
  ctx.fillStyle = fill
  ctx.strokeStyle = stroke
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x - 3.5, y, 7, h, 3)
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}
