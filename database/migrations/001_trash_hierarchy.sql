USE letcloud_db;

ALTER TABLE tbl_folders
  ADD COLUMN trash_batch_id CHAR(36) NULL AFTER deleted_at,
  ADD COLUMN deleted_root_id INT NULL AFTER trash_batch_id,
  ADD COLUMN deleted_root_type ENUM('folder', 'file') NULL AFTER deleted_root_id,
  ADD COLUMN original_parent_id INT NULL AFTER deleted_root_type,
  ADD COLUMN original_path TEXT NULL AFTER original_parent_id,
  ADD COLUMN relative_path_from_deleted_root TEXT NULL AFTER original_path,
  ADD COLUMN deleted_by INT NULL AFTER relative_path_from_deleted_root,
  ADD COLUMN deletion_type ENUM('root', 'descendant') NULL AFTER deleted_by,
  ADD COLUMN restore_status ENUM('trashed', 'partial', 'restored') NULL AFTER deletion_type;

ALTER TABLE tbl_files
  ADD COLUMN trash_batch_id CHAR(36) NULL AFTER deleted_at,
  ADD COLUMN deleted_root_id INT NULL AFTER trash_batch_id,
  ADD COLUMN deleted_root_type ENUM('folder', 'file') NULL AFTER deleted_root_id,
  ADD COLUMN original_parent_id INT NULL AFTER deleted_root_type,
  ADD COLUMN original_path TEXT NULL AFTER original_parent_id,
  ADD COLUMN relative_path_from_deleted_root TEXT NULL AFTER original_path,
  ADD COLUMN deleted_by INT NULL AFTER relative_path_from_deleted_root,
  ADD COLUMN deletion_type ENUM('root', 'descendant') NULL AFTER deleted_by,
  ADD COLUMN restore_status ENUM('trashed', 'partial', 'restored') NULL AFTER deletion_type;

-- Backfill legacy trash. A top-level deleted folder becomes the root of its
-- legacy group. Descendants inherit that root through parent-child IDs.
UPDATE tbl_folders f
LEFT JOIN tbl_folders p ON p.id = f.parent_id AND p.is_deleted = 1
SET f.trash_batch_id = UUID(),
    f.deleted_root_id = f.id,
    f.deleted_root_type = 'folder',
    f.original_parent_id = f.parent_id,
    f.original_path = f.name,
    f.relative_path_from_deleted_root = '',
    f.deletion_type = 'root',
    f.restore_status = 'trashed'
WHERE f.is_deleted = 1
  AND f.trash_batch_id IS NULL
  AND p.id IS NULL;

-- Legacy files that were deleted independently remain standalone roots.
UPDATE tbl_files f
LEFT JOIN tbl_folders p ON p.id = f.folder_id
SET f.trash_batch_id = UUID(),
    f.deleted_root_id = f.id,
    f.deleted_root_type = 'file',
    f.original_parent_id = f.folder_id,
    f.original_path = f.original_name,
    f.relative_path_from_deleted_root = '',
    f.deletion_type = 'root',
    f.restore_status = 'trashed'
WHERE f.is_deleted = 1
  AND f.trash_batch_id IS NULL
  AND (f.folder_id IS NULL OR p.is_deleted = 0);
