namespace :ski do
  desc "Efface les analyses de ski (recalculées à la prochaine consultation) — après une resynchro des pistes"
  task recompute: :environment do
    count = [ StravaActivity, ImportedActivity ].sum { |k| k.where.not(ski_analysis: nil).update_all(ski_analysis: nil) }
    puts "#{count} analyses effacées"
  end
end
