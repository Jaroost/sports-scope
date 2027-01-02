// Les profils de sortie de l'app compagnon, côté éditeur.
//
// Le contrat lui-même est décrit dans `app/models/companion_settings.rb` et repris
// à l'identique par `lib/dashboard/` du dépôt voisin. Ce fichier n'ajoute rien au
// format : il porte les types, et **le calcul de place dans une grille**.
//
// Pourquoi ce calcul est ici et pas seulement côté serveur : l'assainisseur retire
// les cellules qui se recouvrent, et il a raison de le faire — mais s'il était le
// seul garde-fou, l'éditeur laisserait étendre une cellule par-dessus sa voisine,
// et la voisine disparaîtrait à l'enregistrement. On calcule donc la place
// disponible **avant** de proposer l'étendue, si bien qu'on ne peut pas composer
// ce qui sera jeté.

import { colorForGrade } from './routeHelpers'

export interface Block {
  kind: string
  // Vestige d'avant ce chantier — un bloc `metric` n'en écrit plus, mais un
  // document enregistré avant ce chantier peut encore le porter (voir
  // `metricLayout`, qui le traduit en `layout`). Toujours actif pour les
  // autres genres de composants (`zones`, `radar`, …), qui gardent leurs
  // modes.
  mode?: string
  metric?: string
  source?: string
  // Le capteur visé par un bloc `battery` en mode `compact` — une clé de
  // `Catalog.battery_sensors`. Absent : le pire pourcentage connu, tous
  // appareils confondus, le comportement d'avant ce réglage. Sans effet en
  // mode `list`, qui les liste déjà tous.
  sensor?: string
  // Ce que joue un bloc `bell` — 'bell' (sonnette), 'horn' (klaxon) ou
  // 'booster', voir `CompanionSettings::BELL_SOUNDS`. Absent vaut 'bell'.
  sound?: string
  // La série de tours qu'un bouton « Marquer un tour » (`mark_lap`) ouvre —
  // absente vaut `'default'`, la seule série que l'export `.fit` de l'appli
  // sait porter (une seule hiérarchie de tours possible dans le format).
  series?: string
  // `'hm'` (HH:MM) ou `'hms'` (HH:MM:SS) — seulement pour un bloc `metric` dont
  // la mesure est une durée (voir `isDurationMetric`). Absent vaut `'hm'`, le
  // seul format que l'appli connaissait avant ce réglage.
  format?: string
  // La disposition d'un bloc `metric` — voir `MetricLayout`/`metricLayout`.
  // Absente sur un document d'avant ce chantier, où c'était `mode` qui
  // décidait de tout.
  layout?: MetricLayout
  // Icône personnalisée, propre à ce bloc — une clé de `Catalog.icons`.
  // Absente : l'appli garde l'icône par défaut de la mesure (`MetricId.icon`).
  icon?: string
  // Libellé personnalisé d'un bloc `metric`, propre à ce bloc — remplace le
  // nom traduit de la mesure partout où l'appli dessine le jeton `label` de
  // `layout`. Absent : le nom de la mesure fait foi, comme avant ce réglage.
  label?: string
  // `'range'` (bornes réglées ci-dessous) ou `'dynamic'` (plage lue en
  // roulant) — seulement quand `layout.gauge` est réglé sur une mesure sans
  // zones d'entraînement éligible aux deux (voir `isRangeGaugeMetric`/
  // `isDynamicGaugeMetric`). Une mesure éligible à un seul des deux l'impose,
  // ce champ ne sert alors à rien.
  gauge_kind?: string
  // Bornes de la jauge à plage libre (`layout.gauge` réglé, `gauge_kind ===
  // 'range'`, sur une mesure sans zones d'entraînement — voir
  // `isRangeGaugeMetric`). Absentes, l'appli retombe sur le chiffre plein
  // cadre, comme avant que ce réglage existe pour ces mesures.
  min?: number
  max?: number
  // La forme, le nombre de tronçons et la couleur du remplissage de la
  // jauge — voir `GAUGE_FILLS`/`GAUGE_SEGMENTS_RANGE`/`GAUGE_COLOR_MODES`.
  // Absents (`gauge_fill`/`gauge_color_mode` valant alors `undefined`, pas
  // une chaîne vide), l'appli retombe sur le rendu d'avant ce réglage,
  // propre à la nature de la jauge — mêmes replis que `RANGE_GAUGE_SEGMENTS`/
  // `RANGE_GAUGE_COLOR` ci-dessous. `gauge_color_mode: 'auto'` n'a d'effet
  // que sur une mesure qui porte une zone du moment (cardio, puissance) ;
  // sinon l'appli retombe sur `gauge_color`.
  gauge_fill?: string
  gauge_segments?: number
  gauge_color_mode?: string
  gauge_color?: string
  // Seuils et couleurs d'une jauge à tranches personnalisées
  // (`gauge_color_mode === 'thresholds'`) — voir `sanitize_gauge_thresholds`
  // côté Rails. `gauge_thresholds` trié, `gauge_threshold_colors` compte
  // toujours un élément de plus (une couleur par tranche). Absents sur tout
  // le reste, y compris `gauge_color_mode !== 'thresholds'` : l'appli
  // retombe alors sur le rendu fixe/automatique habituel.
  gauge_thresholds?: number[]
  gauge_threshold_colors?: string[]
  // L'épaisseur de la jauge (tronçons ou barre continue) — voir
  // `GAUGE_THICKNESSES`. Absente vaut `'normal'`, la hauteur d'avant ce
  // réglage, jamais écrite pour rester silencieuse.
  gauge_thickness?: 'small' | 'large'
  // Graphique de fond d'un bloc `metric` : une aire de l'historique de la
  // valeur, plein cadre, fond transparent — voir `sanitize_block` côté
  // Rails et `MetricView._paint` côté appli. Absent : pas de graphique,
  // comportement d'avant ce réglage. `0` : toute la sortie ; `> 0` : les N
  // dernières secondes.
  background_chart_window?: number
  // Couleur de l'aire sous la courbe, utilisée seulement si la mesure n'a
  // par ailleurs aucune couleur de fond définie (ni zone, ni tranches) —
  // sinon cette dernière prime. Absente : repli fixe côté appli.
  background_chart_color?: string
  // Couleur du tracé de la courbe, indépendante de `background_chart_color`.
  // Absente : blanc, côté appli comme côté éditeur.
  background_chart_line_color?: string
  // La fenêtre du **calcul** d'une mesure moyenne/maximum (`WINDOWABLE_METRICS`),
  // en secondes — à ne pas confondre avec `background_chart_window`, qui ne
  // fenêtre que l'affichage du mini-graphique de fond. Absent ou `0` : toute
  // la sortie, comportement d'avant ce réglage ; `> 0` : les N dernières
  // secondes — voir `CompanionSettings::WINDOWABLE_METRICS` côté Rails.
  compute_window_s?: number
  // La fenêtre « roulante » d'un bloc `altitude_profile` ou `lap_altitude_profile`, en km à venir depuis
  // la position courante — seulement quand un tracé est suivi (voir
  // `sanitize_block`). Absente : le profil entier du tracé, fait/restant,
  // comportement d'avant ce réglage.
  window_km?: number
  // La fenêtre récente d'un bloc `metric_trend`, en secondes — voir
  // `sanitize_block`. Absente : toute la sortie, rééchantillonnée côté
  // appli, comportement par défaut.
  window_s?: number
  // Couleur de fond de la carte et de son texte, en `#rrggbb` — valent pour
  // n'importe quel genre de composant, contrairement à `metric`/`source` qui
  // sont propres à un genre. Absentes, l'appli garde son calcul habituel
  // (couleur de zone si la mesure en porte une, gris des cartes sinon) ; un
  // fond réglé sans texte choisi retombe sur un texte calculé pour rester
  // lisible dessus (`foregroundOf`), jamais sur du blanc fixe.
  color?: string
  text_color?: string
  // Seulement dans `blocks` d'une page `list` (`Page.cols`) : un bloc reste
  // par défaut dans la colonne de celui qui le précède (première colonne
  // pour le tout premier), ces deux clés ne marquent que les ruptures.
  // `new_column` passe à la colonne suivante (retour à la première après la
  // dernière) ; `full_width` occupe toute la largeur et fait repartir la
  // suite en première colonne. Incompatibles : `full_width` l'emporte,
  // `new_column` n'a plus de sens sur un bloc qui rompt déjà le flux à lui
  // seul (voir `place_list_blocks` côté Rails et `listSegments` plus bas).
  new_column?: boolean
  full_width?: boolean
  // Seulement pour `workout_segment`/`workout_remaining`/`workout_status` —
  // bascule sur le tronçon qui suivra celui en cours plutôt que sur le
  // tronçon en cours (voir `sanitize_block`). Absent vaut `false`, le
  // comportement d'avant ce réglage.
  upcoming?: boolean
  // Les deux réglages d'un bloc `fueling` — toujours écrits (avec les défauts
  // de `FUELING_DEFAULTS` si l'éditeur ne les touche pas), contrairement à
  // `window_km`/`window_s` : le bloc ne fait rien d'utile sans eux. Bornés
  // par `sanitize_block` côté Rails (`FUELING_*_RANGE`).
  carbs_g_per_h?: number
  interval_min?: number
  // L'identité d'un bloc `stopwatch` : deux composants de même `id` montrent
  // le même chrono côté appli (`StopwatchRegistry`). Absent vaut `'default'`.
  // Son titre est `label`, déjà déclaré plus haut pour `metric`.
  id?: string
  // Durée d'un bloc `timer`, en secondes (son `sound` est celui de `bell`,
  // absent = silencieux).
  duration_s?: number
}

// ── La disposition d'un bloc `metric` ───────────────────────────────────────
//
// Remplace les cinq anciens `mode` (`big`, `compact`, `zone`, `gauge`,
// `dynamic_gauge`) par une grille librement composable, à 3 colonnes et
// jusqu'à `MAX_LAYOUT_ROWS` rangées : chaque élément se pose dans une case
// `"<rangée>-<colonne>"` (`icon`/`label`/`unit`/`value`), `gauge` — une barre
// pleine largeur, pas un texte — sur une rangée entière (`"<rangée>"`, sans
// colonne). Une clé absente = élément masqué ; `value` est la seule
// obligatoire. Même contrat que `CompanionSettings::LAYOUT_*`/
// `sanitize_layout_positions` côté Rails — c'est lui qui fait foi, ce fichier
// ne fait qu'aider l'éditeur à ne pas composer ce que le serveur retirera.
export type RowHeight = 'small' | 'normal' | 'large'

export interface MetricLayout {
  icon?: string
  label?: string
  unit?: string
  value: string
  gauge?: string
  // Le poids de chaque rangée dans le partage de la hauteur réelle de la
  // case, ex. `{'1': 'large'}` pour mettre le chiffre plus en évidence que
  // son étiquette — clé = numéro de rangée, en chaîne (même format que les
  // positions). Une rangée absente d'ici vaut `'normal'`, jamais écrite pour
  // rester silencieuse (même contrat que `CompanionSettings::ROW_HEIGHTS`).
  row_heights?: Record<string, 'small' | 'large'>
  // Les annotations de coin — `speed_avg` en bas à gauche, `speed_max` en bas
  // à droite… Chacune sa propre mesure, sa propre position, un petit repère
  // facultatif (sinon déduit du suffixe de la clé côté appli, `_avg` → « MOY »
  // etc.). Même contrat que `CompanionSettings::MAX_SECONDARY_METRICS`/
  // `sanitize_secondary_slots` côté Rails.
  secondary?: SecondaryMetricSlot[]
}

export interface SecondaryMetricSlot {
  metric: string
  position: string
  label?: string
  // Sa propre taille, indépendante de `row_heights` : c'est elle qui permet
  // un grand chiffre au centre flanqué d'annotations moyennes plutôt que
  // minuscules, sans grossir aussi le chiffre principal de la rangée.
  // Absente vaut `'small'` (minuscule, comportement d'avant ce réglage),
  // jamais écrite pour rester silencieuse — même contrat que
  // `CompanionSettings::SECONDARY_SIZES` côté Rails.
  size?: 'normal' | 'large'
  // Même réglage que `Block.compute_window_s`, propre à cette annotation :
  // une case peut afficher une puissance moyenne sur toute la sortie flanquée
  // d'un maximum sur les 30 dernières secondes, chacun sa fenêtre.
  compute_window_s?: number
}

export type SecondaryMetricSize = 'small' | 'normal' | 'large'

// Le facteur de taille d'une annotation de coin, en `em` (relatif à la carte,
// même base que `.cbp-big`) — voir `SecondaryMetricSlot.size`. `small` est le
// dessin d'avant ce réglage (minuscule à dessein, pas une seconde carte dans
// la carte) ; dans les mêmes proportions que `SecondaryMetricSize.factor`
// côté Dart.
export const SECONDARY_SIZE_SCALE: Record<SecondaryMetricSize, number> = { small: 0.7, normal: 1.1, large: 1.6 }

export type LayoutToken = 'icon' | 'label' | 'unit' | 'value'

export const LAYOUT_TOKEN_ORDER: LayoutToken[] = ['icon', 'label', 'unit', 'value']

export const MAX_LAYOUT_ROWS = 4

// Même borne que `CompanionSettings::MAX_SECONDARY_METRICS` côté Rails —
// au-delà, les chiffres deviennent illisibles d'un coup d'œil en roulant.
export const MAX_SECONDARY_METRICS = 4

// La disposition qu'un ancien `mode` de bloc `metric` dessinait — même table
// que `CompanionSettings::LEGACY_LAYOUTS` côté Rails, pour que l'aperçu d'un
// document enregistré avant ce chantier (jamais rouvert dans l'éditeur
// depuis) se dessine comme avant, sans que l'utilisateur ait à le retoucher.
const LEGACY_METRIC_LAYOUTS: Record<string, MetricLayout> = {
  big: { value: '0-center', unit: '1-center' },
  compact: { icon: '0-center', value: '1-center', unit: '2-center' },
  zone: { icon: '0-center', label: '0-center', value: '1-center' },
  gauge: { value: '0-center', gauge: '1', unit: '2-center' },
  dynamic_gauge: { value: '0-center', gauge: '1', unit: '2-center' },
}

