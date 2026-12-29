# Linux User Manager - Agent API Documentation

This document describes the API endpoints that agents use to communicate with the Linux User Manager server.

## Base URL

The server URL is configured via the `SERVER_URL` environment variable on the server. All API endpoints are prefixed with `/api/agent`.

Example: If `SERVER_URL=https://manager.example.com`, then the heartbeat endpoint would be:
```
https://manager.example.com/api/agent/heartbeat
```

## Authentication

Agents authenticate using a registration token (one-time use) and then use their assigned `computer_id` for subsequent requests.

---

## Endpoints

### 1. Register Agent

Register a new agent with the server using a one-time token.

**Endpoint:** `POST /api/agent/register`

**Request Body:**
```json
{
  "token": "abc123-def456-ghi789",
  "hostname": "workstation-01",
  "ip_address": "192.168.1.100",
  "agent_version": "1.0.0"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| token | string | Yes | One-time registration token from the web UI |
| hostname | string | Yes | Machine hostname |
| ip_address | string | No | Machine IP address |
| agent_version | string | No | Agent software version |

**Success Response (200):**
```json
{
  "status": "ok",
  "computer_id": 1,
  "message": "Agent registered successfully"
}
```

**Error Responses:**

- `400 Bad Request` - Missing required fields
```json
{
  "error": "Token and hostname are required"
}
```

- `401 Unauthorized` - Invalid or already used token
```json
{
  "error": "Invalid or already used token"
}
```

---

### 2. Heartbeat

Send periodic heartbeat to report status and receive pending commands. **Should be called every 10 seconds.**

**Endpoint:** `POST /api/agent/heartbeat`

**Request Body:**
```json
{
  "computer_id": 1,
  "hostname": "workstation-01",
  "ip_address": "192.168.1.100",
  "agent_version": "1.0.0",
  "current_desktop_user": "john",
  "users": [
    {
      "username": "john",
      "uid": 1000,
      "home_dir": "/home/john",
      "shell": "/bin/bash",
      "is_local": true,
      "is_locked": false,
      "is_logged_in": true,
      "logged_in_at": 1756546980
    },
    {
      "username": "jane",
      "uid": 2001,
      "home_dir": "/home/jane",
      "shell": "/bin/bash",
      "is_local": false,
      "is_locked": false,
      "is_logged_in": false
    }
  ]
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| computer_id | integer | Yes | Computer ID from registration |
| hostname | string | No | Machine hostname |
| ip_address | string | No | Current IP address |
| agent_version | string | No | Agent software version |
| current_desktop_user | string | No | Username of currently logged-in desktop user (null if none) |
| users | array | No | List of users with UID >= 1000 (accounts whose name starts with `service` are excluded) |

**User Object:**

| Field | Type | Description |
|-------|------|-------------|
| username | string | Linux username |
| uid | integer | User ID (should be >= 1000) |
| home_dir | string | Home directory path |
| shell | string | Default shell |
| is_local | boolean | Account lives in `/etc/passwd` (an account from a directory such as SSSD/LDAP/Authentik reports `false`) |
| is_locked | boolean | Local account: locked state from `passwd -S`. Directory account: whether this machine denies its logins through the sssd deny list |
| is_logged_in | boolean | Whether user has active sessions |
| logged_in_at | integer | Epoch seconds of the user's earliest user-class session login time (from systemd-logind). Omitted when the user is not logged in |

**Success Response (200):**
```json
{
  "status": "ok",
  "commands": [
    {
      "id": 123,
      "type": "disable_user",
      "target_user": "john"
    }
  ]
}
```

**Error Responses:**

- `400 Bad Request` - Missing computer_id
```json
{
  "error": "computer_id is required"
}
```

- `404 Not Found` - Computer not registered
```json
{
  "error": "Computer not found. Please re-register the agent."
}
```

---

### 3. Report Command Result

Report the result of executing a command.

**Endpoint:** `POST /api/agent/commands/:id/result`

**URL Parameters:**
- `id` - Command ID from the heartbeat response

**Request Body (Success):**
```json
{
  "success": true,
  "message": "User john has been disabled"
}
```

**Request Body (Failure):**
```json
{
  "success": false,
  "error": "Permission denied: unable to modify user"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| success | boolean | Yes | Whether command executed successfully |
| in_progress | boolean | No | The command succeeded but its effect is still completing; the server waits for a heartbeat to confirm (used by `logout_user`) |
| message | string | No | Success message |
| error | string | No | Error message if failed |

**Success Response (200):**
```json
{
  "status": "ok"
}
```

**Error Response:**

- `404 Not Found` - Command not found
```json
{
  "error": "Command not found"
}
```

---

## Command Types

The server may send the following command types:

### disable_user

Block logins for a user account.

```json
{
  "id": 123,
  "type": "disable_user",
  "target_user": "john"
}
```

**Linux command:**
```bash
# local account (in /etc/passwd)
usermod -L <username>

# directory account (SSSD/LDAP, e.g. Authentik): usermod cannot touch it, so the
# account is denied in this machine's own sssd configuration instead
echo "simple_deny_users = <username>" > /etc/sssd/conf.d/99-linux-user-manager.conf
sssctl config-check && systemctl restart sssd
```

### enable_user

Allow logins for a user account again.

```json
{
  "id": 124,
  "type": "enable_user",
  "target_user": "john"
}
```

**Linux command:**
```bash
# local account
usermod -U <username>

# directory account: remove the entry from the generated sssd snippet
# (deleting the snippet when no user is denied anymore)
sssctl config-check && systemctl restart sssd
```

### logout_user

Force logout a user: terminate **all** of that user's sessions and leave every
other account's sessions running.

```json
{
  "id": 125,
  "type": "logout_user",
  "target_user": "john"
}
```

**Recommended Linux commands:**
```bash
loginctl terminate-user <username>

# Terminate-user returns before a slow desktop session has drained.
# Find the user's remaining user-class sessions and force-kill them:
loginctl show-session <ids...> -p Id -p Name -p Class -p State
loginctl kill-session --signal=SIGKILL --kill-whom=all <session-ids...>
```

logind terminates the user's sessions, whatever they are (the desktop session on
the console, X11 or Wayland, RDP, ssh), and deallocates them, so the display
manager or the remote stack sees the session end. A signal to every process of
the user's uid (`pkill -KILL -u username`) is not equivalent: it also reaches
processes outside any session and can leave a session allocated. A user who is
not logged in has no session to terminate; logind reports that as "not logged in
or lingering", which is not an error.

Report the result with `"in_progress": true` when sessions are still closing.
The server keeps the command active ("Logging out...") until a later heartbeat
stops reporting the user as logged in; if that does not happen within 120
seconds the command is marked failed.

---

## Agent Implementation Guide

### Startup Flow

1. Check if `computer_id` is stored locally (e.g., in `/etc/linux-user-manager/config`)
2. If not registered:
   - Prompt for registration token
   - Call `POST /api/agent/register`
   - Store returned `computer_id` locally
3. Start heartbeat loop

### Heartbeat Loop

```
every 10 seconds:
    1. Gather system information:
       - Enumerate logind sessions with `loginctl list-sessions --json=short`
         and `loginctl show-session <ids...> -p Id -p Name -p Class -p Type -p Display -p State -p Timestamp`
       - Get current desktop user from the most recent graphical user session
         (`Class` starting with `user`, `Type` x11/wayland/mir, `Display` set;
         greeters and per-user managers are excluded)
       - Get list of users with UID >= 1000 from NSS (`getent passwd`), which
         includes accounts from remote directories (SSSD/LDAP, e.g. Authentik).
         Leave out accounts whose name starts with `service`: those are the
         machine's own, and they are not managed from the app
       - Local accounts: check lock status with `passwd -S`
       - Directory accounts: check the sssd deny list (see below)
       - Check login status for each user from the same logind user-class
         sessions (desktop, SSH, tty)
    
    2. Send POST /api/agent/heartbeat
    
    3. Process any commands in response:
       for each command:
           - Execute the command
           - Report result via POST /api/agent/commands/:id/result
```

### Getting Users from NSS

```bash
# Every account NSS knows about (files, sssd, ...) with UID >= 1000
# (excluding nobody/nogroup and the machine's own service accounts)
getent passwd | awk -F: '$3 >= 1000 && $3 < 65534 && tolower($1) !~ /^service/ {print $1":"$3":"$6":"$7}'
```

`getent passwd` without arguments goes through the NSS enumeration path, so an
SSSD domain has to be configured with `enumerate = true` for its accounts to be
listed. Single lookups (`getent passwd <name>`) work without enumeration.

Accounts that are not in `/etc/passwd` come from a directory and report
`is_local: false` in the heartbeat.

### Checking if User is Locked

```bash
# Local accounts only: a directory account has no local shadow entry, so
# passwd -S cannot answer for it.
passwd -S username
# Output: username L ... (L = locked, P = has password)
```

### Disabling Directory Accounts

`usermod` only edits `/etc/passwd` and `/etc/shadow`, so it cannot lock an
account that lives in the directory. Such an account is denied in the machine's
own sssd configuration instead:

* the agent writes `/etc/sssd/conf.d/99-linux-user-manager.conf` with
  `simple_deny_users` for every domain that uses `access_provider = simple`
  (deny rules supersede matched allow rules, see `sssd-simple(5)`),
* validates it with `sssctl config-check` and restarts sssd (SSSD only re-reads
  its configuration on start; SIGHUP merely rotates the log files),
* confirms through PAM that the account can no longer log in
  (`sssctl user-checks -a acct -s <pam-service> <username>`) and rolls the
  configuration back if sssd refuses it,
* treats that snippet as the deny list: `simple_deny_users` is read back on the
  next heartbeat, so a hand edit is honoured, and the denied accounts are
  reported as `is_locked: true`. An account NSS stops enumerating is looked up
  individually so it keeps its row on the server; one the directory no longer
  returns at all is dropped from the report.

The deny is per machine: the account stays active in the directory, so
disabling it here does not stop its other logins (SSO, other hosts).

### Getting Current Desktop User

```bash
# User-class sessions with a display, most recent login first.
# Do not use `who`: Debian 13 has no utmp and coreutils synthesises SSH
# lines and the greeter from logind in a format that is easy to misparse.
for id in $(loginctl list-sessions --no-legend | awk '{print $1}'); do
  class=$(loginctl show-session "$id" -p Class --value)
  type=$(loginctl show-session "$id" -p Type --value)
  display=$(loginctl show-session "$id" -p Display --value)
  case "$class:$type" in
    user*:x11|user*:wayland|user*:mir) [ -n "$display" ] && echo "$id $display" ;;
  esac
