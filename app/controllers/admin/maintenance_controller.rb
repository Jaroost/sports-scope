# Actions de maintenance réservées aux administrateurs, déclenchables depuis l'UI.
module Admin
  class MaintenanceController < BaseController
    # GET /admin/maintenance — la page (îlot AdminMaintenance).
    def index
    end

    # POST /admin/maintenance/backfill_derivations — recalcule toutes les métriques
    # dérivées manquantes/obsolètes (NP, courbe de puissance, histogrammes FC/puissance…)
    # depuis les streams déjà stockés, sans aucun appel Strava. Renvoie le rapport.
    def backfill_derivations
      render json: ActivityDerivationsBackfill.call
    end
  end
end
