class AddSportToLiveShares < ActiveRecord::Migration[8.1]
  def change
    add_column :live_shares, :sport, :string
  end
end
