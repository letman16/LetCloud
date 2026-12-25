USE letcloud_db;

-- Seed Subscription Plans into tbl_subscription_plans
INSERT INTO tbl_subscription_plans (id, name, slug, storage_capacity, max_members, price, features) VALUES
(1, 'Free', 'free', 5368709120, 1, 0.00, '["5 GB Storage", "Personal Workspace Only", "Standard Upload Limit"]'),
(2, 'Basic', 'basic', 53687091200, 1, 15000.00, '["50 GB Storage", "Personal Workspace Only", "Standard Upload Limit", "Email Support"]'),
(3, 'Standard', 'standard', 107374182400, 1, 30000.00, '["100 GB Storage", "Personal Workspace Only", "Standard Upload Limit", "Priority Support"]'),
(4, 'Premium', 'premium', 214748364800, 1, 50000.00, '["200 GB Storage", "Personal Workspace Only", "Increased Upload Limit", "Priority Support"]'),
(5, 'Family', 'family', 536870912000, 6, 100000.00, '["500 GB Shared Storage", "Up to 5 Family Members", "Private & Shared Folders", "Priority Support"]');

-- Seed Super Admin User into tbl_admin (password: admin123)
INSERT INTO tbl_admin (email, password, full_name) VALUES
('admin@letcloud.com', '$2b$10$adoQOT62z8W3niGMdODRkeGe0wES0nRt/h6DLl.YpycP6if60dALK', 'Super Admin');

-- Seed System Settings into tbl_system_settings
INSERT INTO tbl_system_settings (key_name, value_data) VALUES
('storage_root_path', 'C:/LetCloudStorage'),
('duitku_merchant_code', 'D5279'),
('duitku_api_key', '388c3572912227d57151b966525e8c97'),
('duitku_sandbox_mode', '0'),
('duitku_callback_url', 'http://localhost:3004/payment/callback'),
('maintenance_mode', '0');

-- Seed Dummy Users (password: user123)
INSERT INTO tbl_users (id, email, password, full_name, role) VALUES
(1, 'budi@gmail.com', '$2b$10$/KQhqf.smhzoxkeXUm2Vq.5AYrgOwJ292bonRqlroVCPHyAUcW7lq', 'Budi Santoso', 'workspace_owner'),
(2, 'ani@gmail.com', '$2b$10$/KQhqf.smhzoxkeXUm2Vq.5AYrgOwJ292bonRqlroVCPHyAUcW7lq', 'Ani Lestari', 'workspace_owner'),
(3, 'dono@gmail.com', '$2b$10$/KQhqf.smhzoxkeXUm2Vq.5AYrgOwJ292bonRqlroVCPHyAUcW7lq', 'Dono Warkop', 'member'),
(4, 'kasino@gmail.com', '$2b$10$/KQhqf.smhzoxkeXUm2Vq.5AYrgOwJ292bonRqlroVCPHyAUcW7lq', 'Kasino Warkop', 'member');

-- Seed Workspaces
INSERT INTO tbl_workspaces (id, name, owner_id, type, plan_id, storage_capacity, storage_used, status) VALUES
(1, 'Personal Workspace - Budi Santoso', 1, 'personal', 1, 5368709120, 0, 'active'),
(2, 'Family Workspace - Ani Lestari', 2, 'family', 5, 536870912000, 0, 'active');

-- Seed Workspace Members (For Ani's Family Workspace)
INSERT INTO tbl_workspace_members (workspace_id, user_id, invited_by, status, joined_at) VALUES
(2, 3, 2, 'active', NOW()),
(2, 4, 2, 'pending', NULL);

-- Seed Dummy Folders
INSERT INTO tbl_folders (id, workspace_id, parent_id, name, type, owner_id) VALUES
(1, 1, NULL, 'Dokumen Penting', 'private', 1),
(2, 1, NULL, 'Foto Liburan', 'private', 1),
(3, 2, NULL, 'Berkas Bersama Keluarga', 'shared', 2),
(4, 2, NULL, 'Rahasia Ibu', 'private', 2);
