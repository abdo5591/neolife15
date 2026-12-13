<?php
// One-off repair after restoring data/neolife.sqlite from a Hostinger backup to get the systems
// config back. Usage: php merge_restored_systems.php <app root> <snapshot file name in data/>
//
// The restored file has the right systems config but an older projects table; the snapshot
// (taken just before the restore) has today's projects but the wiped systems config. Result:
// the snapshot's data with only the systems config taken from the restored file. The restored
// file is kept aside as data/neolife.sqlite.from-backup. Prints counts only.
$root = $argv[1]; $snap = basename($argv[2]);
$data = $root . '/data';
$live = $data . '/neolife.sqlite';
$aside = $data . '/neolife.sqlite.from-backup';
if (!is_file($data . '/' . $snap)) { fwrite(STDERR, "snapshot missing\n"); exit(1); }
$open = function ($f) { return new PDO('sqlite:' . $f, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]); };
function counts($json) {
    $d = json_decode((string)$json, true); $s = 0; $c = 0;
    foreach (($d['groups'] ?? []) as $g) foreach (($g['systems'] ?? []) as $sy) { $s++; $c += count($sy['codes'] ?? []); }
    return 'groups=' . count($d['groups'] ?? []) . ' systems=' . $s . ' codes=' . $c;
}
$restored = $open($live)->query('SELECT data FROM systems_config WHERE id = 1')->fetchColumn();
echo "restored file systems: " . counts($restored) . "\n";
if (count(json_decode($restored, true)['groups'] ?? []) === 0) { fwrite(STDERR, "restored file has no systems either — stopping, nothing changed\n"); exit(1); }
if (!copy($live, $aside)) { fwrite(STDERR, "could not keep restored copy\n"); exit(1); }
$tmp = $data . '/neolife.sqlite.merge-tmp';
if (!copy($data . '/' . $snap, $tmp)) { fwrite(STDERR, "copy failed\n"); exit(1); }
$db = $open($tmp);
$before = $db->query('SELECT data FROM systems_config WHERE id = 1')->fetchColumn();
$db->beginTransaction();
$db->exec("CREATE TABLE IF NOT EXISTS systems_config_history (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, replaced_at TEXT NOT NULL, replaced_by TEXT NOT NULL)");
if ($before !== false) $db->prepare('INSERT INTO systems_config_history (data, replaced_at, replaced_by) VALUES (?, ?, ?)')->execute([$before, gmdate('c'), 'restore-from-backup']);
$db->prepare('INSERT INTO systems_config (id, data, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')->execute([$restored, gmdate('c')]);
$db->commit();
echo "merged file systems: " . counts($db->query('SELECT data FROM systems_config WHERE id = 1')->fetchColumn()) . "\n";
echo "merged file projects: " . $db->query('SELECT COUNT(*) FROM projects')->fetchColumn() . "\n";
echo "integrity: " . $db->query('PRAGMA integrity_check')->fetchColumn() . "\n";
$db = null;
if (!rename($tmp, $live)) { fwrite(STDERR, "could not put merged file in place\n"); exit(1); }
// keep the web-root mirror in step
file_put_contents($root . '/systems.json', json_encode(json_decode($restored, true), JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
echo "done\n";
