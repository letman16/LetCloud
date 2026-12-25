const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

async function migrate() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'letcloud_db',
    multipleStatements: true
  });

  try {
    const columns = [
      ['trash_batch_id', 'CHAR(36) NULL'],
      ['deleted_root_id', 'INT NULL'],
      ['deleted_root_type', "ENUM('folder', 'file') NULL"],
      ['original_parent_id', 'INT NULL'],
      ['original_path', 'TEXT NULL'],
      ['relative_path_from_deleted_root', 'TEXT NULL'],
      ['deleted_by', 'INT NULL'],
      ['deletion_type', "ENUM('root', 'descendant') NULL"],
      ['restore_status', "ENUM('trashed', 'partial', 'restored') NULL"]
    ];

    for (const table of ['tbl_folders', 'tbl_files']) {
      for (const [column, definition] of columns) {
        const [existing] = await connection.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_schema=DATABASE() AND table_name=? AND column_name=? LIMIT 1`,
          [table, column]
        );
        if (existing.length === 0) {
          await connection.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
      }
    }

    await connection.query(`
      UPDATE tbl_folders f
      LEFT JOIN tbl_folders p ON p.id=f.parent_id AND p.is_deleted=1
      SET f.trash_batch_id=UUID(), f.deleted_root_id=f.id,
          f.deleted_root_type='folder', f.original_parent_id=f.parent_id,
          f.original_path=f.name, f.relative_path_from_deleted_root='',
          f.deletion_type='root', f.restore_status='trashed'
      WHERE f.is_deleted=1 AND f.trash_batch_id IS NULL AND p.id IS NULL
    `);

    await connection.query(`
      UPDATE tbl_files f
      LEFT JOIN tbl_folders p ON p.id=f.folder_id
      SET f.trash_batch_id=UUID(), f.deleted_root_id=f.id,
          f.deleted_root_type='file', f.original_parent_id=f.folder_id,
          f.original_path=f.original_name, f.relative_path_from_deleted_root='',
          f.deletion_type='root', f.restore_status='trashed'
      WHERE f.is_deleted=1 AND f.trash_batch_id IS NULL
        AND (f.folder_id IS NULL OR p.is_deleted=0)
    `);

    let propagated = 1;
    while (propagated > 0) {
      const [result] = await connection.query(`
        UPDATE tbl_folders child
        JOIN tbl_folders parent ON parent.id = child.parent_id
        SET child.trash_batch_id = parent.trash_batch_id,
            child.deleted_root_id = parent.deleted_root_id,
            child.deleted_root_type = 'folder',
            child.original_parent_id = child.parent_id,
            child.original_path = child.name,
            child.relative_path_from_deleted_root = child.name,
            child.deletion_type = 'descendant',
            child.restore_status = 'trashed'
        WHERE child.is_deleted = 1
          AND child.trash_batch_id IS NULL
          AND parent.trash_batch_id IS NOT NULL
      `);
      propagated = result.affectedRows;
    }

    await connection.query(`
      UPDATE tbl_files file
      JOIN tbl_folders parent ON parent.id = file.folder_id
      SET file.trash_batch_id = parent.trash_batch_id,
          file.deleted_root_id = parent.deleted_root_id,
          file.deleted_root_type = 'folder',
          file.original_parent_id = file.folder_id,
          file.original_path = file.original_name,
          file.relative_path_from_deleted_root = file.original_name,
          file.deletion_type = 'descendant',
          file.restore_status = 'trashed'
      WHERE file.is_deleted = 1
        AND file.trash_batch_id IS NULL
        AND parent.trash_batch_id IS NOT NULL
    `);

    const indexes = [
      ['tbl_folders', 'idx_folder_trash_root'],
      ['tbl_files', 'idx_file_trash_root']
    ];
    for (const [table, index] of indexes) {
      const [existing] = await connection.query(
        `SELECT 1 FROM information_schema.statistics
         WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1`,
        [table, index]
      );
      if (existing.length === 0) {
        await connection.query(
          `CREATE INDEX ${index} ON ${table} (workspace_id, is_deleted, deletion_type, trash_batch_id)`
        );
      }
    }
    console.log('Trash hierarchy migration completed.');
  } finally {
    await connection.end();
  }
}

migrate().catch((error) => {
  console.error('Trash hierarchy migration failed:', error.message);
  process.exitCode = 1;
});
