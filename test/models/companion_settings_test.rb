require "test_helper"

# L'assainisseur des profils de sortie.
#
# Ce qu'il garantit n'est pas de la validation défensive : c'est **l'honnêteté de
# l'éditeur**. L'application applique déjà ces règles de son côté, mais en
# silence et sur la route. Si le site laissait composer une cinquième case de
# bandeau ou deux cartes, l'utilisateur verrait à l'écran quelque chose que son
# téléphone jetterait sans un mot.
#
# La règle qui gouverne tout : **le serveur peut être plus indulgent que
# l'application, jamais moins.** Ce qui sort d'ici doit être accepté *en entier*
# par le décodeur Dart.
class CompanionSettingsTest < ActiveSupport::TestCase
  # Un profil minimal valable, à décorer selon le test.
  def preset(extra = {})
    {
      "key" => "route",
      "name" => "Route",
      "pages" => [ { "kind" => "map" } ],
      "bands" => [ { "metrics" => [ "speed" ] } ]
    }.merge(extra)
  end

  def sanitize(presets)
    CompanionSettings.sanitize({ "presets" => presets })
  end

  def only(presets)
    sanitize(presets)["presets"].first
  end

  # ── le repli ────────────────────────────────────────────────────────────────

  test "un document vide rend les profils par défaut" do
    # Servir un document sans profil obligerait l'appli à distinguer « ce compte
    # n'a rien réglé » de « le site n'a rien su dire », alors que la réponse utile
    # est la même dans les deux cas.
    assert_equal 3, CompanionSettings.sanitize({})["presets"].size
    assert_equal 3, CompanionSettings.sanitize(nil)["presets"].size
    assert_equal 3, sanitize([])["presets"].size
  end

  test "les profils par défaut traversent l'assainisseur sans perte" do
    # S'ils n'en sortaient pas intacts, c'est qu'ils décriraient déjà quelque
    # chose que l'appli corrige — donc que le site servirait un tableau de bord
    # que personne ne verrait jamais.
    before = CompanionSettings.defaults
    after = CompanionSettings.sanitize(before)

    assert_equal before["presets"].size, after["presets"].size
    assert_equal before["presets"].map { |p| p["key"] },
                 after["presets"].map { |p| p["key"] }

    grid = after["presets"].first["pages"].find { |page| page["kind"] == "grid" }
    assert_equal 7, grid["cells"].size, "la grille de Route perd des cellules"
  end

  # ── les clés ────────────────────────────────────────────────────────────────

  test "une clé manquante est fabriquée depuis le nom" do
    # Écart assumé avec le Dart, qui retire le profil : perdre un profil parce
    # qu'on ne lui a pas donné de clé serait le pire service à rendre à un éditeur.
    result = only([ preset("key" => nil, "name" => "Home-trainer") ])

    assert_equal "home-trainer", result["key"]
  end

  test "une clé en double est suffixée, pas écrasée" do
    # C'est exactement ce que produit le bouton « dupliquer » de l'éditeur.
    result = sanitize([ preset, preset("name" => "Route bis") ])["presets"]

    assert_equal %w[route route-2], result.map { |p| p["key"] }
    assert_equal 2, result.size, "le profil dupliqué a disparu"
  end

  test "un profil sans nom prend sa clé pour nom" do
    assert_equal "route", only([ preset("name" => "") ])["name"]
  end

  # ── les pages ───────────────────────────────────────────────────────────────

  test "la deuxième carte est retirée" do
    # Deux cartes voudraient dire deux identités pour un seul WebView, alors que
    # l'instance MapLibre est unique et doit le rester.
    result = only([ preset("pages" => [ { "kind" => "map" }, { "kind" => "map" } ]) ])

    assert_equal 1, result["pages"].size
  end

  test "la carte se place où l'on veut" do
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [ { "kind" => "recording" } ] },
      { "kind" => "map" }
    ]) ])

    assert_equal %w[list map], result["pages"].map { |page| page["kind"] }
  end

  test "un profil sans carte n'en fabrique pas une" do
    # C'est le home-trainer : pas de carte, donc pas de WebView du tout.
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [ { "kind" => "recording" } ] }
    ]) ])

    assert_equal [ "list" ], result["pages"].map { |page| page["kind"] }
  end

  test "un profil vidé de ses pages retombe sur la page Effort" do
    # On ne laisse jamais partir un tableau de bord sans contenu : l'appli
    # monterait une coquille vide, ce qui ne se diagnostique pas au guidon.
    result = only([ preset("pages" => [ { "kind" => "hologramme" },
                                        { "kind" => "list", "blocks" => [] } ]) ])

    assert_equal 1, result["pages"].size
    assert_equal "Effort", result["pages"].first["title"]
  end

  # ── derrière le menu ────────────────────────────────────────────────────────
  #
  # Une page marquée `menu` ne passe plus sous les yeux à chaque glissé : on va
  # la chercher dans le menu d'actions de l'appli. C'est ce qui rend composable
  # une page qu'on ne lit **pas** en roulant — un bilan, des répartitions — sans
  # la mettre à un glissé de la carte.

  test "une page absente de la clé menu reste dans le défilement" do
    # Le sens qui compte : un document plus ancien que la clé garde ses pages là
    # où elles étaient, et une appli plus ancienne l'ignore et les montre toutes.
    # L'erreur va donc toujours vers « visible », jamais vers « introuvable ».
    result = only([ preset("pages" => [ list_page ]) ])

    assert_nil result["pages"].first["menu"]
  end

  test "le rangement derrière le menu traverse l'assainisseur" do
    result = only([ preset("pages" => [
      list_page,
      list_page("menu" => true),
      grid_page(rows: 1, cols: 1, cells: [ cell(0, 0, "speed") ]).merge("menu" => true)
    ]) ])

    assert_equal [ nil, true, true ], result["pages"].map { |page| page["menu"] }
  end

  test "une carte seule ne peut pas porter le menu" do
    # Le piège de cette règle : le défilement n'est pas vide, mais la carte ne
    # dessine aucun en-tête — donc aucun menu. Le bilan serait là, assaini, et
    # atteignable par aucun geste. Il reprend donc sa place.
    result = only([ preset("pages" => [ { "kind" => "map" },
                                        list_page("menu" => true) ]) ])

    assert_equal [ nil, nil ], result["pages"].map { |page| page["menu"] }
  end

  test "une page de données de plus suffit à porter le menu" do
    result = only([ preset("pages" => [ { "kind" => "map" },
                                        list_page,
                                        list_page("menu" => true) ]) ])

    assert_equal [ nil, nil, true ], result["pages"].map { |page| page["menu"] }
  end

  test "une valeur autre que true ne range rien" do
    # `menu` est un drapeau, pas un champ libre : ce qui n'est pas exactement
    # vrai laisse la page où elle est, plutôt que de la faire disparaître du
    # défilement sur une chaîne « false » venue d'un formulaire.
    result = only([ preset("pages" => [ list_page("menu" => "oui"),
                                        list_page("menu" => false) ]) ])

    assert_equal [ nil, nil ], result["pages"].map { |page| page["menu"] }
  end

  test "tout ranger derrière le menu rend la première page au défilement" do
    # Sinon il ne resterait rien à faire défiler, donc aucune page où le menu
    # s'ouvre, donc plus rien du tout — l'écran noir que tout le reste de cet
    # assainisseur s'emploie à éviter. Même règle côté Dart (`ridePages`).
    result = only([ preset("pages" => [ list_page("title" => "Bilan", "menu" => true),
                                        list_page("title" => "Répartitions", "menu" => true) ]) ])

    assert_equal [ nil, true ], result["pages"].map { |page| page["menu"] }
    assert_equal "Bilan", result["pages"].first["title"]
  end

  test "la carte ne se range jamais derrière le menu" do
    # Le WebView est peint au fond de la pile pour toute la sortie : ce n'est pas
    # une page qu'on ouvre et qu'on referme. La page d'effort à côté d'elle porte
    # le menu, donc la troisième peut rester rangée.
    result = only([ preset("pages" => [ { "kind" => "map", "menu" => true },
                                        list_page,
                                        list_page("menu" => true) ]) ])

    assert_equal [ nil, nil, true ], result["pages"].map { |page| page["menu"] }
  end

  # ── la grille ───────────────────────────────────────────────────────────────

  test "une grille trop grande est ramenée à douze côtés" do
    result = only([ preset("pages" => [ grid_page(rows: 99, cols: 99, cells: [
      cell(0, 0, "speed")
    ]) ]) ])
    grid = result["pages"].first

    assert_equal CompanionSettings::MAX_GRID_SIDE, grid["rows"]
    assert_equal CompanionSettings::MAX_GRID_SIDE, grid["cols"]
  end

  test "une étendue qui déborde est rognée, pas rejetée" do
    # Réduire une grille dans l'éditeur ne doit pas faire disparaître les
    # composants qu'on y avait posés.
    result = only([ preset("pages" => [ grid_page(rows: 2, cols: 2, cells: [
      cell(0, 1, "speed", col_span: 5)
    ]) ]) ])
    cells = result["pages"].first["cells"]

    assert_equal 1, cells.size
    assert_equal 1, cells.first["col_span"]
  end

  test "une origine hors grille est rejetée" do
    # Contrairement à l'étendue, elle n'a aucune interprétation raisonnable : on
    # ne devine pas où l'utilisateur voulait mettre la cellule.
    result = only([ preset("pages" => [ grid_page(rows: 2, cols: 2, cells: [
      cell(0, 0, "speed"), cell(9, 9, "power")
    ]) ]) ])

    assert_equal 1, result["pages"].first["cells"].size
  end

  test "sur un recouvrement, la première posée gagne" do
    # L'ordre du document tranche, donc l'ordre que l'éditeur affiche. Si la
    # dernière gagnait, poser un composant en ferait disparaître un autre sans
    # aucune explication visible à l'écran.
    result = only([ preset("pages" => [ grid_page(rows: 2, cols: 3, cells: [
      cell(0, 0, "speed", col_span: 3),
      cell(0, 2, "power")
    ]) ]) ])
    cells = result["pages"].first["cells"]

    assert_equal 1, cells.size
    assert_equal "speed", cells.first["block"]["metric"]
  end

  test "un recouvrement en diagonale compte comme un recouvrement" do
    # Deux rectangles se croisent dès qu'ils se chevauchent sur les deux axes à la
    # fois : une comparaison ligne à ligne laisserait passer celui-ci.
    result = only([ preset("pages" => [ grid_page(rows: 3, cols: 3, cells: [
      cell(0, 0, "speed", row_span: 2, col_span: 2),
      cell(1, 1, "power", row_span: 2, col_span: 2)
    ]) ]) ])

    assert_equal 1, result["pages"].first["cells"].size
  end

  test "une grille sans cellule plaçable est retirée comme page" do
    result = only([ preset("pages" => [
      { "kind" => "map" },
      grid_page(rows: 2, cols: 2, cells: [ cell(9, 9, "speed") ])
    ]) ])

    assert_equal [ "map" ], result["pages"].map { |page| page["kind"] }
  end

  # ── les composants ──────────────────────────────────────────────────────────

  test "un mode inconnu retombe sur le mode par défaut" do
    # Le premier de la liste, celui sur lequel l'appli retombe elle aussi : les
    # deux dépôts doivent tomber sur le même.
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [ { "kind" => "zones", "source" => "power", "mode" => "hologramme" } ] }
    ]) ])

    assert_equal "bar", result["pages"].first["blocks"].first["mode"]
  end

  test "une mesure sans disposition et au mode inconnu prend la disposition par défaut" do
    # Une mesure n'a plus de `mode` : c'est `layout` qui la décrit.
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [ { "kind" => "metric", "metric" => "power", "mode" => "hologramme" } ] }
    ]) ])
    block = result["pages"].first["blocks"].first

    assert_not block.key?("mode")
    assert_equal CompanionSettings::DEFAULT_METRIC_LAYOUT["value"], block["layout"]["value"]
  end

  def metric_block(metric, gauge_row: "1", **extra)
    { "kind" => "metric", "metric" => metric,
      "layout" => { "value" => "0-center", "gauge" => gauge_row } }.merge(extra)
  end

  test "la forme et la couleur de la jauge sont gardées, sur une jauge de zones comme sur une plage libre" do
    # Contrairement à `gauge_kind`, ces quatre clés s'appliquent aussi à une
    # jauge de zones (`heart_rate`) : `gauge_fill`/`gauge_color_mode`
    # explicites y cassent la correspondance tronçon↔zone côté appli.
    zones = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("heart_rate", "gauge_fill" => "full", "gauge_segments" => 8,
                   "gauge_color_mode" => "fixed", "gauge_color" => "#ff0000")
    ] } ]) ])["pages"].first["blocks"].first

    assert_equal "full", zones["gauge_fill"]
    assert_equal 8, zones["gauge_segments"]
    assert_equal "fixed", zones["gauge_color_mode"]
    assert_equal "#ff0000", zones["gauge_color"]

    range = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("speed", "gauge_fill" => "segments", "gauge_color_mode" => "auto")
    ] } ]) ])["pages"].first["blocks"].first

    assert_equal "segments", range["gauge_fill"]
    assert_equal "auto", range["gauge_color_mode"]
  end

  test "une forme ou une échelle de couleur de jauge inconnue est retirée, pas remplacée" do
    # `nil` (clé absente) et non un repli deviné : c'est l'appli qui choisit
    # alors le rendu d'avant ce réglage, propre à la nature de la jauge.
    block = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("speed", "gauge_fill" => "arc-en-ciel", "gauge_color_mode" => "aléatoire")
    ] } ]) ])["pages"].first["blocks"].first

    assert_nil block["gauge_fill"]
    assert_nil block["gauge_color_mode"]
  end

  test "le nombre de tronçons de la jauge est borné à 2..10" do
    trop_bas = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("speed", "gauge_segments" => 1)
    ] } ]) ])["pages"].first["blocks"].first
    trop_haut = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("speed", "gauge_segments" => 99)
    ] } ]) ])["pages"].first["blocks"].first

    assert_equal 2, trop_bas["gauge_segments"]
    assert_equal 10, trop_haut["gauge_segments"]
  end

  test "la forme/couleur de la jauge est ignorée quand aucune jauge n'est posée" do
    # Mêmes clés que `min`/`max`/`gauge_kind` : mortes sans `layout.gauge`, le
    # serveur ne doit pas les garder pour rien.
    block = only([ preset("pages" => [ { "kind" => "list", "blocks" => [
      metric_block("speed", gauge_row: nil, "gauge_fill" => "full", "gauge_color" => "#ff0000")
    ] } ]) ])["pages"].first["blocks"].first

    assert_nil block["layout"]["gauge"]
    assert_nil block["gauge_fill"]
    assert_nil block["gauge_color"]
  end

  test "une mesure inconnue retire la cellule" do
    # Mieux qu'une case qui afficherait un tiret pour toujours — un tiret
    # permanent se lit comme un capteur en panne.
    result = only([ preset("pages" => [
      { "kind" => "map" },
      grid_page(rows: 1, cols: 1, cells: [ cell(0, 0, "pouls_lunaire") ])
    ]) ])

    assert_equal [ "map" ], result["pages"].map { |page| page["kind"] }
  end

  test "une source de zones inconnue retombe sur le cardio" do
    # C'est la répartition qui existe même sans capteur de puissance.
    result = only([ preset("pages" => [
      { "kind" => "list",
        "blocks" => [ { "kind" => "zones", "source" => "chakras" } ] }
    ]) ])

    assert_equal "hr", result["pages"].first["blocks"].first["source"]
  end

  test "un composant inconnu est retiré, les autres restent" do
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [
        { "kind" => "boussole" }, { "kind" => "recording" }
      ] }
    ]) ])

    assert_equal 1, result["pages"].first["blocks"].size
  end

  # ── changer / retirer l'itinéraire ──────────────────────────────────────────
  #
  # Deux commandes, pas des mesures : rien à sanitizer au-delà du mode, comme
  # pour l'enregistrement.

  test "changer et retirer l'itinéraire se posent dans leurs deux modes" do
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [
        { "kind" => "change_route", "mode" => "compact" },
        { "kind" => "clear_route", "mode" => "compact" }
      ] }
    ]) ])

    assert_equal [ %w[change_route compact], %w[clear_route compact] ],
                 result["pages"].first["blocks"].map { |block| [ block["kind"], block["mode"] ] }
  end

  test "un mode inconnu pour ces deux commandes retombe sur le mode complet" do
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [
        { "kind" => "change_route", "mode" => "clignotant" },
        { "kind" => "clear_route", "mode" => "clignotant" }
      ] }
    ]) ])

    assert_equal %w[full full], result["pages"].first["blocks"].map { |block| block["mode"] }
  end

  # ── le budget de charge ─────────────────────────────────────────────────────
  #
  # Le seul composant dont la donnée ne vient pas des capteurs : elle est calculée
  # par la page de navigation et poussée par le pont. Le contrat n'en porte donc
  # rien de plus qu'un mode — ce que le composant montre est décidé au guidon.

  test "le budget de charge se pose dans ses deux modes" do
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [
        { "kind" => "training_budget", "mode" => "day" },
        { "kind" => "training_budget", "mode" => "week" }
      ] }
    ]) ])

    assert_equal %w[day week], result["pages"].first["blocks"].map { |block| block["mode"] }
  end

  test "un mode de budget inconnu retombe sur la journée" do
    # C'est le mode qui répond à « je continue ou je rentre ? », la question qu'on
    # se pose au guidon — la semaine se regarde à l'arrêt.
    result = only([ preset("pages" => [
      { "kind" => "list", "blocks" => [ { "kind" => "training_budget", "mode" => "mois" } ] }
    ]) ])

    assert_equal "day", result["pages"].first["blocks"].first["mode"]
  end

  test "le budget de charge ne traîne aucune clé de mesure" do
    # L'assainisseur reconstruit à partir des seules clés qu'il connaît : une
    # `metric` recopiée ici serait une clé morte que le décodeur Dart ignorerait,
    # donc un écart entre ce que l'éditeur montre et ce qui part.
    result = only([ preset("pages" => [
      { "kind" => "list",
        "blocks" => [ { "kind" => "training_budget", "mode" => "day", "metric" => "power" } ] }
    ]) ])

    assert_equal({ "kind" => "training_budget", "mode" => "day" },
                 result["pages"].first["blocks"].first)
  end

  # ── les colonnes d'une page qui défile ──────────────────────────────────────

  def budget(extra = {})
    { "kind" => "training_budget", "mode" => "day" }.merge(extra)
  end

  def list_blocks(cols, *blocks)
    only([ preset("pages" => [ { "kind" => "list", "cols" => cols, "blocks" => blocks } ]) ])["pages"].first["blocks"]
  end

  test "les ruptures de colonne sont gardées, pleine largeur l'emportant" do
    blocks = list_blocks(2, budget, budget("new_column" => true),
                         budget("full_width" => true, "new_column" => true))

    assert_equal [ budget, budget("new_column" => true), budget("full_width" => true) ], blocks
  end

  test "sur une seule colonne les ruptures sont omises" do
    blocks = list_blocks(1, budget("new_column" => true), budget("full_width" => true))

    assert_equal [ budget, budget ], blocks
  end

  test "l'ancienne clé col d'un bloc disparaît" do
    assert_equal [ budget ], list_blocks(2, budget("col" => 1))
  end

  # ── le bandeau ──────────────────────────────────────────────────────────────

  test "un jeu de plus de quatre mesures est tronqué" do
    # Au-delà, les chiffres deviennent trop petits pour être lus d'un coup d'œil
    # en roulant, ce qui est le seul usage du bandeau.
    result = only([ preset("bands" => [ { "metrics" => %w[
      duration distance speed power heart_rate cadence
    ] } ]) ])

    assert_equal CompanionSettings::MAX_BAND_METRICS,
                 result["bands"].first["metrics"].size
  end

  test "un jeu sans mesure connue est retiré" do
    result = only([ preset("bands" => [
      { "metrics" => [ "pouls_lunaire" ] }, { "metrics" => [ "power" ] }
    ]) ])

    assert_equal 1, result["bands"].size
  end

  test "sans aucun jeu valable, ceux d'origine reviennent" do
    result = only([ preset("bands" => []) ])

    assert_equal 2, result["bands"].size
  end

  # ── les capteurs ────────────────────────────────────────────────────────────

  test "seuls les capteurs coupés sont écrits" do
    # Absent vaut activé : ne stocker que les coupures garde le document lisible
    # et rend impossible d'éteindre un capteur par omission.
    result = only([ preset("sensors" => {
      "gps" => false, "radar" => false, "power" => true
    }) ])

    assert_equal({ "gps" => false, "radar" => false }, result["sensors"])
  end

  test "un profil qui ne coupe rien n'a pas de bloc capteurs" do
    result = only([ preset("sensors" => { "gps" => true }) ])

    assert_nil result["sensors"]
  end

  # ── les réglages ────────────────────────────────────────────────────────────

  test "la veille ne descend jamais sous 1 %" do
    # À zéro, certains appareils coupent franchement le rétroéclairage, et le
    # bandeau deviendrait illisible même de nuit.
    result = only([ preset("screen" => { "dim_level" => 0 }) ])

    assert_in_delta 0.01, result["screen"]["dim_level"]
  end

  test "un réglage radar absurde retombe sur la valeur de la carte de diagnostic" do
    # Les deux affichages doivent raconter la même chose du même capteur.
    result = only([ preset("radar" => { "close_m" => -5, "sounds" => false }) ])

    assert_equal 40, result["radar"]["close_m"]
    assert_equal false, result["radar"]["sounds"]
  end

  test "l'habillage radar n'est coupé que s'il est explicitement coupé" do
    # Même règle que les capteurs : un profil venu d'une version antérieure du
    # contrat ne connaît pas la clé, et perdrait sinon en silence l'alerte qu'on
    # lit du coin de l'œil.
    assert_equal true, only([ preset("radar" => { "close_m" => 25 }) ])["radar"]["overlay"]
    assert_equal false, only([ preset("radar" => { "overlay" => false }) ])["radar"]["overlay"]
  end

  test "la jauge radar se pose, un mode inconnu retombe sur la distance" do
    # Le mode décide du dessin, et un mode inconnu du contrat (dont le mode
    # `gauge_vertical`, retiré côté appli) retomberait sur « Distance » —
    # c'est-à-dire un composant qu'on n'a pas choisi.
    page = { "kind" => "list", "title" => "Radar", "blocks" => [
      { "kind" => "radar", "mode" => "gauge" },
      { "kind" => "radar", "mode" => "gauge_vertical" },
      { "kind" => "radar", "mode" => "renversée" }
    ] }
    blocks = only([ preset("pages" => [ page ]) ])["pages"].first["blocks"]

    assert_equal %w[gauge distance distance], blocks.map { |block| block["mode"] }
  end

  test "brake_level est un composant posable, avec son mode" do
    page = { "kind" => "list", "title" => "Frein", "blocks" => [
      { "kind" => "brake_level", "mode" => "compact" },
      { "kind" => "brake_level", "mode" => "renversée" }
    ] }
    blocks = only([ preset("pages" => [ page ]) ])["pages"].first["blocks"]

    assert_equal %w[brake_level brake_level], blocks.map { |block| block["kind"] }
    assert_equal %w[compact full], blocks.map { |block| block["mode"] }
  end

  # ── outils ──────────────────────────────────────────────────────────────────

  def list_page(extra = {})
    { "kind" => "list", "title" => "Effort",
      "blocks" => [ { "kind" => "recording" } ] }.merge(extra)
  end

  def grid_page(rows:, cols:, cells:)
    { "kind" => "grid", "title" => "Chiffres", "rows" => rows, "cols" => cols,
      "cells" => cells }
  end

  def cell(row, col, metric, row_span: 1, col_span: 1)
    { "row" => row, "col" => col, "row_span" => row_span, "col_span" => col_span,
      "block" => { "kind" => "metric", "metric" => metric } }
  end

  test "le sport d'un profil est gardé s'il est connu" do
    sports = [ "alpine_ski", "curling", nil ].map do |sport|
      CompanionSettings.sanitize({ "presets" => [ { "name" => "P", "sport" => sport } ] })["presets"].first["sport"]
    end
    assert_equal [ "alpine_ski", nil, nil ], sports
  end

  test "la disposition paysage d'une grille est assainie comme le portrait" do
    pages = only([ preset("pages" => [ grid_page(rows: 2, cols: 2, cells: [ cell(0, 0, "speed") ]).merge(
      "landscape" => { "rows" => 1, "cols" => 3, "cells" => [ cell(0, 2, "power", col_span: 4) ] }) ]) ])["pages"]

    landscape = pages.first["landscape"]
    assert_equal [ 1, 3 ], landscape.values_at("rows", "cols")
    assert_equal 1, landscape["cells"].first["col_span"]
  end

  test "une disposition paysage vide est ignorée, la page reste" do
    pages = only([ preset("pages" => [ grid_page(rows: 2, cols: 2, cells: [ cell(0, 0, "speed") ]).merge(
      "landscape" => { "rows" => 2, "cols" => 2, "cells" => [] }) ]) ])["pages"]

    assert_equal 1, pages.size
    assert_nil pages.first["landscape"]
  end

  test "la carte en paysage suit le portrait" do
    map = { "row" => 0, "col" => 0, "row_span" => 1, "col_span" => 1, "block" => { "kind" => "map" } }
    lost = grid_page(rows: 2, cols: 2, cells: [ map ]).merge("landscape" => { "rows" => 1, "cols" => 2, "cells" => [ cell(0, 0, "speed") ] })
    gained = grid_page(rows: 2, cols: 2, cells: [ cell(0, 0, "speed") ]).merge(
      "landscape" => { "rows" => 1, "cols" => 2, "cells" => [ map, cell(0, 1, "power") ] })
    pages = only([ preset("pages" => [ lost, gained ]) ])["pages"]

    assert_nil pages.first["landscape"]
    assert_equal [ "metric" ], pages.last["landscape"]["cells"].map { |c| c["block"]["kind"] }
  end
end
