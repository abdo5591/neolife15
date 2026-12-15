<?php
// Shared login gate for the whole NEO LIFE tool.
//
// The named editor accounts (AUTH_USERS) share one password; read-only accounts
// (AUTH_VIEWERS, below) each have their own. The password itself lives nowhere
// in this codebase — only its bcrypt hash does — so it can never leak via a
// code read, a backup, or a stray var_dump. To change the password, generate
// a new hash locally with password_hash($newPassword, PASSWORD_DEFAULT) and
// replace AUTH_PASSWORD_HASH below.
session_set_cookie_params([
    'lifetime' => 60 * 60 * 24 * 30, // 30 days — an internal daily-use tool, not worth re-logging-in constantly
    'path' => '/',
    'httponly' => true,
    'samesite' => 'Lax',
]);
session_start();

const AUTH_USERS = ['Waleed', 'Abdulrahman', 'Abed', 'Abdalla', 'ola'];

// Read-only accounts (e.g. the draughtsman): each has a password of its own — never the shared
// one, which would let them sign in under any editor's name — and can open and view projects,
// the legend and prints, but every write is refused on the server (auth_require_editor_api()) and
// the editing controls are hidden in the page (window.NEOLIFE_READONLY).
// name => bcrypt hash of that account's own password
const AUTH_VIEWERS = [
    'M ABDUALLA' => '$2y$10$ipgPaJgxRF/RDFS.J5WXv.VAuJkvIFbTMcEwRR30RLuEV184n5gQ.',
];
const AUTH_PASSWORD_HASH = '$2y$10$toDt8E4ZEi.QdKxDGHeZeeG0do/ASG2pgNVYd6Vad0iEyPV1Il.Si';

function auth_current_user() {
    if (!isset($_SESSION['user']) || !is_string($_SESSION['user'])) return null;
    $u = $_SESSION['user'];
    return (in_array($u, AUTH_USERS, true) || array_key_exists($u, AUTH_VIEWERS)) ? $u : null;
}

// true for a read-only account (see AUTH_VIEWERS)
function auth_is_viewer() {
    $u = auth_current_user();
    return $u !== null && array_key_exists($u, AUTH_VIEWERS);
}

function auth_attempt($username, $password) {
    // Case/whitespace-insensitive username match: the login form is now a
    // plain text field (no dropdown), so a user typing "abdalla" or "OLA"
    // should still get in — only the password actually needs to be exact.
    // The canonical (correctly-cased) name is what gets stored in the
    // session, so "updated_by" etc. stay consistent either way.
    $username = trim((string)$username);
    if (!is_string($password) || $password === '') return false;
    // read-only accounts: matched on their own password only
    foreach (AUTH_VIEWERS as $vName => $vHash) {
        if (strcasecmp($vName, $username) === 0) {
            if (!password_verify($password, $vHash)) return false;
            session_regenerate_id(true);
            $_SESSION['user'] = $vName;
            return true;
        }
    }
    $canonical = null;
    foreach (AUTH_USERS as $u) {
        if (strcasecmp($u, $username) === 0) { $canonical = $u; break; }
    }
    if ($canonical === null) return false;
    if (!is_string($password) || $password === '') return false;
    if (!password_verify($password, AUTH_PASSWORD_HASH)) return false;
    session_regenerate_id(true);
    $_SESSION['user'] = $canonical;
    return true;
}

function auth_logout() {
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
}

// For an HTML page (index.php): redirect to the login form if nobody is logged in.
function auth_require_page() {
    if (!auth_current_user()) {
        $dest = $_SERVER['REQUEST_URI'] ?? '/';
        if (!is_string($dest) || $dest === '' || $dest[0] !== '/' || strpos($dest, '//') === 0) $dest = '/';
        header('Location: /login.php?next=' . urlencode($dest));
        exit;
    }
}

// For an endpoint call that changes something: a logged-in editor only. A read-only account
// gets 403 — this is what actually enforces "view only"; hiding buttons in the page is just UX.
function auth_require_editor_api() {
    auth_require_api();
    if (auth_is_viewer()) {
        http_response_code(403);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => 'read-only account']);
        exit;
    }
}

// For a JSON API endpoint (projects.php, save_systems.php): a 401 reply instead of a redirect.
function auth_require_api() {
    if (!auth_current_user()) {
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => 'login required']);
        exit;
    }
}
