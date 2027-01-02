# Sports Scope — Guide pour Claude

## Stack technique

- **Backend** : Ruby on Rails 8.1, PostgreSQL, Puma, Propshaft
- **Frontend** : Vue 3 (îlots), TypeScript, Vite + vite-plugin-ruby, Bootstrap 5, MapLibre GL, Chart.js
- **Auth** : OmniAuth (Keycloak SSO + Strava OAuth)
- **Gestionnaire de paquets JS** : pnpm 9
- **Environnement de développement** : Docker (le projet tourne dans des containers)

## Démarrage

Le projet tourne dans Docker — on ne peut pas lancer `rails` ou `bundle` directement depuis le terminal hôte (ruby du système trop vieux). Utiliser les containers Docker pour exécuter des commandes Rails.

## Architecture Vue — îlots

Vue est monté en mode "îlots" : pas de SPA globale. Chaque composant s'attache à un élément HTML portant `data-vue-component="NomDuComposant"`.

Le registre des composants est dans `app/javascript/mountVueIslands.ts`. Pour ajouter un nouveau composant Vue, l'enregistrer dans ce fichier.

Les props sont passées via `data-vue-props='{"key":"value"}'` (JSON encodé dans l'attribut HTML).

## Structure JavaScript

```
app/javascript/
  entrypoints/
    application.ts      # point d'entrée Vite — initialise i18n puis monte les îlots
    application.scss    # styles globaux (Bootstrap + FontAwesome)
  components/           # composants Vue
  stores/               # stores Pinia (routeStore, selectionStore, placesStore)
  i18n.ts               # wrapper i18n-js — exporte t()
  locales/              # JSON auto-générés (gitignorés — ne pas éditer)
  mountVueIslands.ts    # registre + montage des îlots
  mapStyles.ts          # définitions des styles de carte MapLibre
  pageState.ts          # state partagé côté page (hors Pinia)
```

## Traductions (i18n)

**Source de vérité unique : `config/locales/fr.yml` et `config/locales/en.yml`.**

Ne jamais éditer `app/javascript/locales/fr.json` ou `en.json` directement — ces fichiers sont auto-générés par la gem `i18n-js` à chaque démarrage Rails et sont gitignorés.

### Ajouter une traduction

1. Ajouter la clé dans `config/locales/fr.yml` et `config/locales/en.yml`
2. Redémarrer Rails (les JSON sont régénérés automatiquement par `config/initializers/i18n-js.rb`)
3. Dans un composant Vue, importer et utiliser `t()` :

```typescript
import { t } from '../i18n'
// ...
t('routes.ma_nouvelle_cle')
```

### Configuration i18n-js

- Config : `config/i18n-js.yml` — exporte tout (`patterns: ["*"]`) vers `app/javascript/locales/:locale.json` (le placeholder doit être `:locale` — i18n-js 4.x ne reconnaît PAS `%{locale}` et écrirait alors un seul fichier nommé littéralement `%{locale}.json`)
- Initializer : `config/initializers/i18n-js.rb` — régénère les JSON au démarrage dans tous les environnements (dev, test, prod)
- En prod, les JSON sont générés lors du boot avant le build Vite (`assets:precompile` déclenche un boot Rails)

## Mode sombre

Mode de couleurs natif de Bootstrap 5.3 : `data-bs-theme` sur `<html>`. Choix clair /
sombre / auto dans le menu utilisateur (un bouton clair ↔ sombre si déconnecté), gardé
dans le **cookie `theme`** (réglage d'appareil, pas de compte) et rendu par Rails
(`ApplicationHelper#rendered_bs_theme`) — « auto » est tranché par le script en tête du
layout, puis suivi par `theme.ts`. Les pages de navigation plein écran (`hide_navbar`)
restent claires (`data-theme-locked`).

- **Dans les styles, pas de couleur neutre en dur** : `var(--bs-body-bg)`,
  `--bs-tertiary-bg`, `--bs-secondary-bg`, `--bs-body-color`, `--bs-secondary-color`,
  `--bs-border-color(-translucent)`, `rgba(var(--bs-body-bg-rgb), a)` pour un panneau
  translucide, `--bs-<variant>-bg-subtle` / `-text-emphasis` pour les encarts teintés.
- Ce que Bootstrap laisse clair en sombre (`bg-white`, `bg-light`, `btn-light`,
  `table-light`, contrôles MapLibre) est rattrapé dans `application.scss`.
- Chart.js : appeler `themeChart(Chart)` (`chartTheme.ts`) juste après
  `await import('chart.js')` ; ne pas fixer la couleur des grilles / graduations.
- Exclus volontairement : composants `Nav*` / `RouteNavigation.vue` (page verrouillée
  en clair) et `CompanionBlockPreview.vue` (fac-similé de l'appli).

## Routes API

Les routes JSON consommées par Vue :

| Ressource | Préfixe |
|---|---|
| Activités Strava | `/strava/activities` |
| Activités importées (.fit) | `/api/imported_activities` |
| Itinéraires (CRUD + GPX) | `/api/routes` |
| Proxy geocoding Nominatim | `/api/geocode/places` |
| Préférences chart layouts | `/preferences/chart_layouts` |

Les pages Rails sont sous `scope "(:locale)", locale: /en|fr/` — le préfixe de langue est optionnel.

## Composants Vue principaux

| Composant | Rôle |
|---|---|
| `RouteBuilder.vue` | Éditeur d'itinéraire complet (carte + toolbar + modale export) |
| `RouteBuilderMap.vue` | Carte MapLibre de l'éditeur |
| `RouteBuilderChart.vue` | Graphique altitude/pente de l'éditeur |
| `RouteBuilderStats.vue` | Panneau latéral des statistiques de l'éditeur |
| `ActivityDetail.vue` | Détail d'une activité Strava |
| `ActivityCharts.vue` | Graphiques d'une activité (Chart.js) |
| `ActivityMapCard.vue` | Carte d'une activité |
| `ActivityStats.vue` | Stats d'une activité |
| `RoutesList.vue` | Liste des itinéraires sauvegardés |
| `ImportFitActivity.vue` | Import de fichiers .fit |

## BRouter auto-hébergé

Le routage n'utilise plus l'instance publique brouter.de (ni SLA ni quota). Deux services
dans les deux docker-compose :

| Service | Rôle |
|---|---|
| `brouter` | Le moteur (`RouteServer`), image buildée depuis les sources (`deploy/brouter/Dockerfile`, version épinglée `BROUTER_VERSION`) |
| `brouter-sync` | Télécharge et rafraîchit les données dans les volumes `brouter_segments` (tuiles `.rd5`) et `brouter_profiles` (profils `.brf` + `lookups.dat`) |

Il est servi sous le domaine de l'app via Traefik (`PathPrefix(/brouter)`, `Method(GET)`),
donc en **même origine** : pas de CORS, pas de certificat en plus. Côté front,
`BROUTER_URL` vaut `/brouter` par défaut (`app/javascript/brouter.ts`) — en prod les
`import.meta.env.VITE_*` sont figés au `assets:precompile`, d'où un défaut fonctionnel
plutôt qu'un build-arg.

- **Premier démarrage** : `brouter-sync` télécharge ~3,4 Go (Europe entière, 110 tuiles).
  Suivre l'avancement avec `docker compose logs -f brouter-sync`. `brouter` attend que
  `brouter-sync` soit *healthy*, c'est-à-dire que le marqueur `/segments4/.sync-complete`
  existe (au moins une tuile + `lookups.dat`) — le moteur ne démarre donc jamais sans
  données. Le marqueur vit dans le volume : **seul le tout premier boot attend**, les
  redémarrages suivants sont immédiats. Pour démarrer le moteur sans attendre (données
  partielles déjà présentes) : `docker compose up -d --no-deps brouter`.
- **Forcer une resynchro** : `docker compose run --rm brouter-sync bash /sync.sh`
- **Changer la couverture** : `BROUTER_BBOX` dans `.env` (`lon_min,lat_min,lon_max,lat_max`,
  grille de 5°). Les tuiles hors bbox déjà téléchargées ne sont pas supprimées.
- **Ajouter / figer un profil** : déposer le `.brf` dans `deploy/brouter/profiles/` (voir
  le README du dossier), puis le déclarer dans `PROFILES_BY_SPORT`
  (`app/javascript/brouter.ts`) et `ALLOWED_PROFILES`
  (`app/controllers/routes_controller.rb`).
- **Monter de version** : bumper `BROUTER_VERSION` dans `bin/release` et le tag d'image
  dans `deploy/docker-compose.prod.yml` + `docker-compose.yml`. `bin/release` ne rebuild
  l'image BRouter que si le tag est absent du registry (`BROUTER_FORCE=1` pour forcer).

### Profils de routage personnalisés

Un profil personnalisé = profil BRouter de base + surcharges de variables
(`&profile:<variable>=<valeur>`). Il voyage partout comme une **chaîne « spec »** :
`preset-cycling-trekking~cost_surface_soft=10000~consider_noise=1` (clés triées, seules les
valeurs ≠ défaut du profil ; sans surcharge, le spec est le nom du profil de base). C'est ce
que stockent `routes.profile` et `sports.<sport>.route_profile` — un itinéraire reste
reproductible si le profil nommé change. `RoutingProfile` (table `routing_profiles`,
`/api/routing_profiles`) ne fait que nommer un spec.

- **Catalogue unique** : `app/javascript/routingProfileParams.json`, lu par le front
  (`routingProfile.ts`, seul point qui fabrique l'URL : `brouterProfileQuery`) ET par Rails
  (`RoutingProfileSpec`, liste blanche à l'enregistrement). Une variable n'y figure pour un
  profil que si son `.brf` la déclare dans la section **`---context:global`** : le moteur
  refuse de surcharger une variable déclarée dans `context:way` (« readonly variable », 500).
- **Presets** (`preset-*` dans le JSON, clé `extends`) : profils de l'atelier dont seules les
  valeurs par défaut changent ; ils remplacent les profils amont (`trekking`, `fastbike`…) et les
  anciens `.brf` maison `trekking-paved` / `fastbike-quiet-paved` (supprimés, alias vers
  `preset-cycling-trekking` / `-fast-quiet` dans `routingProfile.ts`). BRouter ne connaît que
  le profil d'atelier : `brouterProfileQuery` envoie `profile=custom-*` + les valeurs qui
  s'écartent de l'atelier. Valeurs estimées, non validées contre les anciens profils.
- **Revêtement par type** : `cost_surface_gravel|ground|soft|rough` — 1 indifférent, 2 évité,
  ≥ 10000 interdit. Une voie sans tag de revêtement n'est jamais touchée.
- **Profils « atelier »** (`custom-cycling|mtb|hiking.brf`, « Partir de zéro » dans l'éditeur,
  `WORKSHOP_BY_SPORT` dans `brouter.ts`) : aucun coût de voie figé, chaque type de route
  (`cost_road_*`), de voie spéciale (`cost_way_*`) et de revêtement a sa variable, sur l'échelle
  1 idéal / 1.5 / 3 / 10 / 10000 interdit. Vélo et VTT dérivent de `trekking.brf` (accès, sens
  uniques, itinéraires cyclables) ; le VTT ajoute `mtb_scale_*`. La rando dérive de
  `hiking-mountain.brf` (difficulté SAC, trottoirs via `sidewalk_trust`). Un coût de 10000 sur
  la seule voie possible fait calculer longtemps puis échouer (comme `SAC_scale_limit` amont).
- **Ambiance** (`consider_noise|river|forest`) : trois niveaux 0 / 0.5 / 1 (non / un peu / beaucoup), le poids multiplie la pénalité dans le `.brf`. D'anciens specs portent encore `true`/`false` : lus comme 1/0 (`coerce` TS et `RoutingProfileSpec.coerce`).
- **Booléens** : le spec garde `true`/`false`, mais BRouter les veut en `1`/`0` (`true` → 500) ;
  la conversion est dans `brouterProfileQuery`.
- **Ajouter une variable** : la déclarer (globale) dans le `.brf`, l'ajouter à `params` et à
  `profiles.<base>.params` du JSON, puis les libellés `routes.routing_profile.param.<clé>`.
- UI : `RoutingProfileSelect.vue` (remplace tout `<select>` de profils) + `RoutingProfileEditor.vue`.
- Tester un `.brf` sans resynchro complète : copier l'overlay dans le volume
  (`docker exec …brouter-sync-1 cp /profiles-overlay/X.brf /profiles2/X.brf`), puis
  `curl 'localhost:17777/brouter?lonlats=…&profile=X&profile:var=val'` depuis le conteneur `brouter`.

La synchro écrit en `.part` puis renomme : aucun redémarrage de `brouter` n'est nécessaire
après une mise à jour des données.

## POI auto-hébergés

Les points d'intérêt ne viennent plus d'`overpass-api.de` (ni SLA ni quota). Le service
`poi-sync` (`deploy/osm-pois/`) importe périodiquement des extraits OpenStreetMap
Geofabrik dans une **base PostgreSQL dédiée** (`osm_pois_development` / `osm_pois_production`),
lue par `OsmPoi` via la connexion `osm` de `config/database.yml`.

Pipeline (`deploy/osm-pois/sync.sh`) : téléchargement conditionnel des `.osm.pbf` →
`osmium tags-filter` (ne garde que les tags utiles) → `osmium export` en GeoJSON,
**extrait par extrait** → `extract.py --country XX` (classification + CSV) → `COPY`
dans une table de transit → dédoublonnage → bascule atomique. L'app ne voit jamais de
table partielle.

L'export est fait extrait par extrait (et non sur une fusion `osmium merge`) pour que
chaque POI porte le pays de l'extrait dont il vient (`osm_pois.country`) : OSM ne
porte pas le pays sur les objets, et c'est cette colonne qui alimente les « pays
traversés » (`routes.countries`). Le pays d'un extrait est déduit de son URL
Geofabrik (`COUNTRY_CODES` dans `sync.sh`) ; un extrait absent de la table donne un
pays vide. Le dédoublonnage que faisait la fusion (objet présent dans deux extraits
frontaliers) est repris en SQL sur `(category, name, lat, lng)`, premier extrait
gagnant.

- **Premier démarrage** : ~2 Go d'extraits (Suisse + voisinage). Suivre avec
  `docker compose logs -f poi-sync`. Comme pour BRouter, `rails` attend que `poi-sync`
  soit *healthy* (marqueur `/data/.sync-complete`) — bloquant seulement au tout premier
  boot, le marqueur vivant dans le volume. Si le catalogue venait à manquer malgré tout,
  `/api/geocode/places` répond `places_unavailable` (le front affiche son bouton
  réessayer) et les jobs de localités retentent.
- **Forcer une resynchro** : `docker compose exec poi-sync /sync.sh`
- **Changer la couverture** : `OSM_POI_REGIONS` dans `.env` (URLs `.osm.pbf` Geofabrik
  séparées par des espaces). Les extraits retirés de la liste restent sur le volume mais
  ne sont plus chargés.
- **Ajouter une catégorie de POI** : le filtre dans `FILTERS` (`sync.sh`) + la
  classification dans `classify()` (`extract.py`) + `CATEGORIES_BY_TYPE` et
  `DEFAULT_POI_NAMES` (`app/controllers/geocodes_controller.rb`) + l'entrée dans
  `POI_CATEGORIES` (`app/javascript/poiCategories.ts`) + le booléen de préférence
  (`User::DEFAULT_PREFERENCES`, `ProfilesController`, `userPreferences.ts`,
  `UserProfile.vue`) + les libellés i18n. Une resynchro est nécessaire pour peupler la
  nouvelle catégorie.

`bin/release` rebuild et pousse l'image `sports-scope-poi-sync` à chaque release (elle
embarque `sync.sh` / `extract.py`, donc du code du repo).

### Recalcul des lieux (recherche par lieu) et des pays

Les lieux traversés (`routes.localities`, `strava_activities.localities`) sont extraits
automatiquement à chaque changement de tracé. Les **pays traversés**
(`routes.countries`, affichés sur la page de partage) sortent de la même passe : ce
sont les pays des localités retenues (`osm_pois.country`), donc un pays n'est listé que
si le tracé passe à moins de `LocalitiesExtractor::THRESHOLD_M` d'une de ses localités.
Un catalogue importé avant la colonne `country` donne simplement des pays vides — il
faut une resynchro (`docker compose exec poi-sync /sync.sh`) puis un recalcul.

Pour les retraiter en masse — `LocalitiesBackfill` + `lib/tasks/localities.rake` :

```bash
bin/rails localities:pending     # combien reste-t-il à traiter
bin/rails localities:backfill    # extrait ce qui manque (idempotent)
bin/rails localities:recompute   # réécrit TOUT (après un changement de couverture OSM,
                                 # de LocalitiesExtractor::THRESHOLD_M, ou une resynchro
                                 # qui vient de remplir les pays)
```

Options : `USER_ID=<id>`, `LIMIT=<n>` (par type), `SCOPE=routes|activities`.

L'extraction est faite en ligne, pas via les jobs : chaque enregistrement n'est qu'une
requête SQL locale (~5 ms). Ordre de grandeur mesuré : 730 activités en 4 s.

## Administration : suivi et relance des synchros

Menu utilisateur → section « Administration » (administrateurs, `Admin::BaseController`) :
`/admin/syncs` (synchros), `/admin/test_mail` (mails), `/admin/maintenance` (recalcul des
dérivées). Les contrôleurs `Admin::*` héritent tous de `Admin::BaseController`.

`/admin/syncs` (îlot `AdminSyncs.vue`) montre l'avancement de `poi-sync` et `brouter-sync` et
en relance une. Rails n'a aucun accès aux conteneurs : le lien est le volume `sync_control`
(`/sync-control` côté services, `/app/storage/sync` côté rails, `SyncControl`).

- `<service>.json` : état écrit par `sync_status.sh` (run + étapes `pending|running|ok|failed|skipped`).
- `<service>.heartbeat` : le démon (`sync_daemon`, qui remplace le `while true; sleep`) le
  touche toutes les 5 s. Un « en cours » sans battement depuis 60 s est affiché *interrompu*.
- `<service>.request` : la demande de relance déposée par rails (contenu = périmètre) ; le
  démon la prend dès que la passe en cours est finie. Périmètres (`SYNC_SCOPE`) : `poi-sync`
  → `all|pois|winter|forest` ; `brouter-sync` → `all|profiles`.
- `sync_status.sh` existe en **deux copies identiques** (`deploy/osm-pois/`, `deploy/brouter/`) :
  les deux contextes sont distincts, à garder alignées. Sans volume, ses fonctions ne font rien
  (`docker compose exec poi-sync /sync.sh` marche toujours). `flock` empêche deux passes en parallèle.
- Ajouter une étape : `ss_plan` + `ss_step` dans le script, puis `admin.syncs.step.<clé>`.

### « Voir comme » (impersonation)

`/admin/users` → `session[:user_id]` passe à la cible, `session[:impersonator_id]` garde
l'administrateur (concern `Impersonation`, inclus dans `ApplicationController`). **Lecture
seule** (tout sauf GET/HEAD refusé) tant que « Activer les modifications » n'est pas cliqué
dans le bandeau ; chaque écriture est alors journalisée (`[impersonation]` dans les logs).
Toujours refusés : lier Strava (callback en GET), passage de session vers l'appli, visiter un
autre administrateur. Un nouveau GET qui écrit échappe à la lecture seule : le protéger avec
`impersonating?`. Côté front, `<meta name="impersonating">` signale de ne rien reprendre du
`localStorage` vers le compte ; les réponses sont `no-store` (le service worker les ignore).

## Chemins absents d'OSM : suivi swisstopo

« Suivre le chemin swisstopo » (infobulle d'un point d'étape) relie ce point au précédent le
long des lignes de la couche `transportation` des tuiles vectorielles
`ch.swisstopo.base.vt` (`swissPaths.ts`, graphe + Dijkstra dans le navigateur, sans BRouter).
Le résultat est le champ `path` (`[[lng, lat], …]`) d'un waypoint `free` : `routeLegs`
l'utilise tel quel tant que ses extrémités touchent les deux points (3 m), dans un sens ou
dans l'autre ; sinon le tronçon redevient une droite. Il voyage dans `routes.waypoints`
(`clean_waypoint_path`) et dans les extensions GPX. Le champ `forks`
(`[[lng, lat, cap d'une autre branche, …], …]`) garde les embranchements croisés :
`forkHints` (`brouterLegs.ts`) en tire les indications de virage dans le sens du parcours
(virage à ≥ 30°, « serrer » à une fourche prise tout droit), et `junctionHint` ajoute le
virage aux raccords. Un chemin relevé avant ce champ doit être resuivi pour les avoir. « Corriger dans OSM » (`osmEditUrl`)
ouvre l'éditeur iD sur le point.

## Couverture des fonds de carte régionaux

Le basculement automatique selon la couverture (créateur, carte d'activité, navigation) ne
sonde plus de tuiles en roulant : `app/javascript/styleCoverage.json` dit, pour chaque fond
régional (swiss*, ign*, at*, de*), où il distribue de vraies tuiles et jusqu'à quel zoom
(quadtree z8→z13, `[z, x, y, maxZoom, …]` à plat). Lu par `styleCoversPoint` /
`styleUsableForView` (`mapStyles.ts`), synchrones, sans réseau. Les fonds mondiaux et ceux
sans entrée retombent sur les bbox de groupe.

Trois consommateurs, même règle (`styleUsableForView`, emprise + zoom) : le créateur
(`RouteBuilder.vue`), la carte d'activité (`ActivityMapCard.vue`) et la navigation
(`RouteNavigation.vue`, `coverageAwareStyle`). Chaîne : favori puis `fallback_styles` du sport
(la navigation part de `navigation.default_style`), premier fond qui sert la vue, repli
`suggestedStyleForView`. Interrupteurs du profil : `map.auto_switch` (créateur, activité),
`navigation.auto_map_style` (navigation, y compris le fond de départ) ; un choix manuel en
séance coupe la bascule. L'appli compagnon affiche la navigation du site : même comportement.

Régénérer (rare — un fournisseur étend sa couverture ; sinon on perd juste l'occasion de
basculer plus tard) : `node script/build-style-coverage.mjs [fond…]` (~quelques minutes par
fond, `CONCURRENCY=4` pour ménager les serveurs). Les critères de « tuile vide » (404, taille
sous `blankMaxBytes`, routes du plan IGN) y sont recopiés de l'ancienne sonde ; une tuile
illisible fait échouer le script au lieu d'être écrite comme vide. Ajouter un fond régional :
l'entrée dans `STYLES` du script, puis relancer pour ce fond.

Piège : SWISSIMAGE sert hors de Suisse une mosaïque basse résolution (vraie tuile, ni 404 ni
blanche, mais en gros pixels) — indétectable par taille d'octets. Le script le borne donc au
contour suisse (`clip` dans `STYLES`) ; un autre fond d'imagerie au même comportement demande
le même `clip`.

## Profil du col en navigation libre

Sans tracé, `updateFreeClimbGuess` (`RouteNavigation.vue`) devine *quel* col on monte (pente
soutenue + col OSM dans l'axe). `useFreeClimbProfile` + `freeClimbProfile.ts` en tirent le
**profil** : un itinéraire BRouter de la position au sommet deviné (cap de l'utilisateur
passé en `heading`), recollé à l'historique GPS de la montée (altitudes recalées sur celles
de BRouter à la jonction). Le résultat est écrit dans le même `climbInfo` que sur
itinéraire, donc carte de col et publication à l'appli (`climb_profile` + `nav.climb`)
fonctionnent sans contrat nouveau ; `ClimbInfo.profileId` (≥ 1 000 000) remplace
`startIdx` comme clé de dédoublonnage, chaque recalcul étant un profil neuf.

Hypothèse corrigée au fil de l'eau : recalcul si le col deviné change ou si on s'écarte de
plus de 60 m de la ligne prédite (pas plus d'un calcul toutes les 15 s) ; itinéraire rejeté s'il part
à l'envers (> 100° d'écart de cap sur 150 m) ou n'a plus de dénivelé ; profil effacé 20 s
après la disparition de la devinette, ou au sommet (25 m), ce col n'étant plus re-deviné
pendant 10 min. Pas de profil hors réseau (BRouter requis).

Désactivable dans le profil de sortie de l'appli compagnon (`climb.free_profile`, section
« Cols » de l'éditeur ; absent = activé). L'appli le rejoue à chaque `ready` via
`setFreeClimbProfile` (`freeClimbProfileEnabled`, `companionBridge.ts`) ; coupé,
`useFreeClimbProfile.onFix` ne calcule rien et retire sa carte. La devinette du col
(`updateFreeClimbGuess`) n'est pas touchée.

## Soleil / ombre d'un itinéraire

Mode de coloration `sun` du créateur (menu Affichage, exclusif avec les pentes) : chaque
point du tracé est dit au soleil, à l'ombre du relief, sous les arbres ou de nuit **à
l'heure où l'on y passe** (départ choisi dans le menu + distance / `avgSpeedKmh`, la même
hypothèse que le temps estimé). `sunExposure.ts` : position du soleil (formules SunCalc,
sans dépendance), puis rayon vers le soleil sur les tuiles terrarium (z12 jusqu'à 3 km,
z10 jusqu'à 25 km, courbure terrestre comprise) ; deux passes, la première ne fait que
lister les tuiles à charger. `terrainTiles.ts` est le chargeur partagé avec
`freeClimbSummit.ts`. `stores/sunStore.ts` recalcule (regroupé sur 500 ms) quand le
tracé, le départ ou la vitesse changent, et ne calcule que si le mode est actif ; la carte
colore le tracé et `RouteBuilderChart.vue` ajoute une bande au pied du graphique et
l'heure de passage au survol. Ni bâtiments ni nuages. Le relief l'emporte sur les arbres
quand les deux font de l'ombre.

### Forêts

Masque des forêts OSM (`landuse=forest`, `natural=wood`) en tuiles PNG z13 (~13 m par
pixel en Suisse), produit par `poi-sync` sur les mêmes extraits que les POI
(`deploy/osm-pois/forest.sh` + `forest_classes.py`, appelé à la fin de `sync.sh`) :
osmium → projection Web Mercator en Python → `gdal_rasterize -tap` (aligné sur la grille
des tuiles) → `gdal2tiles --exclude` → bascule du lien `current` dans le volume
`forest_tiles`. Refait seulement si un extrait, les régions, le zoom ou
`PIPELINE_VERSION` changent (`current/.signature`) ; un échec ne touche pas aux POI.
Suisse seule : ~40 s.

Servi par `ForestTilesController` (`/forest/:z/:x/:y.png`, public, sans session, volume
monté en lecture seule sur `/app/storage/forest`) : 200 la tuile, **204 = aucune forêt
dans la tuile** (gdal2tiles n'écrit pas les tuiles vides — donc aussi hors couverture),
404 = aucun masque publié. Pixel (canal gris) : 1 résineux, 2 feuillus, 3 mixte ou
`leaf_type` absent (le cas largement majoritaire).

Côté calcul (`forestTiles.ts`) : un point dans une forêt, ou dont le rayon croise des
arbres assez proches pour le couvrir (hauteur supposée `CANOPY_M` = 20 m, portée
≤ 500 m), est `forest`. Les feuillus (classe 2) sont nus du 1er novembre au 15 avril.
Tuiles manquantes → seul le relief compte, et le menu le signale. Limite connue : une
route large en forêt est dans le contour OSM, donc « sous les arbres » même à midi.

- **Forcer la régénération** : `docker compose exec poi-sync /forest.sh` avec
  `REGIONS` (sinon bumper `PIPELINE_VERSION`) ; la synchro complète
  `docker compose exec poi-sync /sync.sh` l'enchaîne.

## Ski de randonnée, raquettes, ski de fond

Raquettes (`snowshoe`) : même fonctionnement que `skitour`, avec le réseau swisstopo des
itinéraires en raquettes (`ski_segments.kind = 'snowshoe'`, `/api/ski_network?kind=snowshoe`).
Ski de fond (`nordic`) : pistes OSM `piste:type=nordic` (`kind = 'nordic'`), profil `nordic`,
même fonctionnement. `deploy/osm-pois/ski.sh` charge
les trois réseaux, chacun remplacé séparément.

Sport `skitour` du créateur (Suisse). Son « profil » `skitour` n'est pas un profil BRouter :
`brouterLegs.ts` suit le réseau à skis de swisstopo (`skiPaths.ts`, graphe de
`swissPaths.ts`, sens de montée / descente recommandés pénalisés à rebours) ; sans itinéraire
entre deux points, le tronçon est droit et le créateur le signale. Le reste (lignes droites,
« aller à », alternatives, réparation) passe par BRouter en `preset-hiking-mountain`.
Altitudes lues sur le relief. Temps estimé par la méthode de Munter (`munter` dans
`speedModel.ts` / `speed_model.rb`, jamais calibré). Pas de profil personnalisé ni de boucles.

Réseau : `deploy/osm-pois/ski.sh` (appelé par `sync.sh`) → table `ski_segments` de la base
`osm` → `SkiSegment` → `GET /api/ski_network?bbox=sud,ouest,nord,est`. Forcer :
`docker compose exec poi-sync /ski.sh` (image à rebuilder si `ogr2ogr` manque).

## Ski alpin / snowboard : analyse par descente

`SkiAnalysis` (Ruby, pur) découpe une sortie en descentes et remontées (zigzag sur l'altitude,
coupure aux arrêts > 5 min), nomme pistes et remontées d'après `ski_ways` (OSM) et écarte les
descentes en cabine. Liste aussi les arrêts d'au moins 1 min hors remontées (`stops` : file,
sommet, pendant une descente, ailleurs), en tableau et sur la carte. Stocké dans `ski_analysis` (les deux tables d'activités), remis à NULL
quand les streams changent ; bumper `SkiAnalysis::VERSION` après un changement d'algorithme,
ou `bin/rails ski:recompute` après une resynchro des pistes. `SkiReport` ajoute le bilan par
saison (1er novembre) et les mêmes descentes (départ et arrivée à 150 m) :
`GET …/activities/:id/ski`. Les médailles d'une sortie de ski portent sur D−, descentes et
vitesse max. Côté front : `SkiRunsSection.vue`, mode de carte `runs` (par défaut en ski, sans
toucher à la préférence mémorisée) : chaque descente est colorée à la difficulté de la piste
suivie (`runs[].sections`, `pisteColor`), rose hors piste. Virages : seuls les larges sont détectables à 1 Hz.

La section affiche aussi les remontées (`lifts[].wait` = tout le temps à l'arrêt à
moins de 100 m du départ, arrêts brefs compris), la répartition par difficulté (`runs[].byDifficulty`), la frise et le D− horaire
(`SkiDaySummary.vue`), le cardio par descente et la récupération en remontée, et, calculés par
`SkiReport` sur tout l'historique, les records, les meilleurs temps par descente (`runBests`) et
les pistes parcourues (`domain` : même nom à moins de 3 km = même piste).

Pistes et remontées : `ski.sh` (`pistes_network`, `ski_ways.py`) → table `ski_ways` de la base
`osm`. Image `poi-sync` à rebuilder après une modification de ces scripts.

### Journée en cours sur le tableau de bord (appli compagnon)

Mesures `ski_runs`, `ski_descent`, `ski_wait_last|total|avg`, vitesse et cardio
(`ski_speed_*`, `ski_hr_*` ; suffixe `_last` = la descente en cours ou la dernière, sans suffixe =
toute la journée, moyennes pondérées par le temps skié), `ski_pause_last` (arrêts pendant cette
descente) et composant `ski_pistes` (D− par couleur). L'appli (`lib/ride/ski_day.dart`) pousse chaque minute les points nouveaux à la page
de navigation (`pushSkiSamples`, un point / 2 s, cardio compris), `skiLive.ts` cumule la trace et la poste
gzippée à `POST /api/ski_live` (`SkiLive`, même `SkiAnalysis`, sans rien enregistrer), puis renvoie
le message `ski_day`. Donc **carte dans le profil et réseau requis** ; sans réseau le dernier
résultat reste. L'attente d'une remontée n'apparaît qu'une fois la montée détectée.

## Composants « quelques lignes » vélo et ski (appli compagnon)

Huit blocs, une seule classe côté Dart (`LiveInfoBlock` / `LiveInfoCard`, dépôt voisin) :

| Bloc | Calcul |
|---|---|
| `workout_target` | téléphone : puissance et cardio contre la plage du tronçon en cours |
| `climb_pacing` | cibles `targetW` / `targetS` de `climbPlan.ts` (effort « normal ») jointes à `route_climbs` ; col sur tracé seulement |
| `tour_climb`, `tour_summary` | téléphone (`tour_day.dart`, seuils de `TourAnalysis`), sans réseau ; D+ restant tiré du profil du tracé |
| `tour_slope`, `avalanche`, `ski_piste` | page de navigation (`companionMountain.ts`), éteints tant que l'appli ne les demande pas (`setTerrainSlope` / `setAvalanche` / `setSkiPiste`) |
| `ski_record` | `SkiLive` → `SkiReport#reference_for` (`ski_day.record`) : jours précédents seulement |

**Pistes sur la carte** : pendant une sortie à skis (`alpine_ski`, `snowboard`, `skitour`), la
carte de navigation dessine les pistes alentour à la couleur de leur difficulté
(`skiPisteLayer.ts`, mêmes données que le bloc `ski_piste`). L'appli le demande à chaque `ready`
(`setSkiPisteMap`) ; muette (version ancienne), la page suit le sport du tracé (`skitour`).

Bulletin : `AvalancheBulletin` (GeoJSON du SLF en cache 30 min, `/api/avalanche`, Suisse). Le bloc
signale que le versant est cité, **jamais qu'il ne l'est pas**. Pistes autour : `/api/ski_pistes`
(`skiPisteNow.ts`, table `ski_ways`). La pente est lissée par le relief : indicative.

## Ski de randonnée : analyse d'une sortie

`TourAnalysis` (Ruby, pur) découpe en montées / descentes (zigzag sur l'altitude, 40 m) et
classe les arrêts ≥ 45 s : pause (dans une montée ou descente), transition (sommet / bas).
Les descentes reprennent les colonnes, pistes OSM et couleurs de `SkiAnalysis` (`run` sans seuil de vitesse,
`pistes`, `sections`) ; la carte les reçoit par `tourMapRuns` (montées en gris).
Seuil d'arrêt propre : celui de l'alpin (1 m/s) classerait une montée à peaux à l'arrêt.
Stocké dans `tour_analysis` (deux tables d'activités), remis à NULL quand les streams
changent ; bumper `TourAnalysis::VERSION` après un changement d'algorithme. `TourReport` :
saisons et progression (m de D+ pour 1000 battements), `GET …/activities/:id/tour`.
Pente, orientation et soleil sous la trace sont calculés dans le navigateur
(`tourTerrain.ts`, tuiles terrarium + `computeSunExposure`), affichés par `TourSection.vue`.

## Envoi d'une activité importée vers Strava

`POST /api/imported_activities/:id/strava_upload` → `StravaUploadJob` → `StravaUploader`
(`POST /api/v3/uploads`, puis polling de `GET /uploads/:id` toutes les 5 s). Le `.fit`
d'origine n'est pas conservé : `TcxBuilder` reconstruit un TCX gzippé depuis les
`streams` (puissance en extension `ns3:TPX`). Requiert le scope `activity:write`,
stocké dans `users.strava_scope` au callback (`User#strava_can_upload?`) : les comptes
liés avant cet ajout doivent se reconnecter. Suivi dans `imported_activities.strava_*`
(`pending|done|duplicate|error`) ; un doublon Strava compte comme un succès.

La copie qui revient au sync Strava est passée en `ignored` (`ImportedActivity#ignore_strava_copy!`,
`StravaSyncService#ignore_uploaded_copies`) pour ne pas compter la sortie deux fois
dans la charge, les seuils et les records. Multipart via `Net::HTTP#set_form` (la gem
`faraday-multipart` n'est pas dans le projet). Bouton : `StravaUploadButton.vue`.

## Natation

Allure aux 100 m partout où une course affiche min/km (`defByKey`, `segmentStats().isSwim`) ;
altitude, pente et puissance masquées, pas de cols ni d'intervalles. La section « Natation »
(`SwimSection.vue`, calculs purs dans `swim.ts`) tire les séries des longueurs d'un .fit de
bassin (`imported_activities.swim`, posé par `buildSwim` à l'import : un .fit importé avant
doit être réimporté), sinon des tours (Strava : ni nage ni SWOLF). Eau libre = la sortie a un
tracé : pas de séries ni de records, tranches de 100 m.

`SwimMetrics` : meilleurs temps 50 → 1500 m en bassin (`swim_bests`, repos compris, dérivés
des streams), CSS = (T400 − T200) / 2 sur 90 jours puis tout l'historique, ou saisie
(`preferences.athlete.css_manual`, onglet Natation de Performances). Avec une CSS, le TSS
natation passe par l'allure (source `pace`, IF³), avant le cardio.

## Distance sur de nouvelles routes

`ExploredDistance` (service) pose `new_distance_m` sur `strava_activities` et
`imported_activities` : la distance parcourue sur des cellules de `track_cells` jamais
traversées lors d'une sortie **antérieure du même sport** (catégorie de
`PerformanceRecords.sport_category` — les sports ne se mélangent pas ; Strava et FIT
forment un seul historique). Tolérance d'une cellule voisine (~100 m) contre la dérive
GPS ; une cellule répétée dans la même sortie ne compte qu'une fois.

Le résultat dépend de l'ordre de l'historique (une sortie ancienne ajoutée décale les
suivantes) : le calcul est donc **global par utilisateur**, jamais incrémental. Il est
reprogrammé, regroupé sur 2 min (`ExploredDistance.schedule`), quand `track_cells`
change, et refait par « Recalculer les stats & seuils ». Rattrapage en masse :
`bin/rails explored:backfill` (après `segments:backfill`). Écrit par `update_all` pour ne
pas bumper `updated_at` (donc `UserActivities.data_version`). Affiché dans
`ActivityStats.vue` (section « overview »), sur chaque ligne de la liste
(`HelloStrava.vue`, distance + %) et filtrable dans la liste (`min_new`/`max_new`).

La même passe écrit `new_ranges` (`[[début, fin], …]`, indices de stream, plages contiguës
fusionnées) : cliquer la carte « Nouvelles routes » des stats surligne ces tronçons en
magenta sur la carte (`explored-route` dans `ActivityMapCard.vue`). Servi par `show` hors
liste (la liste n'en a pas besoin). Elles alimentent aussi le mode de coloration
« nouvelles routes » du menu de la carte (`ColorModeDropdown.vue`, `buildExploredSegments`) :
neuf en magenta, déjà fait en gris ; les indices de stream sont reportés sur le tracé
simplifié via `displayRoute.idx`. Après un changement de l'algorithme, relancer
`explored:backfill` : il réécrit aussi les plages.

## Partage de position en direct

Lien public `/live/:token` (sans compte) qui montre où l'on est. Il part de l'accueil de
l'appli compagnon ou du bloc `live_share` d'un profil ; il vit au niveau de l'application et
non d'une sortie.

- **C'est l'appli qui envoie** (`LiveShareController`, `lib/live_share/`, dépôt voisin) : elle
  ouvre le partage avec la session (WebView hors écran) puis pousse positions et arrêt avec la
  seule **clé d'écriture** du partage (en-tête `X-Live-Key`), donc sans cookie, carte fermée
  comprise. Une position / 10 s si ≥ 15 m, signe de vie par minute, connexion réutilisée.
  `LiveShareGuard` coupe quand l'appli est fermée. La page de navigation
  (`useLiveShare.ts`, session + GPS) garde le même protocole et transmet l'itinéraire suivi.
- Modèle `LiveShare` (une ligne par compte, `has_one` sur `User`) : démarrer **renouvelle le
  jeton** (l'ancien lien meurt), expiration après 4 h sans nouvelles (`IDLE_TTL`), `stop!` ;
  dernière position + traînée (`TRAIL_MAX`, un point / 40 m, éclaircie sans perdre le départ)
  dans la ligne même, aucun historique.
- **Capteurs, sur demande** (interrupteur « Partager aussi mes capteurs » de la feuille de
  partage, éteint par défaut) : pendant un enregistrement, les points sont envoyés par lots
  toutes les 30 s (`POST …/:token/samples`, `[epoch, lat, lng, alt, distance, vitesse, cardio,
  puissance, cadence]`, lecture incrémentale du `points.jsonl` par `RideStore.pointsAfter`,
  `reset` quand la sortie change). Table `live_share_samples` (une ligne par lot),
  idempotente sur l'instant. **Effacés** quand on coupe l'interrupteur, à l'arrêt et au
  redémarrage ; ceux d'un partage expiré le sont au prochain démarrage de n'importe qui.
- `LiveSharesController` : gestion par le compte (`/api/live_share`, `…/position`, `…/route`),
  écritures par clé (`…/:token/position|trail|samples`), public : `page` (toujours 200, un
  jeton inconnu et un partage terminé se ressemblent), `feed` (`/api/live/:token`, 404 =
  terminé) et `sample_feed` (`…/samples?since=<epoch>`), **session coupée**.
- **Fuite du jeton** : la page porte le secret dans son URL, donc `Referrer-Policy:
  no-referrer` (en-tête + `<meta>`) et `referrerPolicy` sur les tuiles MapLibre — sinon chaque
  tuile le donnerait en `Referer` aux serveurs de fonds de carte. `Cache-Control: no-store`,
  `noindex`. `public_json` ne rend qu'un **prénom** (le `display_name` retombe parfois sur
  l'e-mail : reconnu à son « @ »), jamais d'identifiant de compte.
- Îlot `LiveShareView.vue` (sondage 10 s, `credentials: 'omit'`). Le `feed` ne rend que
  `samples_from` / `samples_at` : les mesures sont demandées à part, seulement la suite.
- Avec des mesures, un bouton « Graphiques et stats » de l'encart d'en-tête ouvre une fenêtre
  plein écran (`LiveActivityPanel.vue`, chargé à la demande) : tuiles du moment, puis
  `ActivityCharts` (`public-view` : pas de préréglages de compte, redessinés à chaque
  arrivage) et `ActivityStats`, nourris par `liveActivity.ts`. Rien de ce qui dépend d'un
  compte (zones, TSS, records, segments), sauf la **FTP et le seuil cardiaque**, joints à la
  première page de mesures (`sample_feed`, `since=0`) pour classer les efforts (sprints, seuil…,
  `rideEfforts.ts`) : quiconque a le lien peut les lire.
- **Sport** : celui du **profil de sortie** (`sport`, éditeur « Sport » ; absent = le type
  d'itinéraire du profil s'il est unique, sinon vélo), envoyé par l'appli avec chaque lot.
  Ski alpin / snowboard : `GET /api/live/:token/ski` (`SkiAnalysis` sur les mesures, mis en cache
  par arrivage) ; descentes colorées par piste sur la carte, section des descentes dans les
  stats, sans cols ni efforts. Ni saisons ni records (sans compte). Le ski de randonnée n'a pas
  son analyse (`TourAnalysis`) en direct.
- Profil d'altitude repliable (`LiveShareProfile.vue`, seulement avec un itinéraire) : la page de
  navigation envoie le tracé en `[lng, lat, altitude]` (`routeForShare`, un point au moins tous les
  `max(50 m, total/900)`) ; km et D+ faits / restants par `liveProgress.ts`, qui rejoue la traînée
  sur le tracé (boucles, allers-retours).

## Soleil à venir et autonomie du téléphone (appli compagnon)

- **Bloc `sun_ahead`** : bande soleil / forêt / ombre / nuit sur les ~10 km devant. Calcul
  côté site (`computeSunExposure`, `RouteNavigation.vue`, `publishCompanionSunAhead`) sur une
  fenêtre de 25 km, départ = maintenant à l'allure du moment, refait toutes les 10 min ou 8 km ;
  poussé en message `sun_ahead` (`buildCompanionSunAhead`, runs `[distM, état]` depuis le départ
  du tracé + `totalM` pour situer la position avec `NavState.remainingM`). **Éteint tant que
  l'appli ne l'a pas demandé** (`setSunAhead(true)` au `ready`, seulement si le profil porte
  le bloc) : tuiles de relief et de forêt = coût réel. Pas de dédoublonnage côté pont : l'appli
  date le message à sa réception et le jette après 25 min.
- **Mesures `phone_autonomy` / `battery_margin`** : `BatteryStatusNotifier` suit la décharge du
  téléphone (paliers de pourcentage sur 30 min, ≥ 2 points perdus sur ≥ 4 min, remise à zéro en
  charge) et en tire `phoneEmptyAt` ; la marge = autonomie − temps restant jusqu'à l'arrivée
  (signée, fond rouge si négative). Les deux sont dans `DURATION_METRICS`.

## Vent le long d'un itinéraire

Mode de coloration `wind` du créateur (menu Affichage, exclusif avec pentes et soleil) :
face / côté / dos à l'heure de passage, départ partagé avec le soleil (`sunStore.departure`).
`windExposure.ts` échantillonne la prévision tous les ~15 km (`/api/route_wind` →
`RouteWindService`, Open-Meteo, ≤ 16 jours) ; `stores/windStore.ts` recalcule et compare
avec le sens inverse. Vent à 10 m du sol.

**Heure de départ** (`DepartureField.vue`, boutons ±3 h et « demain 9 h / 13 h ») : activer une
bande soleil / vent / météo du profil sans l'avoir réglée ouvre une dialogue ; la fermer vaut
confirmation (`sunStore.departureChosen`, remis à zéro à chaque nouvel itinéraire).

## Générateur de boucles

Menu du créateur → `RouteLoopPanel.vue` / `loopGenerator.ts` : trois points sur un cercle
ou une ellipse passant par le départ (72 formes ; avec « routes nouvelles », les points
glissent vers les blocs de ~600 m peu parcourus, `GET /api/explored_share`), les 14
meilleures routées par `routeLegs`, taille ajustée vers la distance visée,
allers-retours coupés (`trimSpurs`), puis points d'étape repris sur le tracé nettoyé.
Classement : distance, D+, recouvrement, routes nouvelles (`POST /api/explored_share` →
`ExploredShare`, connectés) et vent. Les poids du score sont estimés.
Sous les boucles, les itinéraires enregistrés qui répondent à la demande (`ownRoutes.ts`).

## Variantes de tronçon

Menu du créateur ou profil d'altitude → `RouteAlternativesDialog.vue`, à tout moment : on y
choisit départ et arrivée (aimantés au tracé s'il y en a un, libres sinon ; une sélection du
profil les préremplit et lance la recherche). Sans tracé, la première proposition sert d'axe aux
blocages et la variante retenue devient l'itinéraire.

## Voyages de plusieurs jours

Un itinéraire avec des **jalons** est un voyage. Le jalon est la clé `stage`
(`{key, date?, time?, title?}`) du point d'étape où un jour **commence** (le point 0 porte le
jour 1) : il suit le point (déplacement, annuler, brouillon). Logique pure : `trip.ts`.

- **Un seul tracé.** Les jours sont des itinéraires enfants (`routes.parent_id`, `stage_*`)
  dérivés du master par `TripSync` : `split` après un enregistrement du master (le front envoie
  `stage_cuts`, index de géométrie des jalons), `merge` après celui d'un jour. Ne jamais écrire
  un enfant sans passer par là. `stage_key` garde l'id et le `share_token` d'un jour.
- GPX, FIT, navigation, partage et hors-ligne marchent par jour sans code propre. Les listes
  ne montrent que `Route.top_level` (les jours sont dans `days`).
- Vue d'un jour : sport, profil, vitesse ceux du voyage ; extrémités partagées verrouillées
  (`routeStore.lockEnds`, qui annule toute retouche des points les déplaçant ; 422 côté serveur).
- `base_updated_at` (409) empêche un onglet périmé d'écraser le master ou un jour.
- Jour daté = une `PlannedRide` ; la déplacer dans le planning change la date du jour.
- `routeStore.passageSeconds` repart à l'heure de chaque jour (soleil, vent, météo, feuille de
  route) ; `estimatedSeconds` reste le temps roulé, `spanSeconds` va jusqu'à l'arrivée.
- La page de partage (`/routes/:token`) d'un voyage a un tableau des jours (`_route_summary_days.html.erb`) : nom,
  date, voir, GPX, FIT (`SharedRouteFitButton.vue`, sans ravitaillement) et navigation, chaque jour par son
  propre jeton. Les dates y sont **publiées** (choix voulu) ; le JSON partagé (`/api/routes/shared/:token`)
  continue de les retirer.
- Profil d'altitude du master : jalons, étiquette (km, D+) et teinte un jour sur deux (`daySpans`,
  `RouteBuilderChart.vue`), masquables (réglage d'appareil `routeChartDays`). Clic sur une étiquette : ouvre le jour, ou
  sélectionne son tronçon tant qu'il n'est pas enregistré.
- UI : `TripDialog.vue` (calendrier, découpage à temps égal), arborescence dans `RoutesList.vue`.

## Base de données

PostgreSQL. Credentials par défaut en dev : `postgres/postgres` sur `localhost:5432`, base `sports_scope_development`.

`config/database.yml` déclare deux connexions par environnement : `primary` (l'app) et
`osm` (les POI importés, `database_tasks: false` — hors migrations et hors `db/schema.rb`).

## Accès à la production

SSH : `ajaquet@ssh.logicraft.ch`. Le nom `jaroost-server`, valeur par défaut des scripts
(`bin/deploy`, `script/push-apk.sh`, `script/pull-prod-db.sh`), ne se résout pas partout :
surcharger alors `DEPLOY_HOST` / `PROD_SSH`. Base : conteneur `sports-scope-db-1`,
`sports_scope_production` (app) et `osm_pois_production` (POI). Pour un diagnostic, lecture seule
(`PGOPTIONS="-c default_transaction_read_only=on"`).

## Linting / CI

```bash
bin/ci          # lance la suite CI complète
bin/brakeman    # sécurité Rails
```

Tests visuels du créateur et de l’analyse d’activité (PC + téléphone) : `e2e/` (Playwright + harnais Vite sans Rails),
`cd e2e && npm test` ; `npm run update` après un changement visuel voulu. Voir `e2e/README.md`.
Hors `bin/ci` (lent, 2 à 3 min en entier avec 6 workers).

Pas de RuboCop : la gem a été retirée du projet (elle faisait planter les conteneurs de
debug RubyMine). Ne pas la réintroduire ni recréer de `.rubocop.yml`.

## Diffusion de l'app compagnon Android

L'APK de l'app compagnon (dépôt voisin `~/dev/sports-scope-companion`) est distribué
par le site, hors Play Store. Trois actions dans `CompanionController`, dont le
partage des rôles est le point à comprendre :

| Route | Accès | Pourquoi |
|---|---|---|
| `/companion` | connectés | l'app ne sert à rien sans compte (itinéraires, seuils, POI passent tous par la session) |
| `/companion/download` | connectés | c'est le fichier lui-même ; un APK en accès libre finit indexé |
| `/api/companion_version` | **public** | l'app n'a aucun cookie côté Dart et ne lit ici qu'un numéro de version |
| `/api/companion_settings` | connectés | les profils de sortie ; données de compte, donc authentifié (voir plus bas). Le `?grid=328x598` qu'y ajoute l'appli est la taille de sa grille — retenue au passage |
| `/companion/dashboard` | connectés | l'éditeur de ces profils |

Cet endpoint public **coupe explicitement la session**
(`request.session_options[:skip]`) : `set_locale` écrit dans la session à chaque
requête, ce qui poserait un `Set-Cookie` sur une réponse marquée `cache-control:
public` — un cache partagé garderait alors le cookie d'un visiteur pour le suivant.

Le binaire **n'est ni dans l'image ni dans `public/`** :

- l'image se build depuis ce dépôt et l'APK sort de l'autre — ce serait ~19 Mo par
  couche et un redéploiement du site pour livrer une version de l'app ;
- `public/` reçoit un an d'expiration (`config.public_file_server.headers`), le même
  piège que corrige déjà `service_worker_cache.rb`.

Il vit donc dans le volume `companion_apk` (monté sur `/app/storage/companion`), avec
un `manifest.json` que lit `CompanionRelease`. On publie sans redéployer :

```bash
script/push-apk.sh   # lit l'APK du dépôt voisin, vérifie signature et paquet, dépose
```

Le script lit `versionCode`/`versionName` **dans l'APK** et pas dans le `pubspec` du
dépôt voisin : c'est le fichier publié qui fait foi, et le versionCode est ce qui
déclenche la mise à jour côté app.

## Les profils de sortie de l'app compagnon

`CompanionSettings` décrit **ce que le téléphone affiche en roulant** : les pages du
tableau de bord dans l'ordre, leur contenu, les jeux de valeurs du bandeau, les
capteurs utilisés, les réglages radar. Un document JSON par utilisateur
(`users.companion_settings`), édité par l'îlot `CompanionDashboard`, lu par
l'application une fois par lancement et à chaque connexion.

Un document et pas une table par profil : l'appli récupère le tout en une requête et
le met en cache sur le téléphone, et l'éditeur édite le tout. Une table ferait payer
des jointures pour reconstituer à chaque fois la même chose.

**Le contrat est partagé avec le dépôt voisin.** Les clés de composants (`metric`,
`zones`, …), de modes (`big`, `bar_only`, …) et de mesures (`speed`, `power_np`, …)
sont celles de `lib/dashboard/` côté Dart. Y toucher demande de modifier les deux
dépôts.

### Une page derrière le menu, ou dans le défilement

Une page porte un booléen `menu`. Absent, elle reste dans le défilement ; vrai, elle
sort du `PageView` et se retrouve **dans le menu ⋮ de l'appli**, d'où elle s'ouvre
par-dessus tout le reste.

C'est ce qui rend composable une page qu'on ne lit **pas** en roulant — un bilan,
des répartitions, ce qu'on consulte à l'arrêt — sans la mettre à un glissé de la
carte, où elle passerait sous les yeux à chaque changement de page.

Trois choses à ne pas défaire :

- **Absent vaut « dans le défilement », des deux côtés.** Un document plus ancien
  que l'appli garde ses pages là où elles étaient ; une appli plus ancienne que le
  document ignore la clé et les montre toutes. L'erreur va donc toujours vers
  « visible », jamais vers « introuvable » — le seul sens acceptable pour une page
  qu'on a composée exprès.
- **Il faut au défilement une page qui ne soit pas la carte.** C'est l'en-tête
  d'une page de données qui porte le menu ; la carte n'en dessine pas. Deux
  façons de se retrouver sans rien, donc — tout ranger derrière le menu, ou ne
  laisser que la carte — et la seconde est la sournoise : le défilement existe,
  mais ce qu'on a rangé n'est atteignable par aucun geste. Dans les deux cas la
  première page rangée reprend sa place (`keep_one_swipeable` côté site,
  `RidePreset.ridePages` côté Dart, un test de chaque côté). L'éditeur éteint le
  bouton avant d'en arriver là (`canHideBehindMenu`), comme il borne déjà les
  étendues de cellules.
- **La carte ne s'y range jamais.** Le WebView est peint au fond de la pile pour
  toute la sortie, ce n'est pas une page qu'on ouvre et qu'on referme. Et
  `RidePreset.mapPageIndex` indexe **le défilement** et non `pages` : c'est ce que
  manipulent le `PageView`, le numéro de page annoncé (`RidePageFlash`) et le
  retour automatique.

La page ouverte vit **dans la pile de la coquille**, pas dans une route poussée :
le bandeau, les jauges du radar, le cadre d'alerte et les mètres de l'encoche
appartiennent à `RideShellPage`, et une route par-dessus les emporterait tous — on
consulte un bilan *pendant* une sortie, une voiture qui remonte doit s'y voir comme
ailleurs. Une alerte referme d'ailleurs la page (`_setMenuPage(null)` dans
`_decideReturn`) **avant** que la politique ne décide : elle juge sur `currentPage`,
et un bilan ouvert par-dessus la carte se serait lu « il y est déjà, rien à faire ».

### La carte dans une case de grille

Un bloc `map` (`BLOCKS["map"]`, sans mode) pose la carte dans une case d'une page
`grid` du défilement, à côté d'autres composants — alternative à la page `map`
plein écran. **Au plus une carte par profil, page ou case confondues** (première
dans l'ordre du document gagne : `sanitize_pages` + `place_cells(allow_map:)`,
`RidePreset._pages` côté Dart) ; jamais dans une liste ni une page de tours ; une
grille qui la porte ne va ni derrière le menu ni sous l'économie de données.
`pageHostsMap` (TS) / `RidePageSpec.hostsMap` (Dart) remplacent `kind === 'map'`
partout où l'on cherche « la page de la carte ».

Le WebView reste unique et monté au fond de la pile : la case est un **trou**
(`lib/ride/widgets/map_hole.dart`, dépôt voisin). `MapHoleFrame` peint le fond de
la page sauf sur la case, `MapHole` mesure la case par rapport au cadre de la page
et la remonte à la coquille, qui **redimensionne** le WebView sur ce rectangle
(`_webPositioned`), laisse passer les touches du trou (`MapHoleHitThrough`),
pousse des zones obstruées nulles, retire boussole et bandes de bord, et pose un
voile noir sur le reste de la page pendant la veille (tap = `requestWake`). Le
rectangle est gardé quand le `PageView` démonte la page, pour ne pas
redimensionner le WebView à chaque aller-retour.

### Disposition paysage d'une page

Une page `grid`, `list` ou `laps` peut porter `landscape` : le seul **contenu** en paysage
(`rows`/`cols`/`cells`/`dividers`, ou `cols`/`blocks` ; `layout` pour les tours). Absente, le
portrait sert dans les deux sens. Titre, menu, clé, bandeau et encoche sont communs.

- `sanitize_landscape` (Rails) répète `kind` dedans pour que l'éditeur la manipule comme une
  page (`viewOf`, onglets Portrait / Paysage) ; Dart le déduit de la page (`RidePageSpec.landscape`,
  `layoutFor`).
- **La carte suit le portrait** : la page qui la porte doit la porter en paysage (sinon la
  disposition est ignorée), aucune autre ne peut l'y gagner (`_landscapeFor` côté Dart).
- Un chrono ou un minuteur recopié garde son `id`, donc son état quand on tourne.
- `companion_viewport["landscape"]` : grille mesurée en paysage (`grid_land=`, reconnue côté appli
  à sa forme plus large que haute).

### Commandes de la carte (zoom, déplacement, recentrer)

Sept jetons (`CompanionSettings::MAP_COMMANDS` : `map_zoom_in`, `map_zoom_out`,
`map_pan_up|down|left|right`, `map_recenter`) sont dans **les deux** catalogues
`BUTTON_ACTIONS` (touches de télécommande, D-Fly Di2) et `BAND_ACTIONS` (cases du
bandeau et de l'encoche). Côté Dart ils ne forment qu'un enum, `MapCommand`
(`ride_preset.dart`), porté par `MapCommandAction` et `BandMapSlot`. Le pas passe par
le pont (`zoomMap` / `panMap` / `recenterMap`, `companionBridge.ts`) puis
`registerMapCameraHandlers` dans `RouteNavigation.vue`. Un mouvement programmatique
n'a pas d'`originalEvent` : le handler détache lui-même la caméra (`following=false`)
et, pour le zoom, met aussi `camZoom` à jour — sinon la boucle de suivi l'annulerait.

### Contrôle de la carte (gants d'hiver)

`map_controls` (`sanitize_map_controls`, `MapControlsSettings` côté Dart, section
« Contrôle de la carte » de l'éditeur) règle trois gestes de la carte de navigation :
`pan` (`two_fingers` | `one_finger`), `sleep` (`hold` | `double_tap` | `both`),
`auto_recenter_s` (0, 10, 15, 30, 60). **Absent = comportement d'avant** (deux doigts,
appui long, pas de recentrage), et seuls les écarts au défaut sont écrits. L'appli le
rejoue à chaque `ready` (`setMapControls`, `companionBridge.ts` → ref `mapControls`) ;
un navigateur ordinaire ne le voit jamais.

- **Un doigt** : `map.cooperativeGestures.disable()` côté site ; côté appli
  `MapSwipeZone` se retire (le glissé du milieu appartient à la carte) et les bandes
  `MapEdgeHandle` passent de 22 à 44 pt — seul chemin tactile vers la page d'à côté.
  Les touches `next_page`/`previous_page` restent l'alternative sans toucher l'écran.
- **Double tap** : compté dans `onSleepZoneTap`, donc seulement sur des taps qui ne
  sont tombés sur rien (pas de bulle ouverte ou refermée) ; 400 ms / 48 px.
- **Recentrage** : minuteur réarmé à la fin de chaque geste manuel
  (`armAutoRecenter`), reporté tant qu'une édition, un point d'étape, un parcours de
  POI, une bulle de coordonnées ou le tiroir sont ouverts. L'entrée en veille recentre
  aussitôt une carte décalée (`recenterForSleep`, en `jumpTo` : l'`easeTo` de `recenter()`
  relancerait la boucle d'animation en pleine veille), pour que le réveil montre la
  position. Sauf en édition ou pendant la pose d'un point d'étape.

### Sets de commandes (télécommande, Di2)

Un profil peut porter plusieurs jeux de réactions aux touches : `button_sets`
(`MAX_BUTTON_SETS` = 6), chacun `{key, name, icon?, color?, buttons}` où `buttons`
a la forme historique (canaux Di2 + `REMOTE_KEYS`). L'ordre du tableau est l'ordre de
rotation du jeton `next_button_set`, présent dans **les deux** catalogues
`BUTTON_ACTIONS` (touche) et `BAND_ACTIONS` (case de bandeau/encoche). Côté appli,
la case prend l'icône et la couleur du set en cours (`ButtonSetControl`) et un
toast annonce le set choisi (`ButtonSetToast`) ; le set en cours n'est pas persisté
(le premier à chaque sortie).

- **`buttons` reste émis**, en miroir du premier set (`sanitize_preset`) : une appli
  plus ancienne ignore `button_sets` et garde un comportement cohérent. Sans
  `button_sets`, rien ne change (un set implicite, `next_button_set` sans effet).
- L'éditeur (`CompanionDashboard.vue`) édite les touches du **set actif** ; ajouter le
  premier set y recueille les touches déjà réglées.
- La session média de la télécommande est prise si **un** set au moins assigne une
  touche (pas seulement le set en cours), sinon changer de set en roulant ne
  captait plus rien.

### Commande vocale

Le jeton `voice_command`, dans **les deux** catalogues (`BUTTON_ACTIONS`, `BAND_ACTIONS`),
ouvre le micro pour une phrase libre (`VoiceCommandAction` / `BandAction.voiceCommand`,
`RideShellPage._voiceCommand`, dépôt voisin). Le texte est réduit à une commande par
`parseVoiceCommand` (`lib/ride/voice_command.dart`) : naviguer vers un lieu (amorce
**exigée**, « navigue vers… », puis la même recherche et confirmation que « Aller à… »
du menu ; amorces « cherche », « trouve-moi » comprises), afficher une page par son titre (un titre dit seul suffit), veille, page
suivante / précédente, marquer un tour (série `default`), minuteur (« minuteur de 5 minutes »,
« combien sur le minuteur », « arrête le minuteur » — `parseTimerCommand`). Pas de mot d'éveil : un micro
ouvert en continu coûterait de la batterie et serait mis en échec par le vent. Un second
appui pendant l'échange l'annule.

La recherche du lieu est faite par le site (`voiceFindPlace`). `poiIntent` (`nearestPoi.ts`)
y reconnaît d'abord une **catégorie de POI en tête** (ou une enseigne : Migros, Coop…, cherchée
dans le nom des supermarchés ; Shell, Agrola, Coop Pronto… dans celui des stations-service) : seule ou suivie d'une proximité (« la boulangerie », « le
restaurant proche ») → la plus proche de la position ; suivie de « de / à / près de <localité> »
(« la gare d'Auvernier ») → la plus proche de cette localité, géocodée par Nominatim, avec
repli sur la recherche par nom de toute la phrase si rien n'est trouvé. Cols et points de vue
n'ont pas cette seconde lecture (« col de la Forclaz » est un nom). Le reste part à Nominatim.

Le minuteur vocal vise le **premier composant `timer` du profil** (ordre du document,
pages du menu comprises) ; sans composant, un minuteur propre à la coquille
(`StopwatchRegistry.voiceTimer`, cloche, pastille `VoiceTimerPill` en haut à droite :
tap = acquitter, appui long = arrêter) — jamais de refus faute de composant. Une durée
dite ne vaut qu'une fois (`TimerController.startFor`) : la remise à zéro rend celle du
profil. Un minuteur qui tourne ou en pause n'est jamais écrasé par une nouvelle durée.

L'éditeur affiche un aide-mémoire de toutes ces phrases (section « Commandes vocales »,
`VOICE_GROUPS` dans `CompanionDashboard.vue`, libellés `companion.settings.voice_items.*`) :
**recopié à la main**, il ne lit rien de l'appli — l'étendre quand `parseVoiceCommand`
apprend une phrase. Il prévient si aucune touche ni case du profil ne porte `voice_command`.

### Colonnes d'une page qui défile

Une page `list` — ou une page `laps` en liste défilante, la même disposition
une fois le tour choisi (`sanitize_lap_blocks`, `LapBlocksLayout` côté Dart)
— peut se répartir en 1 à 4 colonnes (`Page.cols`, `MAX_LIST_COLS`) plutôt
qu'une seule pile pleine largeur. Contrairement à une grille, une colonne n'a
pas de hauteur à tenir : elle empile ses blocs dans l'ordre du document et
peut déborder, c'est toute la page qui défile alors d'un bloc, colonnes
comprises.

**Pas de position absolue par bloc.** Un premier réglage donnait à chaque
bloc une colonne cible (`col: 0..cols-1`) — lourd à composer : la plupart des
blocs devaient juste suivre le précédent, et choisir un index pour chacun
revenait à répondre à une question qui ne se posait presque jamais. Un bloc
reste donc par défaut dans la colonne de celui qui le précède (première
colonne pour le tout premier), et ne porte une clé que sur les points de
rupture (`place_list_blocks` côté Rails, `listSegmentsOf` — `lib/dashboard/
list_layout.dart` — côté Dart, doivent s'accorder sur où elles tombent) :

- `new_column` passe à la colonne suivante, avec retour à la première après
  la dernière ;
- `full_width` occupe toute la largeur, clôt le groupe de colonnes en cours
  et fait repartir la suite en première colonne — le composant qui « fusionne
  sur toutes les colonnes ».

Les deux sont incompatibles (`full_width` l'emporte) et sans effet sur une
page à une seule colonne — dans les deux cas la clé est alors simplement
omise plutôt qu'écrite sans effet, des deux côtés (`fitListBlocks` côté TS
fait le même ménage quand `cols` retombe à 1 dans l'éditeur).

Ces clés sont **fusionnées dans le bloc lui-même** plutôt que dans une
enveloppe à part comme `Cell` (`{row, col, row_span, col_span, block}`) :
une entrée reste le bloc, avec une clé de plus. Un document d'avant ce
réglage porte encore l'ancien `col` par bloc : ni `sanitize_block` (Rails)
ni `DashboardBlock.parse` (Dart) ne le connaissent, il disparaît donc comme
n'importe quelle clé inconnue et tous ses blocs retombent en première
colonne, dans l'ordre où ils étaient déjà — dégradé (l'arrangement en
colonnes se perd), jamais un bloc effacé.

Le rendu (`DashboardListBody`, partagé entre `DashboardPage` et
`LapListPage`, dépôt voisin) traverse les blocs une fois pour les regrouper
en tronçons — un groupe de colonnes classique, ou un bloc `full_width` seul
sur sa ligne — puis dessine chaque tronçon.

### Pourquoi un assainisseur ici alors que l'appli en a déjà un

L'application ne fait jamais confiance à ce document : elle ignore les clés
inconnues, retombe sur son tableau de bord intégré si rien n'est exploitable, et
garantit elle-même ce que le format ne peut pas dire — au plus une carte, quatre
cases de bandeau, pas de cellules qui se recouvrent. C'est ce qui permet de servir
un profil un peu en avance sur la version installée.

Mais elle le fait **en silence, et sur la route**. Si l'éditeur laissait composer une
cinquième case ou deux cartes, l'utilisateur verrait à l'écran quelque chose que son
téléphone jetterait sans un mot. D'où `CompanionSettings.sanitize`, qui applique les
mêmes règles là où elles peuvent encore se voir — et un `PATCH` qui **rend le document
assaini**, sur lequel l'éditeur se réaligne. Ce qu'on voit après « Enregistrer » est
exactement ce que l'appli recevra.

La règle qui gouverne tout : **le serveur peut être plus indulgent que l'application,
jamais moins.** Ce qui sort de `sanitize` doit être accepté *en entier* par le
décodeur Dart, sans qu'il ait à retirer quoi que ce soit. D'où deux écarts assumés,
tous deux dans le sens indulgent : une clé manquante est *fabriquée* plutôt que de
faire perdre le profil, une clé en double est *suffixée* plutôt que de faire
disparaître le profil qu'on vient de dupliquer.

Le même raisonnement vaut côté front : `companionSettings.ts` borne l'étendue d'une
cellule à la place réellement libre (`maxSpan`) au lieu de laisser l'assainisseur
retirer le recouvrement après coup — sinon la cellule voisine disparaîtrait à
l'enregistrement.

### Choisir un composant : des vignettes, pas des listes

Le contenu d'une page se choisit dans une dialogue (`CompanionBlockPicker`) où
**chaque façon de dessiner a sa vignette** (`CompanionBlockPreview`), et les composants
déjà posés sont dessinés là où ils sont — dans les cases de la grille comme dans les
lignes d'une page qui défile. Trois listes déroulantes (genre, mesure, mode)
demandaient de se figurer ce que « Jauge », « Aplat de zone » ou « Barre seule »
veulent dire, et la réponse n'arrivait qu'en pleine sortie, sur le seul écran qu'on ne
peut plus modifier.

Une vignette par couple **genre × mode** et non par genre : c'est le mode qui décide du
dessin. Le paramètre que le genre réclame — la mesure, la source — se règle en tête de
son groupe et redessine ses vignettes aussitôt : on choisit *sa* mesure dessinée. Un
tap sélectionne la vignette et ouvre ses seuls réglages dans un panneau (à droite, sous
la galerie sur téléphone, explications repliées sous « Aide ») ; « OK » pose le
composant, un double-tap le pose directement.

La vignette d'une case de grille est **à la taille de cette case**, pas à celle de la
tuile qui la porte : une case de six colonnes fait 48 × 93 px sur le téléphone, et
étalée sur 11 rem elle promettait la place d'un chiffre confortable là où il n'y en a
pas. C'est le texte qui fixe l'échelle (`TILE_FONT`) et la boîte qui suit, si bien
qu'une petite case se dessine dans un timbre. Mettre chaque case à la taille de la
tuile aurait **inversé le repère** — la grande case, réduite pour tenir, aurait montré
un texte plus petit que la petite case agrandie. Le rapport à la tuile ne revient qu'en
plafond, pour les grilles si grossières qu'une case n'y tiendrait plus.

Trois choses à ne pas défaire :

- **La vignette est un fac-similé, pas un rendu partagé.** Le tableau de bord est écrit
  en Flutter (`lib/ride/blocks/` du dépôt voisin), il n'y a rien à réutiliser ici : le
  fond des cartes, la palette des zones et les libellés en dur y sont **recopiés à la
  main**, et doivent suivre quand le dépôt voisin les change.
- **Elle ne promet que ce que l'appli dessinera.** Une jauge n'existe que pour une
  mesure qui a des zones — sans plage, `MetricView` retombe sur le chiffre plein cadre,
  et la vignette fait de même. Les unités, elles, **ne sont pas traduites** : ce sont
  celles que le téléphone écrira, or l'appli est en français et ne connaît que le
  métrique.
- **La grille de l'éditeur garde les proportions de l'écran du téléphone** (largeur
  bornée, hauteur fixe, lignes en `1fr`). Étalée sur la largeur de la page, une grille
  de 2 × 2 donnait des cases en bandeau là où le cycliste en aura des carrés debout : on
  composait pour une mise en page qui n'existe nulle part. Les proportions sont
  exactement celles de `PHONE_GRID` (`companionSettings.ts`) : un seul facteur d'échelle
  vaut alors pour toutes les grilles, ce dont dépend `--cbp-em`.

### Le mode est un ordre, pas un plafond

Un profil décrit sa grille en lignes et en colonnes, jamais en pixels — c'est le
téléphone qui sait ce que ça fait (328 × 598 px logiques sur un écran ordinaire,
donc 48 × 93 par case en 6 × 6). Les composants écrits à taille fixe réclamaient
leur hauteur quelle que soit la case et **débordaient sur la voisine**, en
roulant.

Une première réponse retirait des éléments selon la taille — la légende cède la
place à sa barre, l'icône puis l'unité disparaissent — mais ça voulait dire
composer un mode sur le site sans savoir si le téléphone le dessinerait vraiment :
« Aplat de zone » choisi dans l'éditeur pouvait perdre son icône, sans un mot,
sur une case trop petite. Le mode qu'on choisit doit être celui qu'on obtient.

`BlockSurface` (`lib/ride/blocks/block_card.dart`, dépôt voisin) construit donc
**tout ce que le mode demande**, à une taille naturelle et fixe, puis
`ScaleToFit` réduit la carte entière — jamais un élément retiré, jamais un
agrandissement au-delà de la taille naturelle (une case généreuse resterait sinon
incohérente avec ses voisines). C'est le mécanisme qui existait déjà pour le
grand chiffre et la jauge radar (`FittedBox`), généralisé à toute carte : plus
aucun composant ne choisit quoi montrer selon la case, il choisit seulement à
quelle échelle.

Côté site, `companionSettings.ts` n'a donc plus de table de seuils à garder
synchronisée avec le dépôt voisin — `blockShape` ne dépend plus que du mode.
`previewScale` en est le pendant visuel : un rapport continu entre la case
réelle et une taille de référence, plafonné à 1, qui pose la `font-size` de
l'aperçu (`--cbp-em`, `tileStyle`) exactement comme `ScaleToFit` calculerait la
sienne. Une seule référence pour tous les genres, là où l'appli en détaille une
par genre : moins précis, mais assumé — l'aperçu est un fac-similé, pas un rendu
partagé, et l'approximation ne peut plus faire promettre un élément que le
téléphone retirerait, puisque plus rien n'est retiré.

`test/dashboard_overflow_test.dart` (dépôt voisin) monte les pires grilles
composables : un débordement y fait échouer le test, `flutter_test` remontant le
« RenderFlex overflowed » comme une erreur — ce que `ScaleToFit` doit justement
empêcher, quelle que soit la case.

### C'est le téléphone qui dit sa taille

`previewScale` compare des pixels, l'éditeur compose en lignes et en colonnes :
il lui faut donc savoir ce que ça fait sur l'écran. Il le **demandait** — un
téléphone de référence de 328 × 598 — jusqu'à ce que l'appli l'annonce.

Ce qui remonte est la grille et **non l'écran** : le rectangle que reçoit
vraiment `DashboardPage._grid`, barre système, en-tête et bandeau déjà retirés.
Le recalculer côté site depuis une taille d'écran dupliquerait cette mise en page
en un second endroit, qui dériverait au premier réglage changé — et une mesure
fausse vaut moins qu'une mesure absente, parce que le site la croirait.

Le chemin : `DashboardPage` mesure (`onGridMeasured`) → `CompanionSettingsStore`
la garde avec les profils → elle part en query sur la requête que l'appli faisait
déjà (`GET /api/companion_settings?grid=328x598`) → `users.companion_viewport`.
Un GET qui écrit, oui : imposer une seconde requête coûterait un WebView hors
écran de plus — une seconde d'attente à l'accueil — pour une information que le
site ne lit qu'en ouvrant l'éditeur.

`null` tant que rien n'a été mesuré, et c'est **exactement la distinction dont
l'éditeur a besoin** : la phrase sous la grille dit alors « à l'échelle d'un
téléphone ordinaire » (`scale_assumed`) plutôt que de prétendre connaître celui
de l'utilisateur (`scale_measured`). La valeur de repli est écrite des deux
côtés — `CompanionViewport::DEFAULT` et `PHONE_GRID` — et un test la compare.

### Le budget de charge : le seul composant que le site calcule

Le composant `training_budget` ne lit aucun capteur. Il répond à la question à
laquelle aucun capteur ne répond — *je continue ou je rentre ?* — et pour ça il
faut la charge des six dernières semaines, l'objectif d'entraînement et la cible
de la semaine. Deux modes : `day` (fait + sortie en cours / cible, plafond de
fatigue, fraîcheur, risque) et `week` (cible, fait, prévu, reste).

Le calcul **reste dans `useTrainingPlan.ts`**, celui qui alimente déjà la page
Performances, et la page de navigation le pousse par le pont
(`pushTrainingBudget`, `companionBridge.ts`, message `training_budget`) —
exactement comme elle pousse déjà `/api/rider_profile`. Le refaire en Ruby pour
servir l'appli donnerait deux plafonds pour un athlète, et le second à se tromper
serait celui qu'on lit en roulant.

Le TSS de la sortie **en cours** n'y est pas : elle n'est téléversée nulle part,
c'est le téléphone qui l'ajoute (`rideTss`, dépôt voisin), avec la même cascade
que `TrainingLoad.activity_tss` — puissance, puis cardio, puis l'intensité par
défaut du vélo.

Ce qui rend tout ça possible : **l'objectif d'entraînement est un réglage de
compte** (`preferences.training`), plus une clé de `localStorage`. C'est lui qui
fixe le plancher de fatigue, donc le plafond ; deux stockages locaux donneraient
deux plafonds, et celui de l'appli — qui lit le site depuis le WebView de
l'appareil — n'aurait jamais vu l'objectif choisi sur l'ordinateur. La reprise de
l'ancienne clé se fait une fois, au premier chargement, et seulement si le compte
est encore sur ses valeurs d'usine (`legacyPlan` / `initialPlan`).

### Le piège du PATCH

`sanitize` rend les profils par défaut quand il ne trouve rien d'exploitable. C'est
juste pour **afficher** et catastrophique pour **écrire** : un corps mal formé
remplacerait des profils composés à la main par ceux d'usine. `update` refuse donc
tout corps qui n'est pas un objet JSON (400) plutôt que d'écrire. Un corps carrément
illisible, lui, n'atteint jamais le contrôleur — le middleware de Rails répond 400
avant.

Le corps est lu par `request.raw_post` et non par `params` : le document est
profondément imbriqué et de forme libre, et le faire traverser
`ActionController::Parameters` demanderait un `to_unsafe_h` à chaque étage. C'est
sans risque parce que **l'assainisseur est la liste blanche** — il ne recopie rien, il
reconstruit à partir des seules clés qu'il connaît.

⚠️ `WellKnownController` (assetlinks) ne publie **qu'un seul** paquet, celui du TWA.
Activer l'App Link vérifié de l'app compagnon (`ch.logicraft.sports.companion`)
demande de le faire porter deux couples paquet/empreintes.

## Créateur : découpage et brouillon

- `RouteBuilder.vue` / `RouteBuilderMap.vue` : la logique par sujet vit dans `composables/useBuilder*.ts`
  et `useRoute{Alternatives,ImageExport,Share,Draft}.ts`. Ils reçoivent leurs dépendances en objet `ctx` ;
  une variable `let` du composant y passe par accesseur (`get`/`set`), jamais par copie.
- **Lieux le long du tracé** (`placeLayer.ts`) : couche `symbol` MapLibre et non marqueurs HTML (des centaines
  de lieux faisaient ramer la carte). Pastilles dessinées sur canvas, à garder alignées sur `.place-marker`
  (`styles/placePopup.css`, encore utilisé par la navigation et les POI enregistrés).
- **Brouillon** (`routeDraft.ts`, `useRouteDraft.ts`) : l'itinéraire non enregistré est gardé dans le
  `localStorage`, par compte (`meta[name="user-id"]`) et par itinéraire, 30 jours, et proposé à la
  réouverture. Rien en impersonation ni sur un lien partagé.

## Créateur : préparer la sortie

Groupe « Préparer la sortie » du menu (fenêtres `BuilderDialog.vue`).

- **Quand partir ?** (`departureWindows.ts`) : créneaux sur 7 jours notés 0-100 (vent de face, pluie,
  orage, nuit, température ; poids estimés), tracé réduit à 400 sommets. `RouteWindController::MAX_DAYS`
  (8) doit couvrir cette fenêtre.
- **Train** (`transit.ts`) : transport.opendata.ch appelé par le navigateur ; l'arrêt de départ de
  l'utilisateur reste dans le `localStorage`.
- **Étapes** (`stages.ts`) : 2 à 7 étapes à temps égal, bornes ajustables, un GPX par étape.
- **Fermetures temporaires** (`trailClosures.ts`) : couches `ch.astra.*-sperrungen_umleitungen` de
  geo.admin, seuls les `closed_way` (les `detour` sont des contournements). Fondues avec les saisonnières
  dans `closureStore` (niveau `temporary`), sans filtre de date.
- **Affichage rapide** (`viewPresets.ts`) : « Préparer » et « Jour J ».

## Créateur : annuler, temps estimé, revêtements

- **Annuler / rétablir** (`stores/routeHistory.ts`) : instantanés des données éditées (points,
  repères, noms de cols, demi-tours assumés, sport, profil), pas du tracé. Rien n'est mémorisé
  tant qu'un pointeur est enfoncé (un glisser = une étape). Une retouche **automatique** de ces
  données doit appeler `routeHistory.amend(champ)`, sinon elle devient une étape à annuler et
  efface le « rétablir ».
- **Temps estimé** : pente comprise, calibrée sur les sorties (`SpeedModel`, `/api/speed_model`).
  `speed_model.rb` et `speedModel.ts` sont des miroirs. La vitesse réglée reste celle d'une
  sortie habituelle (`typical`). Créateur, soleil et vent lisent `routeStore.passageSeconds` ;
  les listes appliquent `duration_factor` (servi par Rails) à distance ÷ vitesse. La navigation
  garde sa vitesse GPS.
- **Revêtements** (`surfaces.ts`, `stores/surfaceStore.ts`) : tags OSM des `messages` BRouter,
  rattachés au tracé par proximité ; lignes droites et chemins swisstopo = « inconnu ». Barre des
  parts dans les statistiques, et bande par kilomètre au pied du profil d'altitude.

## Créateur : ravitaillement, voies, météo, fermetures, chaleur, FIT

- **Trous de ravitaillement** (`resupply.ts`, `stores/supplyStore.ts`, `RouteSupply.vue`, liseré orangé
  dans `RouteBuilderChart.vue`) : tronçons sans eau / commerce / restauration (`SUPPLY_TYPES`) à portée du
  tracé, seuil par sport. S'appuie sur les lieux recherchés **à l'enregistrement** (`placesStore`) :
  les catégories de ravitaillement sont toujours demandées, même coupées dans le profil, et
  `placesStore.loadedFor` (empreinte `geometrySignature`) invalide l'analyse quand le tracé change.
- **Type de voie et sérénité** : mode de coloration `way` + bande au pied du profil
  (`surfaceStore.wayBand`) ; `comfortOf` (`surfaces.ts`) = part à l'écart des routes (rues pour moitié),
  d'après la seule classe OSM.
- **Météo** : mode `weather` (`weatherExposure.ts`, `stores/weatherStore.ts`). Même prévision que le vent
  (`/api/route_wind` v2 : + température, pluie, code WMO ; requête partagée dans `windExposure.ts`).
- **Comparateur de variantes** (`RouteAlternativesDialog.vue`, `variantMetrics.ts`) : durée, revêtement,
  sérénité immédiats (tags BRouter gardés dans `RouteAlternative.classes`) ; routes nouvelles, vent de face
  et soleil arrivent par le réseau, un tracé après l'autre.
- **Fermetures saisonnières** : `deploy/osm-pois/closures_segments.py` (appelé par `ski.sh`, étape
  `closures` du périmètre `winter`) → table `road_closures` → `RoadClosure` → `/api/road_closures?bbox=`
  → `roadClosures.ts` (appariement géométrique, date = départ du menu Affichage) → `closureStore`.
  Seules les restrictions datées au mois sont retenues (`seasonal=summer|winter` et « winter » : dates
  estimées, `approx`). Aucune alerte pour les sports de neige. BRouter n'expose pas ces tags.
  Forcer : `docker compose exec poi-sync /ski.sh`.
- **Mes sorties** (`PersonalHeatmap`, `/api/heatmap`, `stores/heatmapStore.ts`) : comptage des cellules
  de `track_cells` du sport, mis en cache par `UserActivities.data_version`, agrégé selon l'emprise ;
  couche `heatmap` MapLibre sous le tracé, à partir du zoom 9.
- **Export FIT** (`fitCourse.ts`, menu Exporter) : parcours avec cols, ravitaillement à ≤ 150 m et virages
  (`voiceHints`, swisstopo compris), 200 points de course au plus, noms ≤ 15 octets (`routes.fit_cue.*`).

## Créateur : feuille de route, zones à éviter, plan d'effort

- **Feuille de route** (menu du créateur → `RouteRoadbookDialog.vue`, calcul pur `roadbook.ts`) : cols,
  ravitaillement à ≤ 150 m, trous, fermetures, lever / coucher du soleil et localités, au km et à l'heure
  de passage, avec la météo. Impression par le navigateur (PDF compris). Sur un lien partagé, pas de lieux
  (la recherche demande une session).
- **Zones à éviter** (`users.avoid_zones`, `AvoidZones`, `/api/avoid_zones`, `avoidZones.ts`) : disques passés
  à BRouter en `nogos`. **Tout nouvel appel à BRouter doit passer par `fetchBrouter`.** Ajout par clic droit /
  appui long sur la carte, liste dans le menu. BRouter répond 400 si un point de la requête est dans une
  zone (le point accroché à la voie compte) : `fetchBrouter` retire ces zones et réessaie. Ski, raquettes et ski de fond ne passent pas par BRouter. La vue partagée n'est pas recalculée ; rouvrir son
  propre itinéraire le recalcule, zones comprises.
- **Plan d'effort** (`climbPlan.ts`, `stores/climbPlanStore.ts`, vélo / VTT) : puissance et durée par col selon
  FTP, poids, durée de la sortie et effort choisi (réglage d'appareil). Repères d'intensité non calibrés.
  Affiché dans la liste des cols, la feuille de route et l'export FIT (point de course au pied du col).