// Le repli d'avant `big` : chiffre plein cadre, unité en dessous — même
// valeur que `CompanionSettings::DEFAULT_METRIC_LAYOUT`.
export const DEFAULT_METRIC_LAYOUT: MetricLayout = { value: '0-center', unit: '1-center' }

// La disposition d'un composant qu'on pose : icône et étiquette, puis le chiffre en grand.
// Distincte du repli ci-dessus, qui doit continuer à dessiner les documents existants
// comme l'appli les dessine.
export const NEW_METRIC_LAYOUT: MetricLayout = {
  icon: '0-center', label: '0-center', value: '1-center', row_heights: { '1': 'large' },
}

// La disposition d'un bloc `metric`, quelle que soit sa provenance : `layout`
// s'il en a un, sinon la traduction de son `mode` (document d'avant ce
// chantier), sinon le repli neutre. C'est elle que l'aperçu et l'éditeur
// doivent lire — jamais `block.layout`/`block.mode` directement, qui ne
// couvrent chacun qu'un des deux cas.
export function metricLayout(block: Block): MetricLayout {
  if (block.layout) return block.layout
  if (block.mode && LEGACY_METRIC_LAYOUTS[block.mode]) return LEGACY_METRIC_LAYOUTS[block.mode]
  return DEFAULT_METRIC_LAYOUT
}

// L'icône à dessiner pour un bloc `metric` : celle réglée sur le bloc, sinon
// celle par défaut de la mesure.
export function metricIcon(block: Block): string {
  return block.icon || metricSample(block.metric).icon
}

export interface GridPosition {
  row: number
  col: 'left' | 'center' | 'right'
}

// `undefined`/hors grille rendent `null` plutôt que de lever : ce fichier lit
// aussi bien un document tout juste composé qu'un document repris tel quel
// d'avant ce chantier, jamais garanti valide avant d'être passé par
// l'assainisseur Rails.
export function parsePosition(value: string | undefined): GridPosition | null {
  if (!value) return null
  const [rowPart, col] = value.split('-', 2)
  const row = Number(rowPart)
  if (!Number.isInteger(row) || row < 0 || row >= MAX_LAYOUT_ROWS) return null
  if (col !== 'left' && col !== 'center' && col !== 'right') return null
  return { row, col }
}

export function parseGaugeRow(value: string | undefined): number | null {
  if (!value) return null
  const row = Number(value)
  return Number.isInteger(row) && row >= 0 && row < MAX_LAYOUT_ROWS ? row : null
}

export interface MetricLayoutRow {
  row: number
  // Une rangée-jauge n'a pas de colonnes : la barre occupe toute sa largeur.
  gauge: boolean
  // Son poids dans le partage de la hauteur réelle de la case — voir
  // `MetricLayout.row_heights`.
  height: RowHeight
  // Toujours les 3 colonnes, y compris vides : c'est ce qui permet à
  // l'aperçu de réserver 3 tiers égaux (motif « barre d'outils »,
  // gauche/centre/droite) plutôt que de ne réserver que ce qui est occupé —
  // sinon une case seule à droite se retrouverait centrée, pas au bord.
  //
  // `secondary` : au plus une annotation de coin par case (une collision est
  // déjà tranchée en amont, côté Rails ou par [layoutRows] lui-même) —
  // `undefined` sur une case qui n'en porte pas.
  columns: { col: 'left' | 'center' | 'right'; tokens: LayoutToken[]; secondary?: SecondaryMetricSlot }[]
}

// Le poids d'une rangée, en facteur `flex-grow` — même rapport des deux
// côtés (2 / 4 / 8), et dans les mêmes proportions que `ROW_HEIGHT_SCALE` :
// une rangée ne reçoit plus de place que si son contenu grandit d'autant,
// sinon une rangée « petite » à côté d'une « grande » se retrouverait avec un
// texte à sa taille habituelle dans une case bien plus étroite que ce qu'il
// lui faut.
export const ROW_HEIGHT_WEIGHT: Record<RowHeight, number> = { small: 2, normal: 4, large: 8 }

// Le facteur de taille de l'icône, de l'étiquette, de l'unité et du chiffre
// d'une rangée — même rapport que `RowHeight.scale` côté appli (de « petite »
// à « grande », le contenu quadruple). Appliqué comme `font-size` de la
// rangée elle-même plutôt que sur chaque élément : leurs tailles sont déjà en
// `em`, donc ce `font-size`-là les multiplie toutes d'un coup, en cascade —
// la même mécanique CSS qui fait déjà fonctionner `--cbp-em`/`tileStyle`.
export const ROW_HEIGHT_SCALE: Record<RowHeight, number> = { small: 0.5, normal: 1, large: 2 }

// Les rangées effectivement utilisées, dans l'ordre — une rangée sans aucun
// occupant n'y figure pas (elle ne prend aucune place, ni dans l'appli ni
// dans l'aperçu). Partagée entre `CompanionBlockPreview` (dessiner) et
// `CompanionBlockPicker` (savoir quelles cases de la grille d'édition sont
// déjà prises).
export function layoutRows(layout: MetricLayout): MetricLayoutRow[] {
  const rows = new Map<
    number,
    { gauge: boolean; columns: Map<string, LayoutToken[]>; secondary: Map<string, SecondaryMetricSlot> }
  >()
  const ensure = (row: number) => {
    let entry = rows.get(row)
    if (!entry) {
      entry = { gauge: false, columns: new Map(), secondary: new Map() }
      rows.set(row, entry)
    }
    return entry
  }

  for (const token of LAYOUT_TOKEN_ORDER) {
    const pos = parsePosition(layout[token])
    if (!pos) continue
    const entry = ensure(pos.row)
    const tokens = entry.columns.get(pos.col) || []
    tokens.push(token)
    entry.columns.set(pos.col, tokens)
  }

  // Une case déjà prise par un token classique garde son occupant — même
  // ordre de priorité que côté Rails (`sanitize_secondary_slots`), rejoué
  // ici pour que l'aperçu ne dessine jamais ce que le serveur retirerait.
  for (const slot of layout.secondary || []) {
    const pos = parsePosition(slot.position)
    if (!pos) continue
    const entry = ensure(pos.row)
    if (entry.columns.has(pos.col) || entry.secondary.has(pos.col)) continue
    entry.secondary.set(pos.col, slot)
  }

  const gaugeRow = parseGaugeRow(layout.gauge)
  if (gaugeRow != null) ensure(gaugeRow).gauge = true

  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([row, entry]) => ({
      row,
      gauge: entry.gauge,
      height: layout.row_heights?.[String(row)] || 'normal',
      columns: (['left', 'center', 'right'] as const)
        .map((col) => ({ col, tokens: entry.columns.get(col) || [], secondary: entry.secondary.get(col) })),
    }))
}

// Série de tours que l'appli compagnon remplit toute seule, sur les fronts
// montant et descendant d'un col (voir `climbLapSeries` dans
// `lib/ride/climb_profile.dart` du dépôt voisin) : une page ou un bouton posé
// sur cette clé n'a besoin d'aucun geste du cycliste. Convention partagée
// entre les deux dépôts — un nom différent des deux côtés ferait un bouton
// muet.
export const climbLapSeries = 'cols'

export interface Cell {
  row: number
  col: number
  row_span: number
  col_span: number
  block: Block
}

// Un séparateur : une ligne colorée qui traverse toute une gouttière de la
// grille, sans changer la largeur ni la hauteur des cases — `axis: 'h'` sous
// la ligne `at` (`1..rows-1`), `axis: 'v'` à droite de la colonne `at`
// (`1..cols-1`). Pas de position/longueur libres : il traverse toujours toute
// la grille, ce qui suffit à poser un clic sur la gouttière pour le créer.
// Même contrat que `CompanionSettings.sanitize_dividers` côté Rails et
// `GridDivider` côté Dart.
export interface Divider {
  axis: 'h' | 'v'
  at: number
  color: string
}

// Purement décoratif : contrairement à `block.color`, il n'y a pas de calcul
// de repli possible pour un séparateur sans couleur — il lui en faut toujours
// une. Même littéral que `CompanionSettings::DEFAULT_DIVIDER_COLOR` (Rails) et
// `DEFAULT_DIVIDER_COLOR` (Dart).
export const DEFAULT_DIVIDER_COLOR = '#9ca3af'

// Couleur du trajet réellement parcouru pour un profil qui n'a jamais touché
// ce réglage. Même littéral que `CompanionSettings::DEFAULT_TRAVELED_PATH_COLOR`
// (Rails) et `TraveledPathSettings` (Dart).
export const DEFAULT_TRAVELED_PATH_COLOR = '#2196f3'

export interface Page {
  kind: 'map' | 'grid' | 'list' | 'laps'
  // Identifiant stable, fabriqué **par le serveur** à l'enregistrement — voir
  // `CompanionSettings.page_key` (Rails) et `RidePageSpec.key` (Dart). Absent
  // sur une page qui n'a encore jamais été enregistrée (nouvelle page, ou
  // profil dupliqué) : même raison que `Preset.key`, le recopier ici ferait
  // perdre l'unicité que le serveur garantit. C'est ce qu'un bouton Di2 réglé
  // en « aller à la page X » vise — l'éditeur ne peut donc proposer une page
  // comme cible qu'une fois qu'elle en a une, c'est-à-dire après un premier
  // « Enregistrer ».
  key?: string
  title?: string
  rows?: number
  // Colonnes d'une page `grid` (avec `rows`/`cells`), **ou** d'une page `list`
  // (avec `blocks`, chacun visant la sienne via `Block.col`) — même nom des
  // deux côtés, deux bornes différentes (`max_grid_side` contre
  // `max_list_cols`) : `isGridLayout(page)` dit laquelle s'applique.
  cols?: number
  cells?: Cell[]
  dividers?: Divider[]
  blocks?: Block[]
  // Rangée derrière le menu d'actions plutôt que dans le défilement. Absent vaut
  // « dans le défilement » — voir `canHideBehindMenu`.
  menu?: boolean
  // Seulement quand `menu` est vrai : fait rejoindre le défilement à cette page,
  // le temps que la condition dure, plutôt que de l'y ranger en permanence.
  // Absente ou inconnue : la page reste purement statique derrière le menu,
  // comme avant ce réglage — voir `RideShellPage._updateConditionalPages` côté
  // appli.
  menu_condition?: 'route_active' | 'descending' | 'near_col' | 'workout_active' | 'lap_named'
  // Seulement pour `menu_condition: 'lap_named'` : le nom comparé au dernier
  // tour ouvert, toutes séries confondues (`RideRecorder.lapStarted` côté
  // appli). Sans nom exploitable, `sanitize_menu_condition` côté site retombe
  // sur « pas de condition » plutôt que de laisser matcher une comparaison à
  // vide.
  menu_condition_lap_name?: string
  // Bascule automatiquement dessus quand la condition devient vraie, plutôt que
  // de seulement la faire rejoindre le défilement. N'a de sens que si
  // `menu_condition` est posé.
  menu_auto_open?: boolean
  // Seulement pour `kind: 'laps'` : la série de tours que cette page affiche
  // (liste déroulante + composants du tour choisi). Absente vaut `'default'`.
  series?: string
  // Seulement pour `kind: 'laps'` : liste défilante (absent, le cas
  // d'avant ce réglage) ou grille qui tient tout entière (`'grid'`, avec
  // `rows`/`cols`/`cells` comme une page `grid`). Une page `grid` n'a pas
  // besoin de cette clé — son genre le dit déjà.
  layout?: 'grid'
  // L'icône qui la repère dans le menu ⋮ de l'appli (`DashboardPage._menuFor`,
  // dépôt voisin) — une classe FontAwesome de `catalog.icons`, même liste
  // blanche que l'icône d'un composant `metric`. Absente ou inconnue : l'appli
  // retombe sur l'icône déduite du genre de page (grille ou liste).
  icon?: string
  // Un bouton « Revenir à l'accueil » dans l'en-tête de cette page, à côté du
  // menu ⋮ — même geste que `BLOCKS["leave_ride"]` posé comme composant, ou
  // que l'entrée du menu ⋮ lui-même (`DashboardPage.onLeaveRide`, dépôt
  // voisin), qui reste toujours là quel que soit ce réglage. Absent vaut
  // « pas de bouton », comportement d'avant ce réglage.
  leave_button?: boolean
  // Cache la pastille d'entraînement tant que cette page est sous les yeux
  // (`RidePageSpec.hideWorkoutBadge`, dépôt voisin). Absent vaut « pastille
  // visible », comportement d'avant ce réglage.
  hide_workout_badge?: boolean
  // Page absente, du défilement comme du menu, tant que l'économie de données
  // de l'appli est active (`RidePageSpec.hideOnDataSaver`, dépôt voisin) — sauf
  // la dernière page hors carte du défilement. Absent vaut « toujours là ».
  hide_on_data_saver?: boolean
  // La disposition en paysage (grille ou colonnes) ; absente, celle du portrait
  // sert dans les deux sens. Seuls `kind`, `layout`, `rows`, `cols`, `cells`,
  // `dividers` et `blocks` y ont un sens — voir `sanitize_landscape` (Rails).
  landscape?: Page
}

// La case « marquer un tour » du bandeau ou de l'encoche — seule case à
// porter un réglage libre (série + label) plutôt qu'un simple jeton de
// catalogue, voir `CompanionSettings.sanitize_band_lap_slot` (Rails) et
// `BandMarkLapSlot` (Dart, `ride_preset.dart`). `color` s'y ajoute comme sur
// n'importe quelle case : déjà un objet, elle la porte directement.
export interface BandMarkLapSlot {
  kind: 'mark_lap'
  series: string
  label?: string
  color?: string
}

// L'enveloppe d'un jeton simple (mesure, commande, radar, sonnette, tronçon
// d'entraînement) avec une couleur de fond — une chaîne nue ne peut porter
// aucune clé de plus. Voir `CompanionSettings.sanitize_band_colored_slot`
// (Rails) et `BandSlot.parse` (Dart, `ride_preset.dart`). `color` (fixe) et
// `gauge_thresholds`/`gauge_threshold_colors` (conditionnelle, seulement une
// case `metric` éligible — voir `bandThresholdsEligible`) sont exclusifs :
// les tranches l'emportent côté Rails quand les deux sont réglées.
export interface BandColoredSlot {
  slot: string
  color?: string
  gauge_thresholds?: number[]
  gauge_threshold_colors?: string[]
}

