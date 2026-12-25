const db = require('../config/db');

/**
 * Inserts an activity log entry in the database.
 * Does not throw errors to prevent breaking core application execution flows.
 */
async function logActivity(userId, workspaceId, activity, details, ipAddress = null, userType = 'user') {
  try {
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
    const resolvedType = adminActivities.includes(activity) ? 'admin' : userType;

    const query = `
      INSERT INTO tbl_activity_logs (user_id, user_type, workspace_id, activity, details, ip_address)
      VALUES (?, ?, ?, ?, ?, ?)
    `;
    await db.query(query, [
      userId || null, 
      resolvedType,
      workspaceId || null, 
      activity, 
      details || null, 
      ipAddress || null
    ]);
  } catch (err) {
    console.error('Failed to write audit activity log:', err.message);
  }
}

module.exports = {
  logActivity
};
