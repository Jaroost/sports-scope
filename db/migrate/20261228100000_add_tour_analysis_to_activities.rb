class AddTourAnalysisToActivities < ActiveRecord::Migration[8.1]
  def change
    add_column :strava_activities, :tour_analysis, :jsonb
    add_column :imported_activities, :tour_analysis, :jsonb
  end
end
