const db = require('../config/database');

class Command {
  static TYPES = {
    DISABLE_USER: 'disable_user',
    ENABLE_USER: 'enable_user',
    LOGOUT_USER: 'logout_user',
    RESTART_DM: 'restart_dm'
  };

  static STATUS = {
    PENDING: 'pending',
    SENT: 'sent',
    IN_PROGRESS: 'in_progress',
    COMPLETED: 'completed',
    FAILED: 'failed'
  };

  static findById(id) {
    return db.get('SELECT * FROM pending_commands WHERE id = ?', [id]);
  }

  static findPendingByComputerId(computerId) {
    return db.all(`
      SELECT * FROM pending_commands
      WHERE computer_id = ? AND status = 'pending'
      ORDER BY created_at ASC
    `, [computerId]);
  }

  // Commands visible as in flight in the UI. The agent has received a "sent"
  // command; "in_progress" means it succeeded but the effect (logout) is still
  // completing and is confirmed by a later heartbeat.
  static findActiveByComputerId(computerId) {
    return db.all(`
      SELECT * FROM pending_commands
      WHERE computer_id = ? AND status IN ('pending', 'sent', 'in_progress')
      ORDER BY created_at ASC
    `, [computerId]);
  }

  static findActiveLogoutByComputerAndUser(computerId, username) {
    return db.get(`
      SELECT * FROM pending_commands
      WHERE computer_id = ? AND command_type = 'logout_user'
        AND target_user = ? AND status IN ('pending', 'sent', 'in_progress')
      ORDER BY created_at ASC
      LIMIT 1
    `, [computerId, username]);
  }

  static findActiveLogoutsByComputerId(computerId) {
    return db.all(`
      SELECT * FROM pending_commands
      WHERE computer_id = ? AND command_type = 'logout_user'
        AND status IN ('pending', 'sent', 'in_progress')
      ORDER BY created_at ASC
    `, [computerId]);
  }

  // A restart_dm command is "active" from creation until the agent reports
  // completion (pending -> sent -> completed/failed). The UI keeps showing
  // "DM restart queued" while one is in flight.
  static findActiveRestartByComputerId(computerId) {
    return db.get(`
      SELECT * FROM pending_commands
      WHERE computer_id = ? AND command_type = 'restart_dm'
        AND status IN ('pending', 'sent', 'in_progress')
      ORDER BY created_at ASC
      LIMIT 1
    `, [computerId]);
  }

  static findByComputerId(computerId, limit = 50) {
    return db.all(`
      SELECT * FROM pending_commands 
      WHERE computer_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `, [computerId, limit]);
  }

  static create(computerId, commandType, targetUser) {
    const result = db.run(`
      INSERT INTO pending_commands (computer_id, command_type, target_user)
      VALUES (?, ?, ?)
    `, [computerId, commandType, targetUser]);
    
    return this.findById(result.lastInsertRowid);
  }

  static markSent(id) {
    db.run(`
      UPDATE pending_commands 
      SET status = 'sent'
      WHERE id = ?
    `, [id]);
    return this.findById(id);
  }

  // The command succeeded, but its effect is still completing (a logout whose
  // session has not finished closing). executed_at records when the agent
  // responded so the heartbeat reconciliation can time the wait out.
  static markInProgress(id, result = null) {
    db.run(`
      UPDATE pending_commands
      SET status = 'in_progress',
          executed_at = datetime('now'),
          result = ?
      WHERE id = ?
    `, [result, id]);
    return this.findById(id);
  }

  // Logout commands waiting for the user's session(s) to disappear from the
  // heartbeat. timed_out is true when the agent reported the logout more than
  // timeoutSeconds ago and the user is still logged in.
  static findInProgressLogoutCommands(computerId, timeoutSeconds = 120) {
    return db.all(`
      SELECT *,
        CASE WHEN executed_at IS NOT NULL
          AND datetime(executed_at) <= datetime('now', '-' || ? || ' seconds')
        THEN 1 ELSE 0 END AS timed_out
      FROM pending_commands
      WHERE computer_id = ? AND command_type = 'logout_user' AND status = 'in_progress'
      ORDER BY created_at ASC
    `, [timeoutSeconds, computerId]);
  }

  // The heartbeat is the confirmation that a logout finished: once the agent
  // no longer reports the target as logged in, the in-progress command is
  // completed. If the session never goes away, fail it so the UI can retry.
  static reconcileLogoutCommands(computerId, loggedInUsers, timeoutSeconds = 120) {
    if (!loggedInUsers) return;

    for (const cmd of this.findInProgressLogoutCommands(computerId, timeoutSeconds)) {
      if (!loggedInUsers.has(cmd.target_user)) {
        this.markCompleted(cmd.id, `User ${cmd.target_user} has been logged out`);
      } else if (cmd.timed_out) {
        this.markFailed(
          cmd.id,
          `Logout of ${cmd.target_user} did not complete within ${timeoutSeconds} seconds; the user is still logged in`
        );
      }
    }
  }

  static markCompleted(id, result = null) {
    db.run(`
      UPDATE pending_commands 
      SET status = 'completed',
          executed_at = datetime('now'),
          result = ?
      WHERE id = ?
    `, [result, id]);
    return this.findById(id);
  }

  static markFailed(id, error) {
    db.run(`
      UPDATE pending_commands 
      SET status = 'failed',
          executed_at = datetime('now'),
          result = ?
      WHERE id = ?
    `, [error, id]);
    return this.findById(id);
  }

  static getPendingCount(computerId) {
    const result = db.get(`
      SELECT COUNT(*) as count FROM pending_commands
      WHERE computer_id = ? AND status = 'pending'
    `, [computerId]);
    return result ? result.count : 0;
  }

  // Failed commands are not consumed by the agent, so the users panel shows
  // them for a while: a rejected disable (unparsable sssd snippet, sssd down,
  // ...) is otherwise invisible to the administrator.
  static findRecentFailures(computerId, minutes = 15) {
    return db.all(`
      SELECT * FROM pending_commands
      WHERE computer_id = ?
        AND status = 'failed'
        AND datetime(executed_at) > datetime('now', '-' || ? || ' minutes')
      ORDER BY executed_at DESC
    `, [computerId, minutes]);
  }

  static cancelPending(computerId, targetUser = null) {
    if (targetUser) {
      db.run(`
        DELETE FROM pending_commands 
        WHERE computer_id = ? AND target_user = ? AND status = 'pending'
      `, [computerId, targetUser]);
    } else {
      db.run(`
        DELETE FROM pending_commands 
        WHERE computer_id = ? AND status = 'pending'
      `, [computerId]);
    }
  }
}

module.exports = Command;
