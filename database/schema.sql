CREATE DATABASE IF NOT EXISTS letcloud_db;
USE letcloud_db;

-- 1. Subscription Plans
CREATE TABLE IF NOT EXISTS tbl_subscription_plans (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) UNIQUE NOT NULL,
    storage_capacity BIGINT NOT NULL, -- in bytes
    max_members INT DEFAULT 1,
    price DECIMAL(10,2) NOT NULL,
    features JSON NULL,
    is_active TINYINT(1) DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Super Admins (Dedicated Table)
CREATE TABLE IF NOT EXISTS tbl_admin (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Users (role column simplified to workspace roles)
CREATE TABLE IF NOT EXISTS tbl_users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    role ENUM('workspace_owner', 'member') DEFAULT 'workspace_owner',
    remember_token VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Workspaces
CREATE TABLE IF NOT EXISTS tbl_workspaces (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    owner_id INT NOT NULL,
    type ENUM('personal', 'family') DEFAULT 'personal',
    plan_id INT NOT NULL,
    storage_capacity BIGINT NOT NULL,
    storage_used BIGINT DEFAULT 0,
    status ENUM('active', 'suspended', 'expired') DEFAULT 'active',
    billing_cycle_end DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES tbl_users(id) ON DELETE RESTRICT,
    FOREIGN KEY (plan_id) REFERENCES tbl_subscription_plans(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Workspace Members
CREATE TABLE IF NOT EXISTS tbl_workspace_members (
    id INT AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT NOT NULL,
    user_id INT NOT NULL,
    invited_by INT NULL,
    status ENUM('pending', 'active') DEFAULT 'pending',
    joined_at DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (workspace_id) REFERENCES tbl_workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES tbl_users(id) ON DELETE CASCADE,
    FOREIGN KEY (invited_by) REFERENCES tbl_users(id) ON DELETE SET NULL,
    UNIQUE KEY unique_member (workspace_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Folders
CREATE TABLE IF NOT EXISTS tbl_folders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT NOT NULL,
    parent_id INT NULL,
    name VARCHAR(255) NOT NULL,
    type ENUM('private', 'shared') DEFAULT 'private',
    owner_id INT NOT NULL,
    is_deleted TINYINT(1) DEFAULT 0,
    deleted_at DATETIME NULL,
    trash_batch_id CHAR(36) NULL,
    deleted_root_id INT NULL,
    deleted_root_type ENUM('folder', 'file') NULL,
    original_parent_id INT NULL,
    original_path TEXT NULL,
    relative_path_from_deleted_root TEXT NULL,
    deleted_by INT NULL,
    deletion_type ENUM('root', 'descendant') NULL,
    restore_status ENUM('trashed', 'partial', 'restored') NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (workspace_id) REFERENCES tbl_workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES tbl_folders(id) ON DELETE CASCADE,
    FOREIGN KEY (owner_id) REFERENCES tbl_users(id) ON DELETE RESTRICT,
    INDEX idx_folder_trash_root (workspace_id, is_deleted, deletion_type, trash_batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Files
CREATE TABLE IF NOT EXISTS tbl_files (
    id INT AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT NOT NULL,
    folder_id INT NULL,
    name VARCHAR(255) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    physical_name VARCHAR(255) NOT NULL,
    size BIGINT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    type ENUM('private', 'shared') DEFAULT 'private',
    owner_id INT NOT NULL,
    is_deleted TINYINT(1) DEFAULT 0,
    deleted_at DATETIME NULL,
    trash_batch_id CHAR(36) NULL,
    deleted_root_id INT NULL,
    deleted_root_type ENUM('folder', 'file') NULL,
    original_parent_id INT NULL,
    original_path TEXT NULL,
    relative_path_from_deleted_root TEXT NULL,
    deleted_by INT NULL,
    deletion_type ENUM('root', 'descendant') NULL,
    restore_status ENUM('trashed', 'partial', 'restored') NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (workspace_id) REFERENCES tbl_workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES tbl_folders(id) ON DELETE SET NULL,
    FOREIGN KEY (owner_id) REFERENCES tbl_users(id) ON DELETE RESTRICT,
    INDEX idx_file_trash_root (workspace_id, is_deleted, deletion_type, trash_batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Share Links
CREATE TABLE IF NOT EXISTS tbl_share_links (
    id INT AUTO_INCREMENT PRIMARY KEY,
    workspace_id INT NOT NULL,
    file_id INT NULL,
    folder_id INT NULL,
    share_token VARCHAR(100) UNIQUE NOT NULL,
    access_type ENUM('public', 'private', 'password') DEFAULT 'public',
    password_hash VARCHAR(255) NULL,
    expires_at DATETIME NULL,
    download_limit INT NULL,
    download_count INT DEFAULT 0,
    click_count INT DEFAULT 0,
    created_by INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (workspace_id) REFERENCES tbl_workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (file_id) REFERENCES tbl_files(id) ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES tbl_folders(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES tbl_users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Transactions
CREATE TABLE IF NOT EXISTS tbl_transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    transaction_no VARCHAR(100) UNIQUE NOT NULL,
    workspace_id INT NOT NULL,
    user_id INT NOT NULL,
    plan_id INT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    status ENUM('pending', 'success', 'failed', 'expired') DEFAULT 'pending',
    payment_method VARCHAR(50) NULL,
    payment_gateway_ref VARCHAR(100) NULL,
    callback_payload JSON NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (workspace_id) REFERENCES tbl_workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES tbl_users(id) ON DELETE RESTRICT,
    FOREIGN KEY (plan_id) REFERENCES tbl_subscription_plans(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Activity Logs
CREATE TABLE IF NOT EXISTS tbl_activity_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    workspace_id INT NULL,
    activity VARCHAR(100) NOT NULL,
    details TEXT NULL,
    ip_address VARCHAR(45) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. System Settings
CREATE TABLE IF NOT EXISTS tbl_system_settings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    key_name VARCHAR(100) UNIQUE NOT NULL,
    value_data TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Notifications
CREATE TABLE IF NOT EXISTS tbl_notifications (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    is_read TINYINT(1) DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES tbl_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