done
```

### Checking if User is Logged In

```bash
# Any user-class session (desktop, SSH, tty) counts; greeters and managers do not.
for id in $(loginctl list-sessions --no-legend | awk '{print $1}'); do
  class=$(loginctl show-session "$id" -p Class --value)
  name=$(loginctl show-session "$id" -p Name --value)
  case "$class" in user*) [ "$name" = "username" ] && echo "logged in" ;; esac
done
```

---

## Example Go Agent Structure

```go
package main

import (
    "bytes"
    "encoding/json"
    "fmt"
    "net/http"
    "os"
    "os/exec"
    "strings"
    "time"
)

const (
    ServerURL     = "https://manager.example.com"
    ConfigFile    = "/etc/linux-user-manager/config"
    PollInterval  = 10 * time.Second
)

type Config struct {
    ComputerID int    `json:"computer_id"`
    ServerURL  string `json:"server_url"`
}

type User struct {
    Username   string `json:"username"`
    UID        int    `json:"uid"`
    HomeDir    string `json:"home_dir"`
    Shell      string `json:"shell"`
    IsLocked   bool   `json:"is_locked"`
    IsLoggedIn bool   `json:"is_logged_in"`
}

type HeartbeatRequest struct {
    ComputerID        int    `json:"computer_id"`
    Hostname          string `json:"hostname"`
    IPAddress         string `json:"ip_address"`
    AgentVersion      string `json:"agent_version"`
    CurrentDesktopUser string `json:"current_desktop_user"`
    Users             []User `json:"users"`
}

