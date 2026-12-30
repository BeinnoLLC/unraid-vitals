<?php
/* Tests for include/health.php. Run: php tests/test-health.php */
error_reporting(E_ALL & ~E_DEPRECATED);
$fail = 0;
function ok($l, $c) { global $fail; if (!$c) $fail++; echo ($c ? 'PASS ' : 'FAIL ') . $l . "\n"; }

$H = dirname(__DIR__) . '/src/usr/local/emhttp/plugins/unraid-vitals/include/health.php';
$T = sys_get_temp_dir() . '/vitals-health-' . getmypid();
@mkdir("$T/include", 0755, true);
copy($H, "$T/include/health.php");
file_put_contents("$T/VERSION", "2026.12.05-test\n");

function run($script, $env, $query = '') {
  $e = 'env -u VITALS_ENV -u APP_ENV ' . $env . ' ';
  $code = '$_GET=' . var_export($query === '' ? [] : ['action' => $query], true) . ';'
        . '$_SERVER["SCRIPT_FILENAME"]=' . var_export($script, true) . ';'
        . 'include ' . var_export($script, true) . ';'
        . 'echo "\nHDR:" . json_encode(headers_list());';
  return shell_exec($e . 'php -d xdebug.mode=off -r ' . escapeshellarg($code) . ' 2>&1');
}
function split_out($o) { [$b, $h] = explode("\nHDR:", $o); return [json_decode(trim($b), true), $b, $h]; }

[$j, $raw] = split_out(run("$T/include/health.php", ''));
ok('exact keys', is_array($j) && array_keys($j) === ['status', 'service', 'version']);
ok('status ok', ($j['status'] ?? '') === 'ok');
ok('service format', preg_match('/^unraid-vitals-[a-z0-9_-]+$/', $j['service'] ?? '') === 1);
ok('source-checkout env is dev', ($j['service'] ?? '') === 'unraid-vitals-dev');
ok('version equals stamped VERSION', ($j['version'] ?? '') === '2026.12.05-test');
ok('no extra keys', count($j) === 3);

[$j2] = split_out(run("$T/include/health.php", 'VITALS_ENV=staging'));
ok('VITALS_ENV overrides', ($j2['service'] ?? '') === 'unraid-vitals-staging');
[$j3] = split_out(run("$T/include/health.php", 'APP_ENV=qa'));
ok('APP_ENV used', ($j3['service'] ?? '') === 'unraid-vitals-qa');
[$j4] = split_out(run("$T/include/health.php", 'VITALS_ENV=bad/env'));
ok('invalid env ignored', ($j4['service'] ?? '') === 'unraid-vitals-dev');

unlink("$T/VERSION");
[$j5] = split_out(run("$T/include/health.php", ''));
ok('fallback without stamp', ($j5['version'] ?? '') === '0.0.0-dev');

require_once $H;
ok('installed path => prod', v_health_env('/usr/local/emhttp/plugins/unraid-vitals') === 'prod');

// Headers are only observable over HTTP (CLI headers_list() is empty): use the built-in server.
// Ask the OS for a free port (bind port 0, read the assigned port, release it).
// Readiness is confirmed by a per-run nonce served only by the server we started,
// so a foreign listener on the same port cannot satisfy the probe. Short retry
// covers the race where another process takes the port between bind and start.
function free_port() {
  $s = stream_socket_server('tcp://127.0.0.1:0', $errno, $errstr);
  if (!$s) { return 0; }
  $name = stream_socket_get_name($s, false);
  fclose($s);
  return (int)substr(strrchr($name, ':'), 1);
}
$nonce = bin2hex(random_bytes(8));
file_put_contents("$T/router.php", '<?php if ($_SERVER["REQUEST_URI"] === "/__probe") { echo ' . var_export($nonce, true) . '; return true; } return false;');
$pid = 0;
$port = 0;
for ($try = 0; $try < 4 && !$pid; $try++) {
  $port = free_port();
  if (!$port) { continue; }
  $pid = trim(shell_exec("php -S 127.0.0.1:$port -t " . escapeshellarg(dirname($H)) . ' ' . escapeshellarg("$T/router.php") . ' >/dev/null 2>&1 & echo $!'));
  if (!$pid) { continue; }
  $ready = false;
  for ($i = 0; $i < 20; $i++) {
    usleep(100000);
    $ctx0 = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => 1]]);
    $probe = @file_get_contents("http://127.0.0.1:$port/__probe", false, $ctx0);
    if ($probe === $nonce) { $ready = true; break; }
  }
  if (!$ready) { shell_exec("kill $pid 2>/dev/null"); $pid = 0; }
}
ok('server started', $pid !== 0);
foreach (['/health.php' => 'direct', '/ajax.php?action=health' => 'ajax'] as $path => $lbl) {
  $ctx = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => 5]]);
  $body = @file_get_contents("http://127.0.0.1:$port$path", false, $ctx);
  $hd = implode("\n", $http_response_header ?? []);
  $jj = json_decode((string)$body, true);
  ok("$lbl HTTP 200", strpos($hd, ' 200 ') !== false);
  ok("$lbl no-store header", stripos($hd, 'Cache-Control: no-store') !== false);
  ok("$lbl json content-type", stripos($hd, 'Content-Type: application/json') !== false);
  ok("$lbl nosniff header", stripos($hd, 'X-Content-Type-Options: nosniff') !== false);
  ok("$lbl exact keys", is_array($jj) && array_keys($jj) === ['status', 'service', 'version']);
}
shell_exec("kill $pid 2>/dev/null");

shell_exec('rm -rf ' . escapeshellarg($T));
exit($fail ? 1 : 0);
