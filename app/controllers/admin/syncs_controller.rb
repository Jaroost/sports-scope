# Suivi et relance des synchros de données (`poi-sync`, `brouter-sync`), cf. SyncControl.
module Admin
  class SyncsController < BaseController
    # GET /admin/syncs — la page (îlot AdminSyncs).
    def index
    end

    # GET /admin/syncs/status — l'état de chaque service, sondé par la page.
    def status
      render json: { services: SyncControl.all_status }
    end

    # POST /admin/syncs { service, scope } — demande une passe au service : c'est lui qui la
    # lance, dès qu'il a fini ce qu'il fait (rails n'a aucun accès aux conteneurs).
    def create
      SyncControl.request!(params[:service].to_s, params[:scope].to_s)
      render json: { services: SyncControl.all_status }, status: :accepted
    rescue SyncControl::Refused => e
      render json: { error: e.message }, status: :unprocessable_entity
    end
  end
end
