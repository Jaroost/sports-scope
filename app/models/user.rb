class User < ApplicationRecord
  # Réglages par défaut d'UN sport (cf. DEFAULT_PREFERENCES["sports"]). Tout ce qui
  # dépend de la pratique vit ici : on roule vite sur route et lentement en montagne,
  # un « col » à vélo n'est pas un col à pied, et le fond de carte utile n'est pas le
  # même. Les arguments sont les réglages que l'on différencie d'un sport à l'autre ;
  # le reste part sur des valeurs communes, à charge de l'utilisateur de les ajuster.
  def self.sport_defaults(speed:, route_profile:, turn_anomaly_m:, climb_detection:, overlays: [])
    {
      # Vitesse moyenne (km/h) — estimation du temps de parcours.
      "speed" => speed,
      # Profil de routage BRouter. Miroir du catalogue front (brouter.ts /
      # PROFILES_BY_SPORT) ; assaini contre ProfilesController::ALLOWED_ROUTE_PROFILES.
      "route_profile" => route_profile,
      # Détection d'amas de virages dans le créateur : diamètre (m) du cercle sous lequel
      # un groupe d'au moins 3 virages BRouter est signalé comme anomalie (typiquement un
      # point d'étape posé à côté de la route, qui fait crocheter le routage). Les sentiers
      # (rando/VTT) enchaînent des virages serrés légitimes (lacets) : un diamètre plus
      # petit y limite les faux positifs.
      "turn_anomaly_m" => turn_anomaly_m,
      # Avertissement « point accroché au loin » dans le créateur : écart (m) au-delà duquel
      # l'écart entre le point cliqué et le tracé obtenu est signalé. BRouter projette chaque
      # point sur la voie routable la plus proche ; un grand écart trahit l'absence de chemin
      # à l'endroit voulu. Commun aux sports faute d'élément justifiant de les différencier :
      # mesuré sur les itinéraires vélo existants, l'écart normal est de 1,2 m (médiane) à
      # 7,2 m (p90), donc 25 m ne signale que les vrais trous — à ajuster si les sentiers
      # (données OSM plus lacunaires) se révèlent trop bavards.
      "snap_warn_m" => 25,
      "map" => {
        "overlays" => overlays, # couches transparentes actives (SuisseMobile/swisstopo)
      },
      # Tracé de l'itinéraire dans le créateur (hors mode pente pour la couleur).
      "route" => {
        "color" => "#7c3aed",
        "opacity" => 0.8,   # 0–1, s'applique dans tous les modes
        "width" => 5,       # épaisseur (px)
      },
      "climb_detection" => climb_detection,
      # Navigation guidée : aspect du tracé, indicateurs de direction, et distances/cadences
      # des annonces de virage. Communes à tous les sports par défaut — elles dépendent de la
      # vitesse réelle du moment et du goût de chacun, que l'utilisateur seul connaît — mais
      # réglables séparément : on ne lit pas une carte au guidon comme un sentier à pied.
      "navigation" => {
        "line_width" => 40,         # largeur (px) du tracé sur la carte de navigation
        "line_color" => "#7c3aed",  # couleur du tracé restant
        "line_opacity" => 0.8,      # opacité (0–1) du tracé
        "turn_marker_size" => 25,          # rayon (px) des pastilles de changement de direction
        "turn_marker_color" => "#f97316",  # couleur de la pastille
        "turn_marker_icon_color" => "#ffffff", # couleur de la flèche / du numéro de sortie
        "turn_alert_m" => 100,   # distance à laquelle l'annonce sonore se déclenche
        "turn_hint_m" => 150,    # distance à laquelle l'indicateur visuel apparaît
        "turn_urgent_m" => 50,   # distance à laquelle la card passe en orange
        "turn_now_m" => 15,      # distance avant un virage à partir de laquelle la pastille bascule en confirmation verte (« maintenant »)
        "turn_repeat_count" => 3, # nombre de lectures du son à la suite à chaque annonce d'un virage lointain (1–10)
        "turn_repeat" => false,   # rejouer périodiquement le paquet d'annonces d'un virage lointain (sinon une seule fois)
        "turn_repeat_ms" => 2000, # intervalle entre deux répétitions du son de virage
        "turn_repeat_urgent_count" => 5, # nombre de lectures du son à la suite à chaque annonce d'un virage proche (zone orange)
        "turn_repeat_urgent" => false,   # rejouer périodiquement le paquet d'annonces d'un virage proche
        "turn_repeat_urgent_ms" => 1000, # intervalle entre deux répétitions quand le virage est proche (zone orange)
        "turn_green_hold_m" => 100, # distance parcourue après un virage pendant laquelle la confirmation verte reste affichée
        "turn_green_hold_s" => 10,  # durée max (s) d'affichage de la confirmation verte — elle disparaît au premier des deux : distance ou temps
      },
    }
  end

  # Sports gérés, dans leur ordre d'affichage. Miroir du type `Sport` côté front
  # (userPreferences.ts) et de ProfilesController::ALLOWED_SPORTS.
  SPORTS = %w[cycling mtb hiking snowshoe nordic skitour].freeze

  # Préférences par défaut du créateur d'itinéraire. Sert à la fois de valeurs
  # initiales et de schéma de référence (clés autorisées + types) pour assainir
  # les payloads entrants — cf. ProfilesController.
  # Sections réorganisables de l'onglet Statistiques d'une activité, dans leur ordre
  # par défaut. Miroir de ACTIVITY_STATS_SECTION_KEYS (userPreferences.ts).
  ACTIVITY_STATS_SECTION_KEYS = %w[
    efforts segment runs tour swim training overview laps climbs thresholds power_curve peak_powers splits intervals
  ].freeze

  # Blocs de la page d'accueil (connecté), dans leur ordre par défaut : chaque clé est un
  # partiel `pages/home/_<clé>`. Défini avant DEFAULT_PREFERENCES, qui s'en sert.
  HOME_BLOCK_KEYS = %w[actions chain plan friends_feed buttons].freeze

  DEFAULT_PREFERENCES = {
    # Menus de la barre de navigation : liste ordonnée (l'ordre = ordre d'affichage)
    # d'items {clé, visible}. L'utilisateur peut réordonner et masquer chaque menu
    # depuis son profil. Les clés sont validées contre NAVBAR_ITEM_KEYS ; tout menu
    # connu absent du tableau stocké est réinjecté (visible) par normalize_navbar_items,
    # de sorte qu'un menu ajouté plus tard apparaisse pour les comptes existants.
    # Chaque menu porte deux interrupteurs indépendants : `visible` (présent dans la
    # barre de navigation) et `home` (présent comme bouton sur la page d'accueil).
    "navbar" => {
      "items" => [
        { "key" => "dashboard", "visible" => true, "home" => true },
        { "key" => "routes", "visible" => true, "home" => true },
        { "key" => "new_route", "visible" => true, "home" => true },
        { "key" => "free_navigate", "visible" => true, "home" => true },
        { "key" => "chains", "visible" => true, "home" => true },
      ],
    },
    "points_of_interest" => {
      "show_cemeteries" => true,
      "show_bakeries" => true,
      "show_localities" => false,
      "show_water" => true,
      "show_food" => false,
      "show_viewpoints" => false,
      "show_cols" => true,
      "show_toilets" => false,
      "show_picnic" => false,
      "show_parking" => false,
      "show_supermarkets" => false,
      "show_stations" => false,
      "show_fuel" => false,
      "radius_m" => 1500,
      "alert_m" => 100,    # distance (m) à laquelle un POI proche déclenche la notification de navigation
    },
    # Navigation guidée (mode GPS) — réglages propres, indépendants du créateur : fond de
    # carte, caméra qui suit le coureur, son et recalcul. L'aspect du tracé, les indicateurs
    # de direction et les distances d'annonce, eux, sont propres au sport (cf. sport_defaults).
    # Fond de carte favori et bascule automatique : réglages COMMUNS à tous les sports
    # (`default_style` = le favori). `fallback_styles` : fonds de secours par ordre
    # d'essai, pris quand le favori n'a plus de tuiles lisibles sous la vue ; `auto_switch` :
    # basculer seul selon la couverture.
    "map_switch" => {
      "default_style" => "cyclosm",
      "fallback_styles" => [],
      "auto_switch" => false,
    },
    "navigation" => {
      "default_style" => "swissgrau",
      "zoom" => 17,      # zoom de la caméra de suivi
      "nav_fps" => 8,      # fréquence de la boucle d'animation (0.5–60 fps)
      "sound_volume" => 100, # volume général des alertes sonores de navigation, en % du volume de base
      "auto_map_style" => true, # changer le fond de carte selon la zone traversée pendant la navigation
      "show_climb_card" => true, # afficher le profil des cols (graphique d'altitude) pendant la navigation
      "auto_reroute" => true, # recalculer automatiquement l'itinéraire dès qu'on quitte le tracé (hors-course)
      "auto_reroute_cooldown_s" => 10, # délai (s) entre deux recalculs automatiques tant qu'on reste hors-course
    },
    # Recherche de lieux (barre de recherche du créateur d'itinéraire) : liste
    # ordonnée de pays privilégiés (ISO 3166-1 alpha-2). Passée en `countrycodes`
    # à Nominatim et utilisée pour trier les résultats. Si aucun résultat dans ces
    # pays, le front retombe sur une recherche mondiale (cf. RouteBuilderMap).
    "search" => {
      "country_codes" => %w[ch fr it at de],
      "worldwide_fallback" => false, # étendre au monde entier si aucun résultat dans les pays ci-dessus
    },
    "display" => {
      "default_sport" => "cycling",   # cycling | mtb | hiking | snowshoe | nordic | skitour — sport des pages sans itinéraire
      "show_grade_colors" => true,
      "show_elevation_chart" => true,
      # Widget de cirage de chaîne sur la page d'accueil (n'apparaît de toute façon
      # que si Strava est lié — cf. pages/home.html.erb).
      "show_chain_widget" => true,
      # Widget « plan du jour » (charge d'entraînement) sur l'accueil (n'apparaît que
      # s'il y a des activités — cf. pages/home.html.erb).
      "show_performance_widget" => true,
      # Activités des amis sur l'accueil (cf. pages/home.html.erb).
      "show_friends_feed" => true,
      # Ordre des blocs de l'accueil (HOME_BLOCK_KEYS).
      "home_order" => HOME_BLOCK_KEYS,
    },
    # Réglages dépendant de la pratique. Le sport courant est celui de l'itinéraire
    # ouvert (Route#activity), ou `display.default_sport` à défaut — cf. sportPreferences()
    # côté front. Clés de premier niveau : SPORTS.
    #
    # Sur climb_detection, `min_grade` est comparé à la pente LISSÉE point par point (pas à
    # la moyenne du col) : c'est lui qui ouvre et ferme une montée. L'altitude étant
    # quantifiée au mètre, une fenêtre de lissage de w mètres laisse un bruit de pente de
    # ±100/w % ; un `min_grade` sous ce bruit hache la montée en tronçons. D'où le couple
    # (grade_smoothing_m, min_grade) calé partout sur min_grade ≈ 2 × 100/grade_smoothing_m.
    "sports" => {
      # Sur route, tout ce qui dépasse le faux plat (3 %) monte. Les cols enchaînent des
      # rampes séparées de replats parfois longs : on fusionne large (500 m).
      "cycling" => sport_defaults(
        speed: 18, route_profile: "preset-cycling-trekking", turn_anomaly_m: 100,
        climb_detection: {
          "min_grade" => 3,        # pente lissée au-delà de laquelle « ça monte » (%)
          "min_gain_m" => 50,      # dénivelé positif minimal (m)
          "min_length_m" => 500,   # longueur minimale (m)
          # Fenêtre horizontale (m) de lissage de la pente : l'altitude est quantifiée au
          # mètre, sans lissage la pente entre sommets voisins devient aberrante (cf. front).
          "grade_smoothing_m" => 60,
          # Écart (m) en deçà duquel deux montées consécutives sont fusionnées en un seul col.
          "merge_gap_m" => 500,
        }
      ),
      # Sur chemin, les montées sont plus courtes et plus hachées : on abaisse la longueur
      # minimale et on fusionne moins loin, sous peine d'agréger deux bosses distinctes.
      "mtb" => sport_defaults(
        speed: 14, route_profile: "preset-mtb-gravel", turn_anomaly_m: 80,
        climb_detection: {
          "min_grade" => 4, "min_gain_m" => 50, "min_length_m" => 300,
          "grade_smoothing_m" => 40, "merge_gap_m" => 300,
        }
      ),
      # À pied, les montées sont bien plus raides (un sentier de montagne tourne autour de
      # 15 %) et bien plus courtes : sans seuils propres, tout le tracé serait un col. Sous
      # 6 % on marche à plat, et une bosse de moins de 100 m de D+ n'est pas une montée.
      "hiking" => sport_defaults(
        speed: 4.5, route_profile: "preset-hiking-mountain", turn_anomaly_m: 60,
        climb_detection: {
          "min_grade" => 6, "min_gain_m" => 100, "min_length_m" => 250,
          "grade_smoothing_m" => 30, "merge_gap_m" => 200,
        }
      ),
      # Raquettes : l'allure d'une rando, ralentie par la neige.
      "snowshoe" => sport_defaults(
        speed: 3, route_profile: "snowshoe", turn_anomaly_m: 60, overlays: [ "schneeschuhrouten" ],
        climb_detection: {
          "min_grade" => 6, "min_gain_m" => 100, "min_length_m" => 250,
          "grade_smoothing_m" => 30, "merge_gap_m" => 200,
        }
      ),
      # Ski de fond : sur le plat on glisse, d'où des seuils de montée plus bas qu'à pied.
      "nordic" => sport_defaults(
        speed: 10, route_profile: "nordic", turn_anomaly_m: 80, overlays: [ "nordic_pistes" ],
        climb_detection: {
          "min_grade" => 4, "min_gain_m" => 50, "min_length_m" => 300,
          "grade_smoothing_m" => 40, "merge_gap_m" => 300,
        }
      ),
      # À ski : mêmes seuils qu'à pied, et le réseau à skis affiché d'office.
      "skitour" => sport_defaults(
        speed: 4, route_profile: "skitour", turn_anomaly_m: 60, overlays: [ "skitouren" ],
        climb_detection: {
          "min_grade" => 6, "min_gain_m" => 100, "min_length_m" => 250,
          "grade_smoothing_m" => 30, "merge_gap_m" => 200,
        }
      ),
    },
    # Seuils physiologiques de l'athlète, pour l'analyse d'entraînement (page Performances).
    # `ftp_manual` (watts) surcharge l'estimation automatique de la FTP quand elle est
    # renseignée (ex. issue d'un test officiel) ; `ftp_manual_at` date cette saisie.
    # `weight_kg` sert au calcul des W/kg. Tous nuls par défaut (aucune saisie).
    "athlete" => {
      "ftp_manual" => nil,
      "ftp_manual_at" => nil,
      "weight_kg" => nil,
      # Pesées datées `[{"date" => "2026-03-01", "kg" => 72.5}]` : les W/kg d'une sortie
      # se calculent avec le poids connu à sa date. `weight_kg` en est le dernier.
      "weights" => [],
      # Seuil de fréquence cardiaque (LTHR, bpm) : ancre du hrTSS pour les sorties sans
      # puissance. Estimé automatiquement (cf. TrainingLoad) mais surchargé si renseigné.
      "lthr_manual" => nil,
      "lthr_manual_at" => nil,
      # Vitesse critique de nage (s aux 100 m) ; nil = estimée (cf. SwimMetrics).
      "css_manual" => nil,
    },
    # Ce que l'athlète cherche à faire de sa charge — l'objectif générique, et la
    # sortie qu'il prépare. C'est ce couple qui fixe le plancher de fatigue toléré,
    # donc la charge que la reco du jour s'autorise (cf. useTrainingPlan.ts).
    #
    # Ces deux réglages ont d'abord vécu dans le `localStorage` du navigateur, ce qui
    # allait tant qu'ils ne servaient qu'à la page qui les avait écrits. Ils ne
    # tiennent plus : l'application compagnon affiche le même budget au guidon, et
    # elle lit le site depuis le WebView de l'appareil — un autre stockage local, donc
    # un autre objectif, donc un autre plafond que celui de la page Performances. Un
    # réglage de compte est du reste ce qu'il aurait toujours dû être : on ne change
    # pas d'objectif d'entraînement en changeant de navigateur.
    #
    # `event` est nul tant qu'aucune sortie n'est visée ; renseigné, c'est
    # `{ "date" => "2026-09-12", "distance_km" => 120, "intensity" => "tempo" }`,
    # et c'est alors l'affûtage qui pilote la charge à la place de l'objectif.
    "training" => {
      "goal" => "improve_slow",
      "event" => nil,
    },
    # Onglet Statistiques d'une activité : sections dans l'ordre d'affichage, chacune
    # masquable. Même patron que la navbar (liste ordonnée d'items {clé, visible},
    # normalisée par normalize_activity_stats_sections). Réglage de compte et non de
    # navigateur : la disposition composée sur l'ordinateur vaut aussi au téléphone.
    "activity_stats" => {
      "sections" => ACTIVITY_STATS_SECTION_KEYS.map { |key| { "key" => key, "visible" => true } },
    },
    # Amis : visibilité par défaut des sorties (`private` | `friends`). Une sortie peut
    # surcharger ce défaut dans les deux sens (`friends_visible`, cf. FriendVisibility).
    # Privé par défaut : rien n'est vu sans décision explicite.
    # `discoverable` : n'apparaît dans la recherche d'amis (nom / e-mail partiel) que si
    # vrai. Faux par défaut ; l'ajout par adresse e-mail exacte reste possible.
    "friends" => {
      "default_visibility" => "private",
      "discoverable" => false,
    },
  }.freeze

  # Ne garde que les clés connues, dédoublonnées, dans l'ordre reçu ; un bloc connu absent
  # (ajouté depuis l'enregistrement) est réinjecté en fin de liste.
  def self.normalize_home_order(raw)
    keys = Array(raw).map(&:to_s).select { |k| HOME_BLOCK_KEYS.include?(k) }.uniq
    keys + (HOME_BLOCK_KEYS - keys)
  end

  FRIEND_VISIBILITIES = %w[private friends].freeze

  # Menus de navigation configurables, dans leur ordre par défaut. Source de vérité des
  # clés autorisées : la définition (chemin, icône, libellé) vit côté vue (NavbarHelper)
  # et côté éditeur (UserProfile.vue). Ajouter un menu : une clé ici + l'entrée
  # correspondante dans NavbarHelper::NAVBAR_ITEM_DEFS et UserProfile.vue.
  NAVBAR_ITEM_KEYS = %w[dashboard performance routes new_route free_navigate chains training_programs friends].freeze

  # Assainit/normalise un tableau d'items de navbar reçu (front ou base) : ne garde que
  # les clés connues, dédoublonnées, dans l'ordre reçu, en coercant `visible` et `home`
  # en booléens ; puis réinjecte (visible + sur l'accueil) tout menu connu absent, afin
  # qu'un menu ajouté plus tard apparaisse pour les comptes existants. Retourne toujours
  # la liste complète et valide.
  def self.normalize_navbar_items(raw)
    raw = [] unless raw.is_a?(Array)
    by_key = {}
    raw.each do |item|
      next unless item.is_a?(Hash)
      key = (item["key"] || item[:key]).to_s
      next unless NAVBAR_ITEM_KEYS.include?(key) && !by_key.key?(key)
      by_key[key] = {
        "key" => key,
        "visible" => coerce_navbar_flag(item, "visible", :visible),
        "home" => coerce_navbar_flag(item, "home", :home),
      }
    end
    NAVBAR_ITEM_KEYS.each { |key| by_key[key] ||= { "key" => key, "visible" => true, "home" => true } }
    by_key.values
  end

  # Lit un drapeau booléen d'item de navbar (`visible`/`home`) en acceptant les clés
  # string ou symbole ; absent ou nil ⇒ true (le menu est actif par défaut).
  def self.coerce_navbar_flag(item, str_key, sym_key)
    value = item.key?(str_key) ? item[str_key] : item[sym_key]
    value.nil? ? true : ActiveModel::Type::Boolean.new.cast(value)
  end

  # Même contrat que normalize_navbar_items pour les sections de l'onglet Statistiques :
  # clés connues seulement, dédoublonnées, dans l'ordre reçu ; une section connue absente
  # (ajoutée après l'enregistrement de la disposition) est réinjectée visible juste après
  # sa voisine de l'ordre par défaut, plutôt qu'en fin de liste.
  def self.normalize_activity_stats_sections(raw)
    raw = [] unless raw.is_a?(Array)
    by_key = {}
    raw.each do |item|
      next unless item.is_a?(Hash)
      key = (item["key"] || item[:key]).to_s
      next unless ACTIVITY_STATS_SECTION_KEYS.include?(key) && !by_key.key?(key)
      by_key[key] = { "key" => key, "visible" => coerce_navbar_flag(item, "visible", :visible) }
    end
    result = by_key.values
    ACTIVITY_STATS_SECTION_KEYS.each_with_index do |key, i|
      next if by_key.key?(key)
      prev = i.positive? ? result.index { |s| s["key"] == ACTIVITY_STATS_SECTION_KEYS[i - 1] } : nil
      result.insert(prev ? prev + 1 : 0, { "key" => key, "visible" => true })
      by_key[key] = true
    end
    result
  end

  has_many :chart_layouts, dependent: :destroy
  has_many :routing_profiles, dependent: :destroy
  has_many :routes, dependent: :destroy
  has_many :training_programs, dependent: :destroy
  # Itinéraires d'autrui ouverts via un lien partagé (cf. OpenedRoute).
  has_many :opened_routes, dependent: :destroy
  has_one :live_share, dependent: :destroy
  has_many :pois, dependent: :destroy
  # Itinéraires accrochés à un jour (planification de la semaine, cf. PlannedRide).
  has_many :planned_rides, dependent: :destroy
  has_many :imported_activities, dependent: :destroy
  has_many :strava_activities, dependent: :destroy
  has_many :strava_backfill_runs, dependent: :destroy
  has_many :strava_gears, dependent: :destroy
  has_many :bikes, dependent: :destroy
  # Types de pièce custom déclarés par l'utilisateur (cf. PartType) — s'ajoutent aux
  # types globaux (pneu, roue, pédalier, cassette, chaîne, frein hydraulique).
  has_many :part_types, dependent: :destroy
  # Noms donnés aux segments découverts automatiquement (cf. NamedSegment).
  has_many :named_segments, dependent: :destroy

  # Amitié : une ligne `Friendship` par paire, dans un sens ou dans l'autre.
  has_many :sent_friendships, class_name: "Friendship", foreign_key: :requester_id, dependent: :destroy, inverse_of: :requester
  has_many :received_friendships, class_name: "Friendship", foreign_key: :addressee_id, dependent: :destroy, inverse_of: :addressee
  # Itinéraires d'autrui partagés explicitement avec moi (cf. RouteShare).
  has_many :route_shares, dependent: :destroy
  has_secure_token :friend_invite_token
  has_many :friend_invitations, foreign_key: :inviter_id, dependent: :destroy, inverse_of: :inviter
  after_create :claim_friend_invitations

  validates :keycloak_uid, presence: true, uniqueness: true
  validates :email, presence: true, uniqueness: true

  # Les invitations par mail faites avant que ce compte n'existe deviennent des demandes
  # d'ami (de l'invitant vers moi), à accepter comme n'importe quelle demande.
  def claim_friend_invitations
    FriendInvitation.where(email: email.to_s.downcase).includes(:inviter).find_each do |invitation|
      Friendship.create(requester: invitation.inviter, addressee: self)
      invitation.destroy
    end
  end

  # Ids des amis (amitiés acceptées uniquement).
  def friend_ids
    Friendship.accepted.involving(self).pluck(:requester_id, :addressee_id).flatten.uniq - [id]
  end

  def friends
    User.where(id: friend_ids)
  end

  def friends_with?(other)
    other.present? && other.id != id && Friendship.accepted.between(self, other).present?
  end

  def friends_discoverable?
    preferences_with_defaults.dig("friends", "discoverable") == true
  end

  MIN_FRIEND_SEARCH_LENGTH = 3
  FRIEND_SEARCH_LIMIT = 8

  # Suggestions d'amis pour une saisie libre (prénom, nom, fragment d'e-mail). Ne
  # renvoie que les comptes qui ont accepté d'apparaître (`friends.discoverable`),
  # jamais moi-même ni quelqu'un déjà lié à moi (ami ou demande en cours).
  # Chaque mot de la saisie doit se retrouver dans le nom OU l'e-mail, dans n'importe
  # quel ordre (« jaquet antoine » trouve « Antoine Jaquet »).
  def self.friend_suggestions(query, for_user:)
    terms = query.to_s.strip.split(/\s+/).first(4)
    return none if terms.sum(&:length) < MIN_FRIEND_SEARCH_LENGTH

    linked = Friendship.involving(for_user).pluck(:requester_id, :addressee_id).flatten.uniq
    scope = where("(users.preferences #> '{friends,discoverable}') = 'true'::jsonb")
              .where.not(id: linked + [for_user.id])
    terms.each do |term|
      like = "%#{sanitize_sql_like(term)}%"
      scope = scope.where("users.display_name ILIKE :q OR users.email ILIKE :q", q: like)
    end
    scope.order(:display_name).limit(FRIEND_SEARCH_LIMIT)
  end

  # Visibilité par défaut de mes sorties auprès de mes amis.
  def friends_default_visibility
    value = preferences_with_defaults.dig("friends", "default_visibility")
    FRIEND_VISIBILITIES.include?(value) ? value : "private"
  end

  def self.from_keycloak(auth)
    user = find_or_initialize_by(keycloak_uid: auth.uid)
    user.email = auth.info.email
    user.display_name = auth.info.name.presence || auth.info.email
    user.roles = roles_from_token(auth.credentials.token)
    user.save!
    user
  end

  # Extrait les rôles de realm Keycloak de l'access token JWT. Le token vient de
  # Keycloak via le flow OIDC code (TLS) ; on décode simplement le payload.
  def self.roles_from_token(access_token)
    payload = access_token.to_s.split(".")[1]
    return [] unless payload

    claims = JSON.parse(Base64.urlsafe_decode64(payload + "=" * (-payload.length % 4)))
    Array(claims.dig("realm_access", "roles"))
  rescue StandardError
    []
  end

  def attach_strava!(auth, scope: nil)
    update!(
      strava_uid: auth.uid,
      strava_access_token: auth.credentials.token,
      strava_refresh_token: auth.credentials.refresh_token,
      strava_expires_at: Time.at(auth.credentials.expires_at).utc,
      strava_scope: scope
    )
  end

  # Strava renvoie les scopes réellement accordés au callback (l'utilisateur peut en
  # décocher) ; sans `activity:write`, `POST /uploads` répond 401.
  def strava_can_upload?
    strava_linked? && strava_scope.to_s.split(",").include?("activity:write")
  end

  # Préférences fusionnées avec les valeurs par défaut : garantit que toute clé
  # absente (utilisateur ancien, nouvelle préférence ajoutée depuis) est présente
  # côté front avec sa valeur par défaut.
  def preferences_with_defaults
    result = self.class.merge_defaults(DEFAULT_PREFERENCES, preferences_with_legacy_map_switch)
    # La navbar est une liste ordonnée (pas un simple hash de clés) : on la normalise
    # pour garantir des items valides et complets, même après l'ajout d'un nouveau menu.
    result["navbar"]["items"] = self.class.normalize_navbar_items(result.dig("navbar", "items"))
    result["display"]["home_order"] = self.class.normalize_home_order(result.dig("display", "home_order"))
    result["activity_stats"]["sections"] =
      self.class.normalize_activity_stats_sections(result.dig("activity_stats", "sections"))
    result
  end

  # Avant `map_switch`, favori, fonds de secours et bascule étaient réglés par sport. À la
  # première lecture d'un compte ancien, on reprend ceux du sport par défaut s'il en a, sinon
  # du premier sport qui en a ; la bascule reste active si elle l'était quelque part. Un
  # `map_switch` déjà présent mais sans `default_style` (créé avant le favori commun) reprend
  # le favori du sport par défaut.
  def preferences_with_legacy_map_switch
    prefs = preferences.is_a?(Hash) ? preferences : {}
    existing = prefs["map_switch"].is_a?(Hash) ? prefs["map_switch"] : nil
    return prefs if existing && existing["default_style"].present?

    sports = prefs["sports"].is_a?(Hash) ? prefs["sports"] : {}
    default_sport = prefs.dig("display", "default_sport")
    maps = ([default_sport] + SPORTS).uniq.filter_map { |sp| sports.dig(sp, "map") if sports[sp].is_a?(Hash) }
    favorite = maps.map { |m| m["default_style"] }.find(&:present?)
    return prefs if existing.nil? && favorite.nil? && maps.none? { |m| m["auto_switch"] == true || Array(m["fallback_styles"]).any? }

    base = existing || begin
      source = maps.find { |m| Array(m["fallback_styles"]).any? }
      { "fallback_styles" => Array(source && source["fallback_styles"]),
        "auto_switch" => maps.any? { |m| m["auto_switch"] == true } }
    end
    prefs.merge("map_switch" => base.merge("default_style" => favorite).compact)
  end

  # Fusion récursive des valeurs stockées dans le schéma des défauts : seules les clés
  # du schéma survivent (les clés inconnues, héritées d'une ancienne version, sont
  # ignorées) et les valeurs terminales — y compris les tableaux, remplacés en bloc —
  # tombent sur leur défaut quand elles manquent. La récursion est nécessaire depuis que
  # `sports` imbrique trois niveaux (sport → section → réglage).
  def self.merge_defaults(defaults, stored)
    defaults.each_with_object({}) do |(key, default), result|
      value = stored.is_a?(Hash) ? stored[key] : nil
      result[key] = default.is_a?(Hash) ? merge_defaults(default, value) : (value.nil? ? default : value)
    end
  end

  # Ordre des blocs de l'accueil (liste complète et valide).
  def home_order
    preferences_with_defaults.dig("display", "home_order")
  end

  # Items de navbar normalisés (ordre + visibilité) pour le rendu de la barre.
  def navbar_items
    preferences_with_defaults.dig("navbar", "items")
  end

  def detach_strava!
    update!(
      strava_uid: nil,
      strava_access_token: nil,
      strava_refresh_token: nil,
      strava_expires_at: nil
    )
  end

  def strava_linked?
    strava_uid.present? && strava_access_token.present?
  end

  def strava_token_expired?
    strava_expires_at.nil? || strava_expires_at <= Time.current
  end

  def refresh_strava_token!
    return strava_access_token unless strava_token_expired?

    response = Faraday.post(
      'https://www.strava.com/oauth/token',
      {
        client_id: ENV['STRAVA_CLIENT_ID'],
        client_secret: ENV['STRAVA_CLIENT_SECRET'],
        grant_type: 'refresh_token',
        refresh_token: strava_refresh_token
      }
    )
    raise "Strava token refresh failed: #{response.status}" unless response.success?

    body = JSON.parse(response.body)
    update!(
      strava_access_token: body['access_token'],
      strava_refresh_token: body['refresh_token'],
      strava_expires_at: Time.at(body['expires_at']).utc
    )
    strava_access_token
  end
end