// Ce que porte une case de bandeau ou d'encoche : un jeton simple, l'objet
// « marquer un tour », ou l'un des deux enveloppé d'une couleur de fond.
export type BandSlotValue = string | BandMarkLapSlot | BandColoredSlot

export interface Band {
  metrics: BandSlotValue[]
}

// Ce qu'un geste sur un canal du D-Fly déclenche — une chaîne du catalogue
// `button_actions`, ou un jeton composé : `go_to_page:<clé>` (voir `Page.key`)
// ou `start_lap:<série>` (voir `CompanionSettings.sanitize_button_action`,
// Rails, et `ButtonAction.parse`, Dart). Trois clés fixes et non un
// `Record<string, string>` : les trois gestes sont ceux que le D-Fly
// distingue lui-même (`catalog.button_gestures`), pas une liste ouverte.
export interface ButtonChannel {
  click?: string
  double_click?: string
  long_press?: string
}

// Ce que les quatre canaux du D-Fly déclenchent, par profil — voir
// `CompanionSettings.sanitize_buttons` (Rails) et `ButtonSettings` (Dart).
// Absent (ou un canal absent) laisse l'appli à son comportement par défaut :
// canal 1 = page précédente, canal 2 = page suivante, rien sur 3 et 4.
export interface Buttons {
  channel1?: ButtonChannel
  channel2?: ButtonChannel
  channel3?: ButtonChannel
  channel4?: ButtonChannel
  // Les touches d'une télécommande Bluetooth — voir `CompanionSettings::REMOTE_KEYS`.
  // Absent vaut rien (et non un comportement d'origine, comme les canaux 1 et 2) :
  // l'appli ne prend les touches que si l'une d'elles est assignée.
  remote_volume_up?: ButtonChannel
  remote_volume_down?: ButtonChannel
  remote_next?: ButtonChannel
  remote_previous?: ButtonChannel
  remote_play_pause?: ButtonChannel
}

// Un set de commandes : un jeu complet de réactions aux touches, avec son nom,
// son icône et sa couleur — voir `CompanionSettings.sanitize_button_sets` (Rails)
// et `ButtonSet` (Dart). L'ordre de `Preset.button_sets` est l'ordre de rotation
// de l'action `next_button_set`.
export interface ButtonSet {
  key?: string
  name: string
  icon?: string
  color?: string
  buttons?: Buttons
}

// La bande de l'encoche : une mesure au plus de chaque côté, dans un jeu.
// `Preset.notch` est une liste de jeux — même forme que `bands`, entre
// lesquels un glissé fait défiler côté appli. Contrairement à `bands`,
// l'absence (ou une liste vide) ne retombe jamais sur un contenu par défaut —
// voir `CompanionSettings.sanitize_notch_sets`.
export interface Notch {
  left?: BandSlotValue
  right?: BandSlotValue
}

// Un rappel périodique — boire, manger, entamer une intervalle — voir
// `CompanionSettings.sanitize_reminder` (Rails) et `ReminderSpec` (Dart).
// `sound` reprend `BELL_SOUNDS` : même son qu'une sonnette, pas un catalogue
// à part, et donc le même flux d'alarme qui perce le mode silencieux.
export interface Reminder {
  interval_minutes: number
  message: string
  sound: string
  // Nombre de déclenchements par sortie. Absent vaut illimité (le rappel se
  // répète tant qu'on roule) ; `1` compose une tâche à faire une fois — p. ex.
  // « calibrer le capteur » à la 30ᵉ minute. Voir `REMINDER_COUNT_RANGE`
  // (Rails) et `ReminderSpec.count` (Dart).
  count?: number
  // Retarde le premier déclenchement : « manger toutes les heures, à partir
  // d'1h30 » se compose avec `interval_minutes: 60` et ceci à `90` — le
  // premier rappel tombe pile à 1h30, puis un toutes les heures. Absent (ou 0)
  // vaut pas de délai. Voir `REMINDER_START_AFTER_MINUTES_RANGE` (Rails) et
  // `ReminderSpec.startAfterMinutes` (Dart).
  start_after_minutes?: number
}

export interface Preset {
  key?: string
  name: string
  description?: string
  // Icône qui repère ce profil dans le sélecteur de départ de l'appli — une
  // clé de `Catalog.icons`. Absente : l'appli garde son repère par défaut
  // (carte si le profil en a une, maison sinon). Voir `sanitize_preset_icon`
  // (Rails) et `preset_picker.dart` (Dart).
  icon?: string
  // Les types d'itinéraire pour lesquels ce profil est proposé. Absent vaut
  // « tous » : un profil qui n'a jamais touché à ce réglage continue de se
  // proposer partout, comme avant que la fonctionnalité existe.
  activities?: string[]
  // Le sous-ensemble d'`activities` pour lequel c'est le profil par défaut.
  // Un type ne peut être le défaut que d'un seul profil à la fois — voir
  // `setDefaultForActivity` dans CompanionDashboard.vue.
  default_for?: string[]
  // Sport du profil, transmis au partage en direct. Absent : automatique.
  sport?: string
  pages: Page[]
  bands: Band[]
  notch?: Notch[]
  sensors?: Record<string, boolean>
  radar?: Record<string, number | boolean>
  // Seuil d'alerte batterie des capteurs BLE de l'appli, et son son — même
  // forme que `radar`.
  battery?: Record<string, number | boolean>
  // Tonalités de début/fin de col — même forme que `battery`.
  climb?: Record<string, boolean>
  // Boussole verrouillée au départ + sport/profil de routage — `sanitize_navigation` (Rails).
  navigation?: { compass_locked?: boolean; routing_sport?: string; routing_profile?: string }
  // Gestes de la carte de navigation dans l'appli (gants d'hiver) — `sanitize_map_controls`
  // (Rails), `MapControlsSettings` (Dart). Seul ce qui s'écarte du défaut est écrit.
  map_controls?: MapControls
  // Pastille de tronçon (haut d'écran) et popup de changement de tronçon —
  // même forme que `climb`.
  workout?: Record<string, boolean | string>
  // Le toast d'ouverture de tour (bandeau/encoche/page, Di2, col — pas
  // `workout`, qui a déjà `workout.popup`) — voir `sanitize_laps` (Rails).
  laps?: Record<string, boolean>
  screen?: Record<string, number>
  // Couleur/largeur/opacité de la ligne du trajet réellement parcouru,
  // dessinée par l'appli companion — voir `sanitize_traveled_path` (Rails) et
  // `TraveledPathSettings` (Dart).
  traveled_path?: Record<string, number | string>
  buttons?: Buttons
  // Les sets de commandes ; absent = un seul jeu implicite (`buttons`). Avec des
  // sets, `buttons` est le miroir du premier (rempli par le serveur).
  button_sets?: ButtonSet[]
  reminders?: Reminder[]
}

// Gestes de la carte de navigation. Défauts (= clé absente) : deux doigts, appui
// long, pas de recentrage — le comportement d'avant ce réglage.
export type MapPanMode = 'two_fingers' | 'one_finger'
export type MapSleepGesture = 'hold' | 'double_tap' | 'both'
export const MAP_AUTO_RECENTER_S = [0, 10, 15, 30, 60] as const
export interface MapControls {
  pan?: MapPanMode
  sleep?: MapSleepGesture
  auto_recenter_s?: number
}

// Une disposition de bloc `metric` enregistrée pour être réutilisée sur une
// prochaine mesure — un **arrangement**, pas un bloc : ni icône choisie, ni
// type de jauge, ni min/max, propres à une mesure précise et pas à sa
// disposition.
export interface MetricLayoutPreset {
  key?: string
  name: string
  layout: MetricLayout
}

export interface CompanionDocument {
  v?: number
  presets: Preset[]
  metric_layouts?: MetricLayoutPreset[]
}

export interface Catalog {
  page_kinds: string[]
  blocks: Record<string, string[]>
  zone_sources: string[]
  // Le capteur qu'un bloc `battery` en mode `compact` peut viser — voir
  // `Block.sensor`.
  battery_sensors: string[]
  metrics: string[]
  // `metrics` + celles réservées aux cases de bandeau/encoche (`clock`).
  band_metrics: string[]
  // Ce qu'une case du bandeau ou de la bande de l'encoche peut porter à la
  // place d'une mesure — `sleep`, `toggle_workout`. À part de `metrics` et
  // non fondue dedans : une case de bandeau reste d'abord un chiffre à lire,
  // l'éditeur présente les deux catalogues séparément.
  band_actions: string[]
  // Le radar arrière, en case de bandeau ou d'encoche — `radar_distance`,
  // `radar_count`, `radar_gauge` (voir `CompanionSettings::BAND_RADAR`). Un
  // troisième catalogue et non un mode de plus dans `band_actions` : ce n'est
  // ni une mesure ni une commande, l'éditeur lui garde son propre groupe.
  band_radar: string[]
  // Le tronçon d'entraînement en cours, en case de bandeau ou d'encoche —
  // `workout_segment`, `workout_remaining`, `workout_combo` (voir
  // `CompanionSettings::BAND_WORKOUT`). Même raisonnement que `band_radar` :
  // un troisième catalogue à part, pas un mode de plus dans `band_actions`.
  band_workout: string[]
  // La sonnette, en case de bandeau ou d'encoche — `bell_bell`, `bell_horn`,
  // `bell_booster` (voir `CompanionSettings::BAND_BELL`). Même raisonnement
  // que `band_radar` :
  // la case porte directement le son choisi, plutôt qu'un `bell` nu dans
  // `band_actions` suivi d'un réglage qu'une case-chaîne ne peut pas porter.
  band_bell: string[]
  // Ce qu'un bloc `bell` peut jouer — voir `CompanionSettings::BELL_SOUNDS`.
  // Même liste que `band_bell` (sans le préfixe `bell_`) : un bloc de page
  // choisit son son, une case de bandeau/encoche choisit sa clé directement.
  bell_sounds: string[]
  // Marquer un tour, en case de bandeau ou d'encoche — voir `BandMarkLapSlot`
  // et `CompanionSettings::BAND_MARK_LAP`. Un seul token (`'mark_lap'`)
  // aujourd'hui, mais un catalogue à part comme `band_radar`/`band_bell` : la
  // case porte un réglage (série + label) qu'une simple chaîne ne peut pas
  // porter.
  band_mark_lap: string[]
  // Les trois gestes que le D-Fly (boutons satellites du Di2) distingue
  // lui-même — voir `CompanionSettings::BUTTON_GESTURES`. Toujours les mêmes
  // trois, mais tirés du catalogue plutôt que codés en dur dans l'éditeur :
  // une seule liste à faire évoluer si l'appli en reconnaît un jour un
  // quatrième.
  button_gestures: string[]
  // Ce qu'un geste sur un canal du D-Fly peut déclencher — voir
  // `CompanionSettings::BUTTON_ACTIONS`. `go_to_page:<clé>` n'y figure pas :
  // c'est un jeton composé, construit dans l'éditeur à partir des pages du
  // profil en cours plutôt que choisi dans ce catalogue-ci (voir
  // `goToPageTargets` dans `CompanionDashboard.vue`). `start_lap`, lui, y
  // figure toujours : c'est le jeton de base (série `'default'`), auquel
  // l'éditeur ajoute `:<série>` via un champ à part (`lapSeries`), même
  // principe que la case de bandeau « marquer un tour ».
  button_actions: string[]
  max_button_sets?: number
  sensors: string[]
  activities: string[]
  sports: string[]
  max_band_metrics: number
  max_grid_side: number
  // Colonnes au plus pour une page `list` — voir `Page.cols`/`Block.col`.
  // Borne distincte de `max_grid_side` : une colonne de liste n'a pas de
  // hauteur à tenir, elle n'a donc besoin d'être ni aussi étroite ni aussi
  // nombreuse qu'une case de grille.
  max_list_cols: number
  icons: string[]
  // Les conditions qu'une page rangée derrière le menu peut porter pour
  // rejoindre le défilement toute seule — voir `Page.menu_condition`.
  menu_conditions: string[]
  // Ce qu'un rappel peut jouer — même liste que `bell_sounds` (voir
  // `CompanionSettings::BELL_SOUNDS`) : un rappel sonne avec le même son
  // qu'une sonnette, pas un catalogue à part.
  reminder_sounds: string[]
  max_reminders: number
  max_reminder_message_length: number
  max_reminder_count: number
  max_reminder_start_after_minutes: number
}

// ── Derrière le menu, ou dans le défilement ─────────────────────────────────
//
// Une page marquée `menu` ne passe plus sous les yeux à chaque glissé : on va la
// chercher dans le menu d'actions, comme on va chercher « changer d'itinéraire ».
// C'est ce qui rend composable une page qu'on ne lit pas en roulant — un bilan,
// des répartitions — sans encombrer le défilement de qui roule.
//
// Deux règles, recopiées de l'assainisseur (`sanitize_pages`) pour la même raison
// que `maxSpan` : borner ici, c'est empêcher de composer ce que l'enregistrement
// défera sous les yeux de l'utilisateur.

// Cette page peut-elle changer de côté ?
//
// La carte, jamais : c'est le WebView peint au fond de la pile pour toute la
// sortie, pas une page qu'on ouvre et qu'on referme.
//
// Et il doit rester au défilement une page **qui ne soit pas la carte** : c'est
// l'en-tête d'une page de données qui porte le menu, la carte n'en dessine pas.
// Sans elle, ce qu'on aurait rangé ne serait atteignable par aucun geste — le
// serveur le repêcherait (`keep_one_swipeable`), mais l'éditeur aurait entre-temps
// montré une composition qui n'existe pas.
export function canHideBehindMenu(page: Page, pages: Page[]): boolean {
  if (pageHostsMap(page)) return false
  // La ramener dans le défilement est toujours permis : c'est le sens qui ne
  // peut rien vider.
  if (page.menu) return true

  return pages.some(
    (other) => other !== page && !other.menu && other.kind !== 'map',
  )
}

// Cette page porte-t-elle la carte — page carte plein écran, ou grille dont une
// case est la carte (`map`) ? Au plus une par profil (`sanitize_pages`), et une
// telle page ne se range ni derrière le menu ni sous l'économie de données.
export function pageHostsMap(page: Page): boolean {
  if (page.kind === 'map') return true
  return page.kind === 'grid' && !!page.cells?.some((cell) => cell.block.kind === 'map')
}

