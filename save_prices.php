<?php
// Manual price corrections made from inside the tool ("edit price" on a product).
//
// catalog.json is a snapshot of Daftra's product list, and every deploy overwrites it — so a
// price corrected in the tool cannot be written into that file. It is kept here instead, as an
// override on top of the catalog, in the same server-side SQLite database the Customize screen
// uses (data/neolife.sqlite, never touched by a deploy), with a plain JSON file as the fallback
// when the sqlite driver is missing.
//
// Each override remembers the catalog price it was correcting (base_price). app.js applies an
// override only while catalog.json still shows that same price: the day the catalog itself is
// refreshed from a new Daftra export, its fresh prices win and the old manual corrections stop
// applying on their own, instead of silently hiding newer prices forever.
//
// This changes the price inside this tool only — never anything in Daftra.
//
// GET  -> {"overrides": {"<code>": {"price","base_price","updated_by","updated_at"}, ...}}
// POST {"code","price","base_price"}  -> set / replace the override for one product
// POST {"code","price":null}          -> remove it (back to the catalog price)
require_once __DIR__ . '/auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

auth_require_api();
$user = auth_current_user();

$dataDir = __DIR__ . '/data';
$dbFile = $dataDir . '/neolife.sqlite';
$jsonFile = $dataDir . '/price_overrides.json';

function prices_fail($status, $msg) {
    http_response_code($status);
    echo json_encode(['error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

function prices_prepare_dir($dataDir) {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
    // keep everything in data/ out of reach of direct web requests
    $htaccess = $dataDir . '/.htaccess';
    if (!file_exists($htaccess)) @file_put_contents($htaccess, "Require all denied\nDeny from all\n");
}

function prices_pdo($dbFile, $dataDir) {
    if (!extension_loaded('pdo_sqlite') || !in_array('sqlite', PDO::getAvailableDrivers(), true)) return null;
    try {
        prices_prepare_dir($dataDir);
        $pdo = new PDO('sqlite:' . $dbFile);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->exec('CREATE TABLE IF NOT EXISTS price_overrides (
            code TEXT PRIMARY KEY,
            price TEXT NOT NULL,
            base_price TEXT NOT NULL,
            updated_by TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )');
        return $pdo;
    } catch (Exception $e) {
        return null;
    }
}

function prices_read_file($jsonFile) {
    if (!file_exists($jsonFile)) return [];
    $d = json_decode((string)@file_get_contents($jsonFile), true);
    return is_array($d) ? $d : [];
}

function prices_read_all($pdo, $jsonFile) {
    if ($pdo) {
        $out = [];
        foreach ($pdo->query('SELECT code, price, base_price, updated_by, updated_at FROM price_overrides') as $r) {
            $out[$r['code']] = [
                'price' => $r['price'], 'base_price' => $r['base_price'],
                'updated_by' => $r['updated_by'], 'updated_at' => $r['updated_at'],
            ];
        }
        return $out;
    }
    return prices_read_file($jsonFile);
}

$pdo = prices_pdo($dbFile, $dataDir);

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    // (object) so an empty set is {} rather than [] on the JS side
    echo json_encode(['overrides' => (object)prices_read_all($pdo, $jsonFile)], JSON_UNESCAPED_UNICODE);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') prices_fail(405, 'method not allowed');
auth_require_editor_api(); // read-only accounts can't change prices

$in = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($in) || !isset($in['code']) || !is_string($in['code']) || $in['code'] === '' || strlen($in['code']) > 200) {
    prices_fail(400, 'invalid payload: expected {"code": "...", "price": number|null}');
}
$code = $in['code'];

// only real catalog products can carry a price
$catalog = json_decode((string)@file_get_contents(__DIR__ . '/catalog.json'), true);
$known = false;
if (is_array($catalog)) {
    foreach ($catalog as $item) {
        if (is_array($item) && isset($item['code']) && (string)$item['code'] === $code) { $known = true; break; }
    }
}
if (!$known) prices_fail(404, 'unknown product code');

$remove = !array_key_exists('price', $in) || $in['price'] === null || $in['price'] === '';
if (!$remove) {
    if (!is_numeric($in['price'])) prices_fail(400, 'price must be a number');
    $price = (float)$in['price'];
    if (!is_finite($price) || $price < 0 || $price > 1000000) prices_fail(400, 'price out of range');
    if (!isset($in['base_price']) || !is_numeric($in['base_price'])) prices_fail(400, 'base_price must be a number');
    // stored as plain decimal text, 3 places — OMR has three decimals
    $priceTxt = rtrim(rtrim(number_format($price, 3, '.', ''), '0'), '.');
    $baseTxt = rtrim(rtrim(number_format((float)$in['base_price'], 3, '.', ''), '0'), '.');
    if ($priceTxt === '') $priceTxt = '0';
    if ($baseTxt === '') $baseTxt = '0';
}
$now = gmdate('c');

try {
    if ($pdo) {
        if ($remove) {
            $pdo->prepare('DELETE FROM price_overrides WHERE code = :c')->execute([':c' => $code]);
        } else {
            $pdo->prepare(
                'INSERT INTO price_overrides (code, price, base_price, updated_by, updated_at)
                 VALUES (:c, :p, :b, :u, :t)
                 ON CONFLICT(code) DO UPDATE SET price = excluded.price, base_price = excluded.base_price,
                     updated_by = excluded.updated_by, updated_at = excluded.updated_at'
            )->execute([':c' => $code, ':p' => $priceTxt, ':b' => $baseTxt, ':u' => (string)$user, ':t' => $now]);
        }
    } else {
        prices_prepare_dir($dataDir);
        $fh = fopen($jsonFile, 'c+');
        if (!$fh || !flock($fh, LOCK_EX)) prices_fail(500, 'could not save');
        $all = json_decode((string)stream_get_contents($fh), true);
        if (!is_array($all)) $all = [];
        if ($remove) unset($all[$code]);
        else $all[$code] = ['price' => $priceTxt, 'base_price' => $baseTxt, 'updated_by' => (string)$user, 'updated_at' => $now];
        ftruncate($fh, 0); rewind($fh);
        fwrite($fh, json_encode((object)$all, JSON_UNESCAPED_UNICODE));
        fflush($fh); flock($fh, LOCK_UN); fclose($fh);
    }
} catch (Exception $e) {
    prices_fail(500, 'could not save');
}

echo json_encode([
    'ok' => true,
    'code' => $code,
    'override' => $remove ? null : ['price' => $priceTxt, 'base_price' => $baseTxt, 'updated_by' => (string)$user, 'updated_at' => $now],
], JSON_UNESCAPED_UNICODE);
