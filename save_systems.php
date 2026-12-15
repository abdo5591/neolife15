<?php
// Shared storage for the "systems" (categories) configuration used by the
// Customization page. Backed by a small SQLite database (data/neolife.sqlite)
// so the selections are a real, durable store rather than a plain static
// file — and, just as important, every request here is a dynamic PHP
// response, which the host's CDN does not cache the way it caches static
// files like app.js or systems.json. That's what makes a save show up
// immediately for everyone on the next load instead of possibly serving a
// stale copy for up to a week.
//
// If the sqlite PDO driver isn't available on this host for some reason,
// this falls back to reading/writing systems.json directly so the feature
// keeps working either way; the JSON file is also kept in sync as a
// human-readable mirror you can open from the File Manager.
//
// Gated behind the app's shared login (auth.php) — only one of the 4 named
// accounts can reach this (checked below, after the CORS preflight).
require_once __DIR__ . '/auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

auth_require_api();

$dataDir = __DIR__ . '/data';
$dbFile = $dataDir . '/neolife.sqlite';
$jsonFallback = __DIR__ . '/systems.json';

function neolife_sqlite_available() {
    return extension_loaded('pdo_sqlite') && in_array('sqlite', PDO::getAvailableDrivers(), true);
}

function neolife_get_pdo($dbFile, $dataDir) {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
    // keep the sqlite file itself out of reach of direct web requests
    $htaccess = $dataDir . '/.htaccess';
    if (!file_exists($htaccess)) {
        @file_put_contents($htaccess, "Require all denied\nDeny from all\n");
    }
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec('CREATE TABLE IF NOT EXISTS systems_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )');
    // Every version that gets replaced is kept here first (last 40), so a bad save — a wiped
    // or half-edited config — can be looked up and put back instead of being lost for good.
    $pdo->exec('CREATE TABLE IF NOT EXISTS systems_config_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        data TEXT NOT NULL,
        replaced_at TEXT NOT NULL,
        replaced_by TEXT NOT NULL
    )');
    return $pdo;
}

function neolife_read($dbFile, $dataDir, $jsonFallback) {
    if (neolife_sqlite_available()) {
        try {
            $pdo = neolife_get_pdo($dbFile, $dataDir);
            $stmt = $pdo->query('SELECT data FROM systems_config WHERE id = 1');
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($row && isset($row['data'])) return $row['data'];
        } catch (Exception $e) { /* fall through to the JSON file below */ }
    }
    if (file_exists($jsonFallback)) return file_get_contents($jsonFallback);
    return null;
}

