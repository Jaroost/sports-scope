#!/usr/bin/env bash
#
# Suivi et relance des synchros depuis le site (page « Administration »).
#
# COPIE IDENTIQUE dans deploy/osm-pois/ et deploy/brouter/ (deux contextes de build /
# montages distincts) : à garder alignées.
#
# Canal : un volume partagé (SYNC_CONTROL_DIR, `/sync-control`) monté dans les services de
# synchro ET dans rails (`/app/storage/sync`, cf. SyncControl).
#
#   <service>.json        état (écrit ici, lu par rails) : run + étapes
#   <service>.heartbeat   battement du démon, toutes les 5 s (mtime lu par rails)
#   <service>.request     demande de relance (écrite par rails, contenu = périmètre)
#
# Sans volume (exécution à la main hors compose), toutes les fonctions ne font rien.
#
#   ss_init <service>                 à appeler d'abord
#   ss_run_start <périmètre>          début d'une passe (efface les étapes)
#   ss_plan <clé>…                    annonce les étapes à venir (« en attente »)
#   ss_step <clé> <état> [détail]     running | ok | failed | skipped
#   ss_run_end <ok|failed>
#   sync_daemon <service> <intervalle_s> <commande…>
#                                     lance la commande (SYNC_SCOPE = périmètre demandé),
#                                     puis attend l'intervalle OU une demande.

SYNC_CONTROL_DIR=${SYNC_CONTROL_DIR:-/sync-control}
SS_OFF=1

ss_init() {
  SS_SVC=$1
  if [ -d "$SYNC_CONTROL_DIR" ] && [ -w "$SYNC_CONTROL_DIR" ]; then
    SS_OFF=0
    SS_STATE="$SYNC_CONTROL_DIR/.$SS_SVC"
    mkdir -p "$SS_STATE"
    SS_JSON="$SYNC_CONTROL_DIR/$SS_SVC.json"
    [ -f "$SS_STATE/run" ] || printf 'idle\t\t\t\t\n' > "$SS_STATE/run"
    [ -f "$SS_STATE/steps" ] || : > "$SS_STATE/steps"
  fi
}

# Une ligne par étape : clé, état, détail, début, fin (séparés par des tabulations).
_ss_clean() { printf '%s' "$1" | tr '\t\n\r"\\' '     ' | cut -c1-200; }

_ss_render() {
  [ "$SS_OFF" = 1 ] && return 0
  awk -F'\t' -v svc="$SS_SVC" '
    function num(v) { return v == "" ? "null" : v }
    function str(v) { return v == "" ? "null" : "\"" v "\"" }
    FNR == NR { state = $1; scope = $2; started = $3; finished = $4; result = $5; next }
    { n++; key[n] = $1; st[n] = $2; det[n] = $3; sa[n] = $4; fi[n] = $5 }
    END {
      printf "{\"service\":\"%s\",\"state\":\"%s\",\"scope\":%s,\"started_at\":%s,\"finished_at\":%s,\"result\":%s,\"steps\":[",
        svc, state, str(scope), num(started), num(finished), str(result)
      for (i = 1; i <= n; i++) {
        printf "%s{\"key\":\"%s\",\"state\":\"%s\",\"detail\":%s,\"started_at\":%s,\"finished_at\":%s}",
          (i > 1 ? "," : ""), key[i], st[i], str(det[i]), num(sa[i]), num(fi[i])
      }
      printf "]}\n"
    }' "$SS_STATE/run" "$SS_STATE/steps" > "$SS_JSON.tmp" && mv -f "$SS_JSON.tmp" "$SS_JSON"
}

ss_run_start() {
  [ "$SS_OFF" = 1 ] && return 0
  : > "$SS_STATE/steps"
  printf 'running\t%s\t%s\t\t\n' "$(_ss_clean "${1:-all}")" "$(date +%s)" > "$SS_STATE/run"
  _ss_render
}

ss_run_end() {
  [ "$SS_OFF" = 1 ] && return 0
  local scope started
  IFS=$'\t' read -r _ scope started _ < "$SS_STATE/run"
  printf 'idle\t%s\t%s\t%s\t%s\n' "$scope" "$started" "$(date +%s)" "${1:-ok}" > "$SS_STATE/run"
  _ss_render
}

ss_plan() {
  [ "$SS_OFF" = 1 ] && return 0
  local k
  for k in "$@"; do printf '%s\tpending\t\t\t\n' "$k" >> "$SS_STATE/steps"; done
  _ss_render
}

ss_step() {
  [ "$SS_OFF" = 1 ] && return 0
  local key=$1 state=$2 detail now
  detail=$(_ss_clean "${3:-}")
  now=$(date +%s)
  awk -F'\t' -v OFS='\t' -v key="$key" -v st="$state" -v det="$detail" -v now="$now" '
    $1 == key { found = 1
      if (st == "running" && $4 == "") $4 = now
      if (st == "running") $5 = ""
      if (st == "ok" || st == "failed" || st == "skipped") { if ($4 == "") $4 = now; $5 = now }
      $2 = st; $3 = det }
    { print }
    END { if (!found) print key, st, det, (st == "pending" ? "" : now), (st == "ok" || st == "failed" || st == "skipped" ? now : "") }
  ' "$SS_STATE/steps" > "$SS_STATE/steps.tmp" && mv -f "$SS_STATE/steps.tmp" "$SS_STATE/steps"
  _ss_render
}

# Démon : remplace `while true; do cmd; sleep N; done`. Le battement prouve que le service
# est vivant (rails traite un « en cours » sans battement récent comme interrompu) ; une
# demande de relance interrompt l'attente.
sync_daemon() {
  local svc=$1 interval=$2 scope=all pid waited req
  shift 2
  ss_init "$svc"
  req="$SYNC_CONTROL_DIR/$svc.request"
  local beat="$SYNC_CONTROL_DIR/$svc.heartbeat"
  _beat() { [ "$SS_OFF" = 1 ] || date +%s > "$beat"; }

  while true; do
    SYNC_SCOPE=$scope "$@" &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do _beat; sleep 5; done
    wait "$pid"

    scope=all
    waited=0
    while true; do
      _beat
      if [ -f "$req" ]; then
        # Périmètre : lettres et soulignés seulement.
        scope=$(tr -dc 'a-z_' < "$req" | cut -c1-20)
        [ -n "$scope" ] || scope=all
        rm -f "$req"
        break
      fi
      [ "$waited" -ge "$interval" ] && break
      sleep 5
      waited=$(( waited + 5 ))
    done
  done
}
