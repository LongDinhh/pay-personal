<?php
declare(strict_types=1);

use PayPersonal\Webhook\Inbox;

require dirname(__DIR__) . '/src/Inbox.php';

header('Content-Type: application/json; charset=utf-8');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    http_response_code(405);
    echo '{"success":false}';
    exit;
}

[$status, $reply] = Inbox::receive(
    (string) file_get_contents('php://input', false, null, 0, Inbox::MAX_BYTES + 1),
    $_SERVER['HTTP_X_SEPAY_TIMESTAMP'] ?? '',
    $_SERVER['HTTP_X_SEPAY_SIGNATURE'] ?? '',
    $_SERVER['HTTP_X_DELIVERY_ID'] ?? '',
    (string) getenv('PAY_PERSONAL_SOURCE'),
    (string) getenv('PAY_PERSONAL_SECRET'),
    (string) getenv('PAY_PERSONAL_BANK'),
    (string) getenv('PAY_PERSONAL_ACCOUNT'),
    static fn () => new PDO(
        (string) getenv('PAY_PERSONAL_DSN'),
        (string) getenv('PAY_PERSONAL_DB_USER'),
        (string) getenv('PAY_PERSONAL_DB_PASSWORD'),
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_EMULATE_PREPARES => false],
    ),
);
http_response_code($status);
echo json_encode($reply, JSON_THROW_ON_ERROR);