// Cette page se compose-t-elle en grille — `rows`/`cols`/`cells` — plutôt
// qu'en liste défilante ?
//
// Une page `grid` l'est toujours ; une page `laps` seulement si elle porte
// `layout: 'grid'` (absent vaut liste, le cas d'avant ce réglage — même repli
// que `LapPageLayout.parse` côté Dart). Centralisé ici plutôt que répété à
// chaque endroit de l'éditeur qui doit choisir entre l'éditeur de grille et
// celui de liste : les deux ne doivent jamais se découvrir sur des critères
// différents.
export function isGridLayout(page: Page): boolean {
  return page.kind === 'grid' || (page.kind === 'laps' && page.layout === 'grid')
}

// ── Le profil par défaut d'un type d'itinéraire ─────────────────────────────
//
// Utilisé par CompanionNavigateModal pour présélectionner le bon profil quand
// on lance une navigation depuis un itinéraire dont on connaît le type — sinon
// le premier profil de la liste, comme l'appli retombe sur `presets.first`
// quand aucune clé n'est choisie (`CompanionSettings.select`, dépôt voisin).
export function defaultPresetKey(
  presets: { key?: string; default_for?: string[] }[],
  activity?: string | null,
): string | undefined {
  if (activity) {
    const match = presets.find((p) => p.default_for?.includes(activity))
    if (match?.key) return match.key
  }
  return presets[0]?.key
}

// Les valeurs par défaut d'un bloc `fueling` — mêmes chiffres que
// `CompanionSettings::DEFAULT_FUELING_*` côté Rails et `FuelingBlock.default*`
// côté appli.
export const FUELING_DEFAULTS = { carbs_g_per_h: 60, interval_min: 20 }
export const FUELING_CARBS_RANGE = { min: 20, max: 120 }
export const FUELING_INTERVAL_RANGE = { min: 5, max: 60 }

// ── Choisir un composant ────────────────────────────────────────────────────
//
// Le catalogue dit « ce genre accepte ces modes » ; la dialogue de choix, elle,
// montre **une vignette par façon de dessiner** — c'est le mode qui décide du
// dessin, pas le genre. D'où ce dépliage : une entrée par couple genre × mode,
// dans l'ordre du catalogue (le premier mode d'un genre est son mode par défaut,
// celui sur lequel l'appli retombe).
export interface BlockChoice {
  kind: string
  mode?: string
}

export function blockChoices(catalog: Catalog): BlockChoice[] {
  return Object.entries(catalog.blocks).flatMap(([kind, modes]) =>
    // La case vide n'a aucun mode : une entrée quand même, sinon le seul moyen
    // de dire « je ne mets rien ici » disparaîtrait de la dialogue.
    modes.length === 0 ? [{ kind }] : modes.map((mode) => ({ kind, mode })),
  )
}

// Le composant que fabrique un choix, **avec les seules clés que son genre
// réclame**.
//
// C'est ici que se joue la règle de l'éditeur : on ne compose pas ce que
// l'assainisseur jettera. Garder `metric` sur un bloc devenu `zones` laisserait
// une clé morte dans le document, que le serveur retirerait — donc une
// différence entre ce qu'on voit et ce qui part.
export function blockFor(
  choice: BlockChoice,
  params: {
    metric?: string; source?: string; sensor?: string; series?: string; format?: string; min?: number; max?: number
    windowKm?: number; windowS?: number; sound?: string
    carbsPerHour?: number; intervalMin?: number
    stopwatchId?: string; stopwatchLabel?: string
    timerMinutes?: number; timerSeconds?: number; timerSound?: string
    layout?: MetricLayout; icon?: string; label?: string; gaugeKind?: string
    gaugeFill?: string; gaugeSegments?: number; gaugeColorMode?: string; gaugeColor?: string
    gaugeThresholds?: number[]; gaugeThresholdColors?: string[]
    gaugeThickness?: GaugeThickness
    backgroundChartWindow?: number; backgroundChartColor?: string; backgroundChartLineColor?: string
    computeWindowS?: number
    upcoming?: boolean
    color?: string | null; textColor?: string | null
  },
): Block {
  const block: Block = { kind: choice.kind }
  if (choice.mode) block.mode = choice.mode

  // « Horloge » vit dans le même menu déroulant que `duration` (voir
  // `CompanionBlockPicker.vue`, `primaryMetricChoices`) et partage tout son
  // éditeur de disposition — mais ce n'est pas une mesure : elle persiste
  // `kind: 'clock'`, comme avant que les deux genres partagent cet éditeur.
  const isClock = choice.kind === 'metric' && params.metric === 'clock'

  if (isClock) {
    block.kind = 'clock'
    block.mode = params.format || 'hm'
  } else if (choice.kind === 'metric') {
    block.metric = params.metric
    if (isDurationMetric(params.metric)) block.format = params.format || 'hm'
    if (params.label?.trim()) block.label = params.label.trim()
  }
  // La disposition et l'icône restent communes aux deux : même éditeur,
  // même état (`layout`/`iconChoice` côté `CompanionBlockPicker.vue`).
  if (choice.kind === 'metric') block.layout = params.layout || NEW_METRIC_LAYOUT
  if (choice.kind === 'metric' && params.icon) block.icon = params.icon
  // Le fond par tranches ne tinte pas que la barre : il tinte la carte
  // elle-même (voir `MetricView._paint` côté appli), donc n'a pas besoin
  // qu'une jauge soit posée pour avoir un sens — contrairement à
  // `gauge_kind`/`gauge_fill`/`gauge_segments`/`gauge_color`/
  // `gauge_thickness` plus bas, de purs réglages de la barre. Jamais pour
  // l'horloge ni pour une mesure sans plage : mêmes gardes que la jauge.
  if (
    !isClock && choice.kind === 'metric' && params.gaugeColorMode === 'thresholds'
    && (isRangeGaugeMetric(params.metric) || isDynamicGaugeMetric(params.metric))
    && params.gaugeThresholds?.length && params.gaugeThresholdColors?.length
  ) {
    block.gauge_color_mode = 'thresholds'
    block.gauge_thresholds = params.gaugeThresholds
    block.gauge_threshold_colors = params.gaugeThresholdColors
  }
  // Seulement quand la jauge est effectivement posée, et seulement sur une
  // plage réglée dans l'éditeur — la dynamique se lit dans la sortie en
  // cours, poser min/max dessus laisserait une clé morte que l'assainisseur
  // retirerait. Jamais pour l'horloge : `gaugeEligible` (côté éditeur) exclut
  // déjà `clock` de la palette de jetons, `params.layout.gauge` n'y est donc
  // normalement jamais réglé — la garde reste explicite plutôt qu'implicite.
  if (!isClock && choice.kind === 'metric' && params.layout?.gauge) {
    if (params.gaugeKind) block.gauge_kind = params.gaugeKind
    if (params.gaugeKind !== 'dynamic' && isRangeGaugeMetric(params.metric)) {
      block.min = params.min
      block.max = params.max
    }
    // La forme et la couleur de la barre — contrairement à `gauge_kind`,
    // ça s'applique aussi à une jauge de zones (cardio, puissance). Sans
    // effet si le bloc ci-dessus a déjà posé `gauge_color_mode: 'thresholds'`
    // : la barre suit alors les mêmes tranches que le fond.
    if (params.gaugeFill) block.gauge_fill = params.gaugeFill
    if (params.gaugeSegments) block.gauge_segments = params.gaugeSegments
    if (params.gaugeColorMode && params.gaugeColorMode !== 'thresholds') {
      block.gauge_color_mode = params.gaugeColorMode
      if (params.gaugeColor) block.gauge_color = params.gaugeColor
    }
    if (params.gaugeThickness && params.gaugeThickness !== 'normal') block.gauge_thickness = params.gaugeThickness
  }
  // Le graphique de fond, indépendant de la jauge (voir `sanitize_block`
  // côté Rails) : vaut pour n'importe quelle mesure, jamais pour l'horloge.
  if (!isClock && choice.kind === 'metric' && params.backgroundChartWindow != null) {
    block.background_chart_window = params.backgroundChartWindow
    if (params.backgroundChartColor) block.background_chart_color = params.backgroundChartColor
    if (params.backgroundChartLineColor) block.background_chart_line_color = params.backgroundChartLineColor
  }
  // La fenêtre du calcul lui-même — indépendante de celle du graphique de
  // fond ci-dessus — seulement pour une mesure moyenne/maximum.
  if (!isClock && choice.kind === 'metric' && isWindowableMetric(params.metric) && params.computeWindowS) {
    block.compute_window_s = params.computeWindowS
  }
  if (
    choice.kind === 'zones' || choice.kind === 'lap_zones' ||
    choice.kind === 'metric_trend' || choice.kind === 'lap_metric_trend'
  ) {
    block.source = params.source
  }
  // Absent (`undefined`) plutôt qu'un repli : c'est « tous les appareils
  // confondus », le comportement d'avant ce réglage — même raisonnement que
  // `window_km`.
  if (choice.kind === 'battery' && params.sensor) block.sensor = params.sensor
  if (choice.kind === 'bell') block.sound = params.sound || 'bell'
  if (choice.kind === 'mark_lap') block.series = params.series || 'default'
  // Absent (`undefined`) plutôt qu'un repli : c'est le profil entier, pas une
  // fenêtre à moitié réglée — même raisonnement que `min`/`max` de la jauge.
  if ((choice.kind === 'altitude_profile' || choice.kind === 'lap_altitude_profile') && params.windowKm) block.window_km = params.windowKm
  // Même raisonnement, en secondes : absent vaut toute la sortie.
  if (choice.kind === 'metric_trend' && params.windowS) block.window_s = params.windowS
  // Toujours écrits, contrairement à `window_km`/`window_s` : le bloc `fueling`
  // ne fait rien d'utile sans eux — l'assainisseur borne, il ne les fabrique
  // que si absents (`FUELING_DEFAULTS`).
  if (choice.kind === 'fueling') {
    block.carbs_g_per_h = params.carbsPerHour ?? FUELING_DEFAULTS.carbs_g_per_h
    block.interval_min = params.intervalMin ?? FUELING_DEFAULTS.interval_min
  }
  // L'identité est toujours écrite (repli `'default'`, comme `series`) ; le
  // titre seulement s'il est renseigné — vide, la carte n'en porte pas.
  if (choice.kind === 'timer') {
    block.id = params.stopwatchId?.trim() || 'default'
    if (params.stopwatchLabel?.trim()) block.label = params.stopwatchLabel.trim()
    const total = Math.round((params.timerMinutes || 0) * 60 + (params.timerSeconds || 0))
    block.duration_s = Math.min(Math.max(total, 1), 86400)
    if (params.timerSound) block.sound = params.timerSound
  }
  if (choice.kind === 'stopwatch') {
    block.id = params.stopwatchId?.trim() || 'default'
    if (params.stopwatchLabel?.trim()) block.label = params.stopwatchLabel.trim()
  }
  // Absent (`undefined`) vaut « tronçon en cours » — même raisonnement que
  // `window_km`/`window_s` : jamais écrit pour rester silencieux tant que ce
  // n'est pas le choix explicite de l'éditeur.
  if (
    (choice.kind === 'workout_segment' || choice.kind === 'workout_remaining' || choice.kind === 'workout_status') &&
    params.upcoming
  ) {
    block.upcoming = true
  }
  // Contrairement à `metric`/`source`, valent pour n'importe quel genre : le
  // réglage se fait une fois dans la dialogue, pas par groupe.
  // Sauf la carte : sa case est un trou dans la page, sans surface à teinter
  // (l'assainisseur retirerait ces clés).
  if (choice.kind === 'map') return block
  if (params.color) block.color = params.color
  if (params.textColor) block.text_color = params.textColor
  return block
}

// Ce choix est-il celui du composant en cours d'édition ? Sert au liseré de la
// vignette. Le paramètre (mesure, source) n'entre pas dans la comparaison : il
// se règle dans la dialogue, à part, et vaut pour toutes les vignettes du genre.
export function isChoiceOf(block: Block | null, choice: BlockChoice): boolean {
  if (!block) return false
  return block.kind === choice.kind && (block.mode || undefined) === choice.mode
}

// ── Ce que le téléphone dessinera, et à quelle échelle ──────────────────────
//
// Un profil décrit sa grille en lignes et en colonnes, jamais en pixels : c'est
// le téléphone qui sait ce que ça fait. **Le mode choisi est un ordre, pas un
// plafond** : icône, unité, légende des zones, contexte du budget de charge sont
// toujours dessinés, quelle que soit la case — c'est `ScaleToFit` (dépôt voisin,
// `block_card.dart`) qui réduit la carte entière pour qu'elle y tienne, plutôt
// que de retirer un de ses éléments.
//
// Ici, `previewScale` en est le pendant : au lieu d'un plafond en quatre paliers
// (`BLOCK_METRICS`, aujourd'hui disparu), une échelle continue, calculée comme
// `ScaleToFit` calcule la sienne — le rapport entre la case réelle et une taille
// de référence, jamais agrandi au-delà de 1. Plus de table de seuils à garder
// synchronisée entre les deux dépôts : l'aperçu mesure sa propre case, comme le
// téléphone mesure la sienne.
//
// La géométrie de repli : un téléphone ordinaire (360 × 800 px logiques), une
// fois retirés la barre système, le bandeau du bas, l'en-tête de la page et les
// marges. **Recopiée dans `CompanionViewport::DEFAULT`.**
//
// Elle ne sert que tant que l'appli n'a rien dit. Dès qu'elle a posé une page de
// grille, elle renvoie ce qu'elle a **mesuré** (`/api/companion_settings?grid=`),
// le site le retient, et l'éditeur travaille sur le vrai téléphone.
export const PHONE_GRID = { width: 328, height: 598 }

// Le même téléphone couché — `CompanionViewport::LANDSCAPE_DEFAULT` côté Rails.
export const PHONE_GRID_LANDSCAPE = { width: 834, height: 251 }

// La gouttière entre deux cases, en dur des deux côtés (`gridRectFor`). Elle ne
// dépend pas de l'écran : c'est une valeur de dessin, pas une mesure.
export const GRID_GAP = 8

