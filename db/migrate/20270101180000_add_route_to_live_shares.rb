class AddRouteToLiveShares < ActiveRecord::Migration[8.1]
  def change
    add_column :live_shares, :route, :jsonb, null: false, default: []
    add_column :live_shares, :route_key, :string, null: false, default: ""
  end
end
