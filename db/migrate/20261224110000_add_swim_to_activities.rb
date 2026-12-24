class AddSwimToActivities < ActiveRecord::Migration[8.1]
  def change
    # Détail par longueur d'un .fit de bassin (longueur du bassin, nage, coups de bras).
    add_column :imported_activities, :swim, :jsonb
    # Meilleurs temps (s) par distance, dérivés des streams : { "100" => 92.4, … }.
    add_column :imported_activities, :swim_bests, :jsonb, default: {}, null: false
    add_column :strava_activities, :swim_bests, :jsonb, default: {}, null: false
  end
end
