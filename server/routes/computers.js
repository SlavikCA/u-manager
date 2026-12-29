const express = require('express');
const router = express.Router();
const Computer = require('../models/Computer');
const User = require('../models/User');
const Command = require('../models/Command');
const AuditLog = require('../models/AuditLog');
const screenshotStore = require('../screenshotStore');

// Map of username -> active logout command, so the user row shows a disabled
// "Logging out..." button until the heartbeat confirms the session is gone.
function findActiveLogoutUsers(computerId) {
  const logouts = Object.create(null);
  for (const cmd of Command.findActiveLogoutsByComputerId(computerId)) {
    logouts[cmd.target_user] = cmd;
  }
  return logouts;
}

// The users panel is re-rendered by HTMX after every action and every 10s, so it
// always carries the active commands and the recent failures of the computer.
function renderUsersList(res, computerId) {
  return res.render('partials/users-list.html', {
    computer: Computer.getWithUsers(computerId),
    activeCommands: Command.findActiveByComputerId(computerId),
    activeLogoutUsers: findActiveLogoutUsers(computerId),
    recentFailures: Command.findRecentFailures(computerId)
  });
}

// GET /computers/:id - Show computer management page
router.get('/:id', (req, res) => {
  const computer = Computer.getWithUsers(req.params.id);
  
  if (!computer) {
    return res.status(404).render('error.html', {
      message: 'Computer not found',
      status: 404
    });
  }
  
  const activeCommands = Command.findActiveByComputerId(computer.id);
  const activeLogoutUsers = findActiveLogoutUsers(computer.id);
  const activeRestartCommand = Command.findActiveRestartByComputerId(computer.id);
  const recentFailures = Command.findRecentFailures(computer.id);
  
  res.render('computer.html', {
    computer,
    activeCommands,
    activeLogoutUsers,
    activeRestartCommand,
    recentFailures,
    title: computer.hostname
  });
});

// GET /computers/:id/restart-dm-button - HTMX partial for the Restart DM button,
// auto-refreshed so "DM restart queued" clears once the agent completes the command
router.get('/:id/restart-dm-button', (req, res) => {
  const computer = Computer.getWithUsers(req.params.id);

  if (!computer) {
    return res.status(404).send('Computer not found');
  }

  const activeRestartCommand = Command.findActiveRestartByComputerId(computer.id);

  res.render('partials/restart-dm-button.html', {
    computer,
    activeRestartCommand
  });
});

// GET /computers/:id/screenshot - Serve latest screenshot
router.get('/:id/screenshot', (req, res) => {
  const data = screenshotStore.getRecent(parseInt(req.params.id));
  if (!data) {
    return res.status(404).send('No screenshot available');
  }
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'no-cache');
  res.send(data);
});

// GET /computers/:id/screenshots - Serve screenshot slots as JSON with inline base64
router.get('/:id/screenshots', (req, res) => {
  const slots = screenshotStore.getSlots(parseInt(req.params.id));
  const result = slots.map(s => ({
    label: s.label,
    data: s.entry ? s.entry.buffer.toString('base64') : null,
  }));
  res.set('Cache-Control', 'no-cache');
  res.json(result);
});

// GET /computers/:id/users - HTMX partial for refreshing users list
router.get('/:id/users', (req, res) => {
  const computer = Computer.getWithUsers(req.params.id);
  
  if (!computer) {
    return res.status(404).send('Computer not found');
  }
  
  return renderUsersList(res, computer.id);
});

// POST /computers/:id/user/:username/disable - Disable a user
router.post('/:id/user/:username/disable', (req, res) => {
  const computer = Computer.findById(req.params.id);
  
  if (!computer) {
    if (req.headers['hx-request']) {
      return res.status(404).send('Computer not found');
    }
    return res.status(404).render('error.html', {
      message: 'Computer not found',
      status: 404
    });
  }
  
  const user = User.findByComputerAndUsername(computer.id, req.params.username);
  
  if (!user) {
    if (req.headers['hx-request']) {
      return res.status(404).send('User not found');
    }
    return res.status(404).render('error.html', {
      message: 'User not found',
      status: 404
    });
  }
  
  // Create disable command
  Command.create(computer.id, Command.TYPES.DISABLE_USER, user.username);
  
  // Log the action
  AuditLog.log(
    req.session.user.id,
    req.session.user.username,
    AuditLog.ACTIONS.DISABLE_USER,
    computer.hostname,
    user.username
  );
  
  // Return updated users list for HTMX
  if (req.headers['hx-request']) {
    return renderUsersList(res, computer.id);
  }
  
  res.redirect(`/computers/${computer.id}`);
});

