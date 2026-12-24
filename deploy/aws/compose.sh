#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
exec docker compose --project-name tomato-ec2 --env-file /etc/tomato/production.env \
  -f compose.yaml -f compose.eval.yaml -f compose.aws.yaml "$@"
