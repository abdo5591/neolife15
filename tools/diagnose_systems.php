<?php
// Read-only server check for the systems config (run over SSH by .github/workflows/server-diagnose.yml).
// Prints sizes, counts and timestamps only — never the config itself — because the Actions log
// of this public repo is public.
$root = $argv[1] ?? __DIR__ . '/..';
function counts($json) {
    $d = json_decode((string)$json, true);
    if (!is_array($d) || !isset($d['groups']) || !is_array($d['groups'])) return 'not a systems config';
    $s = 0; $c = 0;
    foreach ($d['groups'] as $g) foreach (($g['systems'] ?? []) as $sy) { $s++; $c += count($sy['codes'] ?? []); }
    return 'groups=' . count($d['groups']) . ' systems=' . $s . ' codes=' . $c;
}
echo "server time (UTC): " . gmdate('c') . "\n\n== data/ ==\n";
foreach (glob($root . '/data/{,.}*', GLOB_BRACE) as $f) {
    if (is_file($f)) echo sprintf("%-28s %9d bytes  modified %s\n", basename($f), filesize($f), gmdate('c', filemtime($f)));
}
echo "\n== systems.json (web root mirror) ==\n";
$sj = $root . '/systems.json';
echo is_file($sj) ? counts(file_get_contents($sj)) . '  modified ' . gmdate('c', filemtime($sj)) . "\n" : "missing\n";
echo "\n== other files that look like a systems config ==\n";
foreach (array_merge(glob($root . '/*.json') ?: [], glob($root . '/data/*.json') ?: [], glob($root . '/*.bak') ?: [], glob($root . '/data/*.bak') ?: []) as $f) {
    if ($f === $sj || filesize($f) > 5000000) continue;
    $c = counts(file_get_contents($f));
    if ($c !== 'not a systems config') echo basename(dirname($f)) . '/' . basename($f) . "  $c  modified " . gmdate('c', filemtime($f)) . "\n";
}
$db = $root . '/data/neolife.sqlite';
if (!is_file($db)) { echo "\nno sqlite database\n"; exit; }
$pdo = new PDO('sqlite:' . $db, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
echo "\n== tables ==\n";
foreach ($pdo->query("SELECT name FROM sqlite_master WHERE type='table'") as $r) {
    $n = $pdo->query('SELECT COUNT(*) FROM "' . $r['name'] . '"')->fetchColumn();
    echo sprintf("%-28s %d rows\n", $r['name'], $n);
}
echo "\n== systems_config (live) ==\n";
foreach ($pdo->query('SELECT id, data, updated_at FROM systems_config') as $r) {
    echo 'id=' . $r['id'] . '  ' . counts($r['data']) . '  bytes=' . strlen($r['data']) . '  updated_at=' . $r['updated_at'] . "\n";
}
echo "\n== systems_config_history ==\n";
try {
    foreach ($pdo->query('SELECT id, data, replaced_at, replaced_by FROM systems_config_history ORDER BY id') as $r) {
        echo 'id=' . $r['id'] . '  ' . counts($r['data']) . '  bytes=' . strlen($r['data']) . '  replaced_at=' . $r['replaced_at'] . '  by=' . $r['replaced_by'] . "\n";
    }
} catch (Exception $e) { echo "no history table\n"; }
