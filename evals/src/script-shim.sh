#!/bin/sh
# util-linux `script` (2.38, Debian bookworm) ignores SIGHUP, which is how Loop closes a local terminal on Linux, so
# the shell it runs outlives the terminal and any test that opens one never exits. Pass the hangup on to the shell.
exec 3<&0
/usr/bin/script "$@" 0<&3 3<&- &
child=$!
exec 3<&-
trap 'pkill -HUP -P "$child"; wait "$child"; exit $?' HUP TERM
wait "$child"
