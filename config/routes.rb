Rails.application.routes.draw do
  scope "(:locale)", locale: /en|fr/ do
    root "pages#home"
    get "/privacy", to: "pages#privacy", as: :privacy
    get "/dashboard", to: "pages#dashboard", as: :dashboard
    get "/performance", to: "pages#performance", as: :performance
    get "/activities/:id", to: "activities#show", as: :activity, constraints: { id: /\d+/ }
    get "/imported_activities/:id", to: "activities#show_imported", as: :imported_activity, constraints: { id: /\d+/ }
    get "/compare", to: "activity_comparisons#show", as: :compare_activities
    get "/routes", to: "pages#routes_index", as: :routes_index
    get "/friends", to: "pages#friends", as: :friends
    get "/friends/invite/:token", to: "friends#invite", as: :friend_invite
    get "/friends/:friend_id/activities/:source/:id", to: "activities#show_friend", as: :friend_activity,
        constraints: { friend_id: /\d+/, id: /\d+/, source: /strava|imported/ }
    get "/training_programs", to: "pages#training_programs_index", as: :training_programs_index
    get "/training_programs/new", to: "pages#training_program_builder", as: :new_training_program
    get "/training_programs/:id/edit", to: "pages#training_program_builder", as: :edit_training_program, constraints: { id: /\d+/ }
    # Navigation unifiée : démarre en navigation libre (carte + GPS + vitesse) et peut
    # charger un itinéraire à la volée. Publique (aucun login requis).
    get "/navigate", to: "pages#free_navigation", as: :free_navigate
    get "/routes/new", to: "pages#route_builder", as: :new_route
    # Atterrissage d'un `.fit` partagé à l'app ou ouvert avec elle. Le format est
    # ambigu — une sortie enregistrée et un parcours planifié partagent le même
    # conteneur — donc la page lit le fichier, montre ce qu'il contient et laisse
    # choisir : le journaliser, ou en faire un itinéraire. C'est l'action déclarée
    # dans `file_handlers` (manifest), sans préfixe de langue : le scope la rend
    # facultative.
    get "/import/fit", to: "pages#import_fit", as: :import_fit
    get "/routes/:id/edit", to: "pages#route_builder", as: :edit_route, constraints: { id: /\d+/ }
    # Navigation is addressed by share_token (not id) so the link is shareable
    # and unguessable; the page and its API are public.
    get "/routes/:token/navigate", to: "pages#route_navigation", as: :navigate_route
    # Page de débug (admin) : la navigation d'un itinéraire, mais avec une position GPS
    # simulée qui rejoue le tracé (vitesse, écart latéral, perte de signal réglables).
    get "/routes/:token/simulate", to: "pages#route_simulate", as: :simulate_route
    # Téléchargement de la carte hors-ligne seul, sans navigation : page minimale que
    # l'appli compagnon charge hors écran depuis sa liste d'itinéraires.
    get "/routes/:token/offline", to: "pages#route_offline", as: :offline_route
    # Read-only view of a route inside the builder UI — addressed by share_token,
    # public (works for signed-out recipients).
    get "/routes/:token/view", to: "pages#route_view", as: :view_route
    # Page de partage : résumé public d'un itinéraire (aperçu, stats, liens vers la
    # vue en lecture seule / la navigation / le GPX). C'est l'URL qu'on partage — elle
    # porte les balises Open Graph qui produisent l'aperçu riche dans les messageries.
    # Déclarée APRÈS /routes/new et /routes/:id/edit pour ne pas les capturer ; la
    # contrainte distingue en plus le jeton (24 caractères) d'un identifiant.
    get "/routes/:token", to: "pages#route_summary", as: :share_route,
        constraints: { token: /[A-Za-z0-9_-]{20,}/ }
    # Partage de position en direct : page publique (le jeton fait office de secret),
    # sans compte. Son flux JSON est déclaré plus bas, hors du scope de langue.
    get "/live/:token", to: "live_shares#page", as: :live_share_page,
        constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
    get "/profile", to: "profiles#show", as: :profile
    delete "/profile/strava", to: "profiles#unlink_strava", as: :unlink_strava
    delete "/profile/strava/activities", to: "profiles#delete_strava_activities", as: :delete_strava_activities
    # Suivi du cirage de chaîne (par vélo)
    get "/chains", to: "pages#chains", as: :chains
    # Diffusion de l'app compagnon Android : la page et le fichier demandent une
    # session (l'app ne sert à rien sans compte). L'endpoint de version, lui, est
    # public et déclaré hors du scope de langue, plus bas.
    get "/companion", to: "companion#show", as: :companion
    get "/companion/download", to: "companion#download", as: :companion_download

    # L'éditeur des profils de sortie. Dans le scope de langue, contrairement à
    # l'API : c'est une page, elle a des libellés (cf. CompanionSettingsController).
    get "/companion/dashboard", to: "companion_settings#edit", as: :companion_dashboard
  end

  # Contrôle de mise à jour de l'app compagnon. Sans préfixe de langue : l'application
  # interroge une URL fixe, et ne lit qu'un numéro de version — aucune donnée
  # d'utilisateur, donc rien à protéger par une session qu'elle n'a de toute façon pas
  # côté Dart (cf. CompanionController).
  get "/api/companion_version", to: "companion#version"
  # Partage de position en direct : le flux public (jeton) et la gestion par le compte.
  get "/api/live/:token", to: "live_shares#feed", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  # L'appli compagnon écrit avec la clé du partage, sans session.
  post "/api/live/:token/position", to: "live_shares#push", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  post "/api/live/:token/trail", to: "live_shares#history", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  get "/api/live/:token/ski", to: "live_shares#ski_feed", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  get "/api/live/:token/samples", to: "live_shares#sample_feed", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  post "/api/live/:token/samples", to: "live_shares#samples", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  delete "/api/live/:token/samples", to: "live_shares#clear_samples", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  delete "/api/live/:token", to: "live_shares#finish", constraints: { token: /[A-Za-z0-9_-]{16,64}/ }
  get "/api/live_share", to: "live_shares#show"
  post "/api/live_share", to: "live_shares#create"
  delete "/api/live_share", to: "live_shares#destroy"
  post "/api/live_share/position", to: "live_shares#position"
  post "/api/live_share/route", to: "live_shares#route"

  # Masque des forêts (soleil / ombre des itinéraires). Sans préfixe de langue : des
  # tuiles, lues à URL fixe par le front (cf. ForestTilesController).
  get "/api/ski_network", to: "ski_network#index"
  get "/api/road_closures", to: "road_closures#index"
  get "/api/avalanche", to: "avalanche#show"
  get "/api/ski_pistes", to: "ski_pistes#index"
  get "/api/heatmap", to: "heatmaps#show"

  get "/forest/:z/:x/:y", to: "forest_tiles#show", format: false,
    constraints: { z: /\d{1,2}/, x: /\d{1,7}/, y: /\d{1,7}\.png/ }

  # Web Share Target (Android) : le service worker intercepte normalement ce POST
  # côté client (cf. public/service-worker.js) et n'atteint jamais le serveur. Cette
  # route est un filet de sécurité quand le SW n'intercepte pas (SW obsolète, lancement
  # à froid avant prise de contrôle, navigateur non compatible) : le serveur lit le
  # fichier partagé et rend, selon son contenu, le créateur d'itinéraire (.gpx) ou la
  # page d'atterrissage (.fit). Hors scope de langue : l'action déclarée dans le
  # manifest est /routes/share-target, sans préfixe de locale.
  #
  # Le chemin garde son préfixe /routes/ bien qu'il reçoive désormais les deux formats :
  # il est enregistré auprès d'Android à l'installation de la PWA, et le renommer
  # laisserait les installations existantes poster dans le vide jusqu'à leur prochaine
  # relecture du manifest.
  post "/routes/share-target", to: "pages#share_target"

  # User preferences profile (JSON consumed by Vue)
  patch "/api/profile/preferences", to: "profiles#update"
  patch "/api/profile/friends", to: "profiles#update_friends"
  patch "/api/profile/activity_stats", to: "profiles#update_activity_stats"

  # OmniAuth (POST entry points, GET callbacks)
  post "/auth/:provider", to: "sessions#passthrough", as: :auth_request, constraints: { provider: /keycloak|strava/ }
  match "/auth/:provider/callback", to: "sessions#create", via: [:get, :post]
  # Passage de session du navigateur à l'application mobile : le lien « ouvrir dans
  # l'application » porte un jeton à usage unique, échangé ici contre une session puis
  # suivi d'une redirection vers `next`. Cf. SessionHandoff.
  get "/auth/handoff", to: "sessions#handoff", as: :auth_handoff
  post "/api/session_handoff", to: "sessions#create_handoff"
  get "/auth/failure", to: "sessions#failure"
  delete "/logout", to: "sessions#destroy", as: :logout

  # Strava activities (JSON consumed by Vue components)
  get "/strava/activities", to: "strava#activities", as: :strava_activities
  patch "/strava/activities/:id/stream_exclusions", to: "strava#stream_exclusions", as: :strava_activity_stream_exclusions, constraints: { id: /\d+/ }
  patch "/strava/activities/:id/ignore", to: "strava#ignore", as: :strava_activity_ignore, constraints: { id: /\d+/ }
  post "/strava/sync", to: "strava#sync", as: :strava_sync
  post "/strava/refresh", to: "strava#refresh", as: :strava_refresh
  post "/strava/recompute", to: "strava#recompute", as: :strava_recompute
  get "/strava/backfill", to: "strava#backfill_status", as: :strava_backfill
  post "/strava/backfill", to: "strava#backfill"
  get "/strava/activities/:id", to: "strava#show", as: :strava_activity, constraints: { id: /\d+/ }
  get "/strava/activities/:id/streams", to: "strava#streams", as: :strava_activity_streams, constraints: { id: /\d+/ }
  get "/strava/activities/:id/peak_power_ranks", to: "strava#peak_power_ranks", as: :strava_activity_peak_power_ranks, constraints: { id: /\d+/ }
  get "/strava/activities/:id/best_efforts", to: "strava#best_efforts", as: :strava_activity_best_efforts, constraints: { id: /\d+/ }
  get "/strava/activities/:id/ski", to: "strava#ski", constraints: { id: /\d+/ }
  get "/strava/activities/:id/tour", to: "strava#tour", constraints: { id: /\d+/ }
  get "/strava/activities/:id/swim", to: "strava#swim", constraints: { id: /\d+/ }
  get "/strava/activities/:id/zones", to: "strava#zones", as: :strava_activity_zones, constraints: { id: /\d+/ }
  get "/strava/activities/:id/photos", to: "strava#photos", as: :strava_activity_photos, constraints: { id: /\d+/ }
  get "/strava/activities/:id/segments", to: "strava#segments", as: :strava_activity_segments, constraints: { id: /\d+/ }
  # Comparaison d'un tronçon choisi à la main (poignées A/B, col, split) : mêmes
  # chronos et même classement qu'un segment découvert, sur une plage arbitraire.
  get "/strava/activities/:id/segments/range", to: "strava#segment_range", constraints: { id: /\d+/ }

  # Comparaison de deux sorties (cf. ActivityComparisonsController)
  get "/api/activity_comparison", to: "activity_comparisons#data", as: :api_activity_comparison
  get "/api/activity_comparison/similar", to: "activity_comparisons#similar", as: :api_activity_comparison_similar

  # Analyse de performance (records / cumuls / courbe de puissance — JSON pour Vue)
  get "/api/performance", to: "performance#show", as: :api_performance
  get "/api/performance/ftp", to: "performance#ftp", as: :api_performance_ftp
  get "/api/performance/lthr", to: "performance#lthr", as: :api_performance_lthr
  get "/api/performance/training_load", to: "performance#training_load", as: :api_performance_training_load

  # Seuils + zones du cycliste, pour l'application mobile (cf. RiderProfilesController)
  get "/api/rider_profile", to: "rider_profiles#show", as: :api_rider_profile

  # Profils de sortie de l'appli compagnon : tableau de bord, capteurs, radar.
  # Authentifié, contrairement à /api/companion_version — ce sont des données de
  # compte (cf. CompanionSettingsController).
  get "/api/companion_settings", to: "companion_settings#show", as: :api_companion_settings
  patch "/api/companion_settings", to: "companion_settings#update"

  # Fond de carte de la navigation guidée (préférences.navigation.default_style),
  # accessible depuis l'appli compagnon hors d'une sortie (cf. ProfilesController).
  # Distinct de PATCH /api/profile/preferences, qui attend l'objet complet.
  patch "/api/companion_settings/map_style", to: "profiles#update_navigation_style"

  # Budget de charge (TSS jour/semaine) calculé côté navigateur par
  # useTrainingPlan.ts, persisté pour être inclus dans /api/companion_settings
  # (cf. TrainingBudgetsController).
  patch "/api/training_budget", to: "training_budgets#update"

  # Chiffres de ski de la journée en cours, pour l'appli compagnon (cf. SkiLiveController).
  post "/api/ski_live", to: "ski_live#create"

  # Seuils physiologiques de l'athlète (FTP manuelle, poids — JSON pour Vue)
  patch "/api/athlete", to: "profiles#update_athlete"

  # Maintenance réservée aux administrateurs (déclenchée depuis l'UI)
  # « Voir comme » en cours : modifications activées ou non, retour à son compte.
  patch "/impersonation", to: "impersonations#update", as: :impersonation
  delete "/impersonation", to: "impersonations#destroy"

  namespace :admin do
    get "/users", to: "users#index", as: :users
    post "/users/:id/impersonate", to: "users#impersonate", as: :impersonate_user, constraints: { id: /\d+/ }
    get "/maintenance", to: "maintenance#index", as: :maintenance
    post "/maintenance/backfill_derivations", to: "maintenance#backfill_derivations"
    # Suivi et relance des synchros de données (poi-sync, brouter-sync)
    get "/syncs", to: "syncs#index", as: :syncs
    get "/syncs/status", to: "syncs#status", as: :syncs_status
    post "/syncs", to: "syncs#create"
    # Mail de test pour vérifier le SMTP
    get "/test_mail", to: "test_mails#new", as: :test_mail
    post "/test_mail", to: "test_mails#create"
    get "/mail_previews/friend_invitation", to: "test_mails#friend_invitation", as: :friend_invitation_preview
  end

  # Geocoding proxy (avoids CORS when calling Nominatim from the browser)
  get "/api/geocode/places", to: "geocodes#places"

  # Météo historique (Open-Meteo) — conditions du jour d'une activité
  get "/api/weather", to: "weather#show"

  # Catalogue de frames radar RainViewer (public, cf. RainviewerController) — bloc
  # "précipitations" du dashboard de l'appli compagnon.
  get "/api/rainviewer", to: "rainviewer#show"

  # Prévision de précipitations à 15 min (Open-Meteo, public, cf.
  # PrecipitationForecastController) — bloc "orage qui arrive" du dashboard de
  # l'appli compagnon.
  get "/api/precipitation_forecast", to: "precipitation_forecast#show"

  # Prévision météo horaire (Open-Meteo, public, cf. WeatherForecastController)
  # — bloc "prévisions météo" du dashboard de l'appli compagnon (température,
  # vent, précipitations sur les heures qui viennent).
  get "/api/weather_forecast", to: "weather_forecast#show"

  # Créateur : vent le long du tracé (Open-Meteo) et part de routes nouvelles des boucles proposées.
  get "/api/route_wind", to: "route_wind#show"
  get "/api/speed_model", to: "speed_models#show"
  post "/api/explored_share", to: "explored_shares#create"
  get "/api/explored_share", to: "explored_shares#show"
  post "/api/explored_share/edges", to: "explored_shares#edges"

  # Profils de routage personnalisés (profil BRouter de base + réglages)
  get "/api/avoid_zones", to: "avoid_zones#show"
  put "/api/avoid_zones", to: "avoid_zones#update"
  get "/api/routing_profiles", to: "routing_profiles#index"
  post "/api/routing_profiles", to: "routing_profiles#create"
  patch "/api/routing_profiles/:id", to: "routing_profiles#update", constraints: { id: /\d+/ }
  delete "/api/routing_profiles/:id", to: "routing_profiles#destroy", constraints: { id: /\d+/ }

  # Route builder (JSON CRUD consumed by Vue components)
  get "/api/routes", to: "routes#index"
  post "/api/routes", to: "routes#create"
  get "/api/routes/shared/:token", to: "routes#shared"
  get "/api/routes/shared/:token/gpx", to: "routes#export_gpx_shared"
  # Vignette Open Graph de la page de partage (récupérée par les crawlers d'aperçu).
  get "/api/routes/shared/:token/preview.png", to: "routes#preview_shared", as: :shared_route_preview
  get "/api/routes/:id", to: "routes#show", constraints: { id: /\d+/ }
  patch "/api/routes/:id", to: "routes#update", constraints: { id: /\d+/ }
  delete "/api/routes/:id", to: "routes#destroy", constraints: { id: /\d+/ }
  get "/api/routes/:id/gpx", to: "routes#export_gpx", constraints: { id: /\d+/ }
  post "/api/routes/:id/duplicate", to: "routes#duplicate", constraints: { id: /\d+/ }

  # Training programs builder (JSON CRUD consumed by Vue components) — same shape
  # as the route builder API above, minus GPX/carte (a program has no track).
  # Amis (cf. FriendsController, FriendVisibility)
  get "/api/friends", to: "friends#index"
  post "/api/friends", to: "friends#create"
  get "/api/friends/feed", to: "friends#feed"
  get "/api/friends/search", to: "friends#search"
  patch "/api/friends/:id", to: "friends#update", constraints: { id: /\d+/ }
  delete "/api/friends/:id", to: "friends#destroy", constraints: { id: /\d+/ }
  get "/api/friends/:id/routes/:route_id", to: "friends#route", constraints: { id: /\d+/, route_id: /\d+/ }
  get "/api/friends/:id/activities/:source/:activity_id", to: "friends#activity", constraints: { id: /\d+/, activity_id: /\d+/, source: /strava|imported/ }
  get "/api/friends/:id/activities/:source/:activity_id/streams", to: "friends#activity_streams", constraints: { id: /\d+/, activity_id: /\d+/, source: /strava|imported/ }
  get "/api/friends/:id/activities/:source/:activity_id/ski", to: "friends#activity_ski", constraints: { id: /\d+/, activity_id: /\d+/, source: /strava|imported/ }
  get "/api/friends/:id/activities/:source/:activity_id/tour", to: "friends#activity_tour", constraints: { id: /\d+/, activity_id: /\d+/, source: /strava|imported/ }
  post "/api/routes/:id/shares", to: "friends#share_route", constraints: { id: /\d+/ }
  delete "/api/routes/:id/shares/:user_id", to: "friends#unshare_route", constraints: { id: /\d+/, user_id: /\d+/ }
  get "/api/routes/:id/shares", to: "friends#route_shares", constraints: { id: /\d+/ }
  patch "/api/activities/:source/:id/friend_visibility", to: "friends#activity_visibility", constraints: { id: /\d+/, source: /strava|imported/ }
  get "/api/training_programs", to: "training_programs#index"
  post "/api/training_programs", to: "training_programs#create"
  get "/api/training_programs/shared/:token", to: "training_programs#shared"
  get "/api/training_programs/:id", to: "training_programs#show", constraints: { id: /\d+/ }
  patch "/api/training_programs/:id", to: "training_programs#update", constraints: { id: /\d+/ }
  delete "/api/training_programs/:id", to: "training_programs#destroy", constraints: { id: /\d+/ }
  post "/api/training_programs/:id/duplicate", to: "training_programs#duplicate", constraints: { id: /\d+/ }

  # Saved points of interest (JSON consumed by Vue components) — global to the user,
  # rendered in the route builder and in navigation.
  get "/api/pois", to: "pois#index"
  post "/api/pois", to: "pois#create"
  patch "/api/pois/:id", to: "pois#update", constraints: { id: /\d+/ }
  delete "/api/pois/:id", to: "pois#destroy", constraints: { id: /\d+/ }

  # Itinéraires prévus sur un jour (planification de la semaine — JSON pour Vue)
  get "/api/planned_rides", to: "planned_rides#index"
  post "/api/planned_rides", to: "planned_rides#create"
  post "/api/planned_rides/reorder", to: "planned_rides#reorder"
  patch "/api/planned_rides/:id", to: "planned_rides#update", constraints: { id: /\d+/ }
  delete "/api/planned_rides/:id", to: "planned_rides#destroy", constraints: { id: /\d+/ }

  # Imported (FIT) activities (JSON consumed by Vue components)
  get "/api/imported_activities", to: "imported_activities#index"
  post "/api/imported_activities", to: "imported_activities#create"
  get "/api/imported_activities/:id", to: "imported_activities#show", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/streams", to: "imported_activities#streams", constraints: { id: /\d+/ }
  patch "/api/imported_activities/:id/stream_exclusions", to: "imported_activities#stream_exclusions", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/peak_power_ranks", to: "imported_activities#peak_power_ranks", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/best_efforts", to: "imported_activities#best_efforts", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/ski", to: "imported_activities#ski", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/tour", to: "imported_activities#tour", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/swim", to: "imported_activities#swim", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/zones", to: "imported_activities#zones", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/segments", to: "imported_activities#segments", constraints: { id: /\d+/ }
  get "/api/imported_activities/:id/segments/range", to: "imported_activities#segment_range", constraints: { id: /\d+/ }

  # Noms donnés aux segments découverts automatiquement
  post   "/api/named_segments", to: "named_segments#create"
  patch  "/api/named_segments/:id", to: "named_segments#update", constraints: { id: /\d+/ }
  delete "/api/named_segments/:id", to: "named_segments#destroy", constraints: { id: /\d+/ }
  post "/api/imported_activities/:id/strava_upload", to: "imported_activities#strava_upload", constraints: { id: /\d+/ }
  delete "/api/imported_activities/:id", to: "imported_activities#destroy", constraints: { id: /\d+/ }

  # Bike parts wear tracker — chain waxing + generic wear (JSON consumed by Vue components)
  get    "/api/bikes", to: "bikes#index"
  patch  "/api/bikes/:id", to: "bikes#update", constraints: { id: /\d+/ }
  delete "/api/bikes/:id", to: "bikes#destroy", constraints: { id: /\d+/ }
  post   "/api/bikes/:id/parts", to: "bikes#add_part", constraints: { id: /\d+/ }
  post   "/api/bikes/:id/mount", to: "bikes#mount", constraints: { id: /\d+/ }
  patch  "/api/parts/:id", to: "parts#update", constraints: { id: /\d+/ }
  delete "/api/parts/:id", to: "parts#destroy", constraints: { id: /\d+/ }
  post   "/api/parts/:id/wax", to: "parts#wax", constraints: { id: /\d+/ }
  post   "/api/parts/:id/unmount", to: "parts#unmount", constraints: { id: /\d+/ }
  post   "/api/parts/:id/discard", to: "parts#discard", constraints: { id: /\d+/ }
  post   "/api/parts/:id/restore", to: "parts#restore", constraints: { id: /\d+/ }
  get    "/api/part_types", to: "part_types#index"
  post   "/api/part_types", to: "part_types#create"
  patch  "/api/part_types/:id", to: "part_types#update", constraints: { id: /\d+/ }
  delete "/api/part_types/:id", to: "part_types#destroy", constraints: { id: /\d+/ }

  # User preferences (JSON consumed by Vue components) — named layout presets
  get "/preferences/chart_layouts", to: "preferences#index"
  post "/preferences/chart_layouts", to: "preferences#create"
  post "/preferences/chart_layouts/last_used", to: "preferences#set_last_used"
  patch "/preferences/chart_layouts/:id", to: "preferences#update", constraints: { id: /\d+/ }
  delete "/preferences/chart_layouts/:id", to: "preferences#destroy", constraints: { id: /\d+/ }

  # Digital Asset Links — lie l'app Android (TWA) au domaine (plein écran sans
  # barre d'URL). Configuré via ANDROID_PACKAGE_NAME / ANDROID_CERT_FINGERPRINTS.
  get "/.well-known/assetlinks.json", to: "well_known#assetlinks"

  # Health
  get "up" => "rails/health#show", as: :rails_health_check
end