export interface Viewport {
  width: number
  height: number
}

// Ce que l'appli a annoncé : la grille en portrait, et celle en paysage si une
// page de grille y a déjà été posée.
export interface PhoneViewport extends Partial<Viewport> {
  landscape?: Viewport
}

export interface CellSize {
  width: number
  height: number
}

// La place qu'une cellule prendra sur le téléphone. Même calcul que `gridRectFor`
// côté appli, fusions comprises : la gouttière intérieure d'une cellule fusionnée
// lui revient.
//
// [grid] est la grille de *ce* téléphone quand il l'a dite, celle du téléphone
// ordinaire sinon. Passée en argument et non lue d'une variable de module : les
// aperçus se dessinent avant que les props n'arrivent, et un état global qui
// change sous les pieds d'un `computed` est le meilleur moyen d'afficher une
// échelle et d'en calculer une autre.
export function phoneCell(
  rows: number,
  cols: number,
  rowSpan = 1,
  colSpan = 1,
  grid: Viewport = PHONE_GRID,
): CellSize {
  const cellWidth = (grid.width - GRID_GAP * (cols - 1)) / cols
  const cellHeight = (grid.height - GRID_GAP * (rows - 1)) / rows

  return {
    width: cellWidth * colSpan + GRID_GAP * (colSpan - 1),
    height: cellHeight * rowSpan + GRID_GAP * (rowSpan - 1),
  }
}

export interface GutterRect {
  left: number
  top: number
  width: number
  height: number
}

// Le rectangle d'une gouttière entière, en pourcentage du conteneur — même
// géométrie que `phoneCell`/`gridRectFor` (dépôt voisin), mais pour la bande
// **entre** deux cases plutôt qu'une case. Le conteneur (`.companion-grid`)
// est déjà calé sur `grid.width`/`grid.height` (`aspect-ratio`), d'où la
// conversion directe pixel-téléphone → pourcentage plutôt qu'une mesure du
// DOM.
export function gutterRect(
  axis: 'h' | 'v',
  at: number,
  rows: number,
  cols: number,
  grid: Viewport = PHONE_GRID,
): GutterRect {
  if (axis === 'h') {
    const cellHeight = (grid.height - GRID_GAP * (rows - 1)) / rows
    const top = at * cellHeight + (at - 1) * GRID_GAP
    return { left: 0, top: (top / grid.height) * 100, width: 100, height: (GRID_GAP / grid.height) * 100 }
  }
  const cellWidth = (grid.width - GRID_GAP * (cols - 1)) / cols
  const left = at * cellWidth + (at - 1) * GRID_GAP
  return { top: 0, left: (left / grid.width) * 100, height: 100, width: (GRID_GAP / grid.width) * 100 }
}

// La ligne de texte, en pixels du téléphone, à laquelle un composant se dessine
// **avant** mise à l'échelle — la même valeur que `BlockMetrics.natural.lineSize`
// du dépôt voisin.
export const NATURAL_LINE_SIZE = 16

// La case à laquelle un composant tient à sa taille naturelle, sans être réduit.
// Une seule référence pour tous les genres : l'aperçu est un fac-similé et non un
// rendu partagé (cf. `CompanionBlockPreview`), donc une approximation commune
// suffit là où le dépôt voisin détaille une taille par genre.
const NATURAL_CELL_WIDTH = 220
const NATURAL_CELL_HEIGHT = 180

// Le rapport entre la case réelle et la taille naturelle d'un composant : ce que
// `ScaleToFit` calcule côté appli, en continu et non par palier. **Jamais
// au-delà de 1** — une case généreuse ne grossit pas le contenu, pour ne pas
// afficher un chiffre disproportionné à côté de cases voisines restées à leur
// taille normale.
//
// **Une case absente vaut 1** : c'est une page qui défile, ou la dialogue de
// choix, où le composant prend la hauteur qu'il lui faut et où rien ne peut
// déborder.
export function previewScale(cell?: CellSize): number {
  if (!cell) return 1
  return Math.min(cell.width / NATURAL_CELL_WIDTH, cell.height / NATURAL_CELL_HEIGHT, 1)
}

// Combien de zones le téléphone dessinera. Le site connaît les seuils du
// cycliste, mais l'aperçu doit valoir pour le profil qu'il aura le jour de la
// sortie : on prend donc la liste la plus longue de chaque source — sept paliers
// en puissance, cinq en cardio.
export function zoneCount(source?: string): number {
  return source === 'power' ? 7 : 5
}

// ── De quoi dessiner un aperçu ──────────────────────────────────────────────
//
// Ce que la vignette écrit dans la case : une valeur plausible, l'unité, et la
// zone quand la mesure en porte une (c'est elle qui colore l'aplat).
//
// **Les unités ne sont pas traduites, et c'est voulu** : ce sont celles que le
// téléphone écrira, or l'appli est en français et ne connaît que le métrique
// (`MetricId`, dépôt voisin). Une unité traduite ferait un aperçu que l'écran ne
// dessinera jamais.
export interface MetricSample {
  value: string
  // Le nom de la mesure, ex. « Cardio » — même valeur que `MetricId.name`
  // côté appli (français en dur, l'appli ne traduit pas ce document — voir
  // plus bas).
  name: string
  // L'unité physique, ex. « bpm » — vide pour les mesures qui n'en ont pas
  // (une durée, une position de plateau…). Distincte de `name` depuis ce
  // chantier : avant, un seul champ (`unit`) faisait les deux, tantôt un nom
  // tantôt une unité selon la mesure.
  unit: string
  // La clé de zone (`z1`…`z7`), pour les seules mesures qui en portent une :
  // l'appli peint alors l'aplat de la zone du moment sous le chiffre.
  zone?: string
  // Couleur de fond directe, pour les mesures qui ne se rangent pas en zones
  // d'entraînement — la pente, dont la couleur vient de sa tranche de
  // difficulté (`colorForGrade`, mêmes seuils que le profil altimétrique) et
  // non des seuils du cycliste. Mutuellement exclusif avec `zone` : côté
  // appli (`MetricReading.background`, dépôt voisin), aucune mesure n'a
  // besoin des deux.
  background?: string
  // L'icône par défaut de la mesure, transposée de `MetricId.icon` en
  // FontAwesome — remplacée par `block.icon` quand il est réglé.
  icon: string
  // La même valeur que `value`, non mise en forme — seulement pour les mesures
  // de `RANGE_GAUGE_METRICS`, où la jauge à plage libre en a besoin pour situer
  // le chiffre entre `min` et `max` (`value` porte une unité ou une virgule
  // française, inutilisables pour une position).
  numeric?: number
}

// **Les noms et unités ne sont pas traduits, et c'est voulu** : ce sont ceux
// que le téléphone écrira, or l'appli est en français et ne connaît pas
// d'i18n (`MetricId.name`/`MetricId.unit`, dépôt voisin) — un nom traduit
// ferait un aperçu que l'écran ne dessinera jamais. Mêmes chaînes des deux
// côtés, à tenir synchronisées à la main.
const METRIC_SAMPLES: Record<string, MetricSample> = {
  // Pas une mesure de `METRICS` : « Horloge » est composée depuis le même
  // menu déroulant que `duration` (voir `CompanionBlockPicker.vue`,
  // `primaryMetricChoices`), mais persiste `kind: 'clock'` et non
  // `kind: 'metric', metric: 'clock'` (voir `blockFor`). Cette entrée ne sert
  // qu'à donner à l'éditeur une icône et un chiffre plausibles.
  clock: { value: '14:32', name: 'Horloge', unit: '', icon: 'fa-regular fa-clock' },
  duration: { value: '01:12', name: 'Durée', unit: '', icon: 'fa-regular fa-clock' },
  moving_time: { value: '01:08', name: 'Temps en mouvement', unit: '', icon: 'fa-solid fa-person-biking' },
  pause_time: { value: '00:04', name: 'Durée pause', unit: '', icon: 'fa-regular fa-circle-pause' },
  distance: {
    value: '38,42', name: 'Distance', unit: 'km', icon: 'fa-solid fa-ruler-horizontal', numeric: 38.42,
  },
  speed: { value: '32', name: 'Vitesse', unit: 'km/h', icon: 'fa-solid fa-gauge-high', numeric: 32 },
  speed_avg: { value: '27', name: 'Vitesse moyenne', unit: 'km/h', icon: 'fa-solid fa-gauge-high', numeric: 27 },
  speed_max: { value: '61', name: 'Vitesse max', unit: 'km/h', icon: 'fa-solid fa-gauge-high', numeric: 61 },
  speed_min: { value: '4', name: 'Vitesse minimum', unit: 'km/h', icon: 'fa-solid fa-gauge-high', numeric: 4 },
  heart_rate: { value: '154', name: 'Cardio', unit: 'bpm', zone: 'z3', icon: 'fa-solid fa-heart' },
  hr_zone: { value: 'Z3', name: 'Zone cardio', unit: 'bpm', zone: 'z3', icon: 'fa-solid fa-heart' },
  // `background` et non `zone` : ces trois-là restent dans `RANGE_GAUGE_METRICS`
  // (leur jauge reste la plage min/max, jamais celle des zones du cycliste,
  // voir `ZONE_METRICS`/`MetricId.zonesOf` côté appli) — `zone` ferait aussi
  // basculer `metricZoneEligible`/`gaugeKind` sur la jauge de zones. Le fond
  // est bien tinté par la zone côté appli (`MetricId.read`, `zoneKey` sur la
  // moyenne/le max), donc l'aperçu doit montrer la même teinte, seulement pas
  // par ce champ-là. Même z3 que `heart_rate` ci-dessus, pour rester dans la
  // même vignette plausible.
  hr_avg: {
    value: '141', name: 'Cardio moyen', unit: 'bpm', icon: 'fa-regular fa-heart', numeric: 141,
    background: '#E0C000',
  },
  hr_max: {
    value: '178', name: 'Cardio max', unit: 'bpm', icon: 'fa-regular fa-heart', numeric: 178,
    background: '#E0C000',
  },
  hr_min: {
    value: '61', name: 'Cardio minimum', unit: 'bpm', icon: 'fa-regular fa-heart', numeric: 61,
    background: '#E0C000',
  },
  power: { value: '248', name: 'Puissance', unit: 'W', zone: 'z3', icon: 'fa-solid fa-bolt' },
  power_zone: { value: 'Z3', name: 'Zone de puissance', unit: 'W', zone: 'z3', icon: 'fa-solid fa-bolt' },
  power_avg: {
    value: '212', name: 'Puissance moyenne', unit: 'W', icon: 'fa-solid fa-bolt', numeric: 212,
    background: '#E0C000',
  },
  power_np: {
    value: '236', name: 'Puissance normalisée', unit: 'W', icon: 'fa-solid fa-bolt', numeric: 236,
    background: '#E0C000',
  },
  power_max: {
    value: '744', name: 'Puissance max', unit: 'W', icon: 'fa-solid fa-bolt', numeric: 744,
    background: '#E0C000',
  },
  power_min: {
    value: '0', name: 'Puissance minimum', unit: 'W', icon: 'fa-solid fa-bolt', numeric: 0,
    background: '#E0C000',
  },
  // Pas de `numeric` : comme `gears`, la valeur affichée est une paire
  // (« 48 / 52 »), pas un chiffre unique qu'une jauge pourrait situer — même
  // raison que son absence de `RANGE_GAUGE_METRICS`.
  // `numeric` : la part gauche, que la barre G/D de la jauge dynamique situe.
  power_balance: {
    value: '48 / 52', name: 'Équilibre G/D', unit: '%', icon: 'fa-solid fa-scale-balanced', numeric: 48,
  },
  power_balance_avg: {
    value: '49 / 51', name: 'Équilibre G/D moyen', unit: '%', icon: 'fa-solid fa-scale-balanced', numeric: 49,
  },
  cadence: { value: '88', name: 'Cadence', unit: 'tr/min', icon: 'fa-solid fa-rotate', numeric: 88 },
  cadence_avg: { value: '84', name: 'Cadence moyenne', unit: 'tr/min', icon: 'fa-solid fa-rotate', numeric: 84 },
  cadence_max: { value: '112', name: 'Cadence max', unit: 'tr/min', icon: 'fa-solid fa-rotate', numeric: 112 },
  cadence_min: { value: '0', name: 'Cadence minimum', unit: 'tr/min', icon: 'fa-solid fa-rotate', numeric: 0 },
  ascent: { value: '640', name: 'Dénivelé positif', unit: 'm', icon: 'fa-solid fa-arrow-trend-up', numeric: 640 },
  altitude: { value: '1204', name: 'Altitude', unit: 'm', icon: 'fa-solid fa-mountain', numeric: 1204 },
  grade: {
    value: '7', name: 'Pente', unit: '%', background: colorForGrade(7), icon: 'fa-solid fa-arrow-up-right-dots',
    numeric: 7,
  },
  grade_avg: {
    value: '5', name: 'Pente moyenne', unit: '%', background: colorForGrade(5),
    icon: 'fa-solid fa-arrow-up-right-dots', numeric: 5,
  },
  grade_max: {
    value: '14', name: 'Pente max', unit: '%', background: colorForGrade(14),
    icon: 'fa-solid fa-arrow-up-right-dots', numeric: 14,
  },
  grade_min: {
    value: '-9', name: 'Pente minimum', unit: '%', background: colorForGrade(-9),
    icon: 'fa-solid fa-arrow-up-right-dots', numeric: -9,
  },
  climb_rate: {
    value: '620', name: 'Vitesse ascensionnelle', unit: 'm/h',
    icon: 'fa-solid fa-arrow-trend-up', numeric: 620,
  },
  climb_rate_avg: {
    value: '480', name: 'Vitesse ascensionnelle moyenne', unit: 'm/h',
    icon: 'fa-solid fa-arrow-trend-up', numeric: 480,
  },
  climb_rate_max: {
    value: '1150', name: 'Vitesse ascensionnelle max', unit: 'm/h',
    icon: 'fa-solid fa-arrow-trend-up', numeric: 1150,
  },
  calories: { value: '612', name: 'Calories', unit: 'kcal', icon: 'fa-solid fa-fire', numeric: 612 },
  calories_per_hour: {
    value: '510', name: 'Calories par heure', unit: 'kcal/h', icon: 'fa-solid fa-fire', numeric: 510,
  },
  tss: { value: '54', name: 'TSS', unit: 'TSS', icon: 'fa-solid fa-chart-column', numeric: 54 },
  gears: { value: '50×15', name: 'Braquet', unit: '', icon: 'fa-solid fa-gear' },
  chainring_position: { value: '2', name: 'Plateau', unit: '', icon: 'fa-solid fa-circle-notch', numeric: 2 },
  sprocket_position: { value: '5', name: 'Pignon', unit: '', icon: 'fa-solid fa-record-vinyl', numeric: 5 },
  gear_ratio: { value: '3,3', name: 'Rapport', unit: '', icon: 'fa-solid fa-arrows-left-right', numeric: 3.3 },
  route_remaining: {
    value: '21,40', name: 'Distance restante', unit: 'km', icon: 'fa-regular fa-flag', numeric: 21.4,
  },
  route_remaining_gain: {
    value: '380', name: 'D+ restant', unit: 'm', icon: 'fa-solid fa-arrow-trend-up', numeric: 380,
  },
  route_eta: { value: '00:48', name: 'Temps restant', unit: '', icon: 'fa-regular fa-clock' },
  // Une horloge murale, pas un compte à rebours — d'où `14:32` et non `00:48`.
  route_arrival_time: { value: '15:42', name: 'Heure d\'arrivée', unit: '', icon: 'fa-regular fa-clock' },
  daylight_remaining: { value: '02:14', name: 'Lumière du jour restante', unit: '', icon: 'fa-solid fa-sun' },
  // Des ratios sans unité (watts par battement, puissance normalisée sur
  // moyenne) — pas de `numeric` : ils ne sont pas éligibles aux jauges
  // (`RANGE_GAUGE_METRICS`/`DYNAMIC_GAUGE_METRICS`), comme `gears`.
  efficiency_factor: { value: '1,82', name: 'Facteur d\'efficacité', unit: '', icon: 'fa-solid fa-chart-line' },
  variability_index: { value: '1,06', name: 'Indice de variabilité', unit: '', icon: 'fa-solid fa-chart-line' },
  decoupling: { value: '+4,2', name: 'Découplage aérobie', unit: '%', icon: 'fa-solid fa-chart-line' },
  // Durées (`DURATION_METRICS`), sans `numeric` : pas de jauge. La marge est
  // signée — négative, le téléphone sera à plat avant l'arrivée.
  phone_autonomy: { value: '03:20', name: 'Autonomie du téléphone', unit: '', icon: 'fa-solid fa-battery-three-quarters' },
  battery_margin: { value: '+01:12', name: 'Marge batterie', unit: '', icon: 'fa-solid fa-battery-quarter' },
  // Journée de ski, calculée par le site. Les attentes sont en minutes:secondes.
  ski_runs: { value: '12', name: 'Descentes', unit: '', icon: 'fa-solid fa-person-skiing' },
  ski_descent: { value: '4820', name: 'D− à ski', unit: 'm', icon: 'fa-solid fa-person-skiing' },
  ski_wait_last: { value: '3:40', name: 'Dernière attente', unit: '', icon: 'fa-solid fa-person-skiing' },
  ski_wait_total: { value: '28:15', name: 'Attente totale', unit: '', icon: 'fa-solid fa-person-skiing' },
  ski_wait_avg: { value: '2:21', name: 'Attente moyenne', unit: '', icon: 'fa-solid fa-person-skiing' },
  ski_speed_avg_last: { value: '38,4', name: 'Vit. moy. dern. descente', unit: 'km/h', icon: 'fa-solid fa-person-skiing', numeric: 38.4 },
  ski_speed_max_last: { value: '62,1', name: 'Vit. max dern. descente', unit: 'km/h', icon: 'fa-solid fa-person-skiing', numeric: 62.1 },
  ski_speed_avg: { value: '35,7', name: 'Vit. moy. descentes', unit: 'km/h', icon: 'fa-solid fa-person-skiing', numeric: 35.7 },
  ski_speed_max: { value: '71,3', name: 'Vit. max descentes', unit: 'km/h', icon: 'fa-solid fa-person-skiing', numeric: 71.3 },
  ski_hr_avg_last: { value: '138', name: 'Cardio moy. dern. descente', unit: 'bpm', icon: 'fa-solid fa-person-skiing', numeric: 138, background: '#E0C000' },
  ski_hr_max_last: { value: '164', name: 'Cardio max dern. descente', unit: 'bpm', icon: 'fa-solid fa-person-skiing', numeric: 164, background: '#E0C000' },
  ski_hr_avg: { value: '134', name: 'Cardio moy. descentes', unit: 'bpm', icon: 'fa-solid fa-person-skiing', numeric: 134, background: '#E0C000' },
  ski_hr_max: { value: '176', name: 'Cardio max descentes', unit: 'bpm', icon: 'fa-solid fa-person-skiing', numeric: 176, background: '#E0C000' },
  ski_pause_last: { value: '0:45', name: 'Pause dern. descente', unit: '', icon: 'fa-solid fa-person-skiing' },
  // Réserve W′ en kJ, avec jauge dynamique 0 → W′₀ (voir
  // `DYNAMIC_GAUGE_METRICS`). `numeric` sert à situer le curseur de la
  // vignette.
  wprime_balance: {
    value: '14,8', name: 'Réserve W′', unit: 'kJ', icon: 'fa-solid fa-battery-half', numeric: 14.8,
  },
}

