<?php
// Server-side storage for saved NEO LIFE projects ("الملفات السابقة").
// SQLite, same pattern as save_systems.php: a data/ dir with direct web
// access blocked via .htaccess. Every row records who created/last touched
// it and when, per the team's request.
//
// GET  ?action=list            -> [{id,name,created_by,created_at,updated_by,updated_at,total}, ...]
// GET  ?action=get&id=N         -> {id,name,data,created_by,created_at,updated_by,updated_at,total}
// POST {id?, name, data}        -> create (no id) or update (id given) the full project payload
//
// `total` is the project's invoice total in OMR, computed server-side from
// catalog.json prices x placement quantities across all floors, so the
// "الملفات السابقة" list can show it without downloading each project's full data.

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
    // Older databases predate the `total` column — add it if missing.
    $cols = $pdo->query('PRAGMA table_info(projects)')->fetchAll(PDO::FETCH_COLUMN, 1);
    if (!in_array('total', $cols, true)) {
        $pdo->exec('ALTER TABLE projects ADD COLUMN total REAL');
    }
    return $pdo;
}

function projects_catalog_prices() {
    static $prices = null;
    if ($prices !== null) return $prices;
    $prices = [];
    $path = __DIR__ . '/catalog.json';
    if (is_file($path)) {
        $catalog = json_decode(file_get_contents($path), true);
        if (is_array($catalog)) {
            foreach ($catalog as $item) {
                if (isset($item['code'])) $prices[$item['code']] = (float)($item['price'] ?? 0);
            }
        }
    }
    return $prices;
}

function projects_compute_total($data) {
    $prices = projects_catalog_prices();
    $total = 0.0;
    if (is_array($data) && isset($data['floors']) && is_array($data['floors'])) {
        foreach ($data['floors'] as $floor) {
            if (!isset($floor['placements']) || !is_array($floor['placements'])) continue;
            foreach ($floor['placements'] as $p) {
                $code = $p['code'] ?? null;
                $qty = (float)($p['qty'] ?? 1);
                if ($code !== null && isset($prices[$code])) $total += $prices[$code] * $qty;
            }
        }
    }
    return round($total, 3);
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
// read-only accounts may list and open projects, never save or delete
if ($method !== 'GET') auth_require_editor_api();

if ($method === 'GET') {
    $action = $_GET['action'] ?? 'list';

    if ($action === 'list') {
        // Deliberately NOT selecting `data` here — it holds each project's full floors +
        // placements + base64 PDF source bytes (easily several MB per project), and this list
        // only needs name/date/total. Pulling that column for every row just to list names was
        // the main reason "الملفات السابقة" got slower as more projects piled up, made worse by
        // the panel polling this same query every 7 seconds while it's open.
        $stmt = $pdo->query('SELECT id, name, created_by, created_at, updated_by, updated_at, total FROM projects ORDER BY updated_at DESC');
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$row) {
            if ($row['total'] === null) {
                // Legacy row saved before the `total` column existed — backfill it once, by
                // fetching only *this* project's data rather than everyone's.
                $dstmt = $pdo->prepare('SELECT data FROM projects WHERE id = :id');
                $dstmt->execute([':id' => $row['id']]);
                $total = projects_compute_total(json_decode($dstmt->fetchColumn(), true));
                $upd = $pdo->prepare('UPDATE projects SET total = :total WHERE id = :id');
                $upd->execute([':total' => $total, ':id' => $row['id']]);
                $row['total'] = $total;
            } else {
                $row['total'] = (float)$row['total'];
            }
        }
        unset($row);
        echo json_encode(['ok' => true, 'projects' => $rows]);
        exit;
    }

    if ($action === 'get') {
        $id = (int)($_GET['id'] ?? 0);
        $stmt = $pdo->prepare('SELECT * FROM projects WHERE id = :id');
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
        $row['data'] = json_decode($row['data'], true);
        $row['total'] = $row['total'] !== null ? (float)$row['total'] : projects_compute_total($row['data']);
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
    $total = projects_compute_total($body['data']);

    if ($id > 0) {
        $stmt = $pdo->prepare('SELECT id FROM projects WHERE id = :id');
        $stmt->execute([':id' => $id]);
        if (!$stmt->fetch()) { http_response_code(404); echo json_encode(['error' => 'project not found']); exit; }
        $stmt = $pdo->prepare('UPDATE projects SET name = :name, data = :data, updated_by = :by, updated_at = :at, total = :total WHERE id = :id');
        $stmt->execute([':name' => $name, ':data' => $dataJson, ':by' => $user, ':at' => $now, ':total' => $total, ':id' => $id]);
        echo json_encode(['ok' => true, 'id' => $id, 'updated_at' => $now, 'updated_by' => $user, 'total' => $total]);
        exit;
    }

    $stmt = $pdo->prepare('INSERT INTO projects (name, data, created_by, created_at, updated_by, updated_at, total) VALUES (:name, :data, :by, :at, :by, :at, :total)');
    $stmt->execute([':name' => $name, ':data' => $dataJson, ':by' => $user, ':at' => $now, ':total' => $total]);
    $id = (int)$pdo->lastInsertId();
    echo json_encode(['ok' => true, 'id' => $id, 'created_at' => $now, 'created_by' => $user, 'total' => $total]);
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
