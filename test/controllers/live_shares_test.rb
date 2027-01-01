require "test_helper"

class LiveSharesTest < ActionDispatch::IntegrationTest
  setup do
    user = User.create!(email: "live@example.test", keycloak_uid: "kc-live", display_name: "Camille Test")
    @share = LiveShare.start_for!(user)
    @key = @share.write_key
    ActionController::Base.allow_forgery_protection = true
  end

  teardown { ActionController::Base.allow_forgery_protection = false }

  def push(params = {}, key: @key)
    post "/api/live/#{@share.token}/position", params: params, as: :json,
         headers: { "X-Live-Key" => key, "User-Agent" => "Dart/3.12 (dart:io)" }
  end

  test "la clé du partage suffit, sans session ni CSRF" do
    push({ lat: 46.99, lng: 6.93, speed_mps: 5 })
    assert_response :no_content
    assert_in_delta 46.99, @share.reload.lat
  end

  test "un signe de vie prolonge le lien sans toucher à la position" do
    travel 3.hours
    push
    assert_response :no_content
    travel 3.hours
    assert @share.reload.live?
    assert_nil @share.lat
  end

  test "sans nouvelles, le lien finit par expirer" do
    travel LiveShare::IDLE_TTL + 1.minute
    push({ lat: 46.99, lng: 6.93 })
    assert_response :gone
  end

  test "une mauvaise clé ne pousse ni n'arrête rien" do
    push({ lat: 46.99, lng: 6.93 }, key: "autre")
    assert_response :not_found
    delete "/api/live/#{@share.token}", headers: { "X-Live-Key" => "autre" }
    assert_response :not_found
    assert @share.reload.live?
  end

  test "le trajet déjà fait se place avant la traînée, une seule fois" do
    push({ lat: 46.99, lng: 6.93, at: Time.current.to_i })
    before = 1.hour.ago.to_i
    2.times do
      post "/api/live/#{@share.token}/trail", as: :json, headers: { "X-Live-Key" => @key },
           params: { points: [[6.90, 46.98, before], [6.91, 46.985, before + 60], ["x", 1, before]] }
      assert_response :no_content
    end
    assert_equal [6.9, 6.91, 6.93], @share.reload.trail.map(&:first)
  end

  test "une longue traînée garde son départ" do
    old = 1.day.ago.to_i
    @share.prepend_trail!(Array.new(LiveShare::TRAIL_MAX + 500) { |i| [6.0 + i * 0.001, 46.0, old + i] })
    trail = @share.reload.trail
    assert_operator trail.size, :<=, LiveShare::TRAIL_MAX
    assert_equal old, trail.first.last
    assert_equal old + LiveShare::TRAIL_MAX + 499, trail.last.last
  end

  test "le flux ne rend l'itinéraire qu'à qui ne l'a pas" do
    @share.follow_route!([[6.9, 46.9], [7.0, 47.0]], "k1")
    get "/api/live/#{@share.token}"
    assert_equal [[6.9, 46.9], [7.0, 47.0]], response.parsed_body["route"]
    get "/api/live/#{@share.token}?route=k1"
    assert_not response.parsed_body.key?("route")
    @share.follow_route!([], "k2")
    get "/api/live/#{@share.token}?route=k1"
    assert_equal [], response.parsed_body["route"]
  end

  test "l'itinéraire garde son altitude quand il en a une" do
    @share.follow_route!([[6.9, 46.9, 512.34], [7.0, 47.0, nil], [7.1, 47.1, "x"]], "k1")
    assert_equal [[6.9, 46.9, 512.3], [7.0, 47.0], [7.1, 47.1]], @share.reload.route
  end

  test "l'arrêt avec la clé coupe le flux public" do
    delete "/api/live/#{@share.token}", headers: { "X-Live-Key" => @key }
    assert_response :success
    get "/api/live/#{@share.token}"
    assert_response :not_found
  end

  def sample(at, hr: 140)
    [at, 46.99, 6.93, 500, 100, 5, hr, 200, 85]
  end

  def push_samples(points, **params)
    post "/api/live/#{@share.token}/samples", params: { points: points, **params }, as: :json,
         headers: { "X-Live-Key" => @key }
    assert_response :no_content
  end

  def read_samples(since = 0)
    get "/api/live/#{@share.token}/samples?since=#{since}"
    response.parsed_body
  end

  test "les mesures ne se dédoublent pas et se lisent à la suite" do
    push_samples([sample(100), sample(101)])
    push_samples([sample(101), sample(102), ["x"], nil])
    assert_equal [100, 101, 102], read_samples["points"].map(&:first)
    assert_equal [102], read_samples(101)["points"].map(&:first)
    assert_equal 100, read_samples["from"]
  end

  # Rails retire les `null` des tableaux de `params` : sans capteur de puissance ni de cadence,
  # chaque mesure perdait des colonnes et était rejetée.
  test "une mesure sans tous ses capteurs garde ses colonnes" do
    row = [100, 46.99, 6.93, 500, 27, 0, 74, nil, nil]
    push_samples([row])
    assert_equal [row], read_samples["points"]
  end

  test "reset repart de zéro" do
    push_samples([sample(100)])
    push_samples([sample(50)], reset: true)
    assert_equal [50], read_samples["points"].map(&:first)
  end

  test "couper les capteurs ou arrêter le partage efface les mesures" do
    push_samples([sample(100)])
    delete "/api/live/#{@share.token}/samples", headers: { "X-Live-Key" => @key }
    assert_response :no_content
    assert_equal 0, LiveShareSample.count
    assert_nil @share.reload.samples_at

    push_samples([sample(200)])
    @share.stop!
    assert_equal 0, LiveShareSample.count
  end

  test "une mauvaise clé n'écrit pas de mesures" do
    post "/api/live/#{@share.token}/samples", params: { points: [sample(100)] }, as: :json,
         headers: { "X-Live-Key" => "autre" }
    assert_response :not_found
    assert_equal 0, LiveShareSample.count
  end
end
