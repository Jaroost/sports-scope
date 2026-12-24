// Le terrain « nouveau » ne porte pas le même nom d'un sport à l'autre : routes à vélo,
// chemins à pied ou à VTT, pistes à ski… Libellés : `new_ground.<genre>.*`.
export type NewGroundKind = 'road' | 'path' | 'piste' | 'tour' | 'route'

// Accepte un type d'activité (Strava / FIT) comme une catégorie de `PerformanceRecords`.
export function newGroundKind(sport: string | null | undefined): NewGroundKind {
  const s = (sport || '').toLowerCase()
  if (/backcountry|skitour|splitboard/.test(s)) return 'tour'
  if (/ski|snowboard|nordic/.test(s)) return 'piste'
  if (/mountain|gravel|vtt|mtb|hik|walk|rando|snowshoe/.test(s)) return 'path'
  if (/ride|cycl|bike|velo/.test(s)) return 'road'
  return 'route'
}
