class AddWriteKeyToLiveShares < ActiveRecord::Migration[8.1]
  def change
    # L'appli compagnon pousse elle-même les positions, sans cookie de session : une clé
    # propre au partage, remise une fois à la création. On n'en garde que l'empreinte.
    add_column :live_shares, :write_key_digest, :string
  end
end
