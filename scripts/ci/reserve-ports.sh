#!/usr/bin/env bash
# Reserve the fixed test ports in reserved-ports.txt, so Linux never hands them to an outgoing connection.
# Reserving only keeps them out of the ephemeral range; anything already reserved on the runner is kept.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
list=$(sed -e 's/#.*//' -e 's/[[:space:]]//g' "$ROOT/scripts/ci/reserved-ports.txt" | grep -v '^$' | paste -sd, -)
current=$(sysctl -n net.ipv4.ip_local_reserved_ports)
echo "Ephemeral port range: $(sysctl -n net.ipv4.ip_local_port_range)"
sudo sysctl -w "net.ipv4.ip_local_reserved_ports=${current:+$current,}$list"
echo "Reserved ports: $(sysctl -n net.ipv4.ip_local_reserved_ports)"
