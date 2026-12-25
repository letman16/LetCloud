const db = require('../config/db');

/**
 * Validates if the workspace has enough remaining storage capacity.
 */
async function hasAvailableCapacity(workspaceId, additionalBytes) {
  const query = 'SELECT storage_capacity, storage_used FROM tbl_workspaces WHERE id = ? LIMIT 1';
  const rows = await db.query(query, [workspaceId]);
  if (!rows || rows.length === 0) {
    throw new Error('Workspace not found');
  }

  const { storage_capacity, storage_used } = rows[0];
  const totalProjected = BigInt(storage_used) + BigInt(additionalBytes);
  return totalProjected <= BigInt(storage_capacity);
}

/**
 * Re-calculates and updates the workspace's storage_used metric in the database.
 */
async function recalculateStorageUsed(workspaceId) {
  const sumQuery = 'SELECT SUM(size) as total_size FROM tbl_files WHERE workspace_id = ? AND is_deleted = 0';
  const sumResult = await db.query(sumQuery, [workspaceId]);
  const newSize = sumResult[0].total_size || 0;

  const updateQuery = 'UPDATE tbl_workspaces SET storage_used = ? WHERE id = ?';
  await db.query(updateQuery, [newSize, workspaceId]);
  return newSize;
}

/**
 * Validates if a user is a member of the workspace or its owner.
 */
async function verifyWorkspaceAccess(userId, workspaceId) {
  // Check if owner
  const ownerQuery = 'SELECT id, type FROM tbl_workspaces WHERE id = ? AND owner_id = ? LIMIT 1';
  const ownerResult = await db.query(ownerQuery, [workspaceId, userId]);
  if (ownerResult.length > 0) {
    return { isOwner: true, workspaceType: ownerResult[0].type };
  }

  // Check if member
  const memberQuery = 'SELECT status FROM tbl_workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1';
  const memberResult = await db.query(memberQuery, [workspaceId, userId]);
  if (memberResult.length > 0 && memberResult[0].status === 'active') {
    // Fetch workspace type
    const wsQuery = 'SELECT type FROM tbl_workspaces WHERE id = ? LIMIT 1';
    const wsResult = await db.query(wsQuery, [workspaceId]);
    return { isOwner: false, workspaceType: wsResult[0].type };
  }

  return null;
}

/**
 * Invites a family member to a Family Workspace.
 */
async function inviteMember(workspaceId, inviteeEmail, inviterId) {
  // 1. Get workspace details and current member count
  const wsQuery = `
    SELECT w.owner_id, w.type, p.max_members 
    FROM tbl_workspaces w
    JOIN tbl_subscription_plans p ON w.plan_id = p.id
    WHERE w.id = ? LIMIT 1
  `;
  const wsResult = await db.query(wsQuery, [workspaceId]);
  if (wsResult.length === 0) {
    throw new Error('Workspace not found');
  }

  const { owner_id, type, max_members } = wsResult[0];
  if (type !== 'family') {
    throw new Error('Cannot invite members to a Personal workspace');
  }
  
  if (owner_id !== inviterId) {
    throw new Error('Only the Workspace Owner can invite members');
  }

  // Count active/pending members (excluding owner)
  const countQuery = 'SELECT COUNT(*) as count FROM tbl_workspace_members WHERE workspace_id = ?';
  const countResult = await db.query(countQuery, [workspaceId]);
  // Total members = owner (1) + members (count)
  if (countResult[0].count + 1 >= max_members) {
    throw new Error(`Invitation limit reached. Upgrade plan for more members (max: ${max_members}).`);
  }

  // 2. Find invitee user
  const userQuery = 'SELECT id FROM tbl_users WHERE email = ? LIMIT 1';
  const userResult = await db.query(userQuery, [inviteeEmail]);
  if (userResult.length === 0) {
    throw new Error('User with this email not registered yet on LetCloud');
  }
  const inviteeId = userResult[0].id;

  if (inviteeId === inviterId) {
    throw new Error('You cannot invite yourself');
  }

  // 3. Check if already a member or pending
  const memberCheck = 'SELECT status FROM tbl_workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1';
  const checkResult = await db.query(memberCheck, [workspaceId, inviteeId]);
  if (checkResult.length > 0) {
    if (checkResult[0].status === 'active') {
      throw new Error('User is already a member of this workspace');
    } else {
      throw new Error('An invitation is already pending for this user');
    }
  }

  // 4. Create invitation
  const inviteInsert = 'INSERT INTO tbl_workspace_members (workspace_id, user_id, invited_by, status) VALUES (?, ?, ?, "pending")';
  await db.query(inviteInsert, [workspaceId, inviteeId, inviterId]);
  
  // 5. Create Notification for invitee
  const notifQuery = 'INSERT INTO tbl_notifications (user_id, title, message) VALUES (?, ?, ?)';
  await db.query(notifQuery, [
    inviteeId, 
    'Family Workspace Invitation', 
    `You have been invited to join family workspace ID ${workspaceId}. Go to Subscription page to review.`
  ]);

  return true;
}

module.exports = {
  hasAvailableCapacity,
  recalculateStorageUsed,
  verifyWorkspaceAccess,
  inviteMember
};
