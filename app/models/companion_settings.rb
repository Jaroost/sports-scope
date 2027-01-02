# Les profils de sortie de l'application compagnon (dépôt voisin
# `sports-scope-companion`).
#
# Un profil décrit un tableau de bord : ses pages dans l'ordre, ce que chacune
# contient et comment, les jeux de valeurs du bandeau, les capteurs utilisés et les
# réglages radar / éclairage. Le cycliste en choisit un au départ — on sait sur quel
# vélo on monte au moment où l'on monte dessus.
#
# **Le contrat est partagé avec le dépôt voisin** : les clés de composants
# (`metric`, `zones`, …), de modes (`big`, `bar_only`, …) et de mesures (`speed`,
# `power_np`, …) sont celles de `lib/dashboard/` côté Dart. Y toucher demande de
# modifier les deux dépôts.
#
# Ce qui rend l'exercice tenable : **l'appli ne fait jamais confiance à ce
# document**. Elle ignore toute clé qu'elle ne connaît pas, retombe sur son tableau
# de bord intégré si rien n'est exploitable, et garantit elle-même ce que le format
# ne peut pas dire (au plus une carte, quatre cases de bandeau, pas de cellules qui
# se recouvrent). On peut donc servir un profil un peu en avance sur la version
# installée sans casser la sortie de personne.
module CompanionSettings
  module_function

  # La version du document. Sert à l'appli pour décider quoi faire d'un format
  # futur ; elle n'a encore jamais changé.
  VERSION = 1

  # ── Le catalogue ────────────────────────────────────────────────────────────
  #
  # Ce que l'éditeur a le droit de proposer, et ce que `sanitize` a le droit de
  # garder. **Une seule liste pour les deux** : un composant que l'éditeur
  # proposerait sans que l'assainisseur le connaisse disparaîtrait à
  # l'enregistrement, sous les yeux de l'utilisateur et sans un mot.
  #
  # Les libellés n'y sont pas : ils vivent dans `config/locales`, sous
  # `companion.settings.*`. Ce fichier ne décrit que le contrat.

  # Le premier mode de chaque liste est **le mode par défaut** — celui sur lequel
  # l'appli retombe quand elle n'en reconnaît pas un. Même ordre des deux côtés.
  #
  # `"metric"` n'a plus de modes : sa mise en page se compose librement dans une
  # grille (`layout`, voir `sanitize_metric_layout`) plutôt que de choisir parmi
  # quelques formes figées. Une liste vide donne une seule vignette dans l'éditeur
  # (`blockChoices`), comme `"lap_selector"` déjà plus bas.
  BLOCKS = {
    "metric" => [],
    "zones" => %w[bar bar_only legend],
    # Les mêmes répartitions/moyennes, mais du tour choisi sur une page `laps`
    # plutôt que de la sortie entière — mêmes modes, aucune table de plus à
    # tenir à jour. `lap_summary` est nouveau (durée, distance, D+, calories,
    # TSS *du tour*), `mark_lap` marque un tour d'une série (`series`, sur
    # n'importe quelle page, pas seulement une page `laps`).
    "lap_zones" => %w[bar bar_only legend],
    "lap_averages" => %w[cards list],
    "lap_summary" => %w[cards list],
    # La liste déroulante qui choisit le tour que les trois composants
    # au-dessus lisent. Plaçable comme eux plutôt qu'imposée en en-tête d'une
    # page `laps` : une page qui la porte tient tout entière dans ce qu'elle
    # déclare (`rows`/`cols`, ou sa liste), rien n'est caché à l'éditeur. Un
    # seul mode — rien à faire varier, contrairement à `mark_lap` qui a une
    # icône seule à proposer en cellule étroite.
    "lap_selector" => [],
    # Le tour en cours comparé au tour précédent de la série manuelle
    # (`default`) : écart de vitesse, de puissance et de cardio moyens.
    # Contrairement aux quatre blocs `lap_*` ci-dessus, il ne lit pas un tour
    # *sélectionné* — il prend toujours les deux derniers tours ouverts, où
    # qu'il soit posé (pas réservé à une page `laps`). Un seul mode : trois
    # lignes, rien à faire varier. Sans bouton « Marquer un tour » pour ouvrir
    # des tours, il affiche son état vide côté appli.
    "lap_delta" => [],
    "averages" => %w[cards list],
    "recording" => %w[full compact],
    "mark_lap" => %w[full compact],
    # Deux commandes sur l'itinéraire suivi, posables sur une page plutôt que
    # rangées dans le menu ⋮ : le même geste que « Choisir un autre itinéraire »
    # et « Retirer l'itinéraire », à portée de pouce. Rien à sanitizer au-delà du
    # mode : ce sont des boutons, pas des mesures.
    "change_route" => %w[full compact],
    "clear_route" => %w[full compact],
    # Choisir le fond de la carte de navigation : l'aperçu du fond actuel (la
    # tuile sous la position) et son nom, un tap ouvre le choix en vignettes —
    # le même que « Fond de carte » du menu ⋮. Sans état côté profil (le fond
    # est un réglage de compte, `navigation.default_style`) ; sans carte dans
    # le profil le bloc reste grisé. Rien à sanitizer au-delà du mode.
    "map_style" => %w[full compact],
    # Les deux boutons ci-dessus, combinés en un seul : c'est l'état de la
    # navigation qui décide côté appli lequel des deux gestes il pose — retirer
    # s'il y a déjà un tracé suivi, en choisir un sinon. Gardé à côté des deux
    # commandes séparées plutôt qu'à leur place : un profil déjà composé avec
    # `change_route`/`clear_route` ne doit rien perdre à l'enregistrement.
    "route" => %w[full compact],
    # Un seul bouton pour démarrer/changer un programme d'entraînement, ou le
    # détacher : c'est l'état de l'enregistrement qui décide côté appli lequel
    # des deux gestes il pose (`RideRecorder.activeWorkout`) — même principe
    # que `route` pour la navigation, mais sans les deux commandes séparées à
    # côté : rien n'existait avant ce bloc, pas de profil à qui ne rien faire
    # perdre. Posable même sans carte (le menu ⋮ propose déjà les deux gestes
    # sur home-trainer) et en case de bandeau/encoche (`BAND_ACTIONS`), pas
    # seulement sur une page. L'aperçu ne connaît pas l'état de la sortie à la
    # composition, même limite que `route` : il montre toujours le geste qui
    # démarre un programme.
    "toggle_workout" => %w[full compact],
    # Met la carte en veille depuis une page de données — voile noir et
    # rétroéclairage à 1 %, exactement comme un appui long sur la carte.
    # L'appli ramène le cycliste sur la carte puis demande la veille au
    # bridge (`sleepEnter`, companionBridge.ts) : même chemin que l'appui
    # long, `toggleScreenOffManual`. Rien à sanitizer au-delà du mode, même
    # raison que `recording`/`change_route` : un bouton, pas une mesure.
    "sleep" => %w[full compact],
    # Quitter la sortie et retrouver l'accueil — même geste que « Revenir à
    # l'accueil » dans le menu ⋮ (`DashboardPage.onLeaveRide`), posé
    # directement sur une page plutôt que rangé dedans. Le menu ⋮ n'en devient
    # pas moins le chemin garanti pour sortir : ce bouton n'est qu'un raccourci
    # de plus, jamais retiré du menu. Rien à sanitizer au-delà du mode, même
    # raison que `sleep`/`clear_route` : un bouton, pas une mesure.
    "leave_ride" => %w[full compact],
    # Allume/éteint la lampe torche du téléphone (flash) — sans état côté
    # profil, l'appli suit l'état réel. Rien à sanitizer au-delà du mode, même
    # raison que `sleep`/`leave_ride` : un bouton, pas une mesure.
    "torch" => %w[full compact],
    # Démarre/arrête le partage de position en direct : un lien public qui montre
    # où l'on est (page `/live/:token`, sans compte). L'appli parle elle-même au
    # site (clé du partage), carte ou pas. Sans état côté profil : l'appli suit l'état réel du
    # partage. Rien à sanitizer au-delà du mode, comme `torch`.
    "live_share" => %w[full compact],
    # Affiche et règle à la main le niveau du frein d'un vélo d'appartement qui
    # ne le publie pas (pas de FTMS) — il sert à corriger la puissance selon la
    # cadence côté appli (`TrainerCalibrationStore`). Rien à sanitizer au-delà
    # du mode : un niveau n'est pas une donnée du profil, l'appli le garde par
    # appareil. Même raison que `torch` : un bouton, pas une mesure.
    "brake_level" => %w[full compact],
    # Fait sonner fort le téléphone (son + vibration), pour le retrouver dans
    # un sac ou une poche — l'appli choisit un flux audio d'alarme plutôt que
    # média, pour traverser le mode silencieux comme le ferait un réveil. Le
    # mode choisit toujours la taille du bouton, comme `sleep`/`recording` ;
    # `sound` (voir `BELL_SOUNDS`) choisit ce qu'il joue.
    "bell" => %w[full compact],
    "nav_state" => %w[full compact],
    # La jauge est couchée, à l'échelle d'une cellule large : le sens debout a
    # été retiré côté appli (un seul dessin à garder cohérent avec les bords de
    # la carte).
    "radar" => %w[distance count icons compact gauge],
    # L'état des batteries des capteurs BLE connus (appli compagnon) — `list`
    # une ligne par appareil, `compact` le pire pourcentage connu en un seul
    # chiffre, même distinction que les autres blocs à deux tailles.
    "battery" => %w[list compact],
    # Animation radar des précipitations (RainViewer), centrée sur la position GPS
    # du cycliste — passé récent puis prévision courte ("nowcast"). Un seul mode :
    # rien à faire varier, le dessin (tuiles + repère central) ne change pas selon
    # la case, seule son échelle. Contrairement à `training_budget`/`climb_list`,
    # la donnée ne dépend pas de la page de navigation : le GPS suffit, un profil
    # de home-trainer sans capteur GPS affichera simplement l'état vide.
    "precip_radar" => [],
    # Prévision de précipitations à 15 minutes (Open-Meteo) sur les prochaines
    # heures, centrée sur la position GPS du cycliste — répond à « une averse
    # arrive, et dans combien de temps ? » en chiffres, là où `precip_radar`
    # ne fait que le montrer à l'œil sur une carte. Même raisonnement que lui
    # pour le reste : un seul mode (une frise, rien à faire varier selon la
    # case), et la donnée vient du GPS et non de la page de navigation — un
    # profil de home-trainer sans capteur GPS affichera simplement l'état vide.
    "precip_forecast" => [],
    # Prévisions météo horaires (Open-Meteo, 12h) sur la position GPS du
    # cycliste — température, vent et précipitations sur un même graphique,
    # pour lire la tendance de toute la sortie plutôt qu'une seule averse qui
    # approche (`precip_forecast`). Deux modes : `full` (graphique + tuiles des
    # valeurs actuelles, le défaut) et `chart_only` (graphique seul). Même raisonnement que les deux blocs
    # précipitations pour le reste : un seul mode (le graphique, rien à faire
    # varier selon la case), et la donnée vient du GPS et non de la page de
    # navigation — un profil de home-trainer sans capteur GPS affichera
    # simplement l'état vide.
    "weather_forecast" => %w[full chart_only],
    # Les mêmes valeurs météo que `weather_forecast`, en compact : température,
    # vent et pluie tels que maintenant, chacun avec une flèche de tendance à
    # 6h plutôt qu'un graphique — pour la case qui n'a pas la place de l'un
    # mais peut encore dire trois chiffres. Un genre à part et non un mode de
    # plus sur `weather_forecast`, même choix que `precip_radar`/
    # `precip_forecast` déjà deux genres pour une même donnée GPS. Un seul
    # mode, même raisonnement que les autres blocs météo pour le reste.
    "weather_compact" => [],
    # Le vent projeté sur le cap : sa composante de face (ou de dos) et un
    # repère de direction relative au déplacement. Même source de vent que
    # `weather_forecast` (proxy Open-Meteo, `WeatherForecastService`) — donc
    # même repli GPS — croisée avec le cap de l'enregistreur du téléphone. Un
    # genre à part et non un mode des blocs météo, même choix que
    # `precip_radar`/`precip_forecast` : il répond à « est-ce que je me bats
    # contre le vent, là, maintenant ? », pas à « quel temps fait-il ». Un
    # seul mode : deux lignes de texte, rien à faire varier selon la case.
    "wind" => [],
    # Un minuteur de ravitaillement : compte à rebours avant la prochaine
    # prise (cadence `interval_min` calée sur le temps écoulé, elle se
    # réenclenche seule), cible de glucides `carbs_g_per_h` et total conseillé
    # depuis le départ. Ne lit aucun capteur — seulement l'horloge de
    # l'enregistreur. Les deux réglages sont portés par le bloc (voir
    # `sanitize_block`), pas par le compte : c'est cosmétique et propre au
    # profil, contrairement à l'objectif d'entraînement de `training_budget`.
    "fueling" => [],
    # Un chronomètre : un bouton démarrer/arrêter (le même, qui bascule) et un
    # bouton de remise à zéro. Ne lit aucun capteur ; son état vit côté appli
    # (`StopwatchRegistry`), indexé par `id` — deux composants de même `id`
    # montrent le même chrono. `label` (titre) et `id` sont portés par le bloc,
    # voir `sanitize_block`. Deux modes : `full` (grand chiffre) / `compact`.
    "stopwatch" => %w[full compact],
    # Un minuteur : compte à rebours de `duration_s` secondes (réglé en minutes +
    # secondes dans l'éditeur), même bouton démarrer/arrêter et même remise à
    # zéro que `stopwatch`. À l'échéance le fond clignote jusqu'à ce qu'on
    # appuie, et `sound` (voir `BELL_SOUNDS`) est joué s'il est réglé — absent,
    # silencieux. `id` et `label` comme `stopwatch`.
    "timer" => %w[full compact],
    # Le budget de charge : ce qu'il reste à faire aujourd'hui, jusqu'où on peut aller
    # sans se cramer, la fatigue et le risque de blessure. `day` répond à « je continue
    # ou je rentre ? », `week` situe la sortie dans la semaine.
    #
    # Seul composant dont la donnée ne vient PAS des capteurs : elle est calculée par la
    # page de navigation et poussée par le pont (cf. companionBridge.ts), puis gardée sur
    # le téléphone. D'où son état vide, qu'aucun autre composant n'a — un profil de
    # home-trainer sans WebView n'en recevra jamais, et il doit le dire.
    "training_budget" => %w[day week],
    # Le nom du tronçon d'entraînement en cours, avec son icône — dérivés du
    # jalon franchi le plus récemment (TrainingProgram#milestones, dépôt
    # companion `WorkoutMilestone`/`TrainingProgram.milestoneAt`). Rien à
    # régler au-delà de couleur/texte : le contenu vient entièrement du
    # programme actif, comme `nav_state`/`sleep`. Sans programme actif, l'appli
    # affiche un tiret plutôt que de faire disparaître le bloc.
    #
    # `upcoming` (voir `sanitize_block`) bascule les trois genres `workout_*`
    # sur le jalon qui suit celui en cours (`TrainingProgram.nextMilestoneAt`
    # côté companion) plutôt que sur le jalon en cours — un aperçu de ce qui
    # arrive, posable à côté du tronçon en cours plutôt qu'à sa place.
    "workout_segment" => [],
    # Le temps restant avant le prochain jalon du programme actif — même
    # source que `workout_segment`, `TrainingProgram.remainingAt` côté
    # companion. "Terminé" une fois le dernier jalon dépassé, tiret sans
    # programme actif. En aperçu (`upcoming`), c'est la durée du tronçon qui
    # suivra (`TrainingProgram.nextSegmentDurationAt`) et non un compte à
    # rebours : ce tronçon n'a pas encore commencé, rien n'est encore décompté.
    "workout_remaining" => [],
    # `workout_segment` et `workout_remaining` fondus dans une seule carte —
    # le tronçon en cours *et* le temps restant, pour une page qui n'a la
    # place que d'une case mais veut les deux informations plutôt que choisir
    # entre elles. Même source, même repli. `full` les garde sur deux lignes
    # (chacune son titre), `line` les fond sur une seule — icône, nom, temps
    # restant.
    "workout_status" => %w[full line],
    # La liste des cols du tracé (D+, longueur, pente moyenne), avec un repère
    # « en cours / prochain » que l'appli calcule elle-même à partir de la
    # distance déjà parcourue (cf. companionBridge.ts::companionRouteClimbs).
    # Comme `training_budget`, ça vient de la page de navigation : un profil
    # de home-trainer sans WebView n'en recevra jamais.
    "climb_list" => %w[full compact],
    # Les ravitaillements à venir SUR LE TRACÉ (eau, ravito, boulangerie), avec
    # leur distance le long du parcours. Le site projette chaque POI sur la
    # polyligne (`buildCompanionResupply`, `navHelpers.ts`) et ne garde que
    # ceux qui tombent devant et à moins de ~150 m du tracé — c'est ce qui le
    # distingue de la feuille « POI à proximité » de l'appli, qui fléchit
    # depuis la position sans savoir où va le tracé. Comme `climb_list`, ça
    # vient de la page : rien sur home-trainer. `list` toute la liste,
    # `compact` le prochain seulement.
    "resupply" => %w[list compact],
    # Soleil et ombre sur les ~10 prochains km du tracé : une bande colorée
    # (soleil / forêt / ombre du relief / nuit) et la prochaine bascule. Calculé
    # par le site (`sunExposure.ts` : relief + masque des forêts, à l'heure où
    # l'on y passera) et poussé par la page de navigation — donc rien sur
    # home-trainer, comme `resupply`. La page ne fait ce calcul coûteux que si
    # le profil porte ce bloc. Un seul mode : une bande et une phrase.
    "sun_ahead" => [],
    # Répartition du D− de la journée par couleur de piste. Comme les mesures `ski_*`,
    # calculée par le site (`SkiLive`) sur la trace que la page de navigation lui envoie :
    # rien sans carte dans le profil. Un seul mode : une barre et sa légende.
    "ski_pistes" => [],
    # Le profil gradué du col en cours, en graphique (D+ restant, pente colorée,
    # curseur de progression) — même dessin que la carte dépliée sur la carte de
    # l'appli (tap du badge de col), posable comme un bloc de page ordinaire.
    # Comme `climb_list`, ça vient de la page de navigation : un profil de
    # home-trainer sans WebView n'en recevra jamais. Un seul mode, même raison que
    # `precip_radar`/`weather_forecast` : le graphique remplit toute la case, rien
    # à faire varier selon la case.
    "climb_profile" => [],
    # Le profil d'altitude de toute la sortie. Deux allures selon le contexte,
    # décidées par l'appli elle-même (rien à choisir ici, un seul mode) :
    # un tracé chargé donne le profil du parcours entier avec la portion déjà
    # roulée distinguée de ce qui reste (même dessin que `climb_profile`, sur
    # toute la distance), ou — si `window_km` est réglé (voir `sanitize_block`)
    # — une fenêtre « roulante » des seuls prochains kilomètres, qui glisse à
    # mesure qu'on avance ; sans tracé, le profil de ce qui a été effectivement
    # parcouru, où `window_km` n'a aucun effet (rien « à venir » à montrer).
    # C'est le seul des composants « page de navigation » à ne PAS dépendre
    # d'une WebView : sans tracé il se rabat sur la sortie enregistrée par le
    # téléphone, qui existe même hors navigation.
    "altitude_profile" => [],
    # Le même graphique, borné au tour choisi sur une page `laps` : D+ et distance
    # **du tour**, profil tiré de sa propre piste (`RideLap.elevationTrack`, côté
    # appli). Même famille que `lap_metric_trend` — un genre à part, parce qu'il
    # n'a de sens que sur une page qui porte un tour sélectionné. Pas de mode.
    # `window_km` ne joue que sur le tour **en cours** pendant un suivi de
    # tracé : le tour (fait, grisé) puis le reste du tracé, tout le reste si
    # absent, sinon les `window_km` prochains kilomètres. Tour clos ou sans
    # tracé, il n'a aucun effet.
    "lap_altitude_profile" => [],
    # La courbe de puissance : la meilleure moyenne tenue depuis le départ, pour
    # onze durées standard (5 s à 90 min, mêmes bornes que `PeakPowerCurve::DURATIONS`
    # côté site — la sortie ne doit pas afficher deux jeux de chiffres selon l'écran
    # qui la montre). `table` une ligne par durée, `chart` la même courbe en
    # graphique, abscisse logarithmique.
    #
    # Comme `training_budget`, la donnée ne vient pas d'ici : c'est l'appli qui la
    # calcule, à partir de son propre capteur de puissance — rien à vérifier
    # au-delà du mode générique. Contrairement à lui, elle ne dépend d'aucune page
    # de navigation ni du GPS : un profil de home-trainer avec capteur de
    # puissance la reçoit tout autant qu'une sortie sur route.
    "power_curve" => %w[table chart],
    # La tendance cardio ou puissance dans le temps (`source`, même catalogue
    # que `zones`) : aire colorée par zone sous la courbe, toute la sortie ou
    # seulement les `window_s` dernières secondes (voir `sanitize_block`).
    # Comme `power_curve`, la donnée ne vient pas d'ici — c'est l'appli qui la
    # calcule à partir de son propre capteur — et elle ne dépend d'aucune page
    # de navigation ni du GPS : un profil de home-trainer la reçoit tout
    # autant qu'une sortie sur route. `chart` le dessin d'origine (titre puis
    # courbe), `compact` sans titre — la courbe seule remplit toute la case,
    # avec juste l'icône de la mesure (cœur/éclair) en surimpression en haut
    # à gauche pour gagner la place du titre.
    "metric_trend" => %w[chart compact],
    # La même tendance, mais bornée au tour choisi sur une page `laps` plutôt
    # qu'à la sortie entière — même famille que `lap_zones`/`lap_averages` :
    # une classe/un genre à part plutôt qu'un repli de plus sur `metric_trend`,
    # parce qu'elle n'a de sens que sur une page qui porte un tour sélectionné.
    # Pas de `window_s` ici : le tour ouvert *est* la fenêtre, il n'y en a pas
    # d'autre à régler. Mêmes modes que `metric_trend`.
    "lap_metric_trend" => %w[chart compact],
    # L'heure courante. Seul composant, avec `training_budget`/`climb_list`, à
    # ne rien vérifier au-delà du mode générique — pas de mesure ni de source
    # à valider, comme `radar`/`recording`.
    "clock" => %w[hm hms],
    # La carte de navigation dans une case de grille, à côté d'autres
    # composants — l'alternative à la page `map` plein écran. L'appli n'y
    # dessine rien : la case est un trou dans la page, et le WebView unique,
    # peint au fond de la pile, est recadré dessous (`MapBlock`, `map_hole.dart`
    # côté Dart). Au plus une carte par profil, page `map` comprise, et
    # seulement dans une page `grid` (`sanitize_pages`, `place_cells`).
    # La puissance et le cardio du moment dans la plage visée par le tronçon du
    # programme d'entraînement en cours. Calculé sur le téléphone, sans réseau.
    "workout_target" => %w[full compact],
    # La puissance conseillée dans le col en cours face à la puissance réelle, et le
    # temps restant jusqu'au sommet. La cible vient du plan d'effort du site
    # (`climbPlan.ts`), jointe à `route_climbs` : tracé requis, donc une carte.
    "climb_pacing" => [],
    # Ski de randonnée : la montée en cours (D+, vitesse ascensionnelle, D+ restant et
    # temps jusqu'au sommet avec un tracé) et le bilan montées / transitions. Calculés
    # sur le téléphone, donc disponibles sans réseau ni carte.
    "tour_climb" => [],
    "tour_summary" => [],
    # Pente et orientation du terrain sous les skis (tuiles de relief, indicatif),
    # bulletin d'avalanche du SLF à la position, piste de ski alpin où l'on se trouve
    # avec le D− jusqu'en bas. Calculés par la page de navigation : carte et réseau.
    "tour_slope" => [],
    "avalanche" => [],
    "ski_piste" => [],
    # La dernière descente contre le meilleur temps au même endroit (`SkiLive`).
    "ski_record" => [],
    "map" => [],
    "empty" => []
  }.freeze

  ZONE_SOURCES = %w[hr power].freeze

  # Le capteur visé par un bloc `battery` en mode `compact` — restreint le
  # « pire pourcentage connu » à cet appareil-là plutôt qu'à tous les appareils
  # connus (sinon la ceinture cardio oubliée sur la table gagnerait contre le
  # capteur de puissance qu'on veut réellement surveiller). Quatre capteurs
  # BLE, plus `phone` : la batterie du téléphone lui-même, utile en
  # particulier en sortie — l'appli passe alors l'écran en plein immersif, la
  # pastille système disparaît avec les barres qui la portent.
  BATTERY_SENSORS = %w[heart_rate power cadence gears radar phone].freeze

  PAGE_KINDS = %w[map grid list laps].freeze

  # Les conditions de sortie qu'une page rangée derrière le menu peut porter pour
  # rejoindre le défilement toute seule (`menu_condition`) — voir `menu_flag` et
  # `RideShellPage._updateConditionalPages` côté appli, qui les évalue en roulant.
  MENU_CONDITIONS = %w[route_active descending near_col workout_active lap_named].freeze

  # Les mesures affichables. Exactement les clés de `MetricId` côté Dart, dans le
  # même ordre : c'est la liste que l'éditeur déroule.
  METRICS = %w[
    duration moving_time pause_time distance speed speed_avg speed_max speed_min
    heart_rate hr_zone hr_avg hr_max hr_min
    power power_zone power_avg power_np power_max power_min power_balance power_balance_avg
    cadence cadence_avg cadence_max cadence_min
    ascent altitude grade grade_avg grade_max grade_min
    climb_rate climb_rate_avg climb_rate_max
    calories calories_per_hour tss gears
    chainring_position sprocket_position gear_ratio
    route_remaining route_remaining_gain route_eta route_arrival_time
    daylight_remaining efficiency_factor variability_index decoupling
    wprime_balance phone_autonomy battery_margin
    ski_runs ski_descent ski_wait_last ski_wait_total ski_wait_avg
    ski_speed_avg_last ski_speed_max_last ski_speed_avg ski_speed_max
    ski_hr_avg_last ski_hr_max_last ski_hr_avg ski_hr_max ski_pause_last
  ].freeze

  # Commandes de la carte (zoom, déplacement, recentrage), partagées par les
  # touches de télécommande/Di2 (`BUTTON_ACTIONS`) et les cases de bandeau/encoche
  # (`BAND_ACTIONS`). Même jetons des deux côtés, et côté Dart (`MapCommand`,
  # `ride_preset.dart`). Chacune est un pas, sans état : l'appli la relaie au
  # WebView (`zoomMap`/`panMap`/`recenterMap`, companionBridge.ts).
  MAP_COMMANDS = %w[
    map_zoom_in map_zoom_out map_pan_up map_pan_down map_pan_left map_pan_right map_recenter
  ].freeze

  # Commandes du lecteur de musique d'Android (volume, piste suivante/précédente,
  # lecture/pause), partagées par les touches (`BUTTON_ACTIONS`) et les cases de
  # bandeau/encoche (`BAND_ACTIONS`). Côté Dart : `MediaCommand`
  # (`ride_preset.dart`). Sans état : l'appli les relaie au système
  # (`MediaControl.kt`), qui les adresse à la session média d'une autre appli.
  MEDIA_COMMANDS = %w[
    media_volume_up media_volume_down media_next media_previous media_play_pause
  ].freeze

  # Les commandes qu'une case du bandeau ou de la bande de l'encoche peut
  # porter à la place d'une mesure — des boutons, pas des mesures, même
  # raison que `BLOCKS["sleep"]` sur une page. Liste à part de `METRICS` et
  # non fondue dedans : une case de bandeau reste d'abord un chiffre à lire,
  # l'éditeur doit pouvoir présenter les deux catalogues séparément plutôt
  # que mélangés dans un seul menu déroulant.
  #
  # `bell` n'y est plus : contrairement à `sleep`, il a un réglage propre (le
  # son, voir `BELL_SOUNDS`) — même raison que `radar`, sorti dans son propre
  # `BAND_RADAR` plutôt que fondu ici, pour la même faute qu'aurait porté un
  # `"bell"` sans dire lequel des deux sons il joue.
  #
  # `toggle_workout` n'est pas préfixé `workout_`, contrairement aux cinq
  # habillages de `BAND_WORKOUT` : ce n'est pas un habillage du tronçon en
  # cours mais un bouton, comme `sleep` — et un préfixe `workout_` le ferait
  # happer par `BandSlot.parse` (dépôt companion) comme un mode inconnu de
  # `BAND_WORKOUT` plutôt que comme une commande.
  #
  # `leave_ride` quitte la sortie — même bouton que `BLOCKS["leave_ride"]`
  # posé sur une page, ici en case de bandeau/encoche.
  #
  # `route` change/retire l'itinéraire suivi — même bouton combiné que
  # `BLOCKS["route"]` posé sur une page (c'est l'état de la navigation qui
  # décide lequel des deux gestes il pose, même principe que `toggle_workout`
  # pour l'entraînement), ici en case de bandeau/encoche.
  #
  # `toggle_pause` suspend/reprend l'enregistrement — même bouton combiné que
  # `toggle_workout`, ici c'est `RideRecorder.state` côté appli qui tranche.
  # Pas de bouton d'arrêt à côté : une case de bandeau/encoche n'est pas
  # l'endroit pour clore la sortie, ça reste un geste de l'écran des capteurs
  # (voir `RecordingControl`/`RecordingBlock` pour le bouton de page, à part).
  #
  # `toggle_torch` allume/éteint la lampe torche du téléphone (`TorchControl`
  # côté appli) — même jeton pour une touche et une case de bandeau/encoche.
  #
  # `next_button_set` passe au set de commandes suivant (`Preset#button_sets`,
  # voir `MAX_BUTTON_SETS`) : la case prend l'icône et la couleur du set en
  # cours côté appli (`ButtonSetControl`), sauf couleur de fond réglée.
  #
  # `voice_command` ouvre le micro pour une commande dite (`VoiceCommand`,
  # `lib/ride/voice_command.dart` côté appli) : naviguer vers un lieu, afficher
  # une page par son titre, veille, page suivante/précédente, marquer un tour.
  # Même jeton pour une touche et une case ; un second appui pendant l'échange
  # l'annule.
  BAND_ACTIONS = (%w[sleep toggle_workout leave_ride route toggle_pause toggle_torch next_button_set voice_command] + MAP_COMMANDS + MEDIA_COMMANDS).freeze

  # Ce que peut jouer un bloc `bell`. `bell` en tête : une sonnette classique,
  # le repli d'un document qui ne connaît pas encore `horn`/`booster`. `horn`
  # imite le klaxon deux tons des voitures de la caravane du Tour de France —
  # plus reconnaissable dans le vent qu'une tonalité pure, précisément parce
  # que ce n'est PAS le son des autres alertes de l'appli (radar, virages),
  # qui doivent rester identifiables sans confusion possible. `booster` et
  # `bout-du-rouleau` sont les deux plus longs (~6 s) — le minuteur de secours
  # côté appli (`BellPlayer`, `bell_player.dart`) est calé dessus. `horn2`/
  # `horn3`/`horn4` sont d'autres variantes du klaxon (toutes sous 3 s, sous le
  # même minuteur).
  BELL_SOUNDS = %w[bell horn booster horn2 horn3 horn4 bout-du-rouleau].freeze

  # `bell`, en case de bandeau ou d'encoche — même raisonnement que
  # `BAND_RADAR` pour `radar` : la case porte directement le son choisi
  # (`bell_bell`, `bell_horn`) plutôt qu'un `"bell"` nu suivi d'un réglage
  # qu'une case-string ne peut pas porter. Voir `BandBellSlot` côté Dart
  # (`ride_preset.dart`).
  BAND_BELL = BELL_SOUNDS.map { |sound| "bell_#{sound}" }.freeze

  # Le radar arrière, en case de bandeau ou d'encoche — un sous-ensemble des
  # modes de `BLOCKS["radar"]` : seuls ceux qui restent lisibles dans une case
  # aussi petite (au plus un quart du bandeau, une moitié de l'encoche).
  # Préfixées `radar_` pour rester des clés à part de `METRICS` et
  # `BAND_ACTIONS` dans le même menu déroulant — voir `BandRadarSlot` côté
  # Dart (`ride_preset.dart`).
  BAND_RADAR_MODES = %w[distance count gauge].freeze
  BAND_RADAR = BAND_RADAR_MODES.map { |mode| "radar_#{mode}" }.freeze

  # Le tronçon d'entraînement en cours, en case de bandeau ou d'encoche —
  # `segment` (nom + icône), `remaining` (temps restant), `combo` (icône +
  # temps restant, les deux fondus pour la case qui n'a la place que pour un
  # seul texte), `line` (icône + nom + temps restant, tout sur une seule
  # ligne) ou `icon` (l'icône seule, sans texte). Préfixées `workout_` comme
  # `BAND_RADAR` l'est `radar_` — voir `BandWorkoutSlot` côté Dart
  # (`ride_preset.dart`).
  BAND_WORKOUT_MODES = %w[segment remaining combo line icon].freeze
  BAND_WORKOUT = BAND_WORKOUT_MODES.map { |mode| "workout_#{mode}" }.freeze

  # Les mêmes cinq habillages, mais pour le tronçon qui suivra celui en
  # cours plutôt que le tronçon en cours — même bascule que `upcoming` sur
  # les composants de page (`workout_segment`/`workout_remaining`/
  # `workout_status`), mais une case de bandeau/encoche est une chaîne nue
  # sans place pour un réglage : d'où un jeu de tokens dupliqué plutôt qu'un
  # booléen porté par la case. Préfixées `workout_next_`, vérifiées avant
  # `workout_` dans `BandSlot.parse` côté Dart (le préfixe le plus long
  # d'abord, sans quoi `workout_next_segment` serait pris pour un
  # `workout_` de mode inconnu).
  BAND_WORKOUT_NEXT = BAND_WORKOUT_MODES.map { |mode| "workout_next_#{mode}" }.freeze

  # Marquer un tour, en case de bandeau ou d'encoche — un seul token
  # aujourd'hui, mais un catalogue à part comme `BAND_RADAR`/`BAND_BELL` et
  # non fondu dans `BAND_ACTIONS` : contrairement à `sleep`, cette case porte
  # un réglage (série + label), qu'une case-string ne peut pas porter — voir
  # `sanitize_band_lap_slot` et `BandMarkLapSlot` côté Dart (`ride_preset.dart`).
  BAND_MARK_LAP = %w[mark_lap].freeze

  # Les trois gestes que le D-Fly (boutons satellites du Di2) sait distinguer
  # lui-même dans la trame — voir `Di2ButtonGesturePolicy` côté Dart. Un clic
  # bref ne peut pas encore devenir un double-clic ni un appui long, le D-Fly
  # les classe avant que l'appli n'ait rien à deviner.
  BUTTON_GESTURES = %w[click double_click long_press].freeze

  # Les touches d'une télécommande Bluetooth (volume, suivant, précédent,
  # lecture) rangées dans `buttons` à côté des canaux du D-Fly, avec la même
  # structure de gestes — voir `RemoteKey` et `ButtonSettings.remote` côté Dart.
  # Contrairement aux canaux 1 et 2, **absent vaut rien** : l'appli ne prend la
  # session média (donc les touches) que si au moins une est assignée, sinon la
  # télécommande continue de piloter la musique.
  REMOTE_KEYS = %w[
    remote_volume_up remote_volume_down remote_next remote_previous remote_play_pause
  ].freeze

  # Ce qu'un geste sur un canal du D-Fly peut déclencher — jetons de chaîne
  # plutôt qu'une liste de composants (`BLOCKS`) : ce ne sont pas des mesures à
  # poser sur une page. `BELL_SOUNDS` composé directement dedans plutôt que
  # recopié : ces jetons recoupent déjà ce catalogue sous un autre nom, la
  # sonnette n'ayant pas de réglage à part ici comme elle en a un sur un bloc
  # `bell` — les recopier à la main aurait fait manquer `bout-du-rouleau` à ce
  # menu-ci le jour où il a rejoint `BELL_SOUNDS`, exactement le genre d'oubli
  # que ce fichier essaie d'éviter ailleurs.
  # `go_to_page:<clé>`
  # n'y figure pas : c'est un jeton composé, dont la partie variable est une
  # clé de page et pas un choix fixe de ce catalogue — voir
  # `sanitize_button_action`, seul endroit qui la valide. Même contrat que
  # `ButtonAction.parse` côté Dart (`ride_preset.dart`) : un jeton que l'une
  # des deux versions ne connaît pas encore ne fait simplement rien, plutôt
  # que de casser la sortie.
  #
  # `toggle_sleep` couvre `sleep`/`wake` en un seul bouton — le cas courant
  # (« un bouton pour la veille ») n'a pas besoin de deux gestes ou de deux
  # canaux distincts. Les trois cohabitent : `sleep`/`wake` restent utiles à
  # qui veut deux boutons séparés (un par geste, par exemple).
  #
  # `toggle_pause` suspend/reprend l'enregistrement, même principe que
  # `toggle_sleep` — un seul bouton, c'est `RideRecorder.state` côté appli qui
  # décide lequel des deux gestes il pose (`TogglePauseAction`, `ride_preset.dart`).
  BUTTON_ACTIONS = (
    %w[next_page previous_page] + BELL_SOUNDS +
    %w[start_lap sleep wake toggle_sleep toggle_pause toggle_torch next_button_set voice_command] + MAP_COMMANDS + MEDIA_COMMANDS
  ).freeze

  # Les sets de commandes d'un profil : chacun est un jeu complet de réactions
  # aux touches (`buttons`) avec un nom, une icône et une couleur, et l'ordre du
  # tableau est l'ordre de rotation du jeton `next_button_set`. Six au plus : au
  # delà, on ne sait plus où l'on en est à force de les parcourir au guidon.
  MAX_BUTTON_SETS = 6

  # Nom d'un set : ce que le toast de l'appli annonce, donc une ligne courte.
  MAX_BUTTON_SET_NAME_LENGTH = 30

  # Les mesures de durée, seules concernées par le réglage `format` d'un bloc
  # `metric` (HH:MM ou HH:MM:SS) — voir `sanitize_block`.
  DURATION_METRICS = %w[duration moving_time pause_time route_eta daylight_remaining
                      phone_autonomy battery_margin].freeze

  # `hm` en tête : c'est le comportement de l'appli avant ce réglage, donc le
  # repli d'un document déjà existant ou malformé.
  DURATION_FORMATS = %w[hm hms].freeze

  # Les mesures éligibles au réglage `min`/`max` d'un bloc `metric` en mode
  # `gauge` (voir `sanitize_block`) — même liste que
  # `RANGE_GAUGE_METRICS` côté site (`companionSettings.ts`) et que le
  # `switch` de `MetricView._gauge` côté appli.
  #
  # Exclues : `heart_rate`/`hr_zone`/`power`/`power_zone`, qui ont déjà une
  # vraie plage (les zones du cycliste) et gardent la jauge existante ; les
  # mesures de durée (`DURATION_METRICS`), qui ont déjà un autre réglage et
  # dont la plage n'a pas le même sens qu'un min/max de chiffre ; `gears`,
  # dont la valeur (« 50 × 15 ») n'est pas un nombre unique.
  RANGE_GAUGE_METRICS = %w[
    distance speed speed_avg speed_max speed_min
    hr_avg hr_max hr_min power_avg power_np power_max power_min
    cadence cadence_avg cadence_max cadence_min
    ascent altitude grade grade_avg grade_max grade_min
    climb_rate climb_rate_avg climb_rate_max
    calories calories_per_hour tss
    chainring_position sprocket_position gear_ratio
    route_remaining route_remaining_gain
  ].freeze

  # Les mesures éligibles au mode `dynamic_gauge` d'un bloc `metric` — même
  # liste que `DYNAMIC_GAUGE_METRICS` côté site (`companionSettings.ts`) et
  # que le `switch` de `MetricId.liveRangeOf` côté appli.
  #
  # Contrairement à `RANGE_GAUGE_METRICS`, ce mode ne pose pas de `min`/`max`
  # sur le document : la plage n'est pas réglée dans l'éditeur, elle se lit
  # dans la sortie en cours (le min/max observé pour cadence/cardio/
  # puissance/vitesse/pente, la progression vers l'itinéraire chargé pour
  # distance/durée) — voir `MetricId.liveRangeOf` côté appli.
  DYNAMIC_GAUGE_METRICS = %w[
    cadence heart_rate power speed grade distance duration wprime_balance
    power_balance power_balance_avg
  ].freeze

  # Les mesures qui portent une zone d'entraînement (cardio, puissance) — la
  # jauge d'un bloc `metric` posé sur l'une d'elles est toujours celle des zones
  # du cycliste, jamais `RANGE_GAUGE_METRICS`/`DYNAMIC_GAUGE_METRICS` (mêmes
  # exclusions que ces deux listes). Même liste que `MetricId.hasZone` côté
  # appli, nommée ici pour la première fois — avant ce chantier, elle ne
  # s'exprimait qu'en creux (la seule branche qui n'utilisait ni min/max ni
  # plage dynamique).
  ZONE_METRICS = %w[heart_rate hr_zone power power_zone].freeze

  # Les mesures éligibles à `compute_window_s` (bloc `metric` ou annotation de
  # coin — voir `sanitize_block`/`sanitize_secondary_slots`) : le calcul porte
  # alors sur les N dernières secondes plutôt que sur toute la sortie. Même
  # liste que `WINDOWABLE_METRICS` côté site (`companionSettings.ts`).
  #
  # Tous les `_avg`/`_max` du catalogue sauf `power_np`, qui a déjà sa propre
  # fenêtre fixe (30 s, la définition même de la puissance normalisée — un
  # réglage ici n'aurait pas de sens), et les `_min`, pour lesquels ce réglage
  # n'a pas encore été demandé.
  #
  # `altitude_avg`/`altitude_max` existent côté appli (`MetricId`) mais pas
  # ici ni dans `METRICS` : un bloc qui les nommerait est déjà rejeté avant
  # d'atteindre ce réglage. Absence délibérée tant que ce trou-là n'est pas
  # comblé séparément — les y ajouter maintenant ne ferait que composer une
  # entrée morte.
  WINDOWABLE_METRICS = %w[
    speed_avg speed_max hr_avg hr_max power_avg power_max power_balance_avg
    cadence_avg cadence_max grade_avg grade_max climb_rate_avg climb_rate_max
  ].freeze

  # Borne de `compute_window_s`, en secondes — même plafond que
  # `RideMetricTrack.recentWindowS` côté appli (1 h) : au-delà, l'appli n'a de
  # toute façon plus l'historique brut pour recalculer la fenêtre.
  MAX_COMPUTE_WINDOW_S = 3600

  # Les deux natures de jauge pour une mesure sans zones — voir
  # `sanitize_metric_layout`. `range` en tête : c'est le repli d'une mesure
  # éligible aux deux (cadence, vitesse, pente, distance) sans préférence
  # explicite.
  GAUGE_KINDS = %w[range dynamic].freeze

  # La forme du remplissage d'une jauge — tronçons (le rendu d'avant ce
  # réglage) ou barre continue. `nil` côté document retombe sur la forme
  # d'avant, propre à la nature de la jauge (tronçons pour zones/plage libre,
  # barre continue pour la dynamique) : voir `sanitize_block`.
  GAUGE_FILLS = %w[segments full].freeze

  # Au-delà, un tronçon devient un pixel sur une carte compagnon (environ
  # 220 px) — illisible en roulant, même esprit que le plafond à 4 colonnes
  # d'une page `list`. En dessous de 2, un seul tronçon n'a pas de sens :
  # c'est `gauge_fill: "full"` qu'il faut poser.
  GAUGE_SEGMENTS_RANGE = (2..10).freeze

  # Combien de jalons une jauge `gauge_color_mode: "thresholds"` peut porter.
  # En dessous, un seul jalon découpe déjà deux tranches — c'est le minimum
  # pour que "entre 2 jalons" veuille dire quelque chose ; en dessous de ça,
  # `"fixed"` fait la même chose avec moins de réglages. Au-delà, même
  # plafond que `GAUGE_SEGMENTS_RANGE` : une tranche de plus devient un pixel
  # illisible sur une carte compagnon.
  GAUGE_THRESHOLD_COUNT_RANGE = (1..8).freeze

  # Couleur fixe (`gauge_color`) ou couleur automatique. `nil` côté document
  # retombe sur le repli d'avant ce réglage : automatique pour une jauge de
  # zones (chaque tronçon garde la couleur de sa propre zone), fixe sinon.
  #
  # « Automatique » n'a pas le même calcul selon la nature de la jauge — ni
  # l'un ni l'autre ne se lit dans le document, c'est l'appli/le site qui
  # tranchent au rendu (`gaugeGradientColor`/`_gaugeGradientColor` côté
  # site/appli) : la couleur de la zone du moment pour une jauge de zones
  # (comme avant ce réglage), un dégradé bleu → violet sur la position pour
  # une jauge à plage (libre ou dynamique) sans zone — une mesure comme la
  # vitesse, qui n'a pas de teinte propre à s'y raccrocher, en gagne une qui
  # bouge quand même avec elle.
  #
  # Un troisième mode, `thresholds`, s'y ajoute pour une jauge à plage (libre
  # ou dynamique) sans zone : les tranches ne viennent alors ni du cycliste ni
  # d'un dégradé automatique, mais de jalons choisis dans l'éditeur (`80, 85,
  # 95, 100` pour la cadence, une couleur entre chaque) — voir
  # `sanitize_gauge_thresholds`/`GAUGE_THRESHOLD_COUNT_RANGE`. Sans objet pour
  # une jauge de zones, qui a déjà sa propre tranche courante.
  GAUGE_COLOR_MODES = %w[fixed auto thresholds].freeze

  # L'épaisseur d'une jauge (tronçons ou barre continue) — même esprit que
  # `ROW_HEIGHTS` : un multiplicateur de la hauteur naturelle, pas une valeur
  # en pixels. `"normal"` n'y figure pas, c'est le repli d'avant ce réglage
  # (`BlockMetrics.natural.barHeight`/`.cbp-gauge-cell` côté appli et site),
  # jamais écrit pour une jauge qui ne l'a pas touché.
  GAUGE_THICKNESSES = %w[small large].freeze

  # ── Disposition d'un bloc `metric` ──────────────────────────────────────────
  #
  # Remplace les cinq anciens `mode` (`big`, `compact`, `zone`, `gauge`,
  # `dynamic_gauge`) par une grille librement composable : chaque élément
  # (`icon`/`label`/`unit`/`value`) se pose dans une case `"<rangée>-<colonne>"`,
  # `gauge` — une barre pleine largeur, pas un texte — sur une rangée entière
  # (`"<rangée>"`, sans colonne). Une rangée sans occupant ne prend aucune place ;
  # `value` est la seule clé obligatoire.
  LAYOUT_COLUMNS = %w[left center right].freeze

  # Au-delà, une case ne serait plus lisible d'un coup d'œil en roulant — même
  # esprit que `MAX_GRID_SIDE` pour la grille de pages.
  MAX_LAYOUT_ROWS = 4

  LAYOUT_ROW_PATTERN = /\A[0-#{MAX_LAYOUT_ROWS - 1}]\z/

  # Le poids d'une rangée dans le partage de la hauteur réelle de la case —
  # voir `sanitize_row_heights`. `"normal"` n'y figure pas : c'est la valeur
  # par défaut d'une rangée absente de `row_heights`, elle n'a donc jamais
  # besoin d'être écrite.
  ROW_HEIGHTS = %w[small large].freeze

  # Combien de dispositions un compte peut enregistrer — voir
  # `sanitize_metric_layouts`. Au-delà, une bibliothèque n'aide plus personne à
  # choisir vite.
  MAX_METRIC_LAYOUTS = 20

  # La disposition qu'un ancien `mode` de bloc `metric` dessinait — utilisée à la
  # fois pour migrer un document enregistré avant ce chantier (`sanitize_block`)
  # et pour l'appli, qui fait le même travail en lecture seule
  # (`MetricBlock.parse`, dépôt voisin) sur un document jamais repassé par
  # l'éditeur depuis. Toutes les positions en colonne `center` : c'était déjà
  # centré partout avant ce réglage.
  LEGACY_LAYOUTS = {
    "big" => { "value" => "0-center", "unit" => "1-center" },
    "compact" => { "icon" => "0-center", "value" => "1-center", "unit" => "2-center" },
    "zone" => { "icon" => "0-center", "label" => "0-center", "value" => "1-center" },
    "gauge" => { "value" => "0-center", "gauge" => "1", "unit" => "2-center" },
    "dynamic_gauge" => { "value" => "0-center", "gauge" => "1", "unit" => "2-center" }
  }.freeze

  # Le repli d'`avant `big`` : chiffre plein cadre, unité en dessous — c'est
  # aussi ce que dessinait le mode par défaut d'un ancien bloc `metric`.
  DEFAULT_METRIC_LAYOUT = { "value" => "0-center", "unit" => "1-center" }.freeze

  # La liste blanche d'icônes personnalisables — voir `sanitize_block`. Mêmes
  # classes FontAwesome que celles déjà utilisées comme icône par défaut d'une
  # mesure (`METRIC_SAMPLES` côté site), plus une quinzaine de génériques et
  # quelques icônes de sport (vélo, course, rando) utiles pour repérer une page
  # dans le menu ⋮. `fa-solid fa-question` n'y est pas : réservée au repli
  # « mesure inconnue » de l'aperçu, elle ne doit jamais devenir un choix.
  # Toute entrée doit aussi exister dans `companionIcons` (dépôt companion).
  ICONS = %w[
    fa-regular\ fa-clock fa-solid\ fa-person-biking fa-regular\ fa-circle-pause
    fa-solid\ fa-ruler-horizontal fa-solid\ fa-gauge-high fa-solid\ fa-heart
    fa-regular\ fa-heart fa-solid\ fa-bolt fa-solid\ fa-rotate
    fa-solid\ fa-arrow-trend-up fa-solid\ fa-mountain fa-solid\ fa-arrow-up-right-dots
    fa-solid\ fa-fire fa-solid\ fa-chart-column fa-solid\ fa-gear
    fa-solid\ fa-circle-notch fa-solid\ fa-record-vinyl fa-solid\ fa-arrows-left-right
    fa-regular\ fa-flag fa-solid\ fa-weight-hanging fa-solid\ fa-star
    fa-solid\ fa-bell fa-solid\ fa-compass fa-solid\ fa-wind fa-solid\ fa-snowflake
    fa-solid\ fa-sun fa-solid\ fa-moon fa-solid\ fa-droplet fa-solid\ fa-battery-full
    fa-solid\ fa-trophy fa-solid\ fa-route fa-solid\ fa-bicycle fa-solid\ fa-map
    fa-solid\ fa-person-running fa-solid\ fa-person-hiking
    fa-solid\ fa-person-skiing fa-solid\ fa-mountain-sun
    fa-solid\ fa-person-skiing-nordic fa-solid\ fa-person-snowboarding
  ].freeze

  SENSORS = %w[gps barometer light compass radar power heart_rate cadence gears].freeze

  # Les types d'itinéraire auxquels un profil peut être lié — mêmes valeurs que
  # `Route::ACTIVITIES`, réutilisées et non redupliquées : un itinéraire vélo doit
  # rester un itinéraire vélo des deux côtés.
  ACTIVITIES = Route::ACTIVITIES

  # Le sport d'un profil, transmis au partage en direct (page publique : analyse par descente
  # à ski, par exemple). Absent : l'appli le déduit d'un type d'itinéraire unique.
  SPORTS = %w[cycling gravel mtb ebike running trail walking hiking snowshoe nordic skitour alpine_ski snowboard].freeze

  # Quatre cases au bandeau : au-delà, les chiffres deviennent trop petits pour
  # être lus d'un coup d'œil en roulant, ce qui est son seul usage.
  # Mesures **propres aux cases de bandeau et d'encoche** : absentes de
  # `METRICS`, donc refusées dans un bloc `metric` de grille, où l'horloge est
  # son propre genre (`BLOCKS["clock"]`). Mêmes clés que `MetricId` côté Dart.
  BAND_ONLY_METRICS = %w[clock].freeze

  MAX_BAND_METRICS = 4

  # Douze lignes ou colonnes au plus : au-delà, les cases ne portent plus un chiffre
  # lisible. Même borne que `GridPageSpec.maxSide` côté Dart.
  MAX_GRID_SIDE = 12

  # Quatre colonnes au plus pour une page `list` : au-delà, une colonne devient
  # trop étroite pour un composant lisible sur un téléphone en portrait — même
  # borne que le bandeau (`MAX_BAND_METRICS`). Même littéral que
  # `ListPageSpec.maxCols` côté Dart.
  MAX_LIST_COLS = 4

  # La couleur d'un séparateur qui n'en a pas reçu (ou une couleur invalide) — un
  # séparateur est purement décoratif, contrairement à `block.color` il n'y a pas
  # de « laisser l'appli calculer » possible : il lui faut toujours une teinte.
  # Même littéral que `DEFAULT_DIVIDER_COLOR` côté TS et Dart.
  DEFAULT_DIVIDER_COLOR = "#9ca3af"

  # La couleur du trajet réellement parcouru, pour un profil qui n'a jamais
  # touché ce réglage. Même littéral que `TraveledPathSettings` côté Dart et
  # que le style par défaut posé côté Rails dans `companionStore.ts`.
  DEFAULT_TRAVELED_PATH_COLOR = "#2196f3"

  # La description tient dans le sous-titre d'un `ListTile`, au moment où l'on
  # choisit son profil avant de partir — pas dans un paragraphe.
  MAX_DESCRIPTION_LENGTH = 140

  # Le libellé personnalisé d'un bloc `metric` tient dans une case de grille,
  # déjà tronquée à l'écran par l'appli (`cbp-metric-label`/`Text.ellipsis`
  # côté Dart) : une borne courte évite juste d'enregistrer un texte que
  # personne ne lira jamais en entier, pas de faire perdre le réglage.
  MAX_METRIC_LABEL_LENGTH = 24

  # Combien d'annotations de coin (`layout.secondary`) un bloc `metric` peut
  # porter — même esprit que `MAX_BAND_METRICS` : au-delà, les chiffres
  # deviennent illisibles d'un coup d'œil en roulant.
  MAX_SECONDARY_METRICS = 4

  # Le facteur de taille d'une annotation de coin — même esprit que
  # `ROW_HEIGHTS`, mais sur l'annotation elle-même plutôt que sur toute sa
  # rangée : c'est ce qui permet un grand chiffre au centre flanqué
  # d'annotations moyennes plutôt que minuscules, sans grossir aussi le
  # chiffre principal. `"small"` n'y figure pas : c'est le comportement
  # d'avant ce réglage (minuscule à dessein) et la valeur par défaut d'une
  # annotation sans `size`, jamais écrite pour rester silencieuse.
  SECONDARY_SIZES = %w[normal large].freeze

  # Un repère de coin (« MOY », « MAX »…) tient collé au chiffre, pas un
  # libellé de bloc — borne bien plus courte que `MAX_METRIC_LABEL_LENGTH`.
  MAX_SECONDARY_LABEL_LENGTH = 6

  # Le label personnalisé d'une case « marquer un tour » du bandeau/encoche —
  # une case bien plus petite qu'un bloc `metric` de grille, mais un peu plus
  # large qu'une annotation de coin (elle n'a pas de chiffre à côté d'elle
  # pour donner le contexte).
  MAX_BAND_LAP_LABEL_LENGTH = 10

  # La fenêtre roulante d'un bloc `altitude_profile` (`window_km`) : sous la
  # borne basse, la fenêtre serait plus étroite que le pas d'échantillonnage
  # du profil côté appli et n'afficherait presque rien ; au-delà de la haute,
  # elle vaudrait autant que le profil entier (comportement d'avant ce
  # réglage, déjà disponible en laissant le champ vide) sans le dire.
  ALTITUDE_PROFILE_WINDOW_KM_RANGE = 1..50

  # La fenêtre récente d'un bloc `metric_trend` (`window_s`), en secondes. Sous
  # la borne basse, la fenêtre serait plus courte que le pas d'échantillonnage
  # utile pour voir une forme ; au-delà de la haute (1 h), elle n'a plus rien
  # d'une vue « récente » — c'est déjà ce que montre le repli sans fenêtre
  # (toute la sortie), et c'est aussi la largeur de la fenêtre glissante que
  # garde l'appli côté téléphone (`RideMetricTrack.recentWindowS`, dépôt
  # voisin) : au-delà, il n'y aurait de toute façon plus rien à afficher.
  METRIC_TREND_WINDOW_S_RANGE = 30..3600

  # Les deux réglages d'un bloc `fueling` — toujours écrits (avec ces défauts
  # si absents ou hors bornes), contrairement à `window_km`/`window_s` : le
  # bloc n'a aucun comportement « par défaut » utile sans eux. Mêmes défauts
  # que `FuelingBlock.defaultCarbsPerHour`/`defaultIntervalMin` côté appli.
  # Fourchette glucides : d'une sortie tranquille (~30 g/h) à la course avec
  # glucides multi-transporteurs (90-120 g/h). Intervalle en minutes.
  FUELING_CARBS_G_PER_H_RANGE = 20..120
  FUELING_INTERVAL_MIN_RANGE = 5..60
  DEFAULT_FUELING_CARBS_G_PER_H = 60
  DEFAULT_FUELING_INTERVAL_MIN = 20

  # Le titre d'un bloc `stopwatch` : borné comme le label libre d'une mesure
  # (court, sinon l'appli le tronque de toute façon), `id` retombe sur
  # `default` comme `series` — mêmes valeurs que `StopwatchBlock` côté Dart.
  MAX_STOPWATCH_LABEL_LENGTH = 24

  # Durée d'un bloc `timer`, en secondes : une seconde au moins, un jour au
  # plus — mêmes bornes et défaut (5 min) que `TimerBlock` côté Dart.
  TIMER_DURATION_S_RANGE = 1..86_400
  DEFAULT_TIMER_DURATION_S = 300

  # Douze rappels par profil au plus — même borne, et même raison, que
  # `ReminderSpec.maxCount` côté Dart : au-delà, un tableau de bord composé ici
  # deviendrait un défilé de toasts imprévisible sur la route, pas un jeu de
  # rappels qu'on suit.
  MAX_REMINDERS = 12

  # Le texte d'un rappel tient dans une phrase courte lue d'un coup d'œil en
  # roulant (`ReminderBanner` côté appli), pas un paragraphe — même esprit que
  # `MAX_DESCRIPTION_LENGTH`, borne plus courte parce que celui-ci s'affiche en
  # plein écran et en tenant un guidon.
  MAX_REMINDER_MESSAGE_LENGTH = 60

  # Une minute au plus court (en-deçà, un rappel devient un métronome plutôt
  # qu'un rappel), six heures au plus long (au-delà, il ne sonnerait jamais sur
  # l'immense majorité des sorties, autant ne rien régler).
  REMINDER_INTERVAL_MINUTES_RANGE = 1..360

  # Nombre de déclenchements par sortie pour un rappel qui n'est pas censé se
  # répéter indéfiniment — « calibrer le capteur » se compose alors avec un
  # intervalle de 30 min et un compte de 1 : il sonne une fois, à la 30ᵉ
  # minute roulée, puis plus jamais. Absent (`count` non écrit) vaut
  # **illimité** : c'est le comportement d'avant ce réglage, et un profil
  # écrit à la main ne doit pas se retrouver muet. Vingt au plus : au-delà,
  # autant ne pas borner.
  REMINDER_COUNT_RANGE = 1..20

  # Retarde le premier déclenchement — « manger toutes les heures, à partir
  # d'1h30 » se compose alors avec un intervalle de 60 min et ce réglage à 90 :
  # le premier rappel tombe pile à 1h30, puis un toutes les heures. Absent (0)
  # vaut le comportement d'avant ce réglage : le premier rappel tombe au bout
  # d'un intervalle, comme n'importe quel rappel sans ce réglage. Dix heures au
  # plus long : au-delà, la sortie elle-même est déjà une exception, autant
  # régler l'intervalle plutôt que le départ.
  REMINDER_START_AFTER_MINUTES_RANGE = 0..600

  # Ce que l'éditeur reçoit en props. Sérialisé tel quel dans la page.
  def catalog
    {
      "page_kinds" => PAGE_KINDS,
      "blocks" => BLOCKS,
      "zone_sources" => ZONE_SOURCES,
      "battery_sensors" => BATTERY_SENSORS,
      "metrics" => METRICS,
      "band_metrics" => METRICS + BAND_ONLY_METRICS,
      "band_actions" => BAND_ACTIONS,
      "band_radar" => BAND_RADAR,
      "band_workout" => BAND_WORKOUT + BAND_WORKOUT_NEXT,
      "band_bell" => BAND_BELL,
      "band_mark_lap" => BAND_MARK_LAP,
      "bell_sounds" => BELL_SOUNDS,
      "button_gestures" => BUTTON_GESTURES,
      "button_actions" => BUTTON_ACTIONS,
      "max_button_sets" => MAX_BUTTON_SETS,
      "sensors" => SENSORS,
      "activities" => ACTIVITIES,
      "sports" => SPORTS,
      "max_band_metrics" => MAX_BAND_METRICS,
      "max_grid_side" => MAX_GRID_SIDE,
      "max_list_cols" => MAX_LIST_COLS,
      "icons" => ICONS,
      "menu_conditions" => MENU_CONDITIONS,
      # Même liste que `bell_sounds` : un rappel sonne avec le même son qu'une
      # sonnette (`ReminderSpec.sound` côté Dart), pas un catalogue à part.
      "reminder_sounds" => BELL_SOUNDS,
      "max_reminders" => MAX_REMINDERS,
      "max_reminder_message_length" => MAX_REMINDER_MESSAGE_LENGTH,
      "max_reminder_count" => REMINDER_COUNT_RANGE.max,
      "max_reminder_start_after_minutes" => REMINDER_START_AFTER_MINUTES_RANGE.max
    }
  end

  # Ce qu'on sert tant que l'utilisateur n'a rien réglé.
  #
  # Trois profils et pas un seul : c'est l'écart entre les pratiques qui justifie
  # tout ce chantier, et un unique profil par défaut ne le montrerait pas. Le
  # sélecteur de départ ne s'affiche d'ailleurs qu'à partir de deux.
  def defaults
    { "v" => VERSION, "presets" => [ road, mtb, trainer ], "col_detection" => true }
  end

  # Le document d'un utilisateur, ou les profils par défaut.
  #
  # Un document vide n'est pas un choix : c'est l'état initial de tous les comptes.
  # Servir `{}` obligerait l'appli à distinguer « ce compte n'a pas de profils » de
  # « le site n'a rien su dire », alors que la réponse utile est la même dans les
  # deux cas.
  def for(user)
    stored = user.companion_settings
    return defaults if stored.blank? || stored["presets"].blank?

    # Un document antérieur à `col_detection` n'a pas la clé : la fabriquer plutôt
    # que de la lire comme désactivée par absence — même logique indulgente que le
    # reste de l'assainisseur.
    stored.key?("col_detection") ? stored : stored.merge("col_detection" => true)
  end

  # ── L'assainisseur ──────────────────────────────────────────────────────────
  #
  # Ramène un document composé dans l'éditeur à ce que l'application acceptera.
  #
  # **La règle qui gouverne tout ce qui suit : le serveur peut être plus indulgent
  # que l'application, jamais moins.** Ce qui sort d'ici doit être accepté
  # *entièrement* par le décodeur Dart — sans qu'il ait à retirer quoi que ce soit.
  #
  # C'est ce qui rend l'éditeur honnête. L'appli garantit de son côté qu'un
  # document abîmé ne casse pas une sortie (au plus une carte, quatre cases de
  # bandeau, pas de cellules qui se recouvrent), mais elle le fait *en silence*,
  # sur la route. Si l'éditeur laissait composer une cinquième case ou deux cartes,
  # l'utilisateur verrait sur son écran quelque chose que son téléphone jetterait
  # sans un mot. On applique donc les mêmes règles ici, où elles peuvent encore se
  # voir — et le contrôleur renvoie le document assaini, que l'éditeur réaffiche.
  #
  # D'où deux écarts assumés avec le Dart, tous deux dans le sens indulgent :
  # une clé manquante est **fabriquée** plutôt que de faire perdre le profil, et
  # une clé en double est **suffixée** plutôt que de faire disparaître le profil
  # qu'on vient de dupliquer. Dans les deux cas le résultat est un document que
  # l'appli prend en entier.
  def sanitize(document)
    presets = document.is_a?(Hash) ? document["presets"] : nil
    presets = [] unless presets.is_a?(Array)

    seen = []
    # Un type d'itinéraire n'a qu'un seul profil par défaut : la première
    # revendication rencontrée (l'ordre du document, celui que l'éditeur affiche)
    # gagne — même arbitrage que `unique_key` pour les clés en double.
    default_seen = []
    cleaned = presets.filter_map.with_index { |raw, i| sanitize_preset(raw, i, seen, default_seen) }

    return defaults if cleaned.empty?

    metric_layouts = sanitize_metric_layouts(document.is_a?(Hash) ? document["metric_layouts"] : nil)
    # Toujours présente (jamais dépendante de `.compact`) : une valeur à `false` ne
    # doit pas disparaître comme le ferait un `nil` optionnel.
    col_detection = document.is_a?(Hash) ? !!document["col_detection"] : true

    { "v" => VERSION, "presets" => cleaned, "metric_layouts" => metric_layouts.presence,
      "col_detection" => col_detection }.compact
  end

  def sanitize_preset(raw, index, seen, default_seen)
    return nil unless raw.is_a?(Hash)

    name = raw["name"].to_s.strip
    key = unique_key(raw["key"], name, index, seen)
    # Un profil vidé de toutes ses pages retombe sur la page Effort : on ne
    # laisse jamais partir un tableau de bord sans contenu, l'appli monterait
    # une coquille vide qu'on ne diagnostique pas au guidon. Résolu **avant**
    # `sanitize_buttons` : un bouton « aller à la page X » ne peut viser que
    # les pages qui survivent réellement, celle-ci comprise.
    pages = sanitize_pages(raw["pages"]).presence || [ builtin_effort_page ]
    bands = sanitize_bands(raw["bands"])
    activities = sanitize_activities(raw["activities"])
    page_keys = pages.filter_map { |p| p["key"] }
    button_sets = sanitize_button_sets(raw["button_sets"], page_keys)

    {
      "key" => key,
      "name" => name.presence || key,
      # Libre et facultative : ce que l'utilisateur écrit pour se souvenir, au
      # départ, pourquoi ce profil-là plutôt qu'un autre — l'appli l'affiche dans
      # son sélecteur. Tronquée plutôt que rejetée, pour la même raison qu'un mode
      # inconnu retombe sur le défaut : composer une longue description ne doit
      # pas faire perdre le profil, juste sa fin.
      "description" => raw["description"].to_s.strip[0, MAX_DESCRIPTION_LENGTH].presence,
      # L'icône qui repère ce profil dans le sélecteur de départ de l'appli —
      # voir `sanitize_preset_icon`.
      "icon" => sanitize_preset_icon(raw),
      # Les types d'itinéraire pour lesquels ce profil est proposé. Absent vaut
      # « aucun type particulier » : un profil qui n'a jamais touché à ce réglage
      # continue de se proposer partout, comme avant que la fonctionnalité existe.
      "activities" => activities.presence,
      "sport" => (raw["sport"] if SPORTS.include?(raw["sport"])),
      "default_for" => sanitize_default_for(raw["default_for"], activities, default_seen).presence,
      "pages" => pages,
      "bands" => bands.presence || builtin_bands,
      "notch" => sanitize_notch_sets(raw["notch"]),
      "sensors" => sanitize_sensors(raw["sensors"]),
      "radar" => sanitize_radar(raw["radar"]),
      "battery" => sanitize_battery(raw["battery"]),
      "climb" => sanitize_climb(raw["climb"]),
      "navigation" => sanitize_navigation(raw["navigation"]),
      "map_controls" => sanitize_map_controls(raw["map_controls"]),
      "workout" => sanitize_workout(raw["workout"]),
      "laps" => sanitize_lap_toast(raw["laps"]),
      "lighting" => sanitize_lighting(raw["lighting"]),
      "screen" => sanitize_screen(raw["screen"]),
      "traveled_path" => sanitize_traveled_path(raw["traveled_path"]),
      "button_sets" => button_sets.presence,
      # Avec des sets, `buttons` est le miroir du premier : une appli plus
      # ancienne que `button_sets` ignore la clé et garde le set d'entrée.
      "buttons" => button_sets.any? ? button_sets.first["buttons"] : sanitize_buttons(raw["buttons"], page_keys),
      "reminders" => sanitize_reminders(raw["reminders"])
    }.compact
  end

  # Les types d'itinéraire liés à un profil — seulement ceux du catalogue,
  # dédupliqués.
  def sanitize_activities(raw)
    raw_array(raw).select { |activity| ACTIVITIES.include?(activity) }.uniq
  end

  # Le sous-ensemble des types liés pour lesquels ce profil est le défaut. Un
  # type déjà revendiqué par un profil précédent (`default_seen`) est écarté ici
  # plutôt que de faire perdre la revendication au premier profil qui l'a posée —
  # la même règle que `unique_key` : composer en double ne doit jamais faire
  # disparaître ce qui existait déjà.
  def sanitize_default_for(raw, activities, default_seen)
    claimed = raw_array(raw).uniq.select { |activity| activities.include?(activity) && !default_seen.include?(activity) }
    default_seen.concat(claimed)
    claimed
  end

  # Une clé utilisable et unique. Fabriquée au besoin — voir l'entête de
  # `sanitize` : perdre un profil parce qu'on l'a dupliqué serait le pire service
  # à rendre à un éditeur. Même fonction pour les clés de page (`fallback_prefix:
  # "page"`, unicité par profil plutôt que globale) : générer une deuxième
  # version de cette logique reviendrait à devoir les faire évoluer ensemble.
  def unique_key(raw, name, index, seen, fallback_prefix: "preset")
    # Le nom sert de repli avant le rang : une clé lisible aide au diagnostic (les
    # journaux de l'appli la citent), et « home-trainer » se reconnaît là où
    # « preset-3 » demande d'aller compter.
    base = raw.to_s.strip.parameterize.presence ||
           name.parameterize.presence ||
           "#{fallback_prefix}-#{index + 1}"
    key = base
    suffix = 2
    while seen.include?(key)
      key = "#{base}-#{suffix}"
      suffix += 1
    end
    seen << key
    key
  end

  # Au plus une carte, où qu'elle soit — page `map` ou case `map` d'une
  # grille, la première dans l'ordre du document gagne : deux cartes
  # voudraient dire deux identités pour un seul WebView, alors que l'instance
  # MapLibre est unique. Une grille qui arrive après perd sa case carte
  # (`allow_map: false`), et disparaît s'il ne lui reste rien — même règle
  # que `RidePreset._pages` côté Dart.
  #
  # Et **de quoi joindre ce qui est rangé derrière le menu** : voir
  # `keep_one_swipeable`.
  #
  # Chaque page reçoit ici une **clé stable** (`key_seen`, unique dans ce
  # profil seulement — voir `unique_key`) : c'est elle qu'un bouton Di2 réglé
  # en « aller à la page X » (`GoToPageAction` côté Dart) vise, jamais un
  # index qui se décale au moindre réordonnancement. `key_seen.length` sert
  # d'index de repli plutôt que la position dans `raw` : une page invalide
  # écartée en cours de route ne doit pas laisser de trou dans la numérotation
  # des clés générées (« page-1 », « page-3 » sans « page-2 »).
  def sanitize_pages(raw)
    return [] unless raw.is_a?(Array)

    map_seen = false
    key_seen = []
    pages = raw.filter_map do |page|
      next nil unless page.is_a?(Hash)

      case page["kind"]
      when "map"
        next nil if map_seen

        map_seen = true
        # Sans `menu`, et pas par oubli : la carte est le WebView peint au fond
        # de la pile pour toute la sortie, pas une page qu'on ouvre et qu'on
        # referme. La ranger derrière le menu ne voudrait rien dire.
        { "kind" => "map", "key" => page_key(page, "Carte", key_seen),
          "hide_workout_badge" => hide_workout_badge_flag(page) }.compact
      when "grid"
        grid = sanitize_grid(page, key_seen, allow_map: !map_seen)
        map_seen ||= grid_hosts_map?(grid)
        grid
      when "list" then sanitize_list(page, key_seen)
      when "laps" then sanitize_laps(page, key_seen)
      end
    end

    keep_one_swipeable(pages)
  end

  def page_key(page, title, key_seen)
    unique_key(page["key"], title, key_seen.length, key_seen, fallback_prefix: "page")
  end

  # Une page rangée derrière le menu d'actions plutôt que dans le défilement.
  #
  # C'est ce qui permet une page qu'on ne lit **pas** en roulant — un bilan, des
  # répartitions — sans la mettre à un glissé de la carte, où elle passerait sous
  # les yeux à chaque changement de page. On va la chercher, comme on va chercher
  # « changer d'itinéraire ».
  #
  # **Absent vaut « dans le défilement »**, dans les deux sens : un document plus
  # ancien que l'appli garde toutes ses pages là où elles étaient, et une appli
  # plus ancienne que le site ignore la clé et les montre toutes. L'erreur va donc
  # toujours vers « visible », jamais vers « introuvable ».
  def menu_flag(page)
    true if page["menu"] == true
  end

  # Un bouton « Revenir à l'accueil » dans l'en-tête de cette page, à côté du
  # menu ⋮ — voir `BLOCKS["leave_ride"]` pour le même geste posé comme
  # composant. N'enlève rien au menu ⋮, qui reste le chemin garanti pour
  # sortir d'une sortie (voir `DashboardPage`, dépôt voisin) : ce booléen n'en
  # ajoute qu'un raccourci de plus. Même repli qu'`menu_flag` — absent vaut
  # « pas de bouton », des deux côtés.
  def leave_button_flag(page)
    true if page["leave_button"] == true
  end

  # Cache la pastille d'entraînement (épinglée en haut de la sortie) tant que cette page est
  # sous les yeux — pour une page qui n'a pas la place de la porter, ou qui dit déjà tout.
  # Même repli que `leave_button_flag` : absent vaut « pastille visible », des deux côtés.
  def hide_workout_badge_flag(page)
    true if page["hide_workout_badge"] == true
  end

  # Une page absente (du menu ⋮ comme du défilement) tant que l'économie de données est
  # active — une météo n'a rien à montrer sans réseau. Pas pour la carte, qui n'en porte
  # pas. L'appli garde la dernière page hors carte du défilement même ainsi marquée.
  # Absent vaut « toujours là », des deux côtés.
  def hide_on_data_saver_flag(page)
    true if page["hide_on_data_saver"] == true
  end

  # L'icône choisie dans l'éditeur pour repérer cette page dans le menu ⋮ du
  # dépôt voisin (`DashboardPage._menuFor`) — `nil` quand la clé est absente ou
  # inconnue, et l'appli retombe alors sur l'icône déduite du genre de page
  # (grille ou liste), comme avant ce réglage. Même liste blanche que les
  # icônes de composant (`ICONS`) plutôt qu'un vocabulaire de plus à tenir à
  # jour des deux côtés.
  def sanitize_page_icon(page)
    page["icon"] if ICONS.include?(page["icon"])
  end

  # L'icône choisie dans l'éditeur pour repérer ce profil dans le sélecteur de
  # départ de l'appli (`preset_picker.dart`, `main.dart` du dépôt voisin) —
  # `nil` quand la clé est absente ou inconnue, et l'appli retombe alors sur
  # son repère par défaut (carte si le profil en a une, maison sinon), comme
  # avant ce réglage. Même liste blanche que les icônes de page et de
  # composant (`ICONS`).
  def sanitize_preset_icon(raw)
    raw["icon"] if ICONS.include?(raw["icon"])
  end

  # La condition qui fait rejoindre le défilement à une page rangée derrière le
  # menu, ou `nil` — absente ou inconnue, la page reste purement statique, comme
  # avant que ce réglage existe. `lap_named` sans nom exploitable
  # (`sanitize_menu_condition_lap_name`) retombe sur le même `nil` : une
  # comparaison à vide matcherait le tour 0 ouvert d'office au départ (voir
  # `RideRecorder.start` côté appli), ce qu'aucune condition existante ne fait.
  def sanitize_menu_condition(page)
    raw = page["menu_condition"]
    return nil unless MENU_CONDITIONS.include?(raw)
    return nil if raw == "lap_named" && sanitize_menu_condition_lap_name(page).nil?

    raw
  end

  # Le nom comparé au dernier tour ouvert, toutes séries confondues
  # (`RideRecorder.lapStarted` côté appli) — même borne que le label libre
  # d'une case « marquer un tour » (`MAX_BAND_LAP_LABEL_LENGTH`), puisque
  # c'est exactement ce texte-là qui finit sur `RideLap.label`.
  def sanitize_menu_condition_lap_name(page)
    page["menu_condition_lap_name"].to_s.strip[0, MAX_BAND_LAP_LABEL_LENGTH].presence
  end

  # Une page rangée derrière le menu doit rester joignable.
  #
  # Il y faut une page du défilement **qui ne soit pas la carte** : c'est
  # l'en-tête d'une page de données qui porte le menu, et la carte n'en dessine
  # pas — tout ce qu'on y poserait volerait des pixels à ce qu'on y cherche. Deux
  # façons de se retrouver sans rien, donc, et la seconde est la sournoise :
  #
  #  • tout ranger derrière le menu — il ne resterait rien à faire défiler ;
  #  • ne laisser que la carte — le défilement existe, mais aucune de ses pages
  #    n'a de menu, et ce qu'on avait rangé n'est atteignable par aucun geste.
  #
  # Dans les deux cas, la première page rangée reprend sa place. Même règle côté
  # Dart (`RidePreset.ridePages`), et un test de chaque côté.
  def keep_one_swipeable(pages)
    return pages if pages.any? { |page| !page["menu"] && page["kind"] != "map" }

    index = pages.index { |page| page["menu"] }
    return pages if index.nil?

    pages.each_with_index.map do |page, i|
      i == index ? page.except("menu", "menu_condition", "menu_condition_lap_name", "menu_auto_open") : page
    end
  end

  def grid_hosts_map?(grid)
    grid.present? && grid["cells"].any? { |cell| cell["block"]["kind"] == "map" }
  end

  def sanitize_grid(page, key_seen, allow_map: false)
    rows = clamp_side(page["rows"])
    cols = clamp_side(page["cols"])
    cells = place_cells(page["cells"], rows, cols, allow_map: allow_map)

    # Une grille sans une seule cellule plaçable n'est pas une page vide, c'est une
    # page qui n'a rien à dire : la retirer vaut mieux que de faire défiler le
    # cycliste jusqu'à un rectangle noir.
    return nil if cells.empty?

    dividers = sanitize_dividers(page["dividers"], rows, cols)
    # Une grille qui porte la carte suit les règles de la page `map` : jamais
    # derrière le menu, jamais retirée par l'économie de données — le WebView
    # est peint pour toute la sortie, pas une page qu'on ouvre et referme.
    hosts_map = cells.any? { |cell| cell["block"]["kind"] == "map" }
    menu = menu_flag(page) unless hosts_map
    condition = menu && sanitize_menu_condition(page)
    lap_name = condition == "lap_named" && sanitize_menu_condition_lap_name(page)
    title = page["title"].to_s.presence || "Mesures"

    { "kind" => "grid", "key" => page_key(page, title, key_seen), "title" => title,
      "rows" => rows, "cols" => cols, "cells" => cells, "dividers" => dividers.presence,
      "menu" => menu, "menu_condition" => condition,
      "menu_condition_lap_name" => lap_name || nil,
      "menu_auto_open" => (condition && page["menu_auto_open"] == true) || nil,
      "icon" => sanitize_page_icon(page), "leave_button" => leave_button_flag(page),
      "hide_workout_badge" => hide_workout_badge_flag(page),
      "hide_on_data_saver" => (hide_on_data_saver_flag(page) unless hosts_map),
      "landscape" => sanitize_landscape(page, "grid", hosts_map: hosts_map) }.compact
  end

  # La disposition qu'une page prend quand le téléphone est en paysage —
  # facultative : sans elle, celle du portrait sert dans les deux sens. Elle ne
  # décrit que le contenu (grille ou colonnes) ; titre, icône, menu et le reste
  # appartiennent à la page. `kind` est répété pour que l'éditeur la manipule
  # comme une page ; l'appli l'ignore.
  #
  # La carte suit le portrait : une page qui la porte doit la porter aussi en
  # paysage (sinon la disposition est ignorée — le WebView n'aurait plus de
  # case), et aucune autre page ne peut l'y gagner.
  def sanitize_landscape(page, kind, hosts_map: false)
    raw = page["landscape"]
    return nil unless raw.is_a?(Hash)

    grid = kind == "grid" || (kind == "laps" && raw["layout"] == "grid")
    unless grid
      blocks = sanitize_lap_blocks(raw)
      return blocks && { "kind" => kind }.merge(blocks)
    end

    rows = clamp_side(raw["rows"])
    cols = clamp_side(raw["cols"])
    cells = place_cells(raw["cells"], rows, cols, allow_map: hosts_map)
    return nil if cells.empty?
    return nil if hosts_map && cells.none? { |cell| cell["block"]["kind"] == "map" }

    { "kind" => kind, "layout" => ("grid" if kind == "laps"), "rows" => rows, "cols" => cols,
      "cells" => cells, "dividers" => sanitize_dividers(raw["dividers"], rows, cols).presence }.compact
  end

  # Les séparateurs qui tiennent dans la grille : une ligne (`"h"`) ou une colonne
  # (`"v"`) entière, à une gouttière valide — `1..rows-1` / `1..cols-1`, `0` étant le
  # bord de la grille et pas une gouttière. Sur deux séparateurs à la même gouttière,
  # **le premier posé gagne**, même règle que `place_cells`/`overlap?` sur les
  # cellules — c'est l'ordre du document, donc celui que l'éditeur affiche.
  def sanitize_dividers(raw, rows, cols)
    return [] unless raw.is_a?(Array)

    seen = Set.new
    raw.filter_map do |divider|
      next nil unless divider.is_a?(Hash)

      axis = divider["axis"]
      next nil unless %w[h v].include?(axis)

      limit = (axis == "h" ? rows : cols) - 1
      at = divider["at"].to_i
      next nil if at < 1 || at > limit
      next nil unless seen.add?([ axis, at ])

      { "axis" => axis, "at" => at,
        "color" => sanitize_hex_color(divider["color"]) || DEFAULT_DIVIDER_COLOR }
    end
  end

  # Les cellules qui tiennent dans la grille et ne se recouvrent pas.
  #
  # Les étendues sont **rognées** (réduire une grille ne doit pas faire disparaître
  # ce qu'on y avait posé), une origine hors grille est **rejetée** (on ne devine
  # pas où l'utilisateur voulait la mettre), et sur un recouvrement **la première
  # posée gagne** — l'ordre du document, donc celui que l'éditeur affiche.
  #
  # Une case `map` n'est gardée que si `allow_map` (grille de page, et pas
  # encore de carte dans le profil) et qu'une seule fois.
  def place_cells(raw, rows, cols, allow_map: false)
    return [] unless raw.is_a?(Array)

    taken = []
    raw.filter_map do |cell|
      next nil unless cell.is_a?(Hash)

      block = sanitize_block(cell["block"])
      next nil if block.nil?
      if block["kind"] == "map"
        next nil unless allow_map

        allow_map = false
      end

      row = cell["row"].to_i
      col = cell["col"].to_i
      next nil if row.negative? || col.negative? || row >= rows || col >= cols

      row_span = (cell["row_span"] || 1).to_i.clamp(1, rows - row)
      col_span = (cell["col_span"] || 1).to_i.clamp(1, cols - col)
      rect = [ row, col, row + row_span - 1, col + col_span - 1 ]
      next nil if taken.any? { |other| overlap?(rect, other) }

      taken << rect
      { "row" => row, "col" => col, "row_span" => row_span, "col_span" => col_span,
        "block" => block }
    end
  end

  # Deux rectangles se croisent dès qu'ils se chevauchent sur les deux axes à la
  # fois : une comparaison ligne à ligne laisserait passer les diagonales.
  def overlap?(a, b)
    a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
  end

  def sanitize_list(page, key_seen)
    cols = (page["cols"]).to_i.clamp(1, MAX_LIST_COLS)
    blocks = place_list_blocks(page["blocks"], cols)
    return nil if blocks.empty?

    menu = menu_flag(page)
    condition = menu && sanitize_menu_condition(page)
    lap_name = condition == "lap_named" && sanitize_menu_condition_lap_name(page)
    title = page["title"].to_s.presence || "Sortie"

    { "kind" => "list", "key" => page_key(page, title, key_seen), "title" => title,
      "blocks" => blocks, "cols" => cols, "menu" => menu, "menu_condition" => condition,
      "menu_condition_lap_name" => lap_name || nil,
      "menu_auto_open" => (condition && page["menu_auto_open"] == true) || nil,
      "icon" => sanitize_page_icon(page), "leave_button" => leave_button_flag(page),
      "hide_workout_badge" => hide_workout_badge_flag(page),
      "hide_on_data_saver" => hide_on_data_saver_flag(page),
      "landscape" => sanitize_landscape(page, "list") }.compact
  end

  # Les blocs d'une page `list`, ou d'une page `laps` en liste défilante
  # (`sanitize_lap_blocks`) — même géométrie dans les deux cas, seul ce que la
  # série de tours ajoute autour diffère.
  #
  # Pas de position absolue (un ancien `col` par bloc obligeait à en choisir
  # une pour chacun, y compris ceux qui devaient juste suivre le précédent) :
  # un bloc reste par défaut dans la colonne de celui qui le précède, et ne
  # porte une clé que sur les points de rupture — `new_column` pour passer à
  # la colonne suivante (avec retour à la première après la dernière),
  # `full_width` pour occuper toute la largeur et repartir en première
  # colonne ensuite. La plupart des blocs n'ont donc rien à régler. Les deux
  # sont incompatibles : `full_width` l'emporte, `new_column` n'a plus de
  # sens sur un bloc qui rompt déjà le flux à lui seul. Sur une page à une
  # seule colonne, les deux sont sans effet (rien à côté de quoi rompre) —
  # dans les trois cas la clé est simplement omise plutôt qu'écrite sans
  # effet.
  #
  # Pas de ligne ni d'étendue comme `place_cells` : une liste n'a pas de hauteur
  # à tenir, chaque colonne empile ses blocs dans l'ordre du document et peut
  # déborder — aucun recouvrement n'est donc possible, contrairement à une
  # grille.
  #
  # Un document d'avant ce réglage porte encore l'ancien `col` par bloc :
  # `sanitize_block` ne le connaît pas, la clé disparaît donc à
  # l'assainissement comme n'importe quelle clé inconnue, et tous ses blocs
  # retombent en première colonne, dans l'ordre où ils étaient déjà —
  # dégradé (l'arrangement en colonnes se perd), jamais un bloc effacé.
  def place_list_blocks(raw, cols)
    return [] unless raw.is_a?(Array)

    raw.filter_map do |entry|
      next nil unless entry.is_a?(Hash)

      block = sanitize_block(entry)
      # Une page qui défile déplacerait la case sous un WebView qui, lui, ne
      # défile pas : la carte n'existe qu'en grille.
      next nil if block.nil? || block["kind"] == "map"
      next block unless cols > 1

      if entry["full_width"] == true
        block.merge("full_width" => true)
      elsif entry["new_column"] == true
        block.merge("new_column" => true)
      else
        block
      end
    end
  end

  # Une page de tours : liste déroulante d'un côté, composants du tour choisi
  # de l'autre — en liste défilante ou en grille, comme une page de mesures
  # (`sanitize_list` / `sanitize_grid`). Plus la `series`, qui dit quelle
  # suite de tours cette page-là affiche.
  #
  # `layout` **tranche seul**, et seulement sur `"grid"` : un document plus
  # ancien que ce chantier, ou qui omet la clé, doit retomber sur la liste
  # défilante d'aujourd'hui — jamais sur une grille dont il n'a jamais décrit
  # `rows`/`cols`. Même repli côté Dart (`LapPageLayout.parse`).
  #
  # Aucun filtre sur les blocs qu'elle peut contenir, dans les deux cas :
  # `sanitize_list`/`sanitize_grid` n'en ont pas non plus, et c'est l'appli qui
  # ignore silencieusement ce qui n'a pas de sens sur une page de tours (voir
  # `LapListBody._block`, dépôt voisin) — ajouter la règle ici la ferait
  # respecter *avant* que l'appli, plus stricte que le site, ne le soit jamais.
  # `metric` (une mesure) **a un sens ici**, contrairement à la plupart des
  # autres genres : l'appli la lit alors sur le tour choisi et non sur la
  # sortie entière (`MetricSources.forLap`) — c'est `mode`/`gauge`/`min`/`max`
  # qui décident du dessin, pas de quoi elle est cumulée.
  def sanitize_laps(page, key_seen)
    layout = page["layout"] == "grid" ? sanitize_lap_grid(page) : sanitize_lap_blocks(page)
    return nil if layout.nil?

    menu = menu_flag(page)
    condition = menu && sanitize_menu_condition(page)
    lap_name = condition == "lap_named" && sanitize_menu_condition_lap_name(page)
    title = page["title"].to_s.presence || "Tours"

    { "kind" => "laps", "key" => page_key(page, title, key_seen), "title" => title,
      "series" => sanitize_series(page["series"]),
      "menu" => menu, "menu_condition" => condition,
      "menu_condition_lap_name" => lap_name || nil,
      "menu_auto_open" => (condition && page["menu_auto_open"] == true) || nil,
      "icon" => sanitize_page_icon(page), "leave_button" => leave_button_flag(page),
      "hide_workout_badge" => hide_workout_badge_flag(page),
      "hide_on_data_saver" => hide_on_data_saver_flag(page),
      "landscape" => sanitize_landscape(page, "laps") }.merge(layout).compact
  end

  def sanitize_lap_blocks(page)
    cols = (page["cols"]).to_i.clamp(1, MAX_LIST_COLS)
    blocks = place_list_blocks(page["blocks"], cols)
    return nil if blocks.empty?

    { "blocks" => blocks, "cols" => cols }
  end

  # Même géométrie que `sanitize_grid`, `place_cells` compris : une grille de
  # tours ne défile pas plus qu'une grille de mesures, et n'a aucune raison
  # d'obéir à une autre limite de côté.
  def sanitize_lap_grid(page)
    rows = clamp_side(page["rows"])
    cols = clamp_side(page["cols"])
    cells = place_cells(page["cells"], rows, cols)
    return nil if cells.empty?

    dividers = sanitize_dividers(page["dividers"], rows, cols)

    { "layout" => "grid", "rows" => rows, "cols" => cols, "cells" => cells,
      "dividers" => dividers.presence }.compact
  end

  # `'default'` sans configuration : c'est aussi la seule série que l'export
  # `.fit` de l'appli sait porter (une seule hiérarchie de tours possible dans
  # le format). Même repli que `LapListPageSpec.parse`/`MarkLapBlock.parse`
  # côté Dart — il faut que les deux tombent sur exactement la même chaîne.
  def sanitize_series(raw)
    raw.is_a?(String) && raw.strip.present? ? raw.strip : "default"
  end

  # Un mode inconnu retombe sur le mode par défaut du composant (le premier de sa
  # liste), jamais sur un refus : c'est déjà ce que fait l'appli, et l'éditeur ne
  # doit pas être plus sévère qu'elle.
  def sanitize_block(raw)
    return nil unless raw.is_a?(Hash)

    kind = raw["kind"]
    modes = BLOCKS[kind]
    return nil if modes.nil?

    block = { "kind" => kind }
    block["mode"] = modes.include?(raw["mode"]) ? raw["mode"] : modes.first if modes.any?

    case kind
    when "metric"
      return nil unless METRICS.include?(raw["metric"])

      metric = raw["metric"]
      block["metric"] = metric
      if DURATION_METRICS.include?(metric)
        block["format"] = DURATION_FORMATS.include?(raw["format"]) ? raw["format"] : DURATION_FORMATS.first
      end
      block["icon"] = raw["icon"] if ICONS.include?(raw["icon"])
      # Libre et facultatif, comme `description` sur un profil : tronqué plutôt
      # que rejeté, pour ne jamais faire perdre le réglage à cause d'un mot de
      # trop. Absent, le jeton `label` du bloc garde le nom traduit de la
      # mesure (`companion.settings.metrics.<metric>`) — le comportement d'avant
      # ce réglage.
      label = raw["label"].to_s.strip[0, MAX_METRIC_LABEL_LENGTH]
      block["label"] = label if label.present?

      layout = sanitize_layout_positions(raw["layout"], raw["mode"])
      zone_metric = ZONE_METRICS.include?(metric)
      eligible_range = RANGE_GAUGE_METRICS.include?(metric)
      eligible_dynamic = DYNAMIC_GAUGE_METRICS.include?(metric)
      layout.delete("gauge") unless zone_metric || eligible_range || eligible_dynamic
      block["layout"] = layout

      # Seulement quand la jauge est effectivement posée sur une mesure sans
      # zones : une mesure à zones garde la jauge du cycliste, `gauge_kind`
      # ne veut rien dire pour elle. `dynamic_gauge` n'a rien de plus à
      # assainir ici : sa plage se lit dans la sortie en cours
      # (`MetricId.liveRangeOf` côté appli), pas dans le document — poser
      # min/max dessus laisserait une clé morte.
      if layout["gauge"] && !zone_metric
        preferred = raw["layout"].is_a?(Hash) ? raw["gauge_kind"] : legacy_gauge_kind(raw["mode"])
        block["gauge_kind"] =
          if eligible_range && eligible_dynamic
            GAUGE_KINDS.include?(preferred) ? preferred : GAUGE_KINDS.first
          elsif eligible_range
            "range"
          else
            "dynamic"
          end
        if block["gauge_kind"] == "range"
          range = sanitize_range(raw["min"], raw["max"])
          block.merge!(range) if range
        end
      end

      # Le fond par tranches ne tinte pas que la barre : il tinte la carte
      # elle-même (`MetricView._paint` côté appli), donc n'a pas besoin d'une
      # jauge posée pour avoir un sens — contrairement à `gauge_fill`/
      # `gauge_segments`/`gauge_color`/`gauge_thickness` plus bas, de purs
      # réglages de la barre. Sans objet pour une jauge de zones (cardio,
      # puissance) : elle a déjà sa propre tranche courante — même garde que
      # côté éditeur (`CompanionBlockPicker.vue`, le bouton n'apparaît pas
      # pour ces mesures-là).
      color_mode = GAUGE_COLOR_MODES.include?(raw["gauge_color_mode"]) ? raw["gauge_color_mode"] : nil
      if color_mode == "thresholds" && !zone_metric && (eligible_range || eligible_dynamic)
        bands = sanitize_gauge_thresholds(raw["gauge_thresholds"], raw["gauge_threshold_colors"])
        if bands
          block["gauge_thresholds"] = bands[:thresholds]
          block["gauge_threshold_colors"] = bands[:colors]
          block["gauge_color_mode"] = "thresholds"
        end
      end

      # La forme et la couleur de la barre — contrairement à `gauge_kind`,
      # ça s'applique aussi à une jauge de zones : `gauge_fill`/
      # `gauge_color_mode` explicites y cassent la correspondance
      # tronçon↔zone (voir `MetricView` côté appli), `gauge_kind` lui n'a
      # jamais de sens pour elle. Absentes, ces quatre clés laissent l'appli
      # sur le rendu d'avant ce réglage — voir `GAUGE_FILLS`/
      # `GAUGE_SEGMENTS_RANGE`/`GAUGE_COLOR_MODES`.
      if layout["gauge"]
        fill = GAUGE_FILLS.include?(raw["gauge_fill"]) ? raw["gauge_fill"] : nil
        block["gauge_fill"] = fill if fill

        segments = raw["gauge_segments"]
        block["gauge_segments"] = segments.to_i.clamp(GAUGE_SEGMENTS_RANGE) if segments.is_a?(Numeric)

        # Sans effet si le bloc ci-dessus a déjà posé `"thresholds"` : la
        # barre suit alors les mêmes tranches que le fond, pas une couleur
        # fixe/automatique en plus.
        if color_mode && color_mode != "thresholds"
          block["gauge_color_mode"] = color_mode

          gauge_color = sanitize_hex_color(raw["gauge_color"])
          block["gauge_color"] = gauge_color if gauge_color
        end

        thickness = raw["gauge_thickness"]
        block["gauge_thickness"] = thickness if GAUGE_THICKNESSES.include?(thickness)
      end

      # Le graphique de fond : une aire de l'historique de la valeur, sur
      # toute la sortie (`0`) ou une fenêtre glissante de N secondes. Vaut
      # pour n'importe quelle mesure, contrairement aux réglages de jauge
      # ci-dessus — pas de garde `zone_metric`/`eligible_range` ici.
      # `background_chart_color` ne sert que si la mesure n'a par ailleurs
      # aucune couleur de fond définie (ni zone, ni tranches) — voir
      # `MetricView._paint` côté appli. `background_chart_line_color` teinte
      # le tracé de la courbe, indépendamment de l'aire ; l'appli retombe sur
      # le blanc si absente.
      window = raw["background_chart_window"]
      if window.is_a?(Numeric) && window >= 0
        block["background_chart_window"] = window.to_i

        color = sanitize_hex_color(raw["background_chart_color"])
        block["background_chart_color"] = color if color

        line_color = sanitize_hex_color(raw["background_chart_line_color"])
        block["background_chart_line_color"] = line_color if line_color
      end

      # La fenêtre du calcul (et non de son affichage, ci-dessus) d'une
      # mesure moyenne/maximum — voir `WINDOWABLE_METRICS`. `0` vaut « toute
      # la sortie », même contrat que `background_chart_window` ; sans effet
      # côté appli sur toute autre mesure, donc pas la peine de le garder ici
      # non plus.
      compute_window = raw["compute_window_s"]
      if WINDOWABLE_METRICS.include?(metric) && compute_window.is_a?(Numeric) && compute_window >= 0
        block["compute_window_s"] = compute_window.to_i.clamp(0, MAX_COMPUTE_WINDOW_S)
      end
    when "clock"
      # Réglable comme un bloc `metric` (icône, disposition — même éditeur
      # côté site, `CompanionBlockPicker.vue`), mais jamais d'unité, de jauge
      # ou d'annotation de coin : une horloge n'a ni les deux premières, et
      # `ClockCard` (dépôt companion) ne dessine pas la troisième — sans ce
      # retrait, une disposition composée pour une mesure puis basculée sur
      # « Horloge » dans le même éditeur garderait une clé sans aucun effet.
      block["icon"] = raw["icon"] if ICONS.include?(raw["icon"])
      layout = sanitize_layout_positions(raw["layout"], nil)
      layout.delete("unit")
      layout.delete("gauge")
      layout.delete("secondary")
      block["layout"] = layout
    when "zones", "lap_zones"
      block["source"] = ZONE_SOURCES.include?(raw["source"]) ? raw["source"] : "hr"
    when "metric_trend", "lap_metric_trend"
      block["source"] = ZONE_SOURCES.include?(raw["source"]) ? raw["source"] : "hr"
      # Seulement `metric_trend` : `lap_metric_trend` n'a pas de fenêtre à
      # régler, le tour choisi en tient déjà lieu.
      if kind == "metric_trend"
        # Absent (`nil`) plutôt qu'un repli : c'est toute la sortie, le
        # comportement par défaut, pas une fenêtre à moitié devinée — même
        # raisonnement que `window_km` sur `altitude_profile`.
        window_s = raw["window_s"]
        if window_s.is_a?(Numeric) && window_s.positive?
          block["window_s"] = window_s.round.clamp(METRIC_TREND_WINDOW_S_RANGE)
        end
      end
    when "mark_lap"
      block["series"] = sanitize_series(raw["series"])
    when "bell"
      block["sound"] = BELL_SOUNDS.include?(raw["sound"]) ? raw["sound"] : BELL_SOUNDS.first
    when "altitude_profile", "lap_altitude_profile"
      # Absent (`nil`) plutôt qu'un repli : c'est le profil entier, le
      # comportement d'avant ce réglage, et pas une fenêtre à moitié devinée —
      # même raisonnement que `sanitize_range` pour la jauge à plage libre.
      window_km = raw["window_km"]
      if window_km.is_a?(Numeric) && window_km.positive?
        block["window_km"] = window_km.to_f.clamp(ALTITUDE_PROFILE_WINDOW_KM_RANGE)
      end
    when "battery"
      # Absent (`nil`) plutôt qu'un repli : c'est « tous les appareils
      # confondus », le comportement d'avant ce réglage, pas un capteur deviné.
      # Sans effet en mode `list`, réglable quand même : rien n'empêche de
      # choisir le capteur avant le mode dans l'éditeur.
      block["sensor"] = raw["sensor"] if BATTERY_SENSORS.include?(raw["sensor"])
    when "workout_segment", "workout_remaining", "workout_status"
      # Absent (`nil`) vaut « tronçon en cours », le comportement d'avant ce
      # réglage — même raisonnement que `window_km`. `true` bascule sur le
      # tronçon qui suivra, pour l'annoncer en aperçu avant qu'il ne commence.
      block["upcoming"] = true if raw["upcoming"] == true
    when "timer"
      block["id"] = sanitize_series(raw["id"])
      label = raw["label"].to_s.strip[0, MAX_STOPWATCH_LABEL_LENGTH]
      block["label"] = label if label.present?
      duration = raw["duration_s"]
      block["duration_s"] =
        duration.is_a?(Numeric) ? duration.round.clamp(TIMER_DURATION_S_RANGE) : DEFAULT_TIMER_DURATION_S
      # Absent : silencieux. Contrairement à `bell`, aucun son n'est fabriqué.
      block["sound"] = raw["sound"] if BELL_SOUNDS.include?(raw["sound"])
    when "stopwatch"
      block["id"] = sanitize_series(raw["id"])
      label = raw["label"].to_s.strip[0, MAX_STOPWATCH_LABEL_LENGTH]
      block["label"] = label if label.present?
    when "fueling"
      carbs = raw["carbs_g_per_h"]
      block["carbs_g_per_h"] =
        carbs.is_a?(Numeric) ? carbs.round.clamp(FUELING_CARBS_G_PER_H_RANGE) : DEFAULT_FUELING_CARBS_G_PER_H
      interval = raw["interval_min"]
      block["interval_min"] =
        interval.is_a?(Numeric) ? interval.round.clamp(FUELING_INTERVAL_MIN_RANGE) : DEFAULT_FUELING_INTERVAL_MIN
    end

    # La case carte n'a pas de surface à teinter : c'est un trou dans la page.
    return block if kind == "map"

    color = sanitize_hex_color(raw["color"])
    block["color"] = color if color
    text_color = sanitize_hex_color(raw["text_color"])
    block["text_color"] = text_color if text_color

    block
  end

  # La disposition d'un bloc `metric`, sans encore savoir si sa mesure a droit à
  # une jauge — `sanitize_block` retire `"gauge"` après coup selon la mesure
  # choisie, `sanitize_metric_layouts` (une disposition **enregistrée**, pas
  # encore appliquée à une mesure précise) ne le fait jamais. Migration
  # `mode` → `layout` incluse : un document qui n'a que l'ancien `mode` (jamais
  # rouvert dans l'éditeur depuis ce chantier) retombe sur `LEGACY_LAYOUTS`.
  def sanitize_layout_positions(raw, legacy_mode)
    source = raw.is_a?(Hash) ? raw : (LEGACY_LAYOUTS[legacy_mode] || DEFAULT_METRIC_LAYOUT)
    gauge_row = valid_row(source["gauge"])

    layout = {}
    %w[icon label unit value].each do |token|
      pos = valid_position(source[token])
      next unless pos
      # La jauge est une barre pleine largeur, pas un texte : dès qu'elle
      # occupe une rangée, rien d'autre n'y tient — un document malformé qui
      # les superposerait perd l'autre élément plutôt que la jauge, même
      # arbitrage que partout ailleurs dans ce fichier (la première règle
      # cohérente gagne, rien n'est deviné).
      next if gauge_row && pos.start_with?("#{gauge_row}-")

      layout[token] = pos
    end
    layout["gauge"] = gauge_row if gauge_row
    # Un bloc qui n'affiche pas le chiffre n'a pas de sens — voir
    # `DEFAULT_METRIC_LAYOUT`. Jamais sur la rangée de la jauge : ce serait
    # fabriquer nous-mêmes la collision que la boucle au-dessus vient
    # d'éviter.
    layout["value"] ||= "#{gauge_row == '0' ? 1 : 0}-center"

    row_heights = sanitize_row_heights(source["row_heights"])
    layout["row_heights"] = row_heights if row_heights

    secondary = sanitize_secondary_slots(source["secondary"], layout, gauge_row)
    layout["secondary"] = secondary if secondary.any?

    compact_layout_rows(layout)
  end

  # Les annotations de coin d'un bloc `metric` (`speed_avg` en bas à gauche,
  # `speed_max` en bas à droite…) : chacune sa propre mesure, sa propre
  # position, un petit repère facultatif (« MOY », « MAX »… réglé dans
  # l'éditeur, sinon déduit du suffixe de la clé côté appli). « Premier posé
  # gagne » sur une collision — même règle que partout ailleurs dans ce
  # document (recouvrement de grille, clé de profil dupliquée) : une position
  # déjà prise par un token classique ou par une entrée précédente fait
  # ignorer la suivante plutôt que de deviner où la caser. Jamais sur la
  # rangée de la jauge, pour la même raison qu'un token classique.
  def sanitize_secondary_slots(raw, layout, gauge_row)
    return [] unless raw.is_a?(Array)

    claimed = layout.values_at("icon", "label", "unit", "value").compact

    raw.first(MAX_SECONDARY_METRICS).filter_map do |entry|
      next nil unless entry.is_a?(Hash)
      next nil unless METRICS.include?(entry["metric"])

      pos = valid_position(entry["position"])
      next nil unless pos
      next nil if gauge_row && pos.start_with?("#{gauge_row}-")
      next nil if claimed.include?(pos)

      claimed << pos
      label = entry["label"].to_s.strip[0, MAX_SECONDARY_LABEL_LENGTH]
      size = entry["size"] if SECONDARY_SIZES.include?(entry["size"])
      compute_window = entry["compute_window_s"]
      window_s =
        if WINDOWABLE_METRICS.include?(entry["metric"]) && compute_window.is_a?(Numeric) && compute_window >= 0
          compute_window.to_i.clamp(0, MAX_COMPUTE_WINDOW_S)
        end
      {
        "metric" => entry["metric"], "position" => pos, "label" => label.presence, "size" => size,
        "compute_window_s" => window_s,
      }.compact
    end
  end

  # Le poids de chaque rangée, ex. `{"1" => "large"}` pour mettre le chiffre
  # plus en évidence que son étiquette — voir `ROW_HEIGHTS`. Une rangée
  # absente d'ici vaut `"normal"`, jamais écrite pour rester silencieuse.
  def sanitize_row_heights(raw)
    return nil unless raw.is_a?(Hash)

    raw.filter_map do |row, size|
      next nil unless row.is_a?(String) && row.match?(LAYOUT_ROW_PATTERN)
      next nil unless ROW_HEIGHTS.include?(size)

      [ row, size ]
    end.to_h.presence
  end

  def valid_position(value)
    return nil unless value.is_a?(String)

    row, col = value.split("-", 2)
    return nil unless row&.match?(LAYOUT_ROW_PATTERN) && LAYOUT_COLUMNS.include?(col)

    value
  end

  def valid_row(value)
    value if value.is_a?(String) && value.match?(LAYOUT_ROW_PATTERN)
  end

  # Les numéros de rangée utilisés, ramenés à `0, 1, 2…` sans trou — sinon un
  # document composé à la main pourrait accumuler des rangées arbitrairement
  # grandes tout en restant *valide* case par case. `row_heights` n'est pas
  # une position : il ne compte pas pour établir la liste des rangées, mais
  # ses propres clés doivent suivre le même renumérotage — `secondary` non
  # plus une position à lui seul (c'est une liste), mais chacune de ses
  # entrées en porte une, et doit suivre le même renumérotage que les tokens
  # classiques.
  def compact_layout_rows(layout)
    rows = layout.filter_map do |token, value|
      next nil if token == "row_heights" || token == "secondary"
      token == "gauge" ? value.to_i : value.split("-").first.to_i
    end
    rows += Array(layout["secondary"]).map { |entry| entry["position"].split("-").first.to_i }
    mapping = rows.uniq.sort.each_with_index.to_h

    layout.filter_map do |token, value|
      case token
      when "row_heights"
        remapped = value.filter_map { |row, size| [ mapping[row.to_i].to_s, size ] if mapping.key?(row.to_i) }.to_h
        [ token, remapped ] unless remapped.empty?
      when "secondary"
        remapped = value.map do |entry|
          row, col = entry["position"].split("-", 2)
          entry.merge("position" => "#{mapping[row.to_i]}-#{col}")
        end
        [ token, remapped ] unless remapped.empty?
      when "gauge"
        [ token, mapping[value.to_i].to_s ]
      else
        row, col = value.split("-", 2)
        [ token, "#{mapping[row.to_i]}-#{col}" ]
      end
    end.to_h
  end

  # Le type de jauge qu'un ancien mode dessinait — `dynamic_gauge` seul
  # voulait la plage lue en roulant, tout le reste (y compris `gauge` sur une
  # mesure sans zones) voulait la plage réglée dans l'éditeur.
  def legacy_gauge_kind(mode)
    mode == "dynamic_gauge" ? "dynamic" : "range"
  end

  # Les dispositions que l'utilisateur a enregistrées pour les réutiliser sur
  # une prochaine mesure — un **arrangement**, pas un bloc : ni icône choisie,
  # ni type de jauge, ni min/max, qui sont propres à une mesure précise et pas
  # à sa disposition. `sanitize_layout_positions` ne sait donc pas encore si
  # `"gauge"` a un sens ici — c'est `sanitize_block` qui tranchera, plus tard,
  # une fois la disposition appliquée à une mesure choisie.
  def sanitize_metric_layouts(raw)
    seen = []
    raw_array(raw).first(MAX_METRIC_LAYOUTS).filter_map.with_index do |entry, index|
      next nil unless entry.is_a?(Hash)

      name = entry["name"].to_s.strip
      next nil if name.blank?

      { "key" => unique_key(entry["key"], name, index, seen),
        "name" => name,
        "layout" => sanitize_layout_positions(entry["layout"], nil) }
    end
  end

  # `nil` plutôt qu'un repli : contrairement aux capteurs ou au radar, il n'y a pas
  # de couleur par défaut sensée à imposer — une clé absente laisse simplement
  # l'appli à son calcul habituel (couleur de zone, ou gris des cartes).
  def sanitize_hex_color(value)
    return nil unless value.is_a?(String)

    value.strip.downcase[/\A#[0-9a-f]{6}\z/]
  end

  # Les jalons et les couleurs d'une jauge à tranches personnalisées
  # (`gauge_color_mode: "thresholds"`) — un jalon par frontière entre deux
  # tranches, une couleur de plus que de jalons (la première tranche n'a pas
  # de frontière basse, la dernière pas de frontière haute). `nil` sur tout
  # le reste : des jalons non numériques ou en double, ou des couleurs qui ne
  # comptent pas le bon nombre, ne dessineraient pas la règle composée dans
  # l'éditeur — mieux vaut retomber sur le rendu d'avant ce mode que sur des
  # tranches inventées.
  def sanitize_gauge_thresholds(raw_thresholds, raw_colors)
    thresholds = raw_array(raw_thresholds).select { |v| v.is_a?(Numeric) }.map(&:to_f).sort.uniq
    return nil unless GAUGE_THRESHOLD_COUNT_RANGE.include?(thresholds.size)

    needed = thresholds.size + 1
    colors = raw_array(raw_colors).first(needed).map { |c| sanitize_hex_color(c) }
    return nil if colors.size != needed || colors.any?(&:nil?)

    { thresholds: thresholds, colors: colors }
  end

  def sanitize_bands(raw)
    raw_array(raw).filter_map do |band|
      # Une case invalide devient `nil` à sa place plutôt que d'être retirée :
      # sinon tout ce qui suit glisserait, et une case vidée au milieu par
      # l'éditeur se retrouverait toujours en bout de jeu.
      metrics = raw_array(band.is_a?(Hash) ? band["metrics"] : band)
                .first(MAX_BAND_METRICS)
                .map { |metric| sanitize_band_entry(metric) }
      metrics.all?(&:nil?) ? nil : { "metrics" => metrics }
    end
  end

  # La bande de l'encoche : plusieurs jeux, une mesure au plus de chaque côté
  # dans chacun — même forme que `bands`, entre lesquels un glissé fait
  # défiler côté appli. Contrairement au bandeau, une liste vide ne retombe
  # jamais sur un contenu par défaut — un profil qui n'a jamais touché ce
  # réglage ne doit rien changer à l'écran.
  #
  # Un `Hash` isolé (l'ancien format, un seul jeu) est accepté comme un
  # tableau à un seul élément : un profil enregistré avant ce changement ne
  # doit pas perdre son jeu déjà configuré.
  def sanitize_notch_sets(raw)
    candidates = raw.is_a?(Array) ? raw : (raw.is_a?(Hash) ? [ raw ] : [])
    candidates.filter_map { |entry| sanitize_notch_set(entry) }.presence
  end

  def sanitize_notch_set(raw)
    return nil unless raw.is_a?(Hash)

    { "left" => sanitize_notch_metric(raw["left"]), "right" => sanitize_notch_metric(raw["right"]) }
      .compact.presence
  end

  def sanitize_notch_metric(raw)
    sanitize_band_entry(raw)
  end

  # Une case de bandeau ou de bande de l'encoche : une mesure, une commande
  # (`BAND_ACTIONS`), un son de sonnette (`BAND_BELL`), un mode de radar
  # (`BAND_RADAR`), un habillage du tronçon d'entraînement en cours ou du
  # tronçon suivant (`BAND_WORKOUT`/`BAND_WORKOUT_NEXT`) — toutes des
  # chaînes — ou un objet « marquer un tour » (`BAND_MARK_LAP`, seule case
  # qui porte un réglage libre, voir `sanitize_band_lap_slot`).
  def band_slot?(raw)
    METRICS.include?(raw) || BAND_ONLY_METRICS.include?(raw) || BAND_ACTIONS.include?(raw) || BAND_BELL.include?(raw) ||
      BAND_RADAR.include?(raw) || BAND_WORKOUT.include?(raw) || BAND_WORKOUT_NEXT.include?(raw)
  end

  # Un jeton simple (voir `band_slot?`) devient `{"kind" => "mark_lap", ...}`
  # ou `{"slot" => ..., "color" => ...}` dès que l'éditeur y règle une couleur
  # de fond — une chaîne nue ne peut porter aucune clé de plus. `mark_lap` est
  # déjà un objet, la couleur s'y ajoute directement (`sanitize_band_lap_slot`) ;
  # les autres passent par l'enveloppe `"slot"` (`sanitize_band_colored_slot`).
  def sanitize_band_entry(raw)
    return raw if band_slot?(raw)
    return nil unless raw.is_a?(Hash)

    raw["kind"] == "mark_lap" ? sanitize_band_lap_slot(raw) : sanitize_band_colored_slot(raw)
  end

  # `mark_lap` est la seule case de bandeau/encoche à porter un réglage libre
  # (série + label) : les autres se contentent d'une chaîne (voir
  # `band_slot?`), celle-ci est donc le seul objet toléré tel quel dans ces
  # tableaux — `nil` pour tout objet dont le `kind` n'est pas reconnu, même
  # repli qu'une chaîne inconnue de `band_slot?`.
  def sanitize_band_lap_slot(raw)
    return nil unless raw.is_a?(Hash) && raw["kind"] == "mark_lap"

    label = raw["label"].to_s.strip[0, MAX_BAND_LAP_LABEL_LENGTH]
    { "kind" => "mark_lap", "series" => sanitize_series(raw["series"]), "label" => label.presence,
      "color" => sanitize_hex_color(raw["color"]) }.compact
  end

  # L'enveloppe d'un jeton simple avec sa couleur de fond — fixe
  # (`{"slot" => "power", "color" => "#rrggbb"}`) ou conditionnelle
  # (`{"slot" => "speed", "gauge_thresholds" => [...], "gauge_threshold_colors"
  # => [...]}`), voir `BandSlot.parse` (Dart, `ride_preset.dart`). Les deux
  # sont exclusifs — les tranches l'emportent quand les deux sont réglées, une
  # case ne montre jamais deux fonds à la fois. Retombe sur le jeton nu quand
  # ni l'un ni l'autre ne tient : une case sans couleur exploitable n'a aucune
  # raison de rester enveloppée dans ce que l'appli reçoit.
  def sanitize_band_colored_slot(raw)
    slot = raw["slot"]
    return nil unless band_slot?(slot)

    thresholds = sanitize_band_gauge_thresholds(slot, raw)
    return { "slot" => slot, "gauge_thresholds" => thresholds[:thresholds],
              "gauge_threshold_colors" => thresholds[:colors] } if thresholds

    color = sanitize_hex_color(raw["color"])
    color ? { "slot" => slot, "color" => color } : slot
  end

  # Même mécanisme que le fond par tranches d'un composant de grille
  # (`sanitize_block`, `gauge_color_mode == "thresholds"`) : sans objet pour
  # une mesure à zones d'entraînement (elle garde son aplat de zone, voir
  # `ZONE_METRICS`) ou hors du catalogue des mesures — une commande, un son ou
  # un mode de radar n'a pas de valeur numérique à trancher.
  def sanitize_band_gauge_thresholds(slot, raw)
    return nil unless METRICS.include?(slot) && !ZONE_METRICS.include?(slot) &&
      (RANGE_GAUGE_METRICS.include?(slot) || DYNAMIC_GAUGE_METRICS.include?(slot))

    sanitize_gauge_thresholds(raw["gauge_thresholds"], raw["gauge_threshold_colors"])
  end

  # Ce que les quatre canaux du D-Fly déclenchent, par profil de sortie — voir
  # `ButtonSettings.parse` côté Dart (`ride_preset.dart`), qui applique
  # exactement le même repli : une clé de canal absente laisse l'appli à son
  # comportement par défaut (canal 1 = page précédente, canal 2 = page
  # suivante, rien sur 3 et 4), donc `nil` ici plutôt qu'une structure creuse.
  def sanitize_buttons(raw, page_keys)
    return nil unless raw.is_a?(Hash)

    channels = (%w[channel1 channel2 channel3 channel4] + REMOTE_KEYS).filter_map do |channel|
      gestures = sanitize_button_gestures(raw[channel], page_keys)
      [ channel, gestures ] if gestures
    end.to_h

    channels.presence
  end

  # Les sets de commandes (`MAX_BUTTON_SETS`), dans l'ordre du document. Clé
  # unique fabriquée au besoin (`unique_key`), nom tronqué plutôt que rejeté.
  # Un set sans aucune touche reste un set (`buttons` absent, l'appli applique
  # alors ses réglages d'origine) : le supprimer ferait sauter un cran de la
  # rotation que l'utilisateur vient de composer.
  def sanitize_button_sets(raw, page_keys)
    return [] unless raw.is_a?(Array)

    seen = []
    raw.select { |entry| entry.is_a?(Hash) }.first(MAX_BUTTON_SETS).each_with_index.map do |entry, index|
      name = entry["name"].to_s.strip[0, MAX_BUTTON_SET_NAME_LENGTH]
      {
        "key" => unique_key(entry["key"], name, index, seen, fallback_prefix: "set"),
        "name" => name.presence || "Set #{index + 1}",
        "icon" => sanitize_preset_icon(entry),
        "color" => sanitize_hex_color(entry["color"]),
        "buttons" => sanitize_buttons(entry["buttons"], page_keys)
      }.compact
    end
  end

  def sanitize_button_gestures(raw, page_keys)
    return nil unless raw.is_a?(Hash)

    gestures = BUTTON_GESTURES.filter_map do |gesture|
      action = sanitize_button_action(raw[gesture], page_keys)
      [ gesture, action ] if action
    end.to_h

    gestures.presence
  end

  # `go_to_page:<clé>` et `start_lap:<série>` sont les deux jetons composés
  # (voir `BUTTON_ACTIONS`). Le premier ne tient que si la clé désigne une
  # page qui existe réellement dans **ce** profil-ci, une fois assaini —
  # c'est ce qui rend l'éditeur honnête, même raison que
  # `sanitize_default_for` ne garde que des types d'itinéraire connus. Une
  # clé qui ne correspond à aucune page (page supprimée depuis, faute de
  # frappe dans un document composé à la main) est silencieusement
  # abandonnée plutôt que de laisser partir un bouton qui ne fera jamais rien
  # sans qu'on le sache.
  #
  # `start_lap:<série>` n'a pas ce problème : une série est un texte libre
  # (`sanitize_series`, même repli `'default'` que `MarkLapBlock`), jamais
  # invalide — `start_lap` seul reste accepté (série `'default'`) pour un
  # profil composé avant ce réglage.
  def sanitize_button_action(raw, page_keys)
    return nil unless raw.is_a?(String)

    if raw.start_with?("go_to_page:")
      target = raw.delete_prefix("go_to_page:")
      return "go_to_page:#{target}" if page_keys.include?(target)

      return nil
    end

    if raw.start_with?("start_lap:")
      series = sanitize_series(raw.delete_prefix("start_lap:"))
      return "start_lap:#{series}"
    end

    raw if BUTTON_ACTIONS.include?(raw)
  end

  # Les rappels périodiques — boire, manger, entamer une intervalle, ou une
  # tâche à faire une seule fois dans la sortie (`count`). Chacun doit avoir
  # un intervalle et un message pour survivre : l'un sans l'autre
  # composerait un toast muet ou qui ne sonne jamais, ni l'un ni l'autre n'est
  # ce que l'éditeur a demandé. `nil` (et non `[]`) une fois vide : même
  # convention que `sanitize_bands`/`sanitize_notch_sets`, un tableau vide
  # écrit resterait indiscernable d'une absence pour un contrat plus ancien.
  def sanitize_reminders(raw)
    return nil unless raw.is_a?(Array)

    reminders = raw.filter_map { |entry| sanitize_reminder(entry) }.first(MAX_REMINDERS)
    reminders.presence
  end

  def sanitize_reminder(raw)
    return nil unless raw.is_a?(Hash)

    interval = raw["interval_minutes"]
    return nil unless interval.is_a?(Numeric) && interval.positive?

    message = raw["message"].to_s.strip[0, MAX_REMINDER_MESSAGE_LENGTH]
    return nil if message.blank?

    reminder = {
      "interval_minutes" => interval.round.clamp(REMINDER_INTERVAL_MINUTES_RANGE),
      "message" => message,
      "sound" => BELL_SOUNDS.include?(raw["sound"]) ? raw["sound"] : BELL_SOUNDS.first
    }

    # `count` n'est écrit que s'il borne vraiment quelque chose : absent vaut
    # illimité des deux côtés (`ReminderSpec.count` nul côté Dart), une valeur
    # nulle ou négative ne dit rien d'autre et disparaît donc.
    count = raw["count"]
    reminder["count"] = count.round.clamp(REMINDER_COUNT_RANGE) if count.is_a?(Numeric) && count.positive?

    # Même convention que `count` : absent (ou nul/négatif) vaut pas de délai,
    # le comportement d'avant ce réglage, et ne s'écrit donc pas.
    start_after = raw["start_after_minutes"]
    if start_after.is_a?(Numeric) && start_after.positive?
      reminder["start_after_minutes"] = start_after.round.clamp(REMINDER_START_AFTER_MINUTES_RANGE)
    end

    reminder
  end

  # Absent vaut **activé** : un profil écrit à la main, ou venu d'une version
  # antérieure du contrat, ne doit jamais éteindre un capteur en silence. On
  # n'écrit donc que ce qui est explicitement coupé.
  def sanitize_sensors(raw)
    return nil unless raw.is_a?(Hash)

    off = SENSORS.select { |sensor| raw[sensor] == false }
    return nil if off.empty?

    off.index_with(false)
  end

  def sanitize_radar(raw)
    return nil unless raw.is_a?(Hash)

    {
      "close_m" => positive(raw["close_m"], 40),
      "range_m" => positive(raw["range_m"], 140),
      # L'habillage plein écran — les jauges des gouttières, le cadre qui
      # s'embrase, les mètres dans la bande de l'encoche. Coupé, le capteur
      # continue de tourner : les alertes sonores restent, et le radar ne se
      # voit plus que là où on l'a posé (composant `radar`). C'est le réglage de
      # qui veut ses mètres dans une case et un écran par ailleurs intact.
      #
      # Absent vaut **activé**, comme pour les capteurs : un profil venu d'une
      # version antérieure du contrat ne doit pas perdre son alerte en silence,
      # et c'est justement celle qu'on lit du coin de l'œil.
      "overlay" => raw["overlay"] != false,
      "sounds" => raw["sounds"] != false,
      "wake_screen" => raw["wake_screen"] != false,
      "wake_hold_s" => positive(raw["wake_hold_s"], 5)
    }
  end

  # Le seuil d'alerte batterie des capteurs BLE de l'appli, et son son. Même
  # repli que `sanitize_radar` : absent vaut activé, un profil venu d'une
  # version antérieure du contrat ne doit pas perdre son alerte en silence.
  def sanitize_battery(raw)
    return nil unless raw.is_a?(Hash)

    {
      "threshold_percent" => positive(raw["threshold_percent"], 20).clamp(1, 100),
      "sounds" => raw["sounds"] != false
    }
  end

  # Les tonalités de début/fin de col. Même repli que `sanitize_radar` : absent
  # vaut activé, un profil venu d'une version antérieure du contrat ne doit
  # pas perdre le son en silence.
  def sanitize_climb(raw)
    return nil unless raw.is_a?(Hash)

    {
      "sounds" => raw["sounds"] != false,
      # Repli inverse de `sounds` : c'est l'affichage replié (pastille) qui est
      # le comportement d'avant ce réglage, absent doit donc rester replié et
      # non l'ouvrir en grand.
      "expanded_by_default" => raw["expanded_by_default"] == true,
      # Le profil du col deviné en navigation libre (itinéraire BRouter vers le
      # sommet, `useFreeClimbProfile`). Absent vaut activé, comme `sounds` : un
      # profil d'avant ce réglage garde le comportement qu'il avait.
      "free_profile" => raw["free_profile"] != false,
      # La détection elle-même du col en navigation libre (`updateFreeClimbGuess`) :
      # coupée, ni col deviné ni profil. Absent vaut activé, comme les autres.
      "free_detect" => raw["free_detect"] != false
    }
  end

  # Réglages de navigation : boussole verrouillée au départ, et profil de
  # routage (sport + spec BRouter) des calculs faits en roulant. Absent vaut
  # « comme avant » (cap GPS, profil du compte) : on n'écrit donc que ce qui
  # s'écarte du défaut. Le profil est validé par `RoutingProfileSpec` contre les
  # profils proposés pour son sport (les mêmes que les préférences du compte) ;
  # sport ou spec inexploitable = les deux omis, jamais un profil sans son sport.
  def sanitize_navigation(raw)
    return nil unless raw.is_a?(Hash)

    out = {}
    out["compass_locked"] = true if raw["compass_locked"] == true
    sport = raw["routing_sport"]
    allowed = ProfilesController::ALLOWED_ROUTE_PROFILES[sport]
    spec = allowed && RoutingProfileSpec.normalize(raw["routing_profile"], allowed)
    if spec.present?
      out["routing_sport"] = sport
      out["routing_profile"] = spec
    end
    out.presence
  end

  # Les gestes de la carte de navigation dans l'appli (déplacement, veille,
  # recentrage automatique) — pensé pour les gants d'hiver, où deux doigts et
  # un appui long tenu passent mal. Rejoué au WebView par le pont
  # (`setMapControls`, companionBridge.ts) ; le site dans un navigateur ne le
  # voit jamais. Même règle que `sanitize_navigation` : on n'écrit que ce qui
  # s'écarte du défaut, et le défaut est le comportement d'avant ce réglage
  # (deux doigts, appui long, pas de recentrage) — un document ou une appli
  # plus anciens ne changent donc rien.
  MAP_PAN_MODES = %w[two_fingers one_finger].freeze
  MAP_SLEEP_GESTURES = %w[hold double_tap both].freeze
  MAP_AUTO_RECENTER_S = [0, 10, 15, 30, 60].freeze

  def sanitize_map_controls(raw)
    return nil unless raw.is_a?(Hash)

    out = {}
    out["pan"] = raw["pan"] if MAP_PAN_MODES.include?(raw["pan"]) && raw["pan"] != MAP_PAN_MODES.first
    out["sleep"] = raw["sleep"] if MAP_SLEEP_GESTURES.include?(raw["sleep"]) && raw["sleep"] != MAP_SLEEP_GESTURES.first
    delay = raw["auto_recenter_s"]
    out["auto_recenter_s"] = delay if delay.is_a?(Integer) && MAP_AUTO_RECENTER_S.include?(delay) && delay.positive?
    out.presence
  end

  # Les tons de la voix des entraînements (hauteur et débit réglés côté
  # appli, `WorkoutVoiceStyle`). `lively` est le défaut : absent vaut enjoué.
  WORKOUT_VOICE_STYLES = %w[calm lively energetic].freeze
  WORKOUT_VOICE_STYLE_DEFAULT = "lively"
  WORKOUT_VOICE_NAME_MAX = 80

  # La pastille de tronçon en cours (haut d'écran), le popup de changement de
  # tronçon (2-3 s au centre) et les tonalités de jalon (`WorkoutCuePlayer`) —
  # les seuls repères d'un programme d'entraînement en dehors des blocs qu'on
  # peut poser sur une page (`workout_segment`/`workout_remaining`/
  # `workout_status`) et des cases de bandeau/encoche (`BAND_WORKOUT`).
  # Absent vaut activé pour les trois, même logique que `sanitize_climb`.
  def sanitize_workout(raw)
    return nil unless raw.is_a?(Hash)

    out = {
      "badge" => raw["badge"] != false,
      "popup" => raw["popup"] != false,
      "sounds" => raw["sounds"] != false,
      # Le ton de la synthèse vocale des descriptions de tronçon. Un style
      # inconnu retombe sur le défaut plutôt que de faire perdre le profil.
      "voice_style" => WORKOUT_VOICE_STYLES.include?(raw["voice_style"]) ? raw["voice_style"] : WORKOUT_VOICE_STYLE_DEFAULT
    }
    # Une voix précise, par son nom côté Android. Le site ne peut pas
    # l'énumérer (elle dépend du téléphone) : texte libre, borné, et omis
    # s'il est vide — l'appli choisit alors elle-même la meilleure voix française.
    voice = raw["voice_name"]
    voice = voice.strip[0, WORKOUT_VOICE_NAME_MAX] if voice.is_a?(String)
    out["voice_name"] = voice if voice.present?
    out
  end

  # Le toast d'ouverture de tour (bandeau/encoche/page, Di2, col — la série
  # `workout` en est écartée côté appli, voir `RideShellPage._onLapStarted`,
  # elle a déjà sa propre annonce sous `sanitize_workout`).
  #
  # Repli inverse de `sanitize_climb`/`sanitize_workout` : absent vaut
  # *désactivé*. Ces deux-là gardent un comportement déjà livré avant qu'on
  # puisse le couper ; ce toast est un ajout, un profil qui n'a jamais touché
  # ce réglage doit garder l'écran exactement tel qu'il était avant qu'il
  # existe — même logique que `sanitize_notch_sets`/`sanitize_reminders`.
  def sanitize_lap_toast(raw)
    return nil unless raw.is_a?(Hash)

    {
      "toast" => raw["toast"] == true
    }
  end

  def sanitize_lighting(raw)
    return nil unless raw.is_a?(Hash)

    {
      "night_lux" => positive(raw["night_lux"], 30),
      "day_lux" => positive(raw["day_lux"], 5000),
      "dwell_s" => positive(raw["dwell_s"], 90),
      "alert_distance_m" => positive(raw["alert_distance_m"], 150),
      "flash_at_night" => raw["flash_at_night"] == true,
      "off_in_daylight" => raw["off_in_daylight"] == true,
      "front_day_running" => raw["front_day_running"] != false
    }
  end

  # Jamais sous 1 % : à zéro, certains appareils coupent franchement le
  # rétroéclairage et le bandeau devient illisible même de nuit. L'appli borne de
  # son côté ; borner ici évite d'écrire un document qu'elle corrigera.
  def sanitize_screen(raw)
    return nil unless raw.is_a?(Hash)
    return nil unless raw["dim_level"].is_a?(Numeric)

    { "dim_level" => raw["dim_level"].to_f.clamp(0.01, 1.0) }
  end

  # Couleur/largeur/opacité de la ligne du trajet réellement parcouru,
  # dessinée par `RouteNavigation.vue` par-dessus le tracé prévu — jamais
  # calculée côté Rails, seulement transmise au pont puis à la page. Même
  # forme que `sanitize_radar`/`sanitize_lighting`.
  def sanitize_traveled_path(raw)
    return nil unless raw.is_a?(Hash)

    {
      "color" => sanitize_hex_color(raw["color"]) || DEFAULT_TRAVELED_PATH_COLOR,
      "width" => positive(raw["width"], 4),
      "opacity" => raw["opacity"].is_a?(Numeric) ? raw["opacity"].to_f.clamp(0.0, 1.0) : 0.85
    }
  end

  def clamp_side(value)
    value.to_i.clamp(1, MAX_GRID_SIDE)
  end

  def positive(value, fallback)
    return fallback unless value.is_a?(Numeric) && value.positive?

    value
  end

  # `nil` plutôt qu'un repli : contrairement à `positive`, il n'y a pas de
  # valeur par défaut sensée pour la plage d'une jauge, et une plage à moitié
  # inventée (un seul des deux bornes gardée) serait pire qu'aucune plage —
  # `min`/`max` restent alors absents, et le bloc retombe sur le chiffre plein
  # cadre. La pente peut être négative, donc pas de `positive` ici.
  def sanitize_range(min, max)
    return nil unless min.is_a?(Numeric) && max.is_a?(Numeric) && min < max

    { "min" => min.to_f, "max" => max.to_f }
  end

  def raw_array(value)
    value.is_a?(Array) ? value : []
  end

  # La page Effort du tableau de bord intégré, mot pour mot celle du Dart
  # (`RidePreset.builtIn`). Sert de filet quand un profil perd toutes ses pages.
  def builtin_effort_page
    {
      "kind" => "list", "key" => "effort", "title" => "Effort",
      "blocks" => [
        { "kind" => "recording", "mode" => "full" },
        { "kind" => "zones", "source" => "hr", "mode" => "bar" },
        { "kind" => "zones", "source" => "power", "mode" => "bar" },
        { "kind" => "averages", "mode" => "cards" },
        { "kind" => "nav_state", "mode" => "full" }
      ]
    }
  end

  def builtin_bands
    [
      band(%w[duration distance speed power]),
      band(%w[heart_rate hr_zone power power_zone])
    ]
  end

  # Route : la carte d'abord, l'effort ensuite, les chiffres en grille.
  def road
    {
      "key" => "road",
      "name" => "Route",
      "description" => "Carte, effort et chiffres — la sortie complète.",
      "activities" => %w[cycling],
      "default_for" => %w[cycling],
      "pages" => [
        { "kind" => "map", "key" => "map" },
        {
          "kind" => "list", "key" => "effort", "title" => "Effort",
          "blocks" => [
            { "kind" => "recording", "mode" => "full" },
            { "kind" => "zones", "source" => "hr", "mode" => "bar" },
            { "kind" => "zones", "source" => "power", "mode" => "bar" },
            { "kind" => "averages", "mode" => "cards" }
          ]
        },
        {
          "kind" => "grid", "key" => "chiffres", "title" => "Chiffres", "rows" => 4, "cols" => 3,
          "cells" => [
            { "row" => 0, "col" => 0, "block" => metric("speed", "big") },
            { "row" => 0, "col" => 1, "block" => metric("distance", "compact") },
            { "row" => 0, "col" => 2, "block" => metric("ascent", "compact") },
            # La pente sur toute la largeur, et en gros : c'est en montant qu'on
            # la lit, à 8 km/h, le regard sur la route. Sous le D+ qui la cumule,
            # parce que c'en est l'instant — la ligne du dessus dit le chemin
            # parcouru, celle-ci dit le mètre sous les roues.
            { "row" => 1, "col" => 0, "col_span" => 3, "block" => metric("grade", "big") },
            # La ligne fusionnée : la barre des zones garde toute son information
            # sans sa légende, qui ne tiendrait pas dans une cellule.
            { "row" => 2, "col" => 0, "col_span" => 3,
              "block" => { "kind" => "zones", "source" => "power", "mode" => "bar_only" } },
            { "row" => 3, "col" => 0, "block" => metric("power", "zone") },
            { "row" => 3, "col" => 1, "col_span" => 2, "block" => metric("heart_rate", "gauge") }
          ]
        }
      ],
      "bands" => [
        band(%w[duration distance speed power]),
        band(%w[heart_rate hr_zone power power_zone])
      ]
    }
  end

  # VTT : mêmes capteurs, mais un seuil de proximité radar plus court — on n'y roule
  # pas à la même vitesse, et une alerte à 140 m sur un single-track ne veut rien
  # dire. Pas de page de listes : on n'y consulte pas ses moyennes.
  def mtb
    {
      "key" => "mtb",
      "name" => "VTT",
      "description" => "Carte et effort seulement, radar rapproché.",
      "activities" => %w[mtb],
      "default_for" => %w[mtb],
      "pages" => [
        { "kind" => "map", "key" => "map" },
        {
          "kind" => "grid", "key" => "effort", "title" => "Effort", "rows" => 2, "cols" => 2,
          "cells" => [
            { "row" => 0, "col" => 0, "block" => metric("heart_rate", "zone") },
            { "row" => 0, "col" => 1, "block" => metric("ascent", "big") },
            { "row" => 1, "col" => 0, "col_span" => 2,
              "block" => { "kind" => "recording", "mode" => "full" } }
          ]
        }
      ],
      "bands" => [
        band(%w[duration distance speed heart_rate]),
        band(%w[heart_rate hr_zone ascent cadence])
      ],
      "radar" => { "close_m" => 25, "range_m" => 80 }
    }
  end

  # Home-trainer : **pas de page carte du tout**.
  #
  # Ce n'est pas une carte qu'on masque, c'est un WebView qu'on ne charge pas : ni
  # pont, ni tuiles, ni service worker. Et pas de GPS non plus — donc pas de service
  # au premier plan ni de notification, pour une trace qui ne dirait rien. Le
  # baromètre et le radar suivent, pour les mêmes raisons.
  def trainer
    {
      "key" => "trainer",
      "name" => "Home-trainer",
      "description" => "Sans carte ni GPS — pour rouler à l'intérieur.",
      "pages" => [
        {
          "kind" => "grid", "key" => "seance-grille", "title" => "Séance", "rows" => 2, "cols" => 2,
          "cells" => [
            { "row" => 0, "col" => 0, "col_span" => 2, "block" => metric("power", "zone") },
            { "row" => 1, "col" => 0, "block" => metric("cadence", "big") },
            { "row" => 1, "col" => 1, "block" => metric("heart_rate", "gauge") }
          ]
        },
        {
          "kind" => "list", "key" => "seance-liste", "title" => "Séance",
          "blocks" => [
            { "kind" => "recording", "mode" => "full" },
            { "kind" => "zones", "source" => "power", "mode" => "bar" },
            { "kind" => "averages", "mode" => "cards" }
          ]
        }
      ],
      "bands" => [
        band(%w[duration power cadence heart_rate]),
        band(%w[power_avg power_np calories duration])
      ],
      "sensors" => {
        "gps" => false, "barometer" => false, "light" => false,
        "compass" => false, "radar" => false
      }
    }
  end

  # Écrit directement au format final (`layout`, pas `mode`) : ces profils par
  # défaut ne repassent jamais par `sanitize_block`, contrairement à un profil
  # composé dans l'éditeur. `LEGACY_LAYOUTS` porte déjà la traduction de
  # chacun de ces anciens noms de mode — une seule table à tenir à jour pour
  # que ces profils gardent le même aspect qu'avant ce chantier.
  def metric(key, mode)
    { "kind" => "metric", "metric" => key, "layout" => LEGACY_LAYOUTS.fetch(mode) }
  end

  # Quatre mesures au plus : au-delà, les chiffres du bandeau deviennent trop petits
  # pour être lus d'un coup d'œil en roulant, ce qui est son seul usage. L'appli
  # tronque de son côté ; couper ici évite d'écrire un document qu'elle corrigera.
  def band(metrics)
    { "metrics" => metrics.first(4) }
  end
end