// La même vignette en `HH:MM:SS`, pour le réglage de format des mesures de
// durée — uniquement les valeurs, les autres champs (unité, icône, zone) ne
// changent pas avec le format.
const DURATION_SAMPLES_HMS: Record<string, string> = {
  duration: '01:12:47',
  moving_time: '01:08:32',
  pause_time: '00:04:15',
  route_eta: '00:48:20',
  daylight_remaining: '02:14:30',
  phone_autonomy: '03:20:10',
  battery_margin: '+01:12:40',
}

// Les quatre mesures du bloc « Moyennes », et leurs trois chiffres — les mêmes
// que le dépôt voisin dessine (`AveragesCard`), dans le même ordre : cardio et
// puissance sur la première rangée, cadence et vitesse sur la seconde.
//
// Le minimum de la puissance et celui de la cadence sont à zéro, et ce n'est pas
// un chiffre choisi au hasard : ils portent sur **la même population que la
// moyenne**, zéros compris, donc la première roue libre les y met pour le reste
// de la sortie. La vignette le montre plutôt que de laisser la surprise pour la
// route.
export const AVERAGES_SAMPLE = [
  { name: 'Cardio', unit: 'bpm', avg: '141', min: '96', max: '178' },
  { name: 'Puissance', unit: 'W', avg: '212', min: '0', max: '744' },
  { name: 'Cadence', unit: 'tr/min', avg: '84', min: '0', max: '112' },
  { name: 'Vitesse', unit: 'km/h', avg: '27,4', min: '0,0', max: '61,2' },
]

// Le budget de charge d'une sortie ordinaire, pour la vignette. Les chiffres sont
// plausibles et faux, comme ceux des mesures — mais leurs **proportions** comptent,
// puisque c'est ce que la barre dessine : une sortie en cours qui a déjà dépassé la
// moitié de la cible du jour, une semaine aux trois quarts faite.
//
// `ride` n'est pas dans le document que le site envoie : c'est le TSS que le
// téléphone calcule en roulant et ajoute par-dessus ce qui est déjà enregistré. La
// vignette le montre parce que c'est le segment qui bouge — celui qu'on regarde.
export const BUDGET_SAMPLE = {
  day: { done: 24, ride: 38, target: 85, max: 120 },
  week: { done: 418, planned: 62, target: 620, remaining: 140 },
  form: { tsb: -12, zone: 'productive' },
  risk: { acwr: 1.18, zone: 'optimal' },
}

// Le bilan d'un tour, pour la vignette : cinq lignes, exactement celles que
// dessine `LapSummaryCard` (dépôt voisin) — durée, distance, D+, calories,
// TSS *du tour*, jamais de la sortie entière. La durée est en HH:MM:SS,
// comme `formatDurationHms` côté appli.
export const LAP_SUMMARY_SAMPLE = [
  { label: 'Durée', value: '00:18:24' },
  { label: 'Distance', value: '5,2 km' },
  { label: 'D+', value: '142 m' },
  { label: 'Calories', value: '210' },
  { label: 'TSS', value: '24' },
]

// Trois appareils plausibles pour la vignette du bloc `battery` : un cardio
// encore confortable, un Varia sous le seuil par défaut (20 %), et le
// téléphone lui-même — pour que l'aperçu montre aussi la couleur d'alerte,
// pas seulement la forme. `kind` sert au mode compact : quand `block.sensor`
// en vise un, l'aperçu montre son pourcentage plutôt que le pire des trois,
// pour que choisir un capteur se voie vraiment changer quelque chose.
export const BATTERY_SAMPLE = [
  { label: 'Cardio', percent: 62, kind: 'heart_rate' },
  { label: 'Varia', percent: 14, kind: 'radar' },
  { label: 'Téléphone', percent: 47, kind: 'phone' },
]

// Trois cols plausibles pour la vignette : un déjà grimpé (grisé), un en
// cours (repère plein), un à venir (repère en liseré) — les trois états que
// `climbStatusOf` distingue côté appli (route_climbs.dart).
export const CLIMB_LIST_SAMPLE = [
  { label: 'Col 1', figures: '4,1 km · 260 m D+ · 6 % moy', grade: 6, status: 'done' as const },
  { label: 'Col 2 · Cat. 2', figures: '6,8 km · 480 m D+ · 7 % moy', grade: 7, status: 'current' as const },
  { label: 'Col 3', figures: '2,3 km · 140 m D+ · 6 % moy', grade: 6, status: 'next' as const },
]

// La courbe de puissance, pour la vignette : onze durées, une moyenne
// plausible et décroissante — c'est la **forme** qui compte ici (un sprint
// très au-dessus du reste, un plateau aux longues durées), les chiffres eux-
// mêmes sont inventés comme partout ailleurs dans ce fichier. Les libellés
// sont ceux que dessine le dépôt voisin (`PowerCurveCard._durationLabel`) :
// secondes en dessous de la minute, minutes entières au-delà.
export const POWER_CURVE_SAMPLE = [
  { duration: '5 s', watts: 850 },
  { duration: '15 s', watts: 620 },
  { duration: '30 s', watts: 480 },
  { duration: '1 min', watts: 380 },
  { duration: '2 min', watts: 320 },
  { duration: '5 min', watts: 290 },
  { duration: '10 min', watts: 265 },
  { duration: '20 min', watts: 245 },
  { duration: '30 min', watts: 230 },
  { duration: '60 min', watts: 205 },
  { duration: '90 min', watts: 190 },
]

// La tendance cardio/puissance dans le temps, pour la vignette : une sortie
// qui monte en Z1/Z2, tient un plateau en Z3/Z4, pique une fois avant de
// redescendre — assez pour montrer que l'aire change de couleur d'un
// segment à l'autre. La puissance seule atteint Z6 (cardio, trop lent, ne
// distingue jamais l'anaérobie du VO2max — voir `zone_colors.dart`).
// Chiffres plausibles et faux comme `POWER_CURVE_SAMPLE`, la forme seule
// compte ici.
export const METRIC_TREND_HR_SAMPLE = [
  { value: 92, zone: 'z1' },
  { value: 108, zone: 'z2' },
  { value: 122, zone: 'z2' },
  { value: 138, zone: 'z3' },
  { value: 148, zone: 'z3' },
  { value: 156, zone: 'z4' },
  { value: 168, zone: 'z5' },
  { value: 172, zone: 'z5' },
  { value: 160, zone: 'z4' },
  { value: 150, zone: 'z3' },
  { value: 140, zone: 'z3' },
  { value: 130, zone: 'z2' },
]

export const METRIC_TREND_POWER_SAMPLE = [
  { value: 90, zone: 'z1' },
  { value: 160, zone: 'z2' },
  { value: 200, zone: 'z3' },
  { value: 240, zone: 'z3' },
  { value: 260, zone: 'z4' },
  { value: 310, zone: 'z5' },
  { value: 380, zone: 'z6' },
  { value: 340, zone: 'z5' },
  { value: 270, zone: 'z4' },
  { value: 230, zone: 'z3' },
  { value: 190, zone: 'z2' },
  { value: 150, zone: 'z2' },
]

// Le tiret et pas un chiffre inventé quand la mesure est inconnue de cette
// version : c'est **exactement** ce que le téléphone affichera d'une mesure
// qu'il ne sait pas lire, et la règle du dépôt voisin — jamais un zéro.
export function metricSample(metric: string | undefined, format?: string): MetricSample {
  const sample = METRIC_SAMPLES[metric || ''] || { value: '—', name: '', unit: '', icon: 'fa-solid fa-question' }
  if (format === 'hms' && metric && metric in DURATION_SAMPLES_HMS) {
    return { ...sample, value: DURATION_SAMPLES_HMS[metric] }
  }
  return sample
}

// ── Le libellé d'une mesure dans une liste déroulante ───────────────────────
//
// Deux listes la proposent — le choix d'un composant (CompanionBlockPicker) et
// le bandeau du bas (CompanionDashboard) — et les deux doivent se lire pareil,
// sinon la même mesure change de nom selon l'endroit où on la choisit.
//
// Le libellé traduit (`companion.settings.metrics.*`) reste seul partout
// ailleurs — vignette, résumé de page : ces raccourcis n'existent que pour une
// option de select, trop étroite pour une phrase complète.

// Les mesures qui viennent du dérailleur électronique : préfixées pour se
// regrouper au même endroit une fois triées par libellé, plutôt que
// dispersées selon leur nom (« Braquet », « Pignon », « Plateau », « Rapport »).
const DI2_METRICS = new Set(['gears', 'chainring_position', 'sprocket_position', 'gear_ratio'])

// Les mesures de durée, seules à proposer le réglage HH:MM / HH:MM:SS dans
// la dialogue de choix — même liste que `CompanionSettings::DURATION_METRICS`
// côté serveur.
const DURATION_METRICS = new Set(['duration', 'moving_time', 'pause_time', 'route_eta', 'daylight_remaining', 'phone_autonomy', 'battery_margin'])

export function isDurationMetric(metric: string | undefined): boolean {
  return !!metric && DURATION_METRICS.has(metric)
}

