// Couleur de chaque catégorie de sport (`PerformanceRecords.sport_category`), partagée
// par le calendrier des sorties et les graphiques de distance. Teintes moyennes, lisibles
// en clair comme en sombre. L'ordre des clés est celui d'empilement et de légende.
export const SPORT_COLORS: Record<string, string> = {
  cycling: '#2a78d6',
  running: '#eb6834',
  hiking: '#008300',
  swimming: '#1baf7a',
  ski: '#4a3aa7',
  skitour: '#e34948',
  nordic: '#eda100',
  other: '#e87ba4',
}

export const sportColor = (sport: string): string => SPORT_COLORS[sport] ?? SPORT_COLORS.other

// Les sports présents, dans l'ordre de la palette.
export function orderedSports(present: Iterable<string>): string[] {
  const set = new Set(present)
  return Object.keys(SPORT_COLORS).filter((key) => set.has(key))
}
