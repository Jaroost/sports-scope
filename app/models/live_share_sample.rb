# Un lot de mesures d'une sortie partagée en direct (voir LiveShare#record_samples!). Une ligne
# par envoi plutôt qu'une colonne qui grossirait dans `live_shares` : à 1 Hz, une sortie de
# quelques heures ferait réécrire des centaines de Ko toutes les 30 s.
class LiveShareSample < ApplicationRecord
  belongs_to :live_share
end
