class AddAvoidZonesToUsers < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :avoid_zones, :jsonb, null: false, default: []
  end
end
