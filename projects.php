<?php
// Server-side storage for saved NEO LIFE projects ("الملفات السابقة").
// SQLite, same pattern as save_systems.php: a data/ dir with direct web
// access blocked via .htaccess. Every row records who created/last touched
// it and when, per the team's request.
//
// GET  ?action=list            -> [{id,name,created_by,created_at,updated_by,updated_at}, ...]
// GET  ?action=get&id=N         -> {id,name,data,created_by,created_at,updated_by,updated_at}
// POST {id?, name, data}        -> create (no id) or update (id given) the full project payload

require_once __DIR__ . '/auth.php';
auth_require_api();

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

$dataDir = __DIR__ . '/data';
$dbFile = $dataDir . '/neolife.sqlite';

function projects_pdo($dbFile, $dataDir) {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
    $htaccess = $dataDir . '/.htaccess';
    if (!file_exists($htaccess)) @file_put_contents($htaccess, "Require all denied\nDeny from all\n");
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec('CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )');
    return $pdo;
}

try {
    $pdo = projects_pdo($dbFile, $dataDir);
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error' => 'storage unavailable: ' . $e->getMessage()]);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'];
$user = auth_current_user();

if ($method === 'GET') {
    $action = $_GET['action'] ?? 'list';

    if ($action === 'list') {
        $stmt = $pdo->query('SELECT id, name, created_by, created_at, updated_by, updated_at FROM projects ORDER BY updated_at DESC');
        echo json_encode(['ok' => true, 'projects' => $stmt->fetchAll(PDO::FETCH_ASSOC)]);
        exit;
    }

    if ($action === 'get') {
        $id = (int)($_GET['id'] ?? 0);
        $stmt = $pdo->prepare('SELECT * FROM projects WHERE id = :id');
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
        $row['data'] = json_decode($row['data'], true);
        echo json_encode(['ok' => true, 'project' => $row]);
        exit;
    }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
    exit;
}

if ($method === 'POST') {
    $raw = file_get_contents('php://input');
    $body = json_decode($raw, true);
    if (!is_array($body) || !isset($body['name']) || !isset($body['data'])) {
        http_response_code(400);
        echo json_encode(['error' => 'expected {name, data, id?}']);
        exit;
    }
    $name = trim((string)$body['name']);
    if ($name === '') $name = 'Untitled Project';
    $dataJson = json_encode($body['data'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($dataJson === false) {
        http_response_code(400);
        echo json_encode(['error' => 'could not encode project data']);
        exit;
    }
    $now = gmdate('c');
    $id = isset($body['id']) ? (int)$body['id'] : 0;

    if ($id > 0) {
        $stmt = $pdo->prepare('SELECT id FROM projects WHERE id = :id');
        $stmt->execute([':id' => $id]);
        if (!$stmt->fetch()) { http_response_code(404); echo json_encode(['error' => 'project not found']); exit; }
        $stmt = $pdo->prepare('UPDATE projects SET name = :name, data = :data, updated_by = :by, updated_at = :at WHERE id = :id');
        $stmt->execute([':name' => $name, ':data' => $dataJson, ':by' => $user, ':at' => $now, ':id' => $id]);
        echo json_encode(['ok' => true, 'id' => $id, 'updated_at' => $now, 'updated_by' => $user]);
        exit;
    }

    $stmt = $pdo->prepare('INSERT INTO projects (name, data, created_by, created_at, updated_by, updated_at) VALUES (:name, :data, :by, :at, :by, :at)');
    $stmt->execute([':name' => $name, ':data' => $dataJson, ':by' => $user, ':at' => $now]);
    $id = (int)$pdo->lastInsertId();
    echo json_encode(['ok' => true, 'id' => $id, 'created_at' => $now, 'created_by' => $user]);
    exit;
}

if ($method === 'DELETE') {
    parse_str($_SERVER['QUERY_STRING'] ?? '', $qs);
    $id = (int)($qs['id'] ?? 0);
    $stmt = $pdo->prepare('DELETE FROM projects WHERE id = :id');
    $stmt->execute([':id' => $id]);
    echo json_encode(['ok' => true, 'deleted' => $stmt->rowCount() > 0]);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'method not allowed']);
