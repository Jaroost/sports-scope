import type { Ref } from 'vue'
import { ref } from 'vue'

// Redimensionnement de la carte, du profil et de la feuille mobile du créateur.
interface Ctx {
  SHEET_HEIGHT_DEFAULT: any
  rightColEl: any
  mapRef: any
  chartRef: any
  mobileSheetOpen: Ref<any>
}

export function useBuilderPanels(ctx: Ctx) {
  const { SHEET_HEIGHT_DEFAULT, rightColEl, mapRef, chartRef, mobileSheetOpen } = ctx

  const mapFlex = ref(0.80)
  const sidebarWidth = ref(195)
  let resizing = false
  let resizeStartY = 0
  let resizeStartFlex = 0
  let resizingH = false
  let resizeStartX = 0
  let resizeStartWidth = 0
  const SHEET_HEIGHT_MIN = 140
  const SHEET_HEIGHT_MAX = Math.round(window.innerHeight * 0.85)
  const mobileSheetHeight = ref(SHEET_HEIGHT_DEFAULT)

  // ─── Resize handles ───────────────────────────────────────────────────────────

  function startResize(e: MouseEvent) {
    resizing = true; resizeStartY = e.clientY; resizeStartFlex = mapFlex.value
    document.addEventListener('mousemove', onResize); document.addEventListener('mouseup', stopResize)
    e.preventDefault()
  }
  function onResize(e: MouseEvent) {
    if (!resizing || !rightColEl.value) return
    const colH = (rightColEl.value as HTMLElement).getBoundingClientRect().height
    if (colH === 0) return
    const delta = (e.clientY - resizeStartY) / colH
    mapFlex.value = Math.max(0.2, Math.min(0.8, resizeStartFlex + delta))
  }
  function stopResize() {
    resizing = false
    document.removeEventListener('mousemove', onResize); document.removeEventListener('mouseup', stopResize)
    mapRef.value?.resize(); chartRef.value?.resize()
  }
  function startResizeH(e: MouseEvent) {
    resizingH = true; resizeStartX = e.clientX; resizeStartWidth = sidebarWidth.value
    document.addEventListener('mousemove', onResizeH); document.addEventListener('mouseup', stopResizeH)
    e.preventDefault()
  }
  function onResizeH(e: MouseEvent) {
    if (!resizingH) return
    sidebarWidth.value = Math.max(130, Math.min(500, resizeStartWidth + (e.clientX - resizeStartX)))
  }
  function stopResizeH() {
    resizingH = false
    document.removeEventListener('mousemove', onResizeH); document.removeEventListener('mouseup', stopResizeH)
    mapRef.value?.resize(); chartRef.value?.resize()
  }

  // ─── Mobile sheet ─────────────────────────────────────────────────────────────

  // La bande de pastilles sous la poignée sert aussi à redimensionner : c'est la première
  // chose que le pouce rencontre, et la poignée seule est étroite. Les éléments interactifs
  // qu'elle contient (saisie de la vitesse) gardent la main, sinon ils deviendraient
  // inutilisables. Le reste du panneau — le graphe — garde ses propres gestes.
  function onSheetBodyTouchStart(ev: TouchEvent) {
    const el = ev.target as HTMLElement | null
    if (!el?.closest('.mobile-chart-stats')) return
    if (el.closest('input, button, select, textarea, a')) return
    onSheetHandleTouchStart(ev)
  }

  function onSheetHandleTouchStart(ev: TouchEvent) {
    if (ev.touches.length !== 1) return
    const startY = ev.touches[0].clientY; const startH = mobileSheetHeight.value
    // Hauteur voulue par le doigt, avant écrêtage : c'est le dépassement sous le minimum
    // qui referme le panneau. Comparer la hauteur écrêtée fermerait sur simple appui dès
    // que la hauteur par défaut frôle le minimum (écrans courts).
    let rawH = startH
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      rawH = startH + (startY - e.touches[0].clientY)
      mobileSheetHeight.value = Math.min(SHEET_HEIGHT_MAX, Math.max(SHEET_HEIGHT_MIN, rawH))
      chartRef.value?.resize()
    }
    const onEnd = () => {
      window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd)
      if (rawH < SHEET_HEIGHT_MIN - 40) mobileSheetOpen.value = false
      chartRef.value?.resize()
    }
    window.addEventListener('touchmove', onMove, { passive: true }); window.addEventListener('touchend', onEnd)
  }

  return { mapFlex, sidebarWidth, mobileSheetHeight, startResize, onResize, stopResize, startResizeH, onResizeH, stopResizeH, onSheetBodyTouchStart, onSheetHandleTouchStart }
}
