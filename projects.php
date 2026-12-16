<?php
// Server-side storage for saved NEO LIFE projects ("الملفات السابقة").
// SQLite, same pattern as save_systems.php: a data/ dir with direct web
// access blocked via .htaccess. Every row records who created/last touched
// it and when, per the team's request.
//
// GET  ?action=list            -> [{id,name,created_by,created_at,updated_by,updated_at,total,versions}, ...]
// GET  ?action=get&id=N         -> {id,name,data,created_by,created_at,updated_by,updated_at,total}
// GET  ?action=versions&id=N    -> [{vid,saved_by,saved_at,total}, ...] earlier saves of project N, newest first
// GET  ?action=version&vid=M    -> {vid,project_id,name,data,saved_by,saved_at,total} one earlier save, whole
// POST {id?, name, data, total?} -> create (no id) or update (id given) the full project payload
//
// Version history: every save that overwrites a project first keeps what was there in
// project_versions (the last VERSIONS_KEPT per project). The floor-plan PDFs inside a project
// rarely change between saves and are by far its biggest part, so a version stores them once in
// project_sources (keyed by a hash of their content) and refers to them — 20 versions of a project
// cost about one copy of its PDFs, not twenty.
//
// `total` is the project's quotation total in OMR (incl. VAT), worked out by the page with the
// same rules as the Export/quotation preview (accessories, the 000031 line, COMMISSIONING
// prices, price corrections, the shop-drawings discount) and sent with the save, so the list
// shows the same figure as the quotation. Older saves without it fall back to a simple
// catalog-price x quantity sum computed here.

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
    $pdo->exec('CREATE TABLE IF NOT EXISTS project_versions (
        vid INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        data TEXT NOT NULL,          -- the project payload without its "sources"
        sources_hash TEXT,           -- -> project_sources.hash (null: no sources)
        saved_by TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        total REAL
    )');
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_project_versions_pid ON project_versions(project_id, vid)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS project_sources (hash TEXT PRIMARY KEY, sources TEXT NOT NULL)');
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

const VERSIONS_KEPT = 20;

// Keeps the project's current row as a version before it is overwritten.
function projects_keep_version($pdo, $id) {
    $stmt = $pdo->prepare('SELECT name, data, updated_by, updated_at, total FROM projects WHERE id = :id');
    $stmt->execute([':id' => $id]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$row) return;
    $data = json_decode($row['data'], true);
    if (!is_array($data)) return;
    $hash = null;
    if (isset($data['sources']) && $data['sources']) {
        $srcJson = json_encode($data['sources'], JSON_UNESCAPED_SLASHES);
        $hash = hash('sha256', $srcJson);
        $pdo->prepare('INSERT OR IGNORE INTO project_sources (hash, sources) VALUES (:h, :s)')->execute([':h' => $hash, ':s' => $srcJson]);
    }
    unset($data['sources']);
    $pdo->prepare('INSERT INTO project_versions (project_id, name, data, sources_hash, saved_by, saved_at, total) VALUES (:p, :n, :d, :h, :b, :a, :t)')
        ->execute([':p' => $id, ':n' => $row['name'], ':d' => json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                   ':h' => $hash, ':b' => $row['updated_by'], ':a' => $row['updated_at'], ':t' => $row['total']]);
    // keep only the newest VERSIONS_KEPT, then drop PDFs no version refers to any more
    $pdo->prepare('DELETE FROM project_versions WHERE project_id = :p AND vid NOT IN
                   (SELECT vid FROM project_versions WHERE project_id = :p ORDER BY vid DESC LIMIT ' . VERSIONS_KEPT . ')')->execute([':p' => $id]);
    $pdo->exec('DELETE FROM project_sources WHERE hash NOT IN (SELECT sources_hash FROM project_versions WHERE sources_hash IS NOT NULL)');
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
        $stmt = $pdo->query('SELECT p.id, p.name, p.created_by, p.created_at, p.updated_by, p.updated_at, p.total,
                                    (SELECT COUNT(*) FROM project_versions v WHERE v.project_id = p.id) AS versions
                             FROM projects p ORDER BY p.updated_at DESC');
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
        foreach ($rows as &$r2) $r2['versions'] = (int)$r2['versions'];
        unset($r2);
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

    if ($action === 'versions') {
        $stmt = $pdo->prepare('SELECT vid, saved_by, saved_at, total FROM project_versions WHERE project_id = :p ORDER BY vid DESC');
        $stmt->execute([':p' => (int)($_GET['id'] ?? 0)]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$r) { $r['vid'] = (int)$r['vid']; $r['total'] = $r['total'] !== null ? (float)$r['total'] : null; }
        unset($r);
        echo json_encode(['ok' => true, 'versions' => $rows]);
        exit;
    }

    if ($action === 'version') {
        $stmt = $pdo->prepare('SELECT * FROM project_versions WHERE vid = :v');
        $stmt->execute([':v' => (int)($_GET['vid'] ?? 0)]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
        $data = json_decode($row['data'], true);
        if ($row['sources_hash']) {
            $s = $pdo->prepare('SELECT sources FROM project_sources WHERE hash = :h');
            $s->execute([':h' => $row['sources_hash']]);
            $src = $s->fetchColumn();
            $data['sources'] = $src !== false ? json_decode($src, true) : new stdClass();
        }
        echo json_encode(['ok' => true, 'version' => [
            'vid' => (int)$row['vid'], 'project_id' => (int)$row['project_id'], 'name' => $row['name'], 'data' => $data,
            'saved_by' => $row['saved_by'], 'saved_at' => $row['saved_at'], 'total' => $row['total'] !== null ? (float)$row['total'] : null,
        ]], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
    exit;
}

if ($method === 'POST') {
    $raw = file_get_contents('php://input');
    $body = json_decode($raw, true);
    // {id, total, total_only:true}: corrects just the stored total of a project saved before the
    // page sent the quotation total (done when such a project is opened); it is not a save, so
    // the "last saved by / at" and the version history are left alone.
    if (is_array($body) && !empty($body['total_only'])) {
        $tid = (int)($body['id'] ?? 0);
        if ($tid <= 0 || !isset($body['total']) || !is_numeric($body['total']) || (float)$body['total'] < 0) {
            http_response_code(400); echo json_encode(['error' => 'expected {id, total, total_only}']); exit;
        }
        $pdo->prepare('UPDATE projects SET total = :t WHERE id = :id')->execute([':t' => round((float)$body['total'], 3), ':id' => $tid]);
        echo json_encode(['ok' => true]);
        exit;
    }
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
    // the page sends the quotation total (see the header comment); fall back to the simple sum
    $total = (isset($body['total']) && is_numeric($body['total']) && (float)$body['total'] >= 0)
        ? round((float)$body['total'], 3) : projects_compute_total($body['data']);

    if ($id > 0) {
        $stmt = $pdo->prepare('SELECT id FROM projects WHERE id = :id');
        $stmt->execute([':id' => $id]);
        if (!$stmt->fetch()) { http_response_code(404); echo json_encode(['error' => 'project not found']); exit; }
        $pdo->beginTransaction();
        projects_keep_version($pdo, $id);
        $stmt = $pdo->prepare('UPDATE projects SET name = :name, data = :data, updated_by = :by, updated_at = :at, total = :total WHERE id = :id');
        $stmt->execute([':name' => $name, ':data' => $dataJson, ':by' => $user, ':at' => $now, ':total' => $total, ':id' => $id]);
        $pdo->commit();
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
