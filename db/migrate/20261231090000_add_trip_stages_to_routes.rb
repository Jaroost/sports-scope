# Voyages de plusieurs jours : un itinéraire « master » et un itinéraire par jour, dérivé
# de lui (cf. TripSync).
class AddTripStagesToRoutes < ActiveRecord::Migration[8.1]
  def change
    add_reference :routes, :parent, foreign_key: { to_table: :routes }, index: false
    add_column :routes, :stage_key, :string
    add_column :routes, :stage_position, :integer
    add_column :routes, :stage_date, :date
    add_column :routes, :stage_time, :string
    add_index :routes, %i[parent_id stage_key], unique: true
  end
end