function neolife_write($dbFile, $dataDir, $jsonFallback, $json) {
    $savedToDb = false;
    if (neolife_sqlite_available()) {
        try {
            $pdo = neolife_get_pdo($dbFile, $dataDir);
            $prev = $pdo->query('SELECT data FROM systems_config WHERE id = 1')->fetch(PDO::FETCH_ASSOC);
            if ($prev && isset($prev['data']) && $prev['data'] !== $json) {
                $pdo->prepare('INSERT INTO systems_config_history (data, replaced_at, replaced_by) VALUES (:d, :t, :u)')
                    ->execute([':d' => $prev['data'], ':t' => gmdate('c'), ':u' => (string)auth_current_user()]);
                $pdo->exec('DELETE FROM systems_config_history WHERE id NOT IN
                            (SELECT id FROM systems_config_history ORDER BY id DESC LIMIT 40)');
            }
            $stmt = $pdo->prepare(
                'INSERT INTO systems_config (id, data, updated_at) VALUES (1, :data, :ts)
                 ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
            );
            $stmt->execute([':data' => $json, ':ts' => gmdate('c')]);
            $savedToDb = true;
        } catch (Exception $e) {
            $savedToDb = false;
        }
    }
    // always keep systems.json in sync too — a readable mirror, and the
    // fallback source if sqlite isn't available on a future request
    $tmp = $jsonFallback . '.tmp';
    if (file_put_contents($tmp, $json) !== false) {
        rename($tmp, $jsonFallback);
    }
    return $savedToDb;
}

// Read-only access to the kept history (see systems_config_history above):
//   ?history=1      -> list of kept versions (newest first) with their sizes
//   ?history_id=N   -> that version's full config
if ($_SERVER['REQUEST_METHOD'] === 'GET' && (isset($_GET['history']) || isset($_GET['history_id']))) {
    if (!neolife_sqlite_available()) { http_response_code(404); echo json_encode(['error' => 'no history store']); exit; }
    try {
        $pdo = neolife_get_pdo($dbFile, $dataDir);
        if (isset($_GET['history_id'])) {
            $st = $pdo->prepare('SELECT data FROM systems_config_history WHERE id = :id');
            $st->execute([':id' => (int)$_GET['history_id']]);
            $row = $st->fetch(PDO::FETCH_ASSOC);
            if (!$row) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
            echo $row['data'];
            exit;
        }
        $out = [];
        foreach ($pdo->query('SELECT id, data, replaced_at, replaced_by FROM systems_config_history ORDER BY id DESC') as $r) {
            $d = json_decode($r['data'], true);
            $systems = 0; $codes = 0;
            foreach ((is_array($d) && isset($d['groups']) && is_array($d['groups'])) ? $d['groups'] : [] as $g) {
                foreach ((isset($g['systems']) && is_array($g['systems'])) ? $g['systems'] : [] as $sy) {
                    $systems++;
                    $codes += (isset($sy['codes']) && is_array($sy['codes'])) ? count($sy['codes']) : 0;
                }
            }
            $out[] = ['id' => (int)$r['id'], 'replaced_at' => $r['replaced_at'], 'replaced_by' => $r['replaced_by'],
                      'systems' => $systems, 'codes' => $codes];
        }
        echo json_encode(['history' => $out]);
    } catch (Exception $e) {
        http_response_code(500); echo json_encode(['error' => 'history unavailable']);
    }
    exit;
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $data = neolife_read($dbFile, $dataDir, $jsonFallback);
    if ($data === null) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
    echo $data;
    exit;
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') auth_require_editor_api(); // read-only accounts can't change systems
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['error' => 'method not allowed']);
    exit;
}

$raw = file_get_contents('php://input');
$data = json_decode($raw, true);

if (!is_array($data) || !isset($data['groups']) || !is_array($data['groups'])) {
    http_response_code(400);
    echo json_encode(['error' => 'invalid payload: expected {"groups": [...]}']);
    exit;
}

// basic shape validation so a malformed save can't corrupt the data the
// whole site reads from
foreach ($data['groups'] as $g) {
    if (!isset($g['id'], $g['label_ar'], $g['systems']) || !is_array($g['systems'])) {
        http_response_code(400);
        echo json_encode(['error' => 'invalid group shape']);
        exit;
    }
    foreach ($g['systems'] as $s) {
        if (!isset($s['id'], $s['label_ar'], $s['codes']) || !is_array($s['codes'])) {
            http_response_code(400);
            echo json_encode(['error' => 'invalid system shape']);
            exit;
        }
    }
}

// Never let an empty list replace a config that has systems in it: that is what a page whose
// systems failed to load would send, and it would wipe the setup for every user.
if (count($data['groups']) === 0) {
    $existing = json_decode((string)neolife_read($dbFile, $dataDir, $jsonFallback), true);
    if (is_array($existing) && !empty($existing['groups'])) {
        http_response_code(409);
        echo json_encode(['error' => 'refusing to replace the existing systems with an empty list']);
        exit;
    }
}

$json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
if ($json === false) {
    http_response_code(400);
    echo json_encode(['error' => 'could not encode json']);
    exit;
}

$savedToDb = neolife_write($dbFile, $dataDir, $jsonFallback, $json);

echo json_encode(['ok' => true, 'storage' => $savedToDb ? 'sqlite' : 'file']);
