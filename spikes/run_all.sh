#!/bin/bash
# Re-runs every test against this repository's plugin, on each opencode version in VERSIONS (default: 2.5.1 2.5.0 2.4.6).
# Needs: ./setup.sh done once, bubblewrap, Node >= 22.18, and sudo for the network namespace of test 7 (lib/netns.sh).
# Everything runs in temp HOMEs under $OB_RUN (default /tmp/openboard-spikes) on ephemeral ports. It never touches the
# real ~/.config/opencode, ~/.local or any running opencode process. Results: evidence/*.json, summarised at the end.
cd "$(dirname "$0")"
VERSIONS=${VERSIONS:-"2.5.1 2.5.0 2.4.6"}
rm -f evidence/*.json
# A spike that crashes writes no evidence, so its exit code is the only trace: count it.
CRASHED=0
run() { "$@" || { echo "CRASHED (exit $?): $*" >&2; CRASHED=$((CRASHED + 1)); }; }
for v in $VERSIONS; do
  for t in t0_e2e t1_claim_race t23_guards t4_bypass t4b_global_plugin t4c_proc_password t5_crash t6_phone_form t10_shell_rules t11_no_bwrap t12_seatbelt t13_two_servers t14_pm_tools t15_domains t16_projections t17_runner t18_clients_push t20_visible; do run node tests/$t.mjs $v; done
  run node tests/t6_phone_form.mjs $v graceful
  run node tests/t4b_global_plugin.mjs $v unsafe
  run node tests/t4c_proc_password.mjs $v unsafe
  run node tests/t7_second_machine.mjs $v
done
if [[ " $VERSIONS " == *" 2.5.0 "* && " $VERSIONS " == *" 2.4.6 "* ]]; then
  run node tests/t7_second_machine.mjs 2.5.0 2.4.6
  run node tests/t7_second_machine.mjs 2.4.6 2.5.0
  run node tests/t8_upgrade.mjs 2.4.6 2.5.0
fi
lib/netns.sh down
CRASHED=$CRASHED node lib/summary.mjs
SUMMARY=$?
if [ "$CRASHED" -ne 0 ]; then echo "$CRASHED spike(s) crashed without evidence" >&2; fi
[ "$SUMMARY" -eq 0 ] && [ "$CRASHED" -eq 0 ] || exit 1