// ── Fenêtre de calcul (moyenne/maximum) ───────────────────────────────────────
//
// Tous les `_avg`/`_max` du catalogue, sauf `power_np` (déjà sa propre fenêtre
// fixe de 30 s — la définition même de la puissance normalisée) et les `_min`
// (pas encore demandé) — même liste que `CompanionSettings::WINDOWABLE_METRICS`
// côté Rails.
//
// `altitude_avg`/`altitude_max` existent côté appli (`MetricId`) mais pas ici :
// `METRICS` ne les connaît pas non plus, donc un bloc qui les nommerait est
// déjà rejeté par le serveur avant ce réglage — les y ajouter composerait une
// entrée morte tant que ce trou-là n'est pas comblé séparément.
const WINDOWABLE_METRICS = new Set([
  'speed_avg', 'speed_max', 'hr_avg', 'hr_max', 'power_avg', 'power_max', 'power_balance_avg',
  'cadence_avg', 'cadence_max', 'grade_avg', 'grade_max', 'climb_rate_avg', 'climb_rate_max',
])

export function isWindowableMetric(metric: string | undefined): boolean {
  return !!metric && WINDOWABLE_METRICS.has(metric)
}

// Même borne que `CompanionSettings::MAX_COMPUTE_WINDOW_S` côté Rails — au-delà,
// l'appli n'a de toute façon plus l'historique brut pour recalculer la fenêtre.
export const MAX_COMPUTE_WINDOW_S = 3600

// ── Jauge à plage libre ──────────────────────────────────────────────────────
//
// Le mode `gauge` existait déjà, mais seulement pour une mesure qui porte des
// zones d'entraînement (cardio, puissance) : la plage, ce sont elles, et sans
// elles l'appli retombait sur le chiffre plein cadre plutôt que d'inventer un
// maximum. Ici on laisse justement composer ce maximum — min et max se règlent
// dans la dialogue de choix, pour toute mesure numérique qui n'a pas déjà de
// zones. Exclues : les mesures de durée (déjà un autre réglage, `format`, et
// une plage de temps n'a pas le même sens qu'une plage de chiffre), et
// `gears`, dont la valeur (« 50 × 15 ») n'est pas un nombre unique.
const RANGE_GAUGE_METRICS = new Set([
  'distance', 'speed', 'speed_avg', 'speed_max',
  'hr_avg', 'hr_max', 'power_avg', 'power_np', 'power_max',
  'cadence', 'cadence_avg', 'cadence_max',
  'ascent', 'altitude', 'grade', 'grade_avg', 'grade_max',
  'climb_rate', 'climb_rate_avg', 'climb_rate_max',
  'calories', 'calories_per_hour', 'tss',
  'chainring_position', 'sprocket_position', 'gear_ratio',
  'route_remaining', 'route_remaining_gain',
])

export function isRangeGaugeMetric(metric: string | undefined): boolean {
  return !!metric && RANGE_GAUGE_METRICS.has(metric)
}

// ── Jauge dynamique ──────────────────────────────────────────────────────────
//
// Le pendant de la jauge à plage libre pour une plage qui ne se règle pas dans
// l'éditeur : le min et le max observés depuis le départ de la sortie
// (cadence, cardio, puissance, vitesse, pente), ou la progression vers
// l'itinéraire chargé (distance, durée) — voir `MetricId.liveRangeOf` côté
// appli. D'où l'absence de `min`/`max` sur le bloc : rien à régler ici,
// contrairement à `RANGE_GAUGE_METRICS`.
const DYNAMIC_GAUGE_METRICS = new Set([
  'cadence', 'heart_rate', 'power', 'speed', 'grade', 'distance', 'duration', 'wprime_balance',
  'power_balance', 'power_balance_avg',
])

export function isDynamicGaugeMetric(metric: string | undefined): boolean {
  return !!metric && DYNAMIC_GAUGE_METRICS.has(metric)
}

// Une case de bandeau/encoche (`BandColoredSlot`) peut porter une couleur de
// fond conditionnelle exactement dans les mêmes conditions qu'un composant de
// grille (`CompanionBlockPicker.vue` : `!metricZoneEligible && (rangeEligible
// || dynamicEligible)`) — même repli côté Rails (`sanitize_band_gauge_thresholds`,
// `!ZONE_METRICS.include?`). Une mesure à zones d'entraînement garde son
// aplat de zone, une commande/un son/un mode de radar n'a pas de valeur
// numérique à trancher.
export function bandThresholdsEligible(metric: string | undefined): boolean {
  return !!metric && !metricSample(metric).zone && (isRangeGaugeMetric(metric) || isDynamicGaugeMetric(metric))
}

// La position du curseur dans la vignette : purement illustrative, l'éditeur
// n'a pas de sortie en cours pour en tirer une vraie — même esprit que
// `METRIC_SAMPLES`, qui invente déjà les valeurs affichées.
export const DYNAMIC_GAUGE_PREVIEW_FRACTION: Record<string, number> = {
  cadence: 0.55,
  heart_rate: 0.65,
  power: 0.5,
  speed: 0.6,
  grade: 0.7,
  distance: 0.4,
  duration: 0.3,
  wprime_balance: 0.62,
  power_balance: 0.48,
  power_balance_avg: 0.49,
}

// Le min/max proposé au premier réglage — un point de départ plausible plutôt
// que des champs vides, ajusté ensuite par qui compose son tableau de bord.
export const METRIC_RANGE_DEFAULTS: Record<string, { min: number; max: number }> = {
  distance: { min: 0, max: 100 },
  speed: { min: 0, max: 60 },
  speed_avg: { min: 0, max: 40 },
  speed_max: { min: 0, max: 80 },
  hr_avg: { min: 40, max: 200 },
  hr_max: { min: 40, max: 200 },
  power_avg: { min: 0, max: 400 },
  power_np: { min: 0, max: 400 },
  power_max: { min: 0, max: 1000 },
  cadence: { min: 0, max: 120 },
  cadence_avg: { min: 0, max: 120 },
  cadence_max: { min: 0, max: 150 },
  ascent: { min: 0, max: 2000 },
  altitude: { min: 0, max: 3000 },
  grade: { min: -15, max: 15 },
  grade_avg: { min: -10, max: 10 },
  grade_max: { min: -20, max: 20 },
  climb_rate: { min: -500, max: 2000 },
  climb_rate_avg: { min: 0, max: 1500 },
  climb_rate_max: { min: 0, max: 2500 },
  calories: { min: 0, max: 3000 },
  calories_per_hour: { min: 0, max: 1000 },
  tss: { min: 0, max: 150 },
  chainring_position: { min: 1, max: 2 },
  sprocket_position: { min: 1, max: 12 },
  gear_ratio: { min: 0.5, max: 5 },
  route_remaining: { min: 0, max: 100 },
  route_remaining_gain: { min: 0, max: 2000 },
}

// Le nombre de paliers de la jauge à plage libre — même dessin que la jauge de
// zones (`gaugeCells`), mais répartis également entre `min` et `max` plutôt
// que sur des seuils réels. Cinq, comme les zones cardio : c'est la jauge la
// plus familière de l'appli.
export const RANGE_GAUGE_SEGMENTS = 5

// Une seule couleur pour tous les paliers allumés : contrairement aux zones,
// une plage libre n'a pas de teinte propre à chaque tranche — juste « on y
// est », donc un accent unique. Le vert-bleu du thème appli
// (`ColorScheme.fromSeed(Colors.teal)`), déjà utilisé pour les boutons
// d'action, mais éclairci pour rester lisible sur les cases éteintes.
export const RANGE_GAUGE_COLOR = '#26A69A'

// Les paliers du dégradé d'une jauge à plage (libre ou dynamique) *sans* zone
// d'entraînement en mode couleur `auto` — repris de `ZONE_COLORS` (z1 à z6,
// cf. `CompanionBlockPreview.vue` et `ui/zone_colors.dart`) plutôt que d'une
// paire de bornes à soi, pour qu'une mesure comme la vitesse porte quand même
// le même code couleur qu'une jauge de zones : un simple bleu → violet se
// traversait par un mauve terne au milieu, invisible au soleil. Une jauge de
// zones garde elle sa couleur de zone en mode `auto`, ce dégradé ne la
// concerne pas. Même liste que `_gaugeGradientStops` côté Dart
// (`metric_view.dart`).
export const GAUGE_AUTO_GRADIENT_STOPS = [
  '#2E6FD6', // bleu, comme z1
  '#2E9E4F', // vert, comme z2
  '#E0C000', // jaune, comme z3
  '#E8760C', // orange, comme z4
  '#D32F2F', // rouge, comme z5
  '#8E24AA', // violet, comme z6
]

// Interpolation linéaire par tronçon, canal par canal, entre les paliers de
// `GAUGE_AUTO_GRADIENT_STOPS` — `fraction` bornée à 0–1 : au-delà, on
// sortirait du dégradé plutôt que de rester à sa couleur terminale.
export function gaugeGradientColor(fraction: number): string {
  const stops = GAUGE_AUTO_GRADIENT_STOPS
  const segments = stops.length - 1
  const scaled = Math.min(Math.max(fraction, 0), 1) * segments
  const index = Math.min(Math.floor(scaled), segments - 1)
  const t = scaled - index
  const from = stops[index]
  const to = stops[index + 1]
  const channel = (offset: number) => {
    const a = parseInt(from.slice(offset, offset + 2), 16)
    const b = parseInt(to.slice(offset, offset + 2), 16)
    return Math.round(a + (b - a) * t).toString(16).padStart(2, '0')
  }
  return `#${channel(1)}${channel(3)}${channel(5)}`
}

// La forme du remplissage d'une jauge — voir `Block.gauge_fill`. Même
// contrat que `CompanionSettings::GAUGE_FILLS` côté Rails.
export const GAUGE_FILLS = ['segments', 'full'] as const
export type GaugeFill = (typeof GAUGE_FILLS)[number]

// Même borne que `CompanionSettings::GAUGE_SEGMENTS_RANGE` côté Rails : en
// dessous, un seul tronçon n'a pas de sens (poser `'full'` à la place) ; au-
// delà, sur une carte compagnon d'environ 220 px, un tronçon devient un
// pixel illisible en roulant.
export const GAUGE_SEGMENTS_MIN = 2
export const GAUGE_SEGMENTS_MAX = 10

// Couleur fixe, couleur de la zone du moment, ou tranches définies dans
// l'éditeur — voir `Block.gauge_color_mode`. Même contrat que
// `CompanionSettings::GAUGE_COLOR_MODES` côté Rails.
export const GAUGE_COLOR_MODES = ['fixed', 'auto', 'thresholds'] as const
export type GaugeColorMode = (typeof GAUGE_COLOR_MODES)[number]

// Combien de jalons une jauge à tranches personnalisées peut porter — même
// borne que `CompanionSettings::GAUGE_THRESHOLD_COUNT_RANGE` côté Rails. En
// dessous, une seule tranche n'a rien à découper (c'est `'fixed'` qu'il faut
// poser) ; au-delà, sur une barre d'environ 220 px, une tranche devient un
// pixel illisible en roulant — même plafond que `GAUGE_SEGMENTS_MAX`.
export const GAUGE_THRESHOLD_COUNT_RANGE = { min: 1, max: 8 } as const

// Le point de départ proposé au premier passage en mode `thresholds` : deux
// jalons au tiers et aux deux tiers de la plage par défaut de la mesure
// (`METRIC_RANGE_DEFAULTS`), trois tranches vert/jaune/rouge — le dégradé le
// plus lisible au premier coup d'œil, à affiner ensuite.
export function defaultGaugeThresholds(metric: string): { thresholds: number[]; colors: string[] } {
  const { min, max } = METRIC_RANGE_DEFAULTS[metric] || { min: 0, max: 100 }
  const span = max - min
  const round = (v: number) => Math.round(v * 10) / 10
  return {
    thresholds: [round(min + span / 3), round(min + (2 * span) / 3)],
    colors: ['#2E9E4F', '#E0C000', '#D32F2F'],
  }
}

// La tranche dans laquelle tombe `value` parmi `thresholds` (triés) : combien
// de jalons lui sont inférieurs ou égaux. `null` sans valeur — aucune tranche
// n'est alors retenue, plutôt que d'en deviner une. Même calcul que
// `MetricView._thresholdBandIndex` côté appli.
export function gaugeThresholdBandIndex(value: number | null | undefined, thresholds: number[]): number | null {
  if (value == null) return null
  let index = 0
  for (const t of thresholds) {
    if (value >= t) index += 1
    else break
  }
  return index
}

// La couleur de cette tranche — `null` si `thresholds`/`colors` manquent, ne
// sont pas de la forme attendue (une couleur de plus que de jalons), ou si
// `value` est inconnue.
export function gaugeThresholdColor(
  value: number | null | undefined,
  thresholds: number[] | undefined,
  colors: string[] | undefined,
): string | null {
  if (!thresholds?.length || !colors || colors.length !== thresholds.length + 1) return null
  const index = gaugeThresholdBandIndex(value, thresholds)
  return index == null ? null : colors[index] ?? null
}

// L'épaisseur d'une jauge — voir `Block.gauge_thickness`. `'normal'` n'a pas
// de valeur écrite côté document (voir `blockFor`), mais figure ici pour que
// l'éditeur ait une valeur à présélectionner.
export const GAUGE_THICKNESSES = ['small', 'normal', 'large'] as const
export type GaugeThickness = (typeof GAUGE_THICKNESSES)[number]

// Le multiplicateur de la hauteur naturelle d'une jauge — tronçons
// (`.cbp-gauge-cell`) et barre continue (`.cbp-dyngauge-track`/`.cbp-bar`)
// s'y ajustent toutes les deux du même facteur, pour rester la même jauge à
// une épaisseur près plutôt que deux dessins différents. Dans les mêmes
// proportions que `GaugeThickness.factor` côté Dart.
export const GAUGE_THICKNESS_SCALE: Record<GaugeThickness, number> = { small: 0.65, normal: 1, large: 1.5 }

const METRIC_LABEL_OVERRIDES: Record<string, string> = {
  ascent: 'D+',
  moving_time: 'Durée en mouvement',
  route_eta: 'Durée restante',
}

