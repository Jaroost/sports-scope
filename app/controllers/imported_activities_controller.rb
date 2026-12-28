class ImportedActivitiesController < ApplicationController
  before_action :require_login!

  MAX_STREAM_POINTS = 50_000
  MAX_LAPS = 2_000
  MAX_LENGTHS = 2_000
  STROKES = %w[freestyle backstroke breaststroke butterfly drill mixed im].freeze
  ALLOWED_STREAM_KEYS = %w[time distance latlng altitude velocity_smooth heartrate cadence watts temp moving
                           grade_smooth].freeze

  # GET /api/imported_activities
  def index
    activities = current_user.imported_activities.order(started_at: :desc).limit(100)
    # TSS par sortie (charge d'entraînement) calculé en une passe, mêmes seuils que
    # la charge d'entraînement (FTP variable, LTHR).
    tss_map = TrainingLoad.tss_by_activity(current_user)
    render json: { activities: activities.map { |a| summary_json(a, tss: tss_map[['imported', a.id.to_s]]) } }
  end

  # GET /api/imported_activities/:id
  def show
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    json = summary_json(activity, tss: TrainingLoad.tss_for(current_user, 'imported', activity.id), with_laps: true)
    # Forme (fraîcheur) à l'entrée de la séance — contexte « étais-je frais ? » sur la
    # page de détail (absente de la liste, inutile d'y traîner une passe de charge).
    form = TrainingLoad.form_on(current_user, activity.started_at)
    json[:form] = form if form
    render json: { activity: json }
  end

  # GET /api/imported_activities/:id/streams
  def streams
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    streams = activity.effective_streams.is_a?(Hash) ? activity.effective_streams : {}
    render json: { streams: streams, stream_exclusions: activity.stream_exclusions,
                   ignored_streams: activity.ignored_streams }
  end

  # PATCH /api/imported_activities/:id/stream_exclusions — voir `StravaController#stream_exclusions`.
  def stream_exclusions
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    activity.update_stream_exclusions!(params.permit(channels: [], ranges: [:from, :to, { channels: [] }]))
    render json: { streams: activity.effective_streams, stream_exclusions: activity.stream_exclusions,
                   ignored_streams: activity.ignored_streams }
  end

  # POST /api/imported_activities
  def create
    attrs = sanitize_attrs(params)
    return render json: { error: 'name required' }, status: :unprocessable_entity if attrs[:name].blank?

    activity = current_user.imported_activities.create!(attrs)
    activity.recompute_derivations!
    render json: { activity: summary_json(activity) }, status: :created
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # GET /api/imported_activities/:id/peak_power_ranks
  # Returns the activity's stored peak_powers plus, for each duration, the
  # user's all-time best across BOTH imported and Strava activities (excluding
  # this activity itself) so the frontend can flag PRs.
  def peak_power_ranks
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    # Lazy compute if missing — keeps older imports from showing nothing.
    activity.recompute_derivations! if activity.peak_powers.blank? && activity.streams.is_a?(Hash)
    render json: {
      current: activity.peak_powers,
      bests: PeakPowerCurve.bests_for_user(current_user, exclude: ['imported', activity.id]),
      podium: PeakPowerCurve.podium_for(current_user, activity.peak_powers, exclude: ['imported', activity.id]),
      # Seuils (FTP / LTHR) que CETTE sortie prouve, + ceux de l'athlète pour comparer.
      thresholds: ActivityThresholds.for_activity(
        current_user, peak_powers: activity.peak_powers, streams: activity.effective_streams,
        activity_type: activity.activity_type
      )
    }
  end

  # GET /api/imported_activities/:id/best_efforts
  # Classement de cette sortie (distance / dénivelé / durée) parmi les activités du
  # même sport — rang absolu + rang de l'année — pour décerner or/argent/bronze.
  def best_efforts
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    render json: PerformanceRecords.efforts_for(current_user, source: 'imported', external_id: activity.id) || {}
  end

  # GET /api/imported_activities/:id/swim — CSS et rang des meilleurs temps.
  def swim
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity && SwimMetrics.swim?(activity.activity_type)

    render json: SwimMetrics.report(current_user, activity, 'imported')
  end

  # GET /api/imported_activities/:id/ski — voir `StravaController#ski`.
  def ski
    activity = current_user.imported_activities.find_by(id: params[:id])
    report = activity && SkiReport.new(current_user).for(activity, "imported")
    report ? render(json: report) : head(:not_found)
  end

  # Montées, transitions, descentes et saisons (ski de randonnée).
  def tour
    activity = current_user.imported_activities.find_by(id: params[:id])
    report = activity && TourReport.new(current_user).for(activity, "imported")
    report ? render(json: report) : head(:not_found)
  end

  # GET /api/imported_activities/:id/zones
  # Répartition du temps par zone d'intensité (FC + puissance) pour cette sortie,
  # avec les seuils courants — même modèle que la page performance.
  def zones
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    # Recalcule les dérivations (dont les histogrammes) si un import ancien ne les a pas.
    activity.recompute_derivations! if activity.hr_histogram.blank? && activity.power_histogram.blank? && activity.streams.is_a?(Hash)
    render json: TrainingLoad.zones_for_activity(current_user, activity)
  end

  # GET /api/imported_activities/:id/segments
  # Portions de tracé déjà parcourues lors d'autres sorties (cf. `SegmentMatcher`).
  def segments
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    # Un import antérieur à l'empreinte de trace n'a pas de `track_cells` : on la
    # calcule à la première consultation (aucun appel externe, tout est en base).
    activity.recompute_derivations! if activity.track_cells.blank? && activity.streams.is_a?(Hash)
    render json: { segments: SegmentMatcher.for(current_user, activity) }
  end

  # GET /api/imported_activities/:id/segments/range?start_idx=&end_idx=
  # Pendant de `#segments` pour un tronçon choisi à la main. `segment` nul = tronçon
  # trop court ou jamais refait.
  def segment_range
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity
    return head :unprocessable_entity if activity.track_cells.blank?

    render json: { segment: SegmentMatcher.compare(current_user, activity,
                                                   params[:start_idx].to_i, params[:end_idx].to_i) }
  end

  # POST /api/imported_activities/:id/strava_upload
  # Envoie la sortie à Strava (TCX reconstruit des streams). Asynchrone : 202 tout de
  # suite, le front relit `strava_upload_status` sur la fiche.
  def strava_upload
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity
    return render json: { error: 'strava_not_linked' }, status: :unprocessable_entity unless current_user.strava_linked?
    return render json: { error: 'scope_missing' }, status: :forbidden unless current_user.strava_can_upload?
    return render json: { error: 'already_uploaded' }, status: :conflict if activity.strava_uploaded?
    return render json: { error: 'no_track_data' }, status: :unprocessable_entity unless TcxBuilder.new(activity).buildable?

    # Reprise après erreur : on repart de zéro (nouvel upload).
    activity.update!(strava_upload_id: nil, strava_upload_status: 'pending', strava_upload_error: nil)
    StravaUploadJob.perform_later(activity.id)
    render json: { activity: summary_json(activity) }, status: :accepted
  end

  # DELETE /api/imported_activities/:id
  def destroy
    activity = current_user.imported_activities.find_by(id: params[:id])
    return head :not_found unless activity

    activity.destroy
    head :no_content
  end

  private

  # `with_laps` (tours et longueurs) seulement sur le détail : la liste ramène 100 activités, inutile d'y
  # traîner les tours que seule la page d'analyse consomme.
  def summary_json(a, tss: nil, with_laps: false)
    {
      id: a.id,
      source: a.source,
      tss: tss&.dig(:tss),
      tss_source: tss&.dig(:source),
      intensity_factor: tss&.dig(:intensity),
      normalized_power: a.normalized_power,
      new_distance_m: a.new_distance_m,
      friends_visible: a.friends_visible,
      new_ranges: with_laps ? a.new_ranges : nil,
      filename: a.filename,
      name: a.name,
      type: a.activity_type,
      sport_type: a.activity_type,
      start_date: a.started_at&.iso8601,
      start_date_local: a.started_at&.iso8601,
      distance: a.distance_m,
      moving_time: a.moving_time_s,
      elapsed_time: a.elapsed_time_s,
      total_elevation_gain: a.total_elevation_gain,
      average_speed: a.average_speed,
      max_speed: a.max_speed,
      average_heartrate: a.average_heartrate,
      max_heartrate: a.max_heartrate,
      average_watts: a.average_watts,
      max_watts: a.max_watts,
      average_cadence: a.average_cadence,
      max_cadence: a.max_cadence,
      start_latlng: a.start_latlng,
      end_latlng: a.end_latlng,
      created_at: a.created_at.iso8601,
      stream_exclusions: a.stream_exclusions,
      strava_upload_status: a.strava_upload_status,
      strava_upload_error: a.strava_upload_error,
      strava_activity_id: a.strava_activity_id&.to_s, # chaîne : id Strava 64 bits, cf. StravaController#summary_json
      strava_can_upload: current_user.strava_can_upload?,
      strava_linked: current_user.strava_linked?
    }.merge(a.excluded_summary_overrides).tap do |h|
      next unless with_laps

      h[:laps] = a.laps
      h[:swim] = a.swim
    end
  end

  def sanitize_attrs(p)
    {
      source: p[:source].to_s.presence || 'fit',
      filename: p[:filename].to_s.first(255).presence,
      name: p[:name].to_s.strip.first(120).presence,
      activity_type: p[:activity_type].to_s.first(40).presence,
      started_at: parse_time(p[:started_at]),
      distance_m: numeric_or_nil(p[:distance_m]),
      moving_time_s: integer_or_nil(p[:moving_time_s]),
      elapsed_time_s: integer_or_nil(p[:elapsed_time_s]),
      total_elevation_gain: numeric_or_nil(p[:total_elevation_gain]),
      average_speed: numeric_or_nil(p[:average_speed]),
      max_speed: numeric_or_nil(p[:max_speed]),
      average_heartrate: numeric_or_nil(p[:average_heartrate]),
      max_heartrate: numeric_or_nil(p[:max_heartrate]),
      average_watts: numeric_or_nil(p[:average_watts]),
      max_watts: numeric_or_nil(p[:max_watts]),
      average_cadence: numeric_or_nil(p[:average_cadence]),
      max_cadence: numeric_or_nil(p[:max_cadence]),
      average_temp: numeric_or_nil(p[:average_temp]),
      start_latlng: latlng_or_nil(p[:start_latlng]),
      end_latlng: latlng_or_nil(p[:end_latlng]),
      streams: clean_streams(p[:streams]),
      laps: clean_laps(p[:laps]),
      swim: clean_swim(p[:swim])
    }
  end

  def clean_streams(raw)
    return {} unless raw.is_a?(ActionController::Parameters) || raw.is_a?(Hash)

    h = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    out = {}
    h.each do |k, v|
      key = k.to_s
      next unless ALLOWED_STREAM_KEYS.include?(key)

      data = v.is_a?(Hash) ? (v['data'] || v[:data]) : v
      next unless data.is_a?(Array)

      out[key] = { 'data' => data.first(MAX_STREAM_POINTS) }
    end
    out
  end

  # Tours envoyés par l'importateur .fit, dans la forme Strava (indices de flux) :
  # on ne garde que les champs connus et les bornes cohérentes, le front n'a alors
  # qu'un seul format à lire quelle que soit l'origine de l'activité.
  def clean_laps(raw)
    return [] unless raw.is_a?(Array)

    raw.filter_map do |lap|
      h = lap.respond_to?(:to_unsafe_h) ? lap.to_unsafe_h : lap
      next unless h.is_a?(Hash)

      s = integer_or_nil(h['start_index'])
      e = integer_or_nil(h['end_index'])
      next if s.nil? || e.nil? || e <= s || s.negative?

      {
        'lap_index' => integer_or_nil(h['lap_index']),
        'start_index' => s,
        'end_index' => e,
        'name' => h['name'].to_s.strip.first(80).presence,
        'lap_trigger' => h['lap_trigger'].to_s.strip.first(30).presence,
        'elapsed_time' => integer_or_nil(h['elapsed_time']),
        'moving_time' => integer_or_nil(h['moving_time']),
        'distance' => numeric_or_nil(h['distance'])
      }
    end.first(MAX_LAPS)
  end

  # Détail par longueur d'un .fit de bassin (cf. `fitImport.ts`), champs connus seulement.
  def clean_swim(raw)
    h = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    return nil unless h.is_a?(Hash)

    lengths = Array(h['lengths']).first(MAX_LENGTHS).filter_map do |length|
      l = length.respond_to?(:to_unsafe_h) ? length.to_unsafe_h : length
      next unless l.is_a?(Hash)

      start = numeric_or_nil(l['start'])
      duration = numeric_or_nil(l['duration'])
      next unless start && duration&.positive?

      { 'start' => start, 'duration' => duration, 'active' => l['active'] != false,
        'strokes' => integer_or_nil(l['strokes']),
        'stroke' => (l['stroke'] if STROKES.include?(l['stroke'])),
        'lap' => integer_or_nil(l['lap']) }
    end
    pool = numeric_or_nil(h['pool_length'])
    return nil if lengths.empty? || !pool&.positive?

    { 'pool_length' => pool, 'lengths' => lengths }
  end

  def parse_time(v)
    return nil if v.blank?

    Time.iso8601(v.to_s)
  rescue ArgumentError
    nil
  end

  def numeric_or_nil(v)
    return nil if v.nil? || v == ''

    f = v.to_f
    f.finite? ? f : nil
  end

  def integer_or_nil(v)
    return nil if v.nil? || v == ''

    v.to_i
  end

  def latlng_or_nil(v)
    return nil unless v.is_a?(Array) && v.length == 2

    lat = v[0].to_f
    lng = v[1].to_f
    return nil if lat.abs > 90 || lng.abs > 180

    [lat, lng]
  end
end
