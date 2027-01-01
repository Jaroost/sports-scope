# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2027_01_01_210000) do
  # These are extensions that must be enabled in order to support this database
  enable_extension "pg_catalog.plpgsql"
  enable_extension "pg_trgm"

  create_table "bikes", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.boolean "is_default", default: false, null: false
    t.string "name", null: false
    t.string "strava_gear_id"
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.boolean "uses_wax", default: true, null: false
    t.index ["user_id", "strava_gear_id"], name: "index_bikes_on_user_id_and_strava_gear_id", unique: true
    t.index ["user_id"], name: "index_bikes_on_user_id"
  end

  create_table "chart_layouts", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.jsonb "layout", default: [], null: false
    t.string "name", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["user_id", "name"], name: "index_chart_layouts_on_user_id_and_name", unique: true
    t.index ["user_id"], name: "index_chart_layouts_on_user_id"
  end

  create_table "friend_invitations", force: :cascade do |t|
    t.bigint "inviter_id", null: false
    t.string "email", null: false
    t.datetime "last_sent_at", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["email"], name: "index_friend_invitations_on_email"
    t.index ["inviter_id", "email"], name: "index_friend_invitations_on_inviter_id_and_email", unique: true
    t.index ["inviter_id"], name: "index_friend_invitations_on_inviter_id"
  end

  create_table "friendships", force: :cascade do |t|
    t.bigint "requester_id", null: false
    t.bigint "addressee_id", null: false
    t.string "status", default: "pending", null: false
    t.datetime "accepted_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index "LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id)", name: "index_friendships_on_unordered_pair", unique: true
    t.index ["addressee_id"], name: "index_friendships_on_addressee_id"
    t.index ["requester_id"], name: "index_friendships_on_requester_id"
  end

  create_table "imported_activities", force: :cascade do |t|
    t.string "activity_type"
    t.float "average_cadence"
    t.float "average_heartrate"
    t.float "average_speed"
    t.float "average_temp"
    t.float "average_watts"
    t.datetime "created_at", null: false
    t.float "distance_m"
    t.integer "elapsed_time_s"
    t.jsonb "end_latlng"
    t.string "filename"
    t.jsonb "hr_histogram", default: {}, null: false
    t.jsonb "laps", default: [], null: false
    t.float "max_cadence"
    t.float "max_heartrate"
    t.float "max_speed"
    t.float "max_watts"
    t.integer "moving_time_s"
    t.string "name", null: false
    t.float "normalized_power"
    t.jsonb "peak_heartrates", default: {}, null: false
    t.jsonb "peak_powers", default: {}, null: false
    t.jsonb "power_histogram", default: {}, null: false
    t.string "source", default: "fit", null: false
    t.jsonb "start_latlng"
    t.datetime "started_at"
    t.jsonb "streams", default: {}, null: false
    t.float "total_elevation_gain"
    t.jsonb "track_cells", default: {}, null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.jsonb "stream_exclusions", default: {}, null: false
    t.float "new_distance_m"
    t.jsonb "new_ranges"
    t.bigint "strava_upload_id"
    t.bigint "strava_activity_id"
    t.string "strava_upload_status"
    t.string "strava_upload_error"
    t.datetime "strava_uploaded_at"
    t.boolean "friends_visible"
    t.jsonb "ski_analysis"
    t.jsonb "swim"
    t.jsonb "swim_bests", default: {}, null: false
    t.jsonb "run_bests"
    t.jsonb "tour_analysis"
    t.index "((track_cells -> 'coarse'::text))", name: "index_imported_activities_on_track_coarse_cells", using: :gin
    t.index ["strava_activity_id"], name: "index_imported_activities_on_strava_activity_id", where: "(strava_activity_id IS NOT NULL)"
    t.index ["user_id", "started_at"], name: "index_imported_activities_on_user_id_and_started_at"
    t.index ["user_id"], name: "index_imported_activities_on_user_id"
  end

  create_table "live_share_samples", force: :cascade do |t|
    t.bigint "live_share_id", null: false
    t.bigint "first_at", null: false
    t.bigint "last_at", null: false
    t.jsonb "points", default: [], null: false
    t.index ["live_share_id"], name: "index_live_share_samples_on_live_share_id"
  end

  create_table "live_shares", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.datetime "expires_at", null: false
    t.datetime "fix_at"
    t.float "heading"
    t.float "lat"
    t.float "lng"
    t.float "speed_mps"
    t.datetime "started_at", null: false
    t.datetime "stopped_at"
    t.string "token", null: false
    t.jsonb "trail", default: [], null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.jsonb "route", default: [], null: false
    t.string "route_key", default: "", null: false
    t.string "write_key_digest"
    t.bigint "samples_from"
    t.bigint "samples_at"
    t.integer "samples_count", default: 0, null: false
    t.string "sport"
    t.index ["token"], name: "index_live_shares_on_token", unique: true
    t.index ["user_id"], name: "index_live_shares_on_user_id", unique: true
  end

  create_table "named_segments", force: :cascade do |t|
    t.jsonb "cells", default: [], null: false
    t.jsonb "coarse", default: [], null: false
    t.datetime "created_at", null: false
    t.float "distance_m"
    t.string "name", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["coarse"], name: "index_named_segments_on_coarse", using: :gin
    t.index ["user_id"], name: "index_named_segments_on_user_id"
  end

  create_table "opened_routes", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.datetime "last_opened_at", null: false
    t.bigint "route_id", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["route_id"], name: "index_opened_routes_on_route_id"
    t.index ["user_id", "last_opened_at"], name: "index_opened_routes_on_user_id_and_last_opened_at"
    t.index ["user_id", "route_id"], name: "index_opened_routes_on_user_id_and_route_id", unique: true
    t.index ["user_id"], name: "index_opened_routes_on_user_id"
  end

  create_table "part_mounts", force: :cascade do |t|
    t.bigint "bike_id", null: false
    t.datetime "created_at", null: false
    t.datetime "mounted_at", null: false
    t.bigint "part_id", null: false
    t.datetime "unmounted_at"
    t.datetime "updated_at", null: false
    t.index ["bike_id", "mounted_at"], name: "index_part_mounts_on_bike_id_and_mounted_at"
    t.index ["bike_id"], name: "index_part_mounts_on_bike_id"
    t.index ["part_id"], name: "index_part_mounts_on_part_id"
  end

  create_table "part_types", force: :cascade do |t|
    t.boolean "allow_multiple_mounted", default: false, null: false
    t.datetime "created_at", null: false
    t.integer "default_wear_threshold_km", null: false
    t.string "key"
    t.string "name"
    t.datetime "updated_at", null: false
    t.bigint "user_id"
    t.index ["user_id", "name"], name: "index_part_types_on_user_id_and_name", unique: true
    t.index ["user_id"], name: "index_part_types_on_user_id"
  end

  create_table "parts", force: :cascade do |t|
    t.bigint "bike_id", null: false
    t.datetime "created_at", null: false
    t.datetime "discarded_at"
    t.datetime "last_waxed_at"
    t.string "name", null: false
    t.boolean "needs_wax", default: false, null: false
    t.text "notes"
    t.bigint "part_type_id", null: false
    t.datetime "updated_at", null: false
    t.integer "wax_threshold_km", default: 300, null: false
    t.integer "wear_threshold_km", default: 3000, null: false
    t.index ["bike_id"], name: "index_parts_on_bike_id"
    t.index ["part_type_id"], name: "index_parts_on_part_type_id"
  end

  create_table "planned_rides", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.date "planned_on", null: false
    t.integer "position", default: 0, null: false
    t.bigint "route_id", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["route_id"], name: "index_planned_rides_on_route_id"
    t.index ["user_id", "planned_on"], name: "index_planned_rides_on_user_id_and_planned_on"
    t.index ["user_id", "route_id", "planned_on"], name: "index_planned_rides_on_user_id_and_route_id_and_planned_on", unique: true
    t.index ["user_id"], name: "index_planned_rides_on_user_id"
  end

  create_table "pois", force: :cascade do |t|
    t.string "category", null: false
    t.datetime "created_at", null: false
    t.float "lat", null: false
    t.float "lng", null: false
    t.string "name", null: false
    t.string "source", default: "custom", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["user_id"], name: "index_pois_on_user_id"
  end

  create_table "route_shares", force: :cascade do |t|
    t.bigint "route_id", null: false
    t.bigint "user_id", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["route_id", "user_id"], name: "index_route_shares_on_route_id_and_user_id", unique: true
    t.index ["route_id"], name: "index_route_shares_on_route_id"
    t.index ["user_id"], name: "index_route_shares_on_user_id"
  end

  create_table "routes", force: :cascade do |t|
    t.string "activity", default: "cycling", null: false
    t.float "avg_speed_kmh"
    t.jsonb "climb_names", default: [], null: false
    t.jsonb "countries", default: [], null: false
    t.datetime "created_at", null: false
    t.float "distance_m"
    t.float "elevation_gain_m"
    t.float "elevation_loss_m"
    t.jsonb "geometry", default: [], null: false
    t.jsonb "localities", default: [], null: false
    t.jsonb "map_polyline"
    t.jsonb "markers", default: [], null: false
    t.string "name", null: false
    t.bigint "parent_id"
    t.jsonb "pois", default: [], null: false
    t.jsonb "preview_segments"
    t.string "profile", default: "trekking"
    t.string "share_map_style"
    t.string "share_token", null: false
    t.date "stage_date"
    t.string "stage_key"
    t.integer "stage_position"
    t.string "stage_time"
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.jsonb "voice_hints", default: [], null: false
    t.jsonb "waypoints", default: [], null: false
    t.jsonb "accepted_uturns", default: [], null: false
    t.index "((localities)::text) gin_trgm_ops", name: "index_routes_on_localities_trgm", using: :gin
    t.index ["name"], name: "index_routes_on_name_trgm", opclass: :gin_trgm_ops, using: :gin
    t.index ["parent_id", "stage_key"], name: "index_routes_on_parent_id_and_stage_key", unique: true
    t.index ["share_token"], name: "index_routes_on_share_token", unique: true
    t.index ["user_id", "updated_at"], name: "index_routes_on_user_id_and_updated_at"
    t.index ["user_id"], name: "index_routes_on_user_id"
  end

  create_table "routing_profiles", force: :cascade do |t|
    t.bigint "user_id", null: false
    t.string "name", null: false
    t.string "spec", null: false
    t.string "sport", default: "cycling", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "name"], name: "index_routing_profiles_on_user_id_and_name", unique: true
    t.index ["user_id"], name: "index_routing_profiles_on_user_id"
  end

  create_table "session_handoffs", force: :cascade do |t|
    t.datetime "consumed_at"
    t.datetime "created_at", null: false
    t.datetime "expires_at", null: false
    t.string "token_digest", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["expires_at"], name: "index_session_handoffs_on_expires_at"
    t.index ["token_digest"], name: "index_session_handoffs_on_token_digest", unique: true
    t.index ["user_id"], name: "index_session_handoffs_on_user_id"
  end

  create_table "strava_activities", force: :cascade do |t|
    t.string "activity_type"
    t.float "average_cadence"
    t.float "average_heartrate"
    t.float "average_speed"
    t.float "average_temp"
    t.float "average_watts"
    t.datetime "created_at", null: false
    t.string "device_name"
    t.float "distance_m"
    t.integer "elapsed_time_s"
    t.jsonb "end_latlng"
    t.string "gear_id"
    t.jsonb "hr_histogram", default: {}, null: false
    t.jsonb "localities"
    t.float "max_cadence"
    t.float "max_heartrate"
    t.float "max_speed"
    t.float "max_watts"
    t.integer "moving_time_s"
    t.string "name", null: false
    t.float "normalized_power"
    t.jsonb "peak_heartrates", default: {}, null: false
    t.jsonb "peak_powers", default: {}, null: false
    t.jsonb "photo_thumbs"
    t.jsonb "power_histogram", default: {}, null: false
    t.jsonb "preview_segments"
    t.jsonb "raw", default: {}, null: false
    t.jsonb "start_latlng"
    t.datetime "started_at"
    t.bigint "strava_id", null: false
    t.jsonb "streams", default: {}, null: false
    t.datetime "streams_fetched_at"
    t.float "total_elevation_gain"
    t.jsonb "track_cells", default: {}, null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.boolean "ignored", default: false, null: false
    t.jsonb "stream_exclusions", default: {}, null: false
    t.float "new_distance_m"
    t.jsonb "new_ranges"
    t.boolean "friends_visible"
    t.jsonb "ski_analysis"
    t.jsonb "swim_bests", default: {}, null: false
    t.jsonb "run_bests"
    t.jsonb "tour_analysis"
    t.index "((localities)::text) gin_trgm_ops", name: "index_strava_activities_on_localities_trgm", using: :gin
    t.index "((track_cells -> 'coarse'::text))", name: "index_strava_activities_on_track_coarse_cells", using: :gin
    t.index ["name"], name: "index_strava_activities_on_name_trgm", opclass: :gin_trgm_ops, using: :gin
    t.index ["user_id", "device_name"], name: "index_strava_activities_on_user_id_and_device_name", where: "((device_name IS NOT NULL) AND ((device_name)::text <> ''::text))"
    t.index ["user_id", "gear_id"], name: "index_strava_activities_on_user_id_and_gear_id"
    t.index ["user_id", "new_distance_m"], name: "index_strava_activities_on_user_id_and_new_distance_m"
    t.index ["user_id", "started_at"], name: "index_strava_activities_on_user_id_and_started_at"
    t.index ["user_id", "strava_id"], name: "index_strava_activities_on_user_id_and_strava_id", unique: true
    t.index ["user_id", "streams_fetched_at"], name: "index_strava_activities_on_user_id_and_streams_fetched_at"
    t.index ["user_id"], name: "index_strava_activities_on_user_id"
  end

  create_table "strava_backfill_runs", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.string "kind", default: "streams", null: false
    t.string "last_error"
    t.datetime "rate_limited_until"
    t.string "status", default: "pending", null: false
    t.integer "total", default: 0, null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["user_id", "status"], name: "index_strava_backfill_runs_on_user_id_and_status"
    t.index ["user_id"], name: "index_strava_backfill_runs_on_user_id"
  end

  create_table "strava_gears", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.string "gear_id", null: false
    t.string "gear_type", default: "shoe", null: false
    t.string "name", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.index ["user_id", "gear_id"], name: "index_strava_gears_on_user_id_and_gear_id", unique: true
    t.index ["user_id"], name: "index_strava_gears_on_user_id"
  end

  create_table "training_programs", force: :cascade do |t|
    t.datetime "created_at", null: false
    t.string "name", null: false
    t.string "share_token", null: false
    t.datetime "updated_at", null: false
    t.bigint "user_id", null: false
    t.string "sport", default: "cycling", null: false
    t.jsonb "items", default: [], null: false
    t.index ["share_token"], name: "index_training_programs_on_share_token", unique: true
    t.index ["user_id", "updated_at"], name: "index_training_programs_on_user_id_and_updated_at"
    t.index ["user_id"], name: "index_training_programs_on_user_id"
  end

  create_table "users", force: :cascade do |t|
    t.boolean "admin", default: false, null: false
    t.jsonb "chart_layout"
    t.jsonb "companion_settings", default: {}, null: false
    t.jsonb "companion_viewport"
    t.datetime "created_at", null: false
    t.string "display_name"
    t.string "email", null: false
    t.string "keycloak_uid", null: false
    t.bigint "last_chart_layout_id"
    t.jsonb "preferences", default: {}, null: false
    t.jsonb "roles", default: [], null: false
    t.string "strava_access_token"
    t.datetime "strava_expires_at"
    t.datetime "strava_full_synced_at"
    t.string "strava_refresh_token"
    t.string "strava_uid"
    t.jsonb "training_budget"
    t.datetime "updated_at", null: false
    t.string "strava_scope"
    t.string "friend_invite_token"
    t.jsonb "avoid_zones", default: [], null: false
    t.index ["email"], name: "index_users_on_email", unique: true
    t.index ["friend_invite_token"], name: "index_users_on_friend_invite_token", unique: true
    t.index ["keycloak_uid"], name: "index_users_on_keycloak_uid", unique: true
    t.index ["last_chart_layout_id"], name: "index_users_on_last_chart_layout_id"
    t.index ["strava_uid"], name: "index_users_on_strava_uid", unique: true, where: "(strava_uid IS NOT NULL)"
  end

  add_foreign_key "bikes", "users"
  add_foreign_key "chart_layouts", "users"
  add_foreign_key "friend_invitations", "users", column: "inviter_id"
  add_foreign_key "friendships", "users", column: "addressee_id"
  add_foreign_key "friendships", "users", column: "requester_id"
  add_foreign_key "imported_activities", "users"
  add_foreign_key "live_share_samples", "live_shares", on_delete: :cascade
  add_foreign_key "live_shares", "users"
  add_foreign_key "named_segments", "users"
  add_foreign_key "opened_routes", "routes"
  add_foreign_key "opened_routes", "users"
  add_foreign_key "part_mounts", "bikes"
  add_foreign_key "part_mounts", "parts"
  add_foreign_key "part_types", "users"
  add_foreign_key "parts", "bikes"
  add_foreign_key "parts", "part_types"
  add_foreign_key "planned_rides", "routes"
  add_foreign_key "planned_rides", "users"
  add_foreign_key "pois", "users"
  add_foreign_key "route_shares", "routes"
  add_foreign_key "route_shares", "users"
  add_foreign_key "routes", "routes", column: "parent_id"
  add_foreign_key "routes", "users"
  add_foreign_key "routing_profiles", "users"
  add_foreign_key "session_handoffs", "users"
  add_foreign_key "strava_activities", "users"
  add_foreign_key "strava_backfill_runs", "users"
  add_foreign_key "strava_gears", "users"
  add_foreign_key "training_programs", "users"
  add_foreign_key "users", "chart_layouts", column: "last_chart_layout_id", on_delete: :nullify
end
