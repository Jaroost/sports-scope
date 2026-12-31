import type { Ref } from 'vue'
import { ref, computed, useTemplateRef, nextTick } from 'vue'
import { t } from '../i18n'
import { mapStyleFor, exportTileInfoFor } from '../mapStyles'
import { routeStore } from '../stores/routeStore'
import { formatDuration } from '../routeHelpers'

// Export de l'itinéraire en image (fond de carte, titre, statistiques, profil).
interface Ctx {
  state: any
  showExportDialog: Ref<any>
  mapRef: any
  exporting: Ref<any>
}

export function useRouteImageExport(ctx: Ctx) {
  const { state, showExportDialog, mapRef, exporting } = ctx

  const exportStyleId = ref('')
  const exportShowGrade = ref(false)
  const exportShowClimbs = ref(false)
  const exportShowStats = ref(true)
  const exportShowChart = ref(true)
  // Pourcentage de la résolution max (= maxzoom de la source). 100 % par défaut.
  const exportResolutionPct = ref(100)

  // Largeur/hauteur max du canvas de carte (en px réels). Au-delà, certains navigateurs
  // échouent à produire l'image ; on plafonne donc la précision à cette limite.
  const EXPORT_MAX_DIM = 6000
  const EXPORT_PAD = 30
  const EXPORT_MIN_CONTENT = 600
  // Largeur de référence (px) pour dimensionner les surcouches (titre, stats, tracé) :
  // fixe et indépendante de l'appareil, sinon le tracé/texte est démesuré sur mobile
  // (où la carte affichée est étroite) par rapport au PC.
  const EXPORT_REF_WIDTH = 900
  // Chart dédié à l'export, monté hors écran à la volée : garantit un profil d'altitude
  // dans l'image quel que soit l'appareil (sur mobile aucun chart n'est monté hors sheet).
  const exportChartRef = useTemplateRef<any>('exportChartRef')
  const exportChartMounted = ref(false)

  // ─── Export image ─────────────────────────────────────────────────────────────

  const CLIMB_CAT_COLORS: Record<string, string> = {
    HC: '#111827', '1': '#b91c1c', '2': '#ea580c', '3': '#ca8a04', '4': '#16a34a',
  }

  // Web Mercator normalisé [0,1] — sert à dimensionner l'image pour qu'elle contienne
  // tout l'itinéraire au zoom voulu.
  function mercX(lng: number) { return (lng + 180) / 360 }
  function mercY(lat: number) {
    const s = Math.sin((lat * Math.PI) / 180)
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
  }

  interface ExportDims { cssW: number; cssH: number; tileZoom: number; pad: number }

  // Calcule les dimensions du canvas pour rendre l'itinéraire aux plus petites tuiles
  // (maxzoom) de la source, plafonné à EXPORT_MAX_DIM. Si l'itinéraire est trop étendu
  // pour tenir au maxzoom, le zoom réellement atteint est réduit en conséquence.
  function computeExportDims(styleId: string, maxDim: number = EXPORT_MAX_DIM): ExportDims | null {
    const geom = routeStore.geometry.value
    if (!geom.length) return null
    const info = exportTileInfoFor(styleId)
    // transform.zoom qui charge les tuiles de niveau `maxzoom` : maxzoom - log2(512/tileSize).
    const offset = Math.log2(512 / info.tileSize)
    let z = info.maxzoom - offset

    const xs = geom.map((c) => mercX(c[0]))
    const ys = geom.map((c) => mercY(c[1]))
    const dx = Math.max(...xs) - Math.min(...xs)
    const dy = Math.max(...ys) - Math.min(...ys)

    const spanAt = (zoom: number) => {
      const world = 512 * 2 ** zoom
      return { w: dx * world, h: dy * world }
    }

    let { w: pxW, h: pxH } = spanAt(z)
    let maxSpan = Math.max(pxW, pxH)
    if (maxSpan + 2 * EXPORT_PAD > maxDim) {
      const k = (maxDim - 2 * EXPORT_PAD) / maxSpan
      z += Math.log2(k)
      ;({ w: pxW, h: pxH } = spanAt(z))
      maxSpan = Math.max(pxW, pxH)
    }
    // Marge dynamique : agrandit le cadre des petits itinéraires sans gonfler le détail.
    let pad = EXPORT_PAD
    if (maxSpan + 2 * pad < EXPORT_MIN_CONTENT) pad = (EXPORT_MIN_CONTENT - maxSpan) / 2

    const tileZoom = Math.min(info.maxzoom, Math.floor(z + offset))
    return { cssW: Math.round(pxW + 2 * pad), cssH: Math.round(pxH + 2 * pad), tileZoom, pad: Math.round(pad) }
  }

  // Estimation affichée dans la modale (carte seule, hors titre/stats/profil), tenant
  // compte du curseur de résolution.
  const exportEstimate = computed<ExportDims | null>(() => {
    void routeStore.geometry.value // dépendance réactive
    if (!exportStyleId.value) return null
    return computeExportDims(exportStyleId.value, EXPORT_MAX_DIM * (exportResolutionPct.value / 100))
  })

  function openExportDialog() {
    exportStyleId.value = state.mapStyleId
    exportShowGrade.value = state.colorMode === 'grade'
    exportShowClimbs.value = state.showClimbs
    exportResolutionPct.value = 100
    showExportDialog.value = true
  }

  async function applyStyleForExport(styleId: string) {
    const mapInst = mapRef.value?.getMapInstance()
    if (!mapInst || styleId === state.mapStyleId) return
    state.mapStyleId = styleId
    mapInst.setStyle(mapStyleFor(styleId) as any, { diff: false })
    await new Promise<void>((resolve) => {
      mapInst.once('style.load', () => {
        mapRef.value?.updateRouteLayer()
        mapRef.value?.updateSelectionLayer()
        resolve()
      })
    })
  }

  function drawClimbMarkersOnCanvas(ctx: CanvasRenderingContext2D, mapOffsetY: number, pscale: number, s: number) {
    const mapInst = mapRef.value?.getMapInstance()
    if (!mapInst) return
    routeStore.detectedClimbs.value.forEach((climb) => {
      const pt = routeStore.geometry.value[climb.startIdx]
      if (!pt) return
      const sp = mapInst.project([pt[0], pt[1]])
      const cx = sp.x * pscale, cy = sp.y * pscale + mapOffsetY
      const color = CLIMB_CAT_COLORS[climb.category] ?? '#6c757d'
      const r = 13 * s
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.fillStyle = color; ctx.fill()
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2 * s; ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.font = `bold ${Math.round(11 * s)}px system-ui,sans-serif`
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(climb.category ?? 'NC', cx, cy)
      const lengthStr = climb.lengthM >= 1000 ? `${(climb.lengthM / 1000).toFixed(1)} km` : `${Math.round(climb.lengthM)} m`
      const line1 = `${climb.avgGrade.toFixed(1)}%  ·  ${lengthStr}`
      const line2 = `+${Math.round(climb.gain)} m D+`
      const fs = Math.round(9.5 * s)
      ctx.font = `${fs}px system-ui,sans-serif`
      const tw = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width)
      const tPad = 7 * s, tW = tw + tPad * 2, lineH = fs + 4 * s, tH = lineH * 2 + tPad * 1.5
      const tX = cx - tW / 2, tY = cy - r - tH - 5 * s
      ctx.fillStyle = 'rgba(17,24,39,0.88)'
      ctx.beginPath(); ctx.roundRect(tX, tY, tW, tH, 4 * s); ctx.fill()
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'
      ctx.font = `${fs}px system-ui,sans-serif`; ctx.fillText(line1, cx, tY + tPad)
      ctx.font = `${Math.round(fs * 0.88)}px system-ui,sans-serif`
      ctx.fillStyle = 'rgba(255,255,255,0.72)'; ctx.fillText(line2, cx, tY + tPad + lineH)
    })
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }

  function drawTitleOnCanvas(ctx: CanvasRenderingContext2D, h: number, s: number) {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, ctx.canvas.width, h)
    ctx.fillStyle = '#111827'
    ctx.font = `bold ${Math.round(22 * s)}px system-ui,sans-serif`
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
    ctx.fillText((routeStore.name.value ?? '').trim() || 'Itinéraire', Math.round(20 * s), h / 2)
    ctx.textBaseline = 'alphabetic'
  }

  function drawStatsOnCanvas(ctx: CanvasRenderingContext2D, offsetY: number, h: number, s: number) {
    const distM = routeStore.distanceM.value
    const speed = routeStore.avgSpeedKmh.value
    const items = [
      {
        value: distM >= 1000 ? `${(distM / 1000).toFixed(1)} km` : `${Math.round(distM)} m`,
        sub: t('routes.export_stat_distance'),
      },
      {
        value: `+${Math.round(routeStore.elevGainM.value)} m`,
        sub: t('routes.export_stat_gain'),
      },
      {
        value: formatDuration(routeStore.estimatedSeconds.value),
        sub: `${t('routes.export_stat_duration')} · ${speed} km/h`,
      },
    ]
    const W = ctx.canvas.width
    ctx.fillStyle = '#f9fafb'; ctx.fillRect(0, offsetY, W, h)

    const valueFs = Math.round(26 * s)
    const subFs = Math.round(13 * s)
    const gap = Math.round(8 * s)
    const blockH = valueFs + gap + subFs
    const top = offsetY + (h - blockH) / 2
    const cellW = W / items.length

    ctx.textAlign = 'center'
    items.forEach((item, i) => {
      const cx = cellW * i + cellW / 2
      // séparateur vertical entre les colonnes
      if (i > 0) {
        ctx.strokeStyle = 'rgba(0,0,0,0.08)'; ctx.lineWidth = Math.max(1, s)
        ctx.beginPath(); ctx.moveTo(cellW * i, offsetY + h * 0.2); ctx.lineTo(cellW * i, offsetY + h * 0.8); ctx.stroke()
      }
      ctx.textBaseline = 'top'
      ctx.fillStyle = '#111827'
      ctx.font = `bold ${valueFs}px system-ui,sans-serif`
      ctx.fillText(item.value, cx, top)
      ctx.fillStyle = '#6b7280'
      ctx.font = `${subFs}px system-ui,sans-serif`
      ctx.fillText(item.sub, cx, top + valueFs + gap)
    })
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }

  async function exportImage() {
    const mapInst = mapRef.value?.getMapInstance()
    if (!mapInst || !routeStore.geometry.value.length) return
    const dims = computeExportDims(exportStyleId.value, EXPORT_MAX_DIM * (exportResolutionPct.value / 100))
    if (!dims) return
    exporting.value = true
    showExportDialog.value = false
    const savedStyleId = state.mapStyleId
    const savedColorMode = state.colorMode
    const savedShowClimbs = state.showClimbs
    const savedPixelRatio = mapInst.getPixelRatio()
    const dpr = window.devicePixelRatio || 1

    // On agrandit temporairement le conteneur de carte (hors écran) à la taille requise pour
    // afficher tout l'itinéraire au maxzoom, puis on capture au ratio 1:1. C'est le zoom de la
    // carte — et non le pixelRatio — qui détermine le niveau de tuiles chargé par MapLibre.
    const container = mapInst.getContainer()
    const savedContainerCss = container.style.cssText
    const savedHtmlOverflow = document.documentElement.style.overflow

    try {
      await applyStyleForExport(exportStyleId.value)
      // Le soleil / ombre n'a pas d'interrupteur dans la modale : on garde ce qui est affiché.
      const targetColorMode = exportShowGrade.value ? 'grade' : (savedColorMode === 'sun' || savedColorMode === 'wind' ? savedColorMode : 'none')
      if (state.colorMode !== targetColorMode) { state.colorMode = targetColorMode; mapRef.value?.applyColorMode() }

      document.documentElement.style.overflow = 'hidden'
      container.style.position = 'fixed'
      container.style.top = '0'
      container.style.left = '0'
      container.style.width = `${dims.cssW}px`
      container.style.height = `${dims.cssH}px`
      container.style.zIndex = '-1'
      container.style.visibility = 'hidden'
      mapInst.setPixelRatio(1)
      mapInst.resize()

      const lngs = routeStore.geometry.value.map((c) => c[0])
      const lats = routeStore.geometry.value.map((c) => c[1])
      mapInst.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: dims.pad, duration: 0 })
      await new Promise<void>((resolve) => mapInst.once('idle', resolve))

      const mapCanvas = mapInst.getCanvas()
      const outW = mapCanvas.width
      const mapOutH = mapCanvas.height
      // Échelle visuelle des surcouches (titre, stats, marqueurs, tracé) relative à une largeur
      // de référence fixe — donc identique sur mobile et PC pour une même résolution de sortie.
      const s = outW / EXPORT_REF_WIDTH

      // Élargit le tracé proportionnellement à la résolution (sinon quasi invisible sur une
      // grande image), puis attend le re-rendu avant la capture.
      mapRef.value?.setRouteLineScale(s)
      // Sur une image figée, le flux animé du sens de parcours ne dit plus rien : on repasse
      // aux flèches (et la carte cesse de se repeindre, donc la capture est déterministe).
      mapRef.value?.setDirectionStatic(true)
      // Les lieux trouvés ne font pas partie de l'image exportée.
      mapRef.value?.setPlacesHidden(true)
      await new Promise<void>((resolve) => mapInst.once('idle', resolve))
      // Ratio réel des pixels du canvas (CSS → buffer) : sert à projeter les cols exactement
      // là où ils sont rendus, quel que soit le pixelRatio effectif de MapLibre.
      const pscale = mapCanvas.width / (mapCanvas.clientWidth || dims.cssW)
      const chartOutH = exportShowChart.value ? Math.round(mapOutH * 0.40) : 0
      const titleH = Math.round(58 * s)
      const statsH = exportShowStats.value ? Math.round(104 * s) : 0
      const out = document.createElement('canvas')
      out.width = outW; out.height = titleH + mapOutH + chartOutH + statsH
      const ctx = out.getContext('2d')!
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, out.width, out.height)

      // Monte et rend un chart dédié hors écran (profil complet, identique sur mobile et PC).
      if (exportShowChart.value) {
        exportChartMounted.value = true
        await nextTick()
        await exportChartRef.value?.render()
      }
      const chartInst = exportShowChart.value ? exportChartRef.value?.getChartInstance() : null
      if (chartInst) {
        const o = chartInst.options as any
        const fs = (base: number) => ({ size: Math.round((base * s) / dpr) })
        o.scales.x.ticks.font = fs(11); o.scales.y.ticks.font = fs(11)
        o.scales.x.title.font = fs(10); o.scales.y.title.font = fs(10)
        chartInst.update('none')
        chartInst.resize(outW / dpr, chartOutH / dpr)
        await nextTick()
      }

      const mapOffsetY = titleH + statsH
      drawTitleOnCanvas(ctx, titleH, s)
      if (exportShowStats.value) drawStatsOnCanvas(ctx, titleH, statsH, s)
      ctx.drawImage(mapCanvas, 0, mapOffsetY, outW, mapOutH)
      if (exportShowClimbs.value) drawClimbMarkersOnCanvas(ctx, mapOffsetY, pscale, s)
      if (chartInst) {
        const chartEl = exportChartRef.value?.getChartEl()
        if (chartEl) ctx.drawImage(chartEl, 0, mapOffsetY + mapOutH, outW, chartOutH)
      }

      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
      if (blob) {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.download = `${(routeStore.name.value ?? 'itineraire').trim() || 'itineraire'}.png`
        link.href = url
        link.click()
        URL.revokeObjectURL(url)
      }
    } finally {
      container.style.cssText = savedContainerCss
      document.documentElement.style.overflow = savedHtmlOverflow
      mapRef.value?.setRouteLineScale(1)
      mapRef.value?.setDirectionStatic(false)
      mapRef.value?.setPlacesHidden(false)
      mapInst.setPixelRatio(savedPixelRatio)
      mapInst.resize()
      // Démonte le chart d'export (Vue détruit l'instance Chart.js via onBeforeUnmount).
      exportChartRef.value?.destroy()
      exportChartMounted.value = false
      await applyStyleForExport(savedStyleId)
      if (state.colorMode !== savedColorMode) { state.colorMode = savedColorMode; mapRef.value?.applyColorMode() }
      if (state.showClimbs !== savedShowClimbs) { state.showClimbs = savedShowClimbs; mapRef.value?.installClimbMarkers() }
      exporting.value = false
    }
  }

  return { exportStyleId, exportShowGrade, exportShowClimbs, exportShowStats, exportShowChart, exportResolutionPct, exportChartRef, exportChartMounted, exportEstimate, openExportDialog, exportImage }
}
