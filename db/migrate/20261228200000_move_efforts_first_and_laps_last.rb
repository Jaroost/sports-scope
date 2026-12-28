# Onglet Statistiques d'une activité : « Efforts détectés » (`intervals`) passe en tête et
# les tours (`laps`) en dernier, aussi dans les dispositions déjà enregistrées.
class MoveEffortsFirstAndLapsLast < ActiveRecord::Migration[8.1]
  class MigrationUser < ActiveRecord::Base
    self.table_name = "users"
  end

  def up
    MigrationUser.find_each do |user|
      sections = user.preferences&.dig("activity_stats", "sections")
      next unless sections.is_a?(Array)

      first, rest = sections.partition { |s| s["key"] == "intervals" }
      last, middle = rest.partition { |s| s["key"] == "laps" }
      prefs = user.preferences.deep_dup
      prefs["activity_stats"]["sections"] = first + middle + last
      user.update_columns(preferences: prefs)
    end
  end

  def down; end
end
