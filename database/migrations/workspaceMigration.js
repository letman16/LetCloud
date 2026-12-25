const db = require('../../config/db');

/**
 * Executes the database migration to merge Personal and Family workspaces back.
 * Idempotent: can be run repeatedly without issues.
 */
async function runMigration() {
  console.log('[Migration] Starting workspace architecture merge/unification check...');
  
  try {
    // Initialize LetPay payment gateway credentials in tbl_system_settings
    const letpayKeys = ['letpay_api_key', 'letpay_secret_key', 'letpay_callback_secret', 'letpay_sandbox_mode', 'letpay_callback_url', 'letpay_base_url'];
    for (const key of letpayKeys) {
      const rows = await db.query('SELECT id FROM tbl_system_settings WHERE key_name = ? LIMIT 1', [key]);
      if (rows.length === 0) {
        let defaultValue = '';
        if (key === 'letpay_sandbox_mode') defaultValue = '';
        if (key === 'letpay_callback_url') defaultValue = 'http://localhost:3004/payment/callback';
        if (key === 'letpay_base_url') defaultValue = 'https://letpay.hk1m.com';
        
        await db.query('INSERT INTO tbl_system_settings (key_name, value_data) VALUES (?, ?)', [key, defaultValue]);
      }
    }
    
    // Clean up existing sandbox mock placeholders in database to switch to production mode
    await db.query("UPDATE tbl_system_settings SET value_data = '' WHERE key_name = 'letpay_sandbox_mode'");
    await db.query("UPDATE tbl_system_settings SET value_data = '' WHERE key_name = 'letpay_api_key' AND value_data = 'api_key_sandbox_mock'");
    await db.query("UPDATE tbl_system_settings SET value_data = '' WHERE key_name = 'letpay_secret_key' AND value_data = 'secret_key_sandbox_mock'");
    await db.query("UPDATE tbl_system_settings SET value_data = '' WHERE key_name = 'letpay_callback_secret' AND value_data = 'callback_secret_sandbox_mock'");
    
    console.log("[Migration] Ensured LetPay system settings exist and are set to production defaults.");

    // 0. Ensure user_type column exists on tbl_activity_logs
    const columns = await db.query("SHOW COLUMNS FROM tbl_activity_logs LIKE 'user_type'");
    if (columns.length === 0) {
      console.log("[Migration] Adding user_type column to tbl_activity_logs...");
      await db.query(
        "ALTER TABLE tbl_activity_logs ADD COLUMN user_type ENUM('user', 'admin') DEFAULT 'user' AFTER user_id"
      );
    }

    // Perform audit log backfilling (idempotent, runs on boot)
    const adminActivities = [
      'UpdateStoragePath', 
      'UpdatePaymentSettings', 
      'ToggleMaintenanceMode', 
      'CreatePlan', 
      'UpdatePlan', 
      'DeletePlan', 
      'ApproveTransaction', 
      'CreateUser', 
      'ManualPlanUpgrade',
      'UpdateRole',
      'DeleteUser',
      'UpdateWorkspaceStatus'
    ];
    const placeholders = adminActivities.map(() => '?').join(',');
    await db.query(
      `UPDATE tbl_activity_logs SET user_type = 'admin' WHERE activity IN (${placeholders})`,
      adminActivities
    );
    await db.query(
      "UPDATE tbl_activity_logs SET user_type = 'admin' WHERE activity = 'Login' AND details LIKE 'Super Admin%'"
    );
    console.log("[Migration] Backfilled user_type column for admin actions and logins.");

    // Perform backfill of family workspace assets to shared status
    await db.query(
      `UPDATE tbl_folders f 
       JOIN tbl_workspaces w ON f.workspace_id = w.id 
       SET f.type = 'shared' 
       WHERE w.type = 'family'`
    );
    await db.query(
      `UPDATE tbl_files f 
       JOIN tbl_workspaces w ON f.workspace_id = w.id 
       SET f.type = 'shared' 
       WHERE w.type = 'family'`
    );
    console.log("[Migration] Backfilled family workspace folders and files to shared status.");

    // 1. Find all users who own more than one workspace
    const multiOwners = await db.query(
      'SELECT owner_id FROM tbl_workspaces GROUP BY owner_id HAVING COUNT(*) > 1'
    );
    
    for (const row of multiOwners) {
      const ownerId = row.owner_id;
      
      // Fetch workspaces for this owner
      const workspaces = await db.query(
        'SELECT * FROM tbl_workspaces WHERE owner_id = ?',
        [ownerId]
      );
      
      const familyWs = workspaces.find(w => w.type === 'family');
      const personalWs = workspaces.find(w => w.type === 'personal');
      
      if (familyWs && personalWs) {
        console.log(`[Migration] User ID ${ownerId} has both Family Workspace ID ${familyWs.id} and Personal Workspace ID ${personalWs.id}. Merging Personal back into Family...`);
        
        await db.transaction(async (conn) => {
          // Move folders back to the main Family Workspace
          await conn.execute(
            'UPDATE tbl_folders SET workspace_id = ? WHERE workspace_id = ?',
            [familyWs.id, personalWs.id]
          );
          
          // Move files back to the main Family Workspace
          await conn.execute(
            'UPDATE tbl_files SET workspace_id = ? WHERE workspace_id = ?',
            [familyWs.id, personalWs.id]
          );
          
          // Move transaction history back
          await conn.execute(
            'UPDATE tbl_transactions SET workspace_id = ? WHERE workspace_id = ?',
            [familyWs.id, personalWs.id]
          );

          // Move share links back
          await conn.execute(
            'UPDATE tbl_share_links SET workspace_id = ? WHERE workspace_id = ?',
            [familyWs.id, personalWs.id]
          );
          
          // Move activity logs back
          await conn.execute(
            'UPDATE tbl_activity_logs SET workspace_id = ? WHERE workspace_id = ?',
            [familyWs.id, personalWs.id]
          );
          
          // Delete the extra Personal Workspace
          await conn.execute(
            'DELETE FROM tbl_workspaces WHERE id = ?',
            [personalWs.id]
          );
          
          console.log(`[Migration] Merged workspace ID ${personalWs.id} into ID ${familyWs.id} and deleted workspace ID ${personalWs.id}.`);
        });
      }
    }

    // 2. Perform dynamic workspace renaming based on current active plan type
    const allWorkspaces = await db.query(
      `SELECT w.*, u.full_name as owner_name 
       FROM tbl_workspaces w
       JOIN tbl_users u ON w.owner_id = u.id`
    );

    for (const ws of allWorkspaces) {
      const targetName = ws.type === 'family' 
        ? `Family Workspace - Keluarga ${ws.owner_name}` 
        : `Personal Workspace - ${ws.owner_name}`;
      
      if (ws.name !== targetName) {
        await db.query('UPDATE tbl_workspaces SET name = ? WHERE id = ?', [targetName, ws.id]);
        console.log(`[Migration] Updated workspace ID ${ws.id} name to "${targetName}".`);
      }
    }

    // 3. Recalculate storage used for all remaining workspaces
    const activeWorkspaces = await db.query('SELECT id FROM tbl_workspaces');
    for (const ws of activeWorkspaces) {
      const sizeSum = await db.query(
        'SELECT COALESCE(SUM(size), 0) as total_size FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0',
        [ws.id]
      );
      const newUsed = sizeSum[0].total_size || 0;
      await db.query('UPDATE tbl_workspaces SET storage_used = ? WHERE id = ?', [newUsed, ws.id]);
    }
    
    console.log('[Migration] Workspace storage usage successfully recalculated.');
    console.log('[Migration] Workspace architecture merge check completed successfully.');
  } catch (err) {
    console.error('[Migration] Failed to execute database workspace merge:', err.message);
  }
}

module.exports = {
  runMigration
};
