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
// Anyone who can reach this URL with a POST can overwrite the saved
// configuration — there is no login gate on this (none was asked for); if
// that's a concern, this file is the place to add a simple shared passcode
// check.
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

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

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $data = neolife_read($dbFile, $dataDir, $jsonFallback);
    if ($data === null) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
    echo $data;
    exit;
}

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

$json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
if ($json === false) {
    http_response_code(400);
    echo json_encode(['error' => 'could not encode json']);
    exit;
}

$savedToDb = neolife_write($dbFile, $dataDir, $jsonFallback, $json);

echo json_encode(['ok' => true, 'storage' => $savedToDb ? 'sqlite' : 'file']);
