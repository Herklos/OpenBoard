#!/bin/bash
# "Second machine" simulation: network namespace obspike, veth 10.77.0.1 (host) <-> 10.77.0.2 (client).
set -e
case "$1" in
  up)
    sudo ip netns add obspike 2>/dev/null || true
    sudo ip link add obh type veth peer name obc 2>/dev/null || true
    sudo ip link set obc netns obspike 2>/dev/null || true
    sudo ip addr add 10.77.0.1/30 dev obh 2>/dev/null || true
    sudo ip link set obh up
    sudo ip netns exec obspike ip addr add 10.77.0.2/30 dev obc 2>/dev/null || true
    sudo ip netns exec obspike ip link set obc up
    sudo ip netns exec obspike ip link set lo up ;;
  down)
    sudo ip link del obh 2>/dev/null || true
    sudo ip netns del obspike 2>/dev/null || true ;;
esac