// POST /computers/:id/user/:username/enable - Enable a user
router.post('/:id/user/:username/enable', (req, res) => {
  const computer = Computer.findById(req.params.id);
  
  if (!computer) {
    if (req.headers['hx-request']) {
      return res.status(404).send('Computer not found');
    }
    return res.status(404).render('error.html', {
      message: 'Computer not found',
      status: 404
    });
  }
  
  const user = User.findByComputerAndUsername(computer.id, req.params.username);
  
  if (!user) {
    if (req.headers['hx-request']) {
      return res.status(404).send('User not found');
    }
    return res.status(404).render('error.html', {
      message: 'User not found',
      status: 404
    });
  }
  
  // Create enable command
  Command.create(computer.id, Command.TYPES.ENABLE_USER, user.username);
  
  // Log the action
  AuditLog.log(
    req.session.user.id,
    req.session.user.username,
    AuditLog.ACTIONS.ENABLE_USER,
    computer.hostname,
    user.username
  );
  
  // Return updated users list for HTMX
  if (req.headers['hx-request']) {
    return renderUsersList(res, computer.id);
  }
  
  res.redirect(`/computers/${computer.id}`);
});

// POST /computers/:id/user/:username/logout - Force logout a user
router.post('/:id/user/:username/logout', (req, res) => {
  const computer = Computer.findById(req.params.id);
  
  if (!computer) {
    if (req.headers['hx-request']) {
      return res.status(404).send('Computer not found');
    }
    return res.status(404).render('error.html', {
      message: 'Computer not found',
      status: 404
    });
  }
  
  const user = User.findByComputerAndUsername(computer.id, req.params.username);
  
  if (!user) {
    if (req.headers['hx-request']) {
      return res.status(404).send('User not found');
    }
    return res.status(404).render('error.html', {
      message: 'User not found',
      status: 404
    });
  }
  
  // One logout at a time per user: a second click while the first is still
  // closing is a no-op instead of queueing a duplicate terminate-user.
  if (!Command.findActiveLogoutByComputerAndUser(computer.id, user.username)) {
    Command.create(computer.id, Command.TYPES.LOGOUT_USER, user.username);

    // Log the action
    AuditLog.log(
      req.session.user.id,
      req.session.user.username,
      AuditLog.ACTIONS.LOGOUT_USER,
      computer.hostname,
      user.username
    );
  }
  
  // Return updated users list for HTMX
  if (req.headers['hx-request']) {
    return renderUsersList(res, computer.id);
  }
  
  res.redirect(`/computers/${computer.id}`);
});

// POST /computers/:id/restart-dm - Restart display manager
router.post('/:id/restart-dm', (req, res) => {
  const computer = Computer.findById(req.params.id);

  if (!computer) {
    if (req.headers['hx-request']) {
      return res.status(404).send('Computer not found');
    }
    return res.status(404).render('error.html', {
      message: 'Computer not found',
      status: 404
    });
  }

  Command.create(computer.id, Command.TYPES.RESTART_DM, null);

  AuditLog.log(
    req.session.user.id,
    req.session.user.username,
    AuditLog.ACTIONS.RESTART_DM,
    computer.hostname
  );

  if (req.headers['hx-request']) {
    const updatedComputer = Computer.getWithUsers(computer.id);
    const activeRestartCommand = Command.findActiveRestartByComputerId(computer.id);
    return res.render('partials/restart-dm-button.html', {
      computer: updatedComputer,
      activeRestartCommand
    });
  }

  res.redirect(`/computers/${computer.id}`);
});

module.exports = router;
