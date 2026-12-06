class CreateLiveShares < ActiveRecord::Migration[8.1]
  def change
    # Partage de position en direct : un lien public (jeton introuvable) qui montre où
    # l'on est pendant une sortie. Un seul partage par compte — le redémarrer renouvelle
    # le jeton, donc l'ancien lien meurt. La dernière position et la traînée vivent dans
    # la ligne même : on ne garde pas d'historique, la sortie n'est pas enregistrée ici.
    create_table :live_shares do |t|
      t.references :user, null: false, foreign_key: true, index: { unique: true }
      t.string :token, null: false
      t.datetime :started_at, null: false
      t.datetime :expires_at, null: false
      t.datetime :stopped_at
      t.float :lat
      t.float :lng
      t.float :speed_mps
      t.float :heading
      t.datetime :fix_at
      # [[lng, lat, epoch_s], …], plafonné (LiveShare::TRAIL_MAX).
      t.jsonb :trail, null: false, default: []
      t.timestamps
    end
    add_index :live_shares, :token, unique: true
  end
end
