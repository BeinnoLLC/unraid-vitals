<?php
/**
 * unraid-vitals — health endpoint (standalone: no store, DB, collector or secrets).
 *
 * Output: {"status":"ok","service":"unraid-vitals-<env>","version":"<version>"}
 *
 * version: contents of the VERSION file at the plugin root. build/build.sh
 *   stamps it into the staged payload only; a source checkout has none, so
 *   the fallback is 0.0.0-dev.
 * env: VITALS_ENV, else APP_ENV, when set (letters/digits/-/_ only); else
 *   "prod" when installed under /usr/local/emhttp, "dev" otherwise.
 */

function v_health_version(?string $root = null): string {
  $root = $root ?? dirname(__DIR__);
  $raw = @file_get_contents($root . '/VERSION');
  $v = is_string($raw) ? trim($raw) : '';
  return preg_match('/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/', $v) ? $v : '0.0.0-dev';
}

function v_health_env(?string $root = null): string {
  $root = $root ?? dirname(__DIR__);
  foreach (['VITALS_ENV', 'APP_ENV'] as $k) {
    $e = getenv($k);
    if (is_string($e) && preg_match('/^[0-9A-Za-z_-]{1,32}$/', $e)) return strtolower($e);
  }
  return strpos(str_replace('\\', '/', $root), '/usr/local/emhttp/') === 0 ? 'prod' : 'dev';
}

function v_health_payload(?string $root = null): array {
  return [
    'status'  => 'ok',
    'service' => 'unraid-vitals-' . v_health_env($root),
    'version' => v_health_version($root),
  ];
}

function v_health_respond(): void {
  http_response_code(200);
  header('Content-Type: application/json');
  header('X-Content-Type-Options: nosniff');
  header('Cache-Control: no-store');
  echo json_encode(v_health_payload(), JSON_UNESCAPED_SLASHES);
}

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
  v_health_respond();
}
