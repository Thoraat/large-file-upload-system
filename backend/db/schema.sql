-- Create database if not exists
CREATE DATABASE IF NOT EXISTS fileupload;
USE fileupload;

-- Uploads table: tracks overall upload sessions
CREATE TABLE IF NOT EXISTS uploads (
    id VARCHAR(36) PRIMARY KEY,
    filename VARCHAR(500) NOT NULL,
    total_size BIGINT NOT NULL,
    total_chunks INT NOT NULL,
    status ENUM('UPLOADING', 'PROCESSING', 'COMPLETED', 'FAILED') DEFAULT 'UPLOADING',
    final_hash VARCHAR(64) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_status (status),
    INDEX idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Chunks table: tracks individual chunk uploads
CREATE TABLE IF NOT EXISTS chunks (
    upload_id VARCHAR(36) NOT NULL,
    chunk_index INT NOT NULL,
    status ENUM('PENDING', 'RECEIVED', 'FAILED') DEFAULT 'PENDING',
    received_at TIMESTAMP NULL,
    PRIMARY KEY (upload_id, chunk_index),
    FOREIGN KEY (upload_id) REFERENCES uploads(id) ON DELETE CASCADE,
    INDEX idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Cleanup: Delete uploads older than 7 days that are still UPLOADING
-- This can be run via a cron job or scheduled task
-- DELETE FROM uploads WHERE status = 'UPLOADING' AND created_at < DATE_SUB(NOW(), INTERVAL 7 DAY);