type Command struct {
    ID         int    `json:"id"`
    Type       string `json:"type"`
    TargetUser string `json:"target_user"`
}

type HeartbeatResponse struct {
    Status   string    `json:"status"`
    Commands []Command `json:"commands"`
}

func main() {
    config := loadOrRegister()
    
    for {
        heartbeat(config)
        time.Sleep(PollInterval)
    }
}

func heartbeat(config *Config) {
    users := getUsers()
    currentUser := getCurrentDesktopUser()
    hostname, _ := os.Hostname()
    
    req := HeartbeatRequest{
        ComputerID:        config.ComputerID,
        Hostname:          hostname,
        AgentVersion:      "1.0.0",
        CurrentDesktopUser: currentUser,
        Users:             users,
    }
    
    resp, err := postJSON(config.ServerURL+"/api/agent/heartbeat", req)
    if err != nil {
        fmt.Printf("Heartbeat error: %v\n", err)
        return
    }
    
    var heartbeatResp HeartbeatResponse
    json.Unmarshal(resp, &heartbeatResp)
    
    for _, cmd := range heartbeatResp.Commands {
        executeCommand(config, cmd)
    }
}

func executeCommand(config *Config, cmd Command) {
    var err error
    
    switch cmd.Type {
    case "disable_user":
        err = exec.Command("usermod", "-L", cmd.TargetUser).Run()
    case "enable_user":
        err = exec.Command("usermod", "-U", cmd.TargetUser).Run()
    case "logout_user":
        err = exec.Command("loginctl", "terminate-user", cmd.TargetUser).Run()
    }
    
    // Report result
    result := map[string]interface{}{
        "success": err == nil,
    }
    if err != nil {
        result["error"] = err.Error()
    }
    
    postJSON(fmt.Sprintf("%s/api/agent/commands/%d/result", config.ServerURL, cmd.ID), result)
}

// ... implement other functions
```

---

## Security Recommendations

1. **Use HTTPS**: Always use HTTPS for communication
2. **Verify certificates**: Don't skip TLS certificate verification
3. **Run as root**: Agent needs root privileges to manage users
4. **Secure config file**: Store config with restricted permissions (600)
5. **Log actions**: Keep local logs of all actions performed

---

## Systemd Service File

```ini
[Unit]
Description=Linux User Manager Agent
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/lum-agent
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

Save as `/etc/systemd/system/lum-agent.service` and enable with:
```bash
systemctl enable lum-agent
systemctl start lum-agent
```
