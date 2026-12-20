# Lien avec les services de synchronisation (`poi-sync`, `brouter-sync`) par un volume
# partagé (`storage/sync`, monté `/sync-control` côté services) : les scripts y écrivent leur
# état (`<service>.json`, `deploy/*/sync_status.sh`) et un battement, et y lisent les demandes
# de relance que ce service y dépose. Pas d'accès aux conteneurs, donc pas de socket Docker.
class SyncControl
  class Refused < StandardError; end

  # Périmètres acceptés par service (SYNC_SCOPE des scripts de synchro).
  SERVICES = {
    "poi-sync" => %w[all pois winter forest],
    "brouter-sync" => %w[all profiles],
  }.freeze

  # Un « en cours » sans battement depuis plus longtemps : le service s'est arrêté en route.
  STALE_AFTER = 60

  class << self
    def dir
      Pathname.new(ENV.fetch("SYNC_CONTROL_DIR", Rails.root.join("storage/sync").to_s))
    end

    def all_status
      SERVICES.map { |service, scopes| status(service, scopes) }
    end

    def status(service, scopes = SERVICES.fetch(service))
      report = read_report(service)
      beat = heartbeat_at(service)
      alive = beat.present? && Time.current - beat < STALE_AFTER
      requested = requested_scope(service)

      state =
        if report&.dig("state") == "running" then alive ? "running" : "interrupted"
        elsif report then "idle"
        else "unknown"
        end

      {
        service: service,
        scopes: scopes,
        state: state,
        alive: alive,
        requested: requested,
        scope: report&.dig("scope"),
        result: report&.dig("result"),
        started_at: report&.dig("started_at"),
        finished_at: report&.dig("finished_at"),
        heartbeat_at: beat&.to_i,
        steps: report&.dig("steps") || [],
        can_request: alive && state != "running" && requested.nil?,
      }
    end

    def request!(service, scope)
      scopes = SERVICES[service] or raise Refused, "unknown_service"
      raise Refused, "unknown_scope" unless scopes.include?(scope)

      current = status(service)
      raise Refused, "offline" unless current[:alive]
      raise Refused, "running" if current[:state] == "running"
      raise Refused, "already_requested" if current[:requested]

      FileUtils.mkdir_p(dir)
      path = request_path(service)
      File.write("#{path}.tmp", scope)
      File.rename("#{path}.tmp", path)
    end

    private

    def request_path(service) = dir.join("#{service}.request")

    def requested_scope(service)
      File.read(request_path(service)).strip.presence
    rescue Errno::ENOENT
      nil
    end

    def heartbeat_at(service)
      File.mtime(dir.join("#{service}.heartbeat"))
    rescue Errno::ENOENT
      nil
    end

    def read_report(service)
      JSON.parse(File.read(dir.join("#{service}.json")))
    rescue Errno::ENOENT, JSON::ParserError
      nil
    end
  end
end
