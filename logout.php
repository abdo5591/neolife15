<?php
require_once __DIR__ . '/auth.php';
auth_logout();
header('Location: /login.php');
exit;
