// سجل تدقيق للإجراءات الحساسة مثل إعادة الإسناد والإلغاء الإداري.
const { getDB } = require('../config/database');

async function writeAuditLog(entry, db = getDB()) {
  try {
    await db.collection('auditLogs').insertOne({
      action: entry.action,
      actorId: entry.actorId ? String(entry.actorId) : null,
      actorRole: entry.actorRole || null,
      entityType: entry.entityType || null,
      entityId: entry.entityId ? String(entry.entityId) : null,
      details: entry.details || {},
      createdAt: new Date(),
    });
  } catch (error) {
    // Audit failure must be visible in logs without hiding the completed action.
    console.error(JSON.stringify({ level: 'error', event: 'audit_log_failed', action: entry.action, message: error.message }));
  }
}

module.exports = { writeAuditLog };
