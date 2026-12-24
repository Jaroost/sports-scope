class AddRunBestsToActivities < ActiveRecord::Migration[8.1]
  def change
    # Meilleurs temps (s) en course par distance : { "1000" => 241.0, … }.
    # NULL = pas encore calculé, {} = calculé, sortie trop courte.
    add_column :imported_activities, :run_bests, :jsonb
    add_column :strava_activities, :run_bests, :jsonb
  end
end
