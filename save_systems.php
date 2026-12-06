<?php
// Shared save endpoint for the "systems" (categories) configuration used by
// the Customization page. Anyone who can reach this URL with a POST can
// overwrite systems.json — there is no login gate on this (none was asked
// for); if that's a concern, this file is the place to add a simple shared
// passcode check.
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

$file = __DIR__ . '/systems.json';

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if (!file_exists($file)) { http_response_code(404); echo json_encode(['error' => 'not found']); exit; }
    echo file_get_contents($file);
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

// basic shape validation so a malformed save can't corrupt the file the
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

$tmp = $file . '.tmp';
if (file_put_contents($tmp, $json) === false) {
    http_response_code(500);
    echo json_encode(['error' => 'could not write temp file — check folder permissions']);
    exit;
}
rename($tmp, $file);

echo json_encode(['ok' => true]);
