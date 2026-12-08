#!/usr/bin/env bash
# Run the already-loaded release image with its shipped entrypoint and command.
set -euo pipefail
image_id=$(docker image inspect --format '{{.Id}}' "${1:?pass a local image ID or digest reference}")
version=${2:?pass the expected package version}
fixture=$(mktemp -d)
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null; fi
  rm -rf "$fixture"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cat > "$fixture/settings.yaml" <<'YAML'
schema_version: 2
auth:
  enabled: true
services: []
service_tiles: []
YAML
chmod 644 "$fixture/settings.yaml"
echo "Testing $image_id for Kokpit $version"

for db in ready unavailable; do
  path=/data/users.db
  # SQLite cannot open a directory as a database. Keep the secret's parent writable.
  if [[ "$db" == unavailable ]]; then path=/data/.; fi
  container=$(docker create --pull=never --network none --tmpfs /data \
    -e KOKPIT_CONFIG_PATH=/tmp/settings.yaml -e "KOKPIT_DB_PATH=$path" "$image_id")
  docker cp "$fixture/settings.yaml" "$container:/tmp/settings.yaml"
  docker start "$container" >/dev/null
  docker exec -i --user nextjs "$container" node --input-type=module - "$db" "$version" <<'JS'
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const [database, version] = process.argv.slice(2);
const healthy = database === 'ready';
const origin = 'http://127.0.0.1:3000';
const deadline = Date.now() + 60_000;
async function get(path) {
  return fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(2000) });
}

while (true) {
  if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + database);
  let response;
  try {
    response = await get('/api/ready');
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw error;
    await delay(250);
    continue;
  }
  const body = await response.json();
  assert.equal(body.version, version);
  if (response.status === 503 && body.status === 'not_ready' &&
      (body.checks.config === 'initializing' || body.checks.database === 'initializing')) {
    await delay(250);
    continue;
  }
  assert.equal(response.status, healthy ? 200 : 503);
  assert.equal(body.status, healthy ? 'ready' : 'not_ready');
  assert.deepEqual(body.checks, { config: 'ready', database });
  const health = await get('/api/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  console.log('GET /api/ready', response.status, JSON.stringify(body), '| GET /api/health', health.status);
  break;
}
JS
  docker rm -fv "$container" >/dev/null
  container=
done
