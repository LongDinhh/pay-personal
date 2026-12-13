-- MySQL 8 / InnoDB. Use a separate inbox for each environment.
CREATE TABLE pay_personal_inbox (
    source_key      VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    transaction_id  BIGINT UNSIGNED NOT NULL,
    direction       ENUM('credit', 'debit') NOT NULL,
    amount_vnd      BIGINT UNSIGNED NOT NULL,
    order_code      VARCHAR(191) NULL,
    payload_sha256  CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    received_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_key, transaction_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
