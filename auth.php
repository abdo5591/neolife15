<?php
// Shared login gate for the whole NEO LIFE tool.
//
// Four named accounts share one password. The password itself lives nowhere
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
const AUTH_PASSWORD_HASH = '$2y$10$qm0/qxev7Cy5irUyXH8NE.KElScgDrZEUHz/nOftiaIn3VSP3CN42';

function auth_current_user() {
    return (isset($_SESSION['user']) && in_array($_SESSION['user'], AUTH_USERS, true))
        ? $_SESSION['user'] : null;
}

function auth_attempt($username, $password) {
    // Case/whitespace-insensitive username match: the login form is now a
    // plain text field (no dropdown), so a user typing "abdalla" or "OLA"
    // should still get in — only the password actually needs to be exact.
    // The canonical (correctly-cased) name is what gets stored in the
    // session, so "updated_by" etc. stay consistent either way.
    $username = trim((string)$username);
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

// For a JSON API endpoint (projects.php, save_systems.php): a 401 reply instead of a redirect.
function auth_require_api() {
    if (!auth_current_user()) {
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => 'login required']);
        exit;
    }
}