export function metricDropdownLabel(metric: string, translate: (key: string) => string): string {
  const label = METRIC_LABEL_OVERRIDES[metric] || translate(`companion.settings.metrics.${metric}`)
  return DI2_METRICS.has(metric) ? `Di2 - ${label}` : label
}

// ── Ce que ce composant dessine ──────────────────────────────────────────────
//
// Toutes les branches que prend l'aperçu, rassemblées : purement celles du mode
// demandé — la case ne décide plus de rien ici, elle ne fait plus que mettre le
// résultat à l'échelle (`previewScale`). C'étaient dix `computed` dans la
// vignette, ce qui suffisait tant qu'elle était seule à s'en servir ; la
// dialogue de choix s'en sert aussi maintenant.
export interface BlockShape {
  kind: string
  zonesBar: boolean
  zonesLegend: boolean
  averagesCards: boolean
  lapSummaryCards: boolean
  markLapCompact: boolean
  stopwatchCompact: boolean
  timerCompact: boolean
  recordingCompact: boolean
  changeRouteCompact: boolean
  clearRouteCompact: boolean
  mapStyleCompact: boolean
  routeCompact: boolean
  toggleWorkoutCompact: boolean
  sleepCompact: boolean
  leaveRideCompact: boolean
  torchCompact: boolean
  liveShareCompact: boolean
  brakeLevelCompact: boolean
  bellCompact: boolean
  navFull: boolean
  radarGauge: boolean
  radarCount: boolean
  radarIcons: boolean
  radarCompact: boolean
  batteryCompact: boolean
  budgetWeek: boolean
  climbListFull: boolean
  resupplyCompact: boolean
  powerCurveChart: boolean
  workoutStatusLine: boolean
  // Le tronçon qui suivra celui en cours, plutôt que le tronçon en cours —
  // voir `Block.upcoming`. Change le nom/l'icône affichés (`workout_segment`,
  // `workout_status`) et, sur `workout_remaining`, la nature du chiffre : la
  // durée du tronçon à venir plutôt qu'un compte à rebours vers son départ
  // (voir `TrainingProgram.nextSegmentDurationAt` côté companion).
  workoutUpcoming: boolean
}

export function blockShape(block: Block): BlockShape {
  return {
    kind: block.kind,
    // Le mode dit exactement ce qu'on dessine : `bar` les deux, `bar_only` la
    // barre seule, `legend` la légende seule. `lap_zones`/`lap_averages`
    // dessinent la même chose que `zones`/`averages` — seul le titre change
    // (« ce tour » plutôt que « depuis le départ »), pas la forme.
    zonesBar: (block.kind === 'zones' || block.kind === 'lap_zones') && block.mode !== 'legend',
    zonesLegend: (block.kind === 'zones' || block.kind === 'lap_zones') && block.mode !== 'bar_only',
    averagesCards: (block.kind === 'averages' || block.kind === 'lap_averages') && block.mode !== 'list',
    // Le bilan d'un tour : cinq lignes (durée, distance, D+, calories, TSS),
    // en carte ou en liste — une forme neuve, pas une variante de `averages`.
    lapSummaryCards: block.kind === 'lap_summary' && block.mode !== 'list',
    markLapCompact: block.kind === 'mark_lap' && block.mode === 'compact',
    stopwatchCompact: block.kind === 'stopwatch' && block.mode === 'compact',
    timerCompact: block.kind === 'timer' && block.mode === 'compact',
    recordingCompact: block.kind === 'recording' && block.mode === 'compact',
    changeRouteCompact: block.kind === 'change_route' && block.mode === 'compact',
    clearRouteCompact: block.kind === 'clear_route' && block.mode === 'compact',
    mapStyleCompact: block.kind === 'map_style' && block.mode === 'compact',
    routeCompact: block.kind === 'route' && block.mode === 'compact',
    toggleWorkoutCompact: block.kind === 'toggle_workout' && block.mode === 'compact',
    sleepCompact: block.kind === 'sleep' && block.mode === 'compact',
    leaveRideCompact: block.kind === 'leave_ride' && block.mode === 'compact',
    torchCompact: block.kind === 'torch' && block.mode === 'compact',
    liveShareCompact: block.kind === 'live_share' && block.mode === 'compact',
    brakeLevelCompact: block.kind === 'brake_level' && block.mode === 'compact',
    bellCompact: block.kind === 'bell' && block.mode === 'compact',
    navFull: block.kind === 'nav_state' && block.mode !== 'compact',
    radarGauge: block.kind === 'radar' && block.mode === 'gauge',
    radarCount: block.kind === 'radar' && block.mode === 'count',
    radarIcons: block.kind === 'radar' && block.mode === 'icons',
    radarCompact: block.kind === 'radar' && block.mode === 'compact',
    batteryCompact: block.kind === 'battery' && block.mode === 'compact',
    budgetWeek: block.kind === 'training_budget' && block.mode === 'week',
    // La liste entière, ou une seule ligne (le col en cours / prochain) —
    // même distinction que `navFull` pour `nav_state`.
    climbListFull: block.kind === 'climb_list' && block.mode !== 'compact',
    // La liste des prochains ravitos, ou le prochain seul — même distinction
    // que `climbListFull`.
    resupplyCompact: block.kind === 'resupply' && block.mode === 'compact',
    // Le tableau (une ligne par durée), ou la même courbe en graphique.
    powerCurveChart: block.kind === 'power_curve' && block.mode === 'chart',
    // Le tronçon et le temps restant sur deux lignes (`full`, par défaut),
    // ou fondus sur une seule (`line`) — même distinction que `navFull`.
    workoutStatusLine: block.kind === 'workout_status' && block.mode === 'line',
    workoutUpcoming:
      (block.kind === 'workout_segment' || block.kind === 'workout_remaining' || block.kind === 'workout_status') &&
      block.upcoming === true,
  }
}

// Ce qu'on garde d'un champ « lignes », « colonnes » ou « sur X lignes » : un
// entier d'au moins 1. Le plafond, lui, dépend de l'appelant (le catalogue pour
// une grille, la place libre pour une étendue).
//
// **Un champ vide vaut 1 et jamais 0** : `Number('')` rend 0, et une grille de
// zéro ligne perdrait toutes ses cellules d'un coup (`fitCells` ne garde pas une
// origine hors grille). C'est ce qui arrivait au doigt, où l'on efface avant de
// retaper.
export function gridSideOf(raw: string): number {
  return Math.max(Math.round(Number(raw)) || 1, 1)
}

// Les cases occupées par une cellule, en coordonnées « ligne:colonne ».
function covered(cell: Cell): string[] {
  const keys: string[] = []
  for (let r = cell.row; r < cell.row + cell.row_span; r++) {
    for (let c = cell.col; c < cell.col + cell.col_span; c++) keys.push(`${r}:${c}`)
  }
  return keys
}

// Quelle cellule occupe chaque case, pour dessiner la grille et savoir où l'on
// peut encore poser quelque chose.
export function occupancy(cells: Cell[]): Map<string, Cell> {
  const map = new Map<string, Cell>()
  cells.forEach((cell) => covered(cell).forEach((key) => map.set(key, cell)))
  return map
}

// Jusqu'où [cell] peut s'étendre sans mordre sur une voisine ni sortir de la
// grille. On ignore la cellule elle-même : elle a le droit d'occuper sa propre
// place.
export function maxSpan(
  cell: Cell,
  cells: Cell[],
  rows: number,
  cols: number,
  axis: 'row' | 'col',
): number {
  const others = cells.filter((other) => other !== cell)
  const busy = occupancy(others)
  const limit = axis === 'row' ? rows - cell.row : cols - cell.col

  for (let span = 1; span <= limit; span++) {
    const probe: Cell = {
      ...cell,
      row_span: axis === 'row' ? span : cell.row_span,
      col_span: axis === 'col' ? span : cell.col_span,
    }
    if (covered(probe).some((key) => busy.has(key))) return span - 1
  }
  return limit
}

// [cell] peut-elle se déplacer de [drow]/[dcol] sans sortir de la grille ni
// mordre sur une voisine ? Même principe que `maxSpan` — la cellule ne compte
// pas comme un obstacle pour elle-même — mais on teste ici une case d'arrivée
// entière plutôt qu'une étendue croissante.
export function canMoveCell(
  cell: Cell,
  cells: Cell[],
  rows: number,
  cols: number,
  drow: number,
  dcol: number,
): boolean {
  const row = cell.row + drow
  const col = cell.col + dcol
  if (row < 0 || col < 0 || row + cell.row_span > rows || col + cell.col_span > cols) {
    return false
  }
  const busy = occupancy(cells.filter((other) => other !== cell))
  return !covered({ ...cell, row, col }).some((key) => busy.has(key))
}

// Échange le composant posé dans [a] avec celui posé dans [b] — position et
// étendue de chacune restent les leurs, c'est le contenu qui change de case.
//
// C'est délibéré, et pas seulement plus simple : permuter aussi la position
// et l'étendue serait indiscernable d'un no-op une fois rendu, puisque la
// grille n'affiche que des couples (position, étendue, composant), jamais
// l'identité de l'objet qui les porte — échanger les trois à la fois entre
// deux cellules revient donc à ne rien changer à ce qui s'affiche (constaté
// en pratique : le bug qui a motivé cette réécriture).
//
// Un composant échangé dans une case plus grande ou plus petite que la
// sienne s'y affiche donc à cette taille-là, jamais à la sienne — sans
// aucune vérification à faire, la case existait déjà valablement avant
// l'échange.
export function swapCells(a: Cell, b: Cell): void {
  const block = a.block
  a.block = b.block
  b.block = block
}

// Les cellules qui tiennent encore dans une grille de [rows] × [cols].
//
// Appelé quand on réduit la grille. Les étendues sont **rognées** — réduire une
// grille ne doit pas faire disparaître ce qu'on y avait posé — mais une cellule
// dont l'origine sort est perdue, faute d'endroit raisonnable où la remettre.
// Même arbitrage que l'assainisseur, pour que l'écran et l'enregistrement disent
// la même chose.
export function fitCells(cells: Cell[], rows: number, cols: number): Cell[] {
  return cells
    .filter((cell) => cell.row < rows && cell.col < cols)
    .map((cell) => ({
      ...cell,
      row_span: Math.min(cell.row_span, rows - cell.row),
      col_span: Math.min(cell.col_span, cols - cell.col),
    }))
}

// Les séparateurs qui tiennent encore dans une grille de [rows] × [cols] —
// pendant de `fitCells` pour les gouttières : une gouttière dont l'indice
// dépasse `rows - 1` / `cols - 1` une fois la grille rétrécie n'a plus de
// sens et disparaît, plutôt que de rester accrochée à un bord qui n'existe
// plus.
export function fitDividers(dividers: Divider[], rows: number, cols: number): Divider[] {
  return dividers.filter((divider) => divider.at <= (divider.axis === 'h' ? rows : cols) - 1)
}

// Retire les ruptures (`new_column`, `full_width`) devenues sans effet quand
// une page `list` retombe à une seule colonne — rien à côté de quoi rompre.
// Rien à ramener dans une plage comme avant : un flux n'a pas d'index à
// recaler, une rupture s'arrête juste à un point qui n'existe plus — même
// arbitrage que `CompanionSettings.place_list_blocks` (Rails), pour que
// l'écran et l'enregistrement disent la même chose.
export function fitListBlocks(blocks: Block[], cols: number): Block[] {
  if (cols > 1) return blocks
  return blocks.map((block) => {
    if (!block.new_column && !block.full_width) return block
    const { new_column: _new_column, full_width: _full_width, ...rest } = block
    return rest
  })
}

// Un tronçon de page `list`/`laps`-liste dans l'ordre du document : soit un
// groupe de colonnes classique, soit un bloc `full_width` seul sur sa ligne
// — de quoi dessiner l'aperçu de la page dans l'éditeur (`CompanionDashboard.vue`).
// Même traversée que `CompanionSettings.place_list_blocks` côté Rails et que
// `listSegmentsOf` (`lib/dashboard/list_layout.dart`) côté Dart — les trois
// doivent s'accorder sur où tombent les ruptures.
export type ListSegment =
  | { kind: 'columns'; columns: Block[][] }
  | { kind: 'full_width'; block: Block }

// Regroupe les blocs d'une page `list` en tronçons affichables : un bloc
// reste par défaut dans la colonne du précédent (première colonne au départ
// et après chaque tronçon `full_width`), `new_column` avance d'une colonne
// (avec retour à la première après la dernière, ignoré si `cols <= 1`), et
// `full_width` clôt le groupe de colonnes en cours (s'il n'est pas vide) pour
// poser son propre tronçon avant de reprendre en première colonne.
export function listSegments(blocks: Block[], cols: number): ListSegment[] {
  const segments: ListSegment[] = []
  let columns: Block[][] = Array.from({ length: cols }, () => [])
  let col = 0
  let hasContent = false

  const flushColumns = () => {
    if (hasContent) segments.push({ kind: 'columns', columns })
    columns = Array.from({ length: cols }, () => [])
    col = 0
    hasContent = false
  }

  for (const block of blocks) {
    if (block.full_width) {
      flushColumns()
      segments.push({ kind: 'full_width', block })
      continue
    }
    if (block.new_column && cols > 1) col = (col + 1) % cols
    columns[col].push(block)
    hasContent = true
  }
  flushColumns()

  return segments
}

// Le point de départ d'une disposition paysage : celle du portrait, une grille
// étant **transposée** (lignes ↔ colonnes) — recopiée telle quelle, une grille
// haute donnerait des cases écrasées. La transposition ne crée ni recouvrement
// ni débordement. Les blocs gardent leur `id` : un chrono reste le même chrono
// quand on tourne le téléphone.
export function landscapeFrom(page: Page): Page {
  const copy = JSON.parse(JSON.stringify(page)) as Page
  if (isGridLayout(copy)) {
    return {
      kind: copy.kind,
      layout: copy.layout,
      rows: copy.cols,
      cols: copy.rows,
      cells: (copy.cells || []).map((c) => ({
        row: c.col, col: c.row, row_span: c.col_span, col_span: c.row_span, block: c.block,
      })),
      dividers: (copy.dividers || []).map((d) => ({ ...d, axis: d.axis === 'h' ? 'v' : 'h' })),
    }
  }
  return { kind: copy.kind, cols: copy.cols, blocks: copy.blocks }
}
