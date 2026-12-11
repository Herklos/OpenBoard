#!/bin/bash
# Re-runs every spike against this repository's plugin, on each opencode version in VERSIONS
# (default: 2.5.1 2.5.0 2.4.6).
# Needs: ./setup.sh once, Node >= 22.18. t4, t7, t8 and t11 need Linux (bubblewrap or a netns); on macOS they SKIP.
# Runs in temp HOMEs under $OB_RUN (default ~/Documents/dev/Perso/ob22-work/tmp/openboard-spikes) on ephemeral ports.
# Never touches ~/.config/opencode, ~/.local, or a running opencode. Never runs `opencode models` or `auth list`.
# Evidence: evidence/*.json. Only evidence whose name contains a version in this run is removed first.
cd "$(dirname "$0")"
export OB_RUN="${OB_RUN:-$HOME/Documents/dev/Perso/ob22-work/tmp/openboard-spikes}"
mkdir -p "$OB_RUN"
VERSIONS=${VERSIONS:-"2.5.1 2.5.0 2.4.6"}
mkdir -p evidence
for v in $VERSIONS; do
  for f in evidence/*.json; do
    [ -e "$f" ] || continue
    case "$f" in
      *"$v"*) rm -f "$f" ;;
    esac
  done
done
# A spike that crashes writes no evidence, so its exit code is the only trace: count it.
CRASHED=0
run() { "$@" || { echo "CRASHED (exit $?): $*" >&2; CRASHED=$((CRASHED + 1)); }; }
# remote_client.mjs is a helper of t7, not a spike. t2 and t3 were folded into later guards (no tests/t2_*.mjs).
for v in $VERSIONS; do
  for t in \
    t0_e2e t1_claim_race t5_crash t6_phone_form t10_shell_rules t12_seatbelt \
    t13_two_servers t14_pm_tools t15_domains t16_projections t17_runner t18_clients_push \
    t19_runner_failures t20_visible t23_guards t24_spec_to_tasks t25_lock_takeover \
    t26_inbox t27_tui_surfaces t28_desktop_surfaces t29_worktree_card
  do run node tests/$t.mjs $v; done
  # Linux-only: each script writes SKIP (needs Linux) when platform is not linux.
  run node tests/t4_bypass.mjs $v
  run node tests/t4b_global_plugin.mjs $v
  run node tests/t4b_global_plugin.mjs $v unsafe
  run node tests/t4c_proc_password.mjs $v
  run node tests/t4c_proc_password.mjs $v unsafe
  run node tests/t7_second_machine.mjs $v
  run node tests/t11_no_bwrap.mjs $v
  run node tests/t6_phone_form.mjs $v graceful
done
if [[ " $VERSIONS " == *" 2.5.0 "* && " $VERSIONS " == *" 2.4.6 "* ]]; then
  run node tests/t7_second_machine.mjs 2.5.0 2.4.6
  run node tests/t7_second_machine.mjs 2.4.6 2.5.0
  run node tests/t8_upgrade.mjs 2.4.6 2.5.0
fi
if [ "$(uname -s)" = "Linux" ]; then lib/netns.sh down; fi
CRASHED=$CRASHED node lib/summary.mjs
SUMMARY=$?
node lib/matrix.mjs
if [ "$CRASHED" -ne 0 ]; then echo "$CRASHED spike(s) crashed without evidence" >&2; fi
[ "$SUMMARY" -eq 0 ] && [ "$CRASHED" -eq 0 ] || exit 1
