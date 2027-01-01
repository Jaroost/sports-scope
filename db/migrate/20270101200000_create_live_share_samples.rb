class CreateLiveShareSamples < ActiveRecord::Migration[8.1]
  def change
    create_table :live_share_samples do |t|
      t.references :live_share, null: false, foreign_key: { on_delete: :cascade }
      t.bigint :first_at, null: false
      t.bigint :last_at, null: false
      t.jsonb :points, null: false, default: []
    end
    add_column :live_shares, :samples_from, :bigint
    add_column :live_shares, :samples_at, :bigint
    add_column :live_shares, :samples_count, :integer, null: false, default: 0
  end
end
