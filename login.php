<?php
require_once __DIR__ . '/auth.php';

$error = null;

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $u = trim($_POST['username'] ?? '');
    $p = $_POST['password'] ?? '';
    if (auth_attempt($u, $p)) {
        $next = $_POST['next'] ?? '/';
        if (!is_string($next) || $next === '' || $next[0] !== '/' || strpos($next, '//') === 0) $next = '/';
        header('Location: ' . $next);
        exit;
    }
    $error = 'اسم المستخدم أو كلمة المرور غير صحيحة';
} elseif (auth_current_user()) {
    header('Location: /');
    exit;
}

$next = $_GET['next'] ?? '/';
if (!is_string($next) || $next === '' || $next[0] !== '/' || strpos($next, '//') === 0) $next = '/';
?>
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>تسجيل الدخول — NEO LIFE</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<style>
  :root{--bg:#0f172a;--accent:#2563eb;--ink:#0f172a;--ink-2:#64748b;--border:#e2e8f0}
  *{box-sizing:border-box}
  html,body{height:100%;margin:0}
  body{display:flex;align-items:center;justify-content:center;background:var(--bg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
  .card{background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.35);padding:34px;width:340px}
  .brand{font-weight:700;font-size:17px;color:var(--ink);margin-bottom:2px}
  .brand span{color:var(--accent)}
  .sub{color:var(--ink-2);font-size:13px;margin-bottom:22px}
  label{display:block;font-size:13px;color:var(--ink-2);margin-bottom:6px}
  select,input[type="password"]{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:8px;font-size:14px;margin-bottom:16px;font-family:inherit}
  button{width:100%;padding:11px;border:none;border-radius:8px;background:var(--accent);color:#fff;font-weight:600;font-size:14.5px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px}
  button:hover{background:#1d4ed8}
  .err{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:8px;padding:9px 12px;font-size:13px;margin-bottom:16px}
</style>
</head>
<body>
  <form class="card" method="post" autocomplete="off">
    <div class="brand">NEO LIFE <span>Plan&nbsp;Placement</span></div>
    <div class="sub">سجّل الدخول للمتابعة</div>
    <?php if ($error): ?><div class="err"><?= htmlspecialchars($error) ?></div><?php endif; ?>
    <input type="hidden" name="next" value="<?= htmlspecialchars($next) ?>">
    <label>المستخدم</label>
    <select name="username" required>
      <option value="" disabled selected>اختر اسمك</option>
      <?php foreach (AUTH_USERS as $u): ?>
      <option value="<?= htmlspecialchars($u) ?>"><?= htmlspecialchars($u) ?></option>
      <?php endforeach; ?>
    </select>
    <label>كلمة المرور</label>
    <input type="password" name="password" required autocomplete="current-password">
    <button type="submit"><i class="fa-solid fa-right-to-bracket"></i> دخول</button>
  </form>
</body>
</html>
