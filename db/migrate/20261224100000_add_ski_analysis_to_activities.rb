class AddSkiAnalysisToActivities < ActiveRecord::Migration[8.1]
  def change
    add_column :strava_activities, :ski_analysis, :jsonb
    add_column :imported_activities, :ski_analysis, :jsonb
  end
end
