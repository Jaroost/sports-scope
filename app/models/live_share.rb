# Partage de position en direct (lien public, sans compte). Voir LiveSharesController.
#
# Garde-fous, parce que c'est une position en temps réel offerte à quiconque a le lien :
# - démarré explicitement, jamais par défaut ;
# - jeton tiré au hasard à chaque démarrage (l'ancien lien meurt) ;
# - arrêtable à tout moment, et expire seul après IDLE_TTL sans nouvelles (appli tuée,
#   téléphone éteint) : tant qu'elle en donne, le lien reste valable, sans durée maximale ;
# - ne garde que la dernière position et une traînée plafonnée, aucun historique.
class LiveShare < ApplicationRecord
  belongs_to :user

  # Large exprès : une zone sans réseau ne doit pas tuer le lien. L'arrêt normal est
  # explicite (bouton, fermeture de l'appli) ; ceci n'est que le filet.
  IDLE_TTL = 4.hours
  TRAIL_MAX = 400
  # Un point de traînée au plus tous les 40 m : une sortie entière tient dans TRAIL_MAX.
  TRAIL_MIN_STEP_M = 40
  # Au-delà, la dernière position est trop vieille pour être montrée comme « en direct ».
  STALE_AFTER = 30.minutes

  validates :token, presence: true, uniqueness: true

  scope :live, -> { where(stopped_at: nil).where("expires_at > ?", Time.current) }

  def self.find_live(token)
    live.find_by(token: token.to_s)
  end

  # La clé en clair n'existe qu'à la création (voir start_for!).
  attr_reader :write_key

  def self.digest(key)
    Digest::SHA256.hexdigest(key.to_s)
  end

  def writable_by?(key)
    write_key_digest.present? && ActiveSupport::SecurityUtils.secure_compare(write_key_digest, self.class.digest(key))
  end

  # Signe de vie sans position (pas de fix : tunnel, intérieur) : prolonge le lien.
  def keep_alive!
    update!(expires_at: Time.current + IDLE_TTL)
  end

  # Démarre (ou redémarre) le partage de `user` : jeton neuf, traînée vide.
  def self.start_for!(user)
    share = find_or_initialize_by(user: user)
    now = Time.current
    share.assign_attributes(
      token: SecureRandom.urlsafe_base64(18),
      started_at: now,
      expires_at: now + IDLE_TTL,
      stopped_at: nil,
      lat: nil, lng: nil, speed_mps: nil, heading: nil, fix_at: nil,
      trail: [],
    )
    share.instance_variable_set(:@write_key, SecureRandom.urlsafe_base64(24))
    share.write_key_digest = digest(share.write_key)
    share.save!
    share
  end

  def live?
    stopped_at.nil? && expires_at > Time.current
  end

  def stop!
    update!(stopped_at: Time.current)
  end

  def stale?
    fix_at.nil? || fix_at < STALE_AFTER.ago
  end

  # Range une position. Coordonnées hors bornes ou non numériques : ignorées (false).
  def record_fix!(lat:, lng:, speed_mps: nil, heading: nil, at: nil)
    lat = Float(lat, exception: false)
    lng = Float(lng, exception: false)
    return false unless lat && lng && lat.between?(-90, 90) && lng.between?(-180, 180)
    return false unless live?

    at = parse_time(at)
    points = trail
    last = points.last
    if last.nil? || distance_m(last[1], last[0], lat, lng) >= TRAIL_MIN_STEP_M
      points = (points + [[lng.round(5), lat.round(5), at.to_i]]).last(TRAIL_MAX)
    end
    update!(
      lat: lat, lng: lng, fix_at: at, trail: points,
      expires_at: Time.current + IDLE_TTL,
      speed_mps: number_or_nil(speed_mps)&.clamp(0, 100),
      heading: number_or_nil(heading)&.then { |h| h % 360 },
    )
    true
  end

  # Ce que voit le destinataire. Jamais d'identifiant de compte ni d'e-mail : seulement
  # un prénom (le nom d'affichage retombe parfois sur l'adresse e-mail à la création du
  # compte — on la reconnaît à son « @ »).
  def public_json
    {
      name: public_name,
      lat: lat, lng: lng, speed_kmh: speed_mps && (speed_mps * 3.6).round(1), heading: heading,
      fix_at: fix_at&.iso8601, stale: stale?,
      trail: trail.map { |lng_, lat_, _t| [lng_, lat_] },
      expires_at: expires_at.iso8601,
    }
  end

  def public_name
    name = user.display_name.to_s.strip
    return nil if name.blank? || name.include?("@")

    name.split(/\s+/).first
  end

  private

  def parse_time(value)
    # Une horloge de téléphone qui dérive ne doit pas faire passer la position pour
    # périmée (ou future) : on borne à « maintenant ».
    t = value.present? ? Time.zone.at(Float(value, exception: false) || Time.current.to_f) : Time.current
    [t, Time.current].min
  end

  def number_or_nil(value)
    Float(value, exception: false)
  end

  def distance_m(lat1, lng1, lat2, lng2)
    rad = Math::PI / 180
    dlat = (lat2 - lat1) * rad
    dlng = (lng2 - lng1) * rad
    a = Math.sin(dlat / 2)**2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dlng / 2)**2
    6_371_000 * 2 * Math.asin(Math.sqrt(a))
  end
end
