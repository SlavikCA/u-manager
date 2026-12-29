package main

import (
	"encoding/json"
	"strings"
	"time"
)

// loginSession is one systemd-logind session as reported by loginctl.
//
// Class separates real user logins (user, user-early, user-light,
// user-early-light, user-incomplete) from display manager greeters, lock
// screens, background jobs and the per-user service manager. Only user
// sessions are reported as logged-in users; greeters are not people and must
// never become the desktop user or screenshot target.
type loginSession struct {
	ID        string
	Username  string
	Class     string
	Type      string // x11, wayland, tty, unspecified
	Display   string // ":0"
	State     string // active, online, closing, ...
	LoginTime time.Time
}

func (s loginSession) isUser() bool {
	return strings.HasPrefix(s.Class, "user")
}

// isGraphical reports whether the session can be captured with an X/Wayland
// display. Closing/opening sessions are skipped so a dying session does not
// hide a live one.
func (s loginSession) isGraphical() bool {
	if !s.isUser() || s.Display == "" {
		return false
	}
	if s.State == "closing" || s.State == "opening" {
		return false
	}
	switch s.Type {
	case "x11", "wayland", "mir":
		return true
	}
	return false
}

// getLoginSessions is indirected so tests can exercise callers without logind.
var getLoginSessions = listLoginSessions

func listLoginSessions() []loginSession {
	ids, err := listSessionIDs()
	if err != nil || len(ids) == 0 {
		return nil
	}

	args := []string{"--no-pager", "show-session"}
	args = append(args, ids...)
	args = append(args, "-p", "Id", "-p", "Name", "-p", "Class", "-p", "Type", "-p", "Display", "-p", "State", "-p", "Timestamp")
	out, err := runCommand("loginctl", args...)
	if err != nil {
		return nil
	}
	return parseLoginSessions(string(out))
}

func listSessionIDs() ([]string, error) {
	out, err := runCommand("loginctl", "--no-pager", "list-sessions", "--json=short")
	if err == nil {
		var rows []struct {
			Session string `json:"session"`
		}
		if jsonErr := json.Unmarshal(out, &rows); jsonErr == nil {
			ids := make([]string, 0, len(rows))
			for _, row := range rows {
				if row.Session != "" {
					ids = append(ids, row.Session)
				}
			}
			return ids, nil
		}
	}

	// Fallback for loginctl versions without --json: the first column is the
	// session id in every systemd version.
	out, err = runCommand("loginctl", "--no-pager", "list-sessions", "--no-legend")
	if err != nil {
		return nil, err
	}
	return parseSessionIDs(string(out)), nil
}

func parseSessionIDs(output string) []string {
	var ids []string
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		ids = append(ids, fields[0])
	}
	return ids
}

// parseLoginSessions parses `loginctl show-session <ids...> -p ...` output. Each
// session is separated by a blank line and starts with Id=.
func parseLoginSessions(output string) []loginSession {
	var sessions []loginSession
	current := map[string]string{}

	flush := func() {
		if len(current) == 0 {
			return
		}
		id := current["Id"]
		if id != "" {
			sessions = append(sessions, loginSession{
				ID:        id,
				Username:  current["Name"],
				Class:     current["Class"],
				Type:      current["Type"],
				Display:   current["Display"],
				State:     current["State"],
				LoginTime: parseLoginTimestamp(current["Timestamp"]),
			})
		}
		current = map[string]string{}
	}

	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			flush()
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if key == "Id" && current["Id"] != "" {
			flush()
		}
		current[key] = value
	}
	flush()

	return sessions
}

// parseLoginTimestamp parses logind's Timestamp property. In the C locale
// systemd prints e.g. "Fri 2026-12-11 17:19:34 EST"; logind uses the host's
// local timezone, so only the date and time are parsed in time.Local.
func parseLoginTimestamp(value string) time.Time {
	fields := strings.Fields(value)
	for i := 0; i+1 < len(fields); i++ {
		if len(fields[i]) == 10 && fields[i][4] == '-' && fields[i][7] == '-' {
			if t, err := time.ParseInLocation("2006-01-02 15:04:05", fields[i]+" "+fields[i+1], time.Local); err == nil {
				return t
			}
		}
	}
	return time.Time{}
}

// loggedInUsersFromSessions returns the earliest login time per user across
// real user sessions (desktop, SSH, tty). Greeters and per-user managers are
// excluded by loginSession.isUser.
func loggedInUsersFromSessions(sessions []loginSession) map[string]time.Time {
	result := make(map[string]time.Time)
	for _, session := range sessions {
		if !session.isUser() || session.Username == "" {
			continue
		}
		previous, seen := result[session.Username]
		if !seen {
			result[session.Username] = session.LoginTime
			continue
		}
		if previous.IsZero() || (!session.LoginTime.IsZero() && session.LoginTime.Before(previous)) {
			result[session.Username] = session.LoginTime
		}
	}
	return result
}

// userSessions returns the user-class sessions belonging to username. Sessions
// being closed still count until logind removes them, so callers can wait for
// the teardown to finish.
func userSessions(sessions []loginSession, username string) []loginSession {
	var result []loginSession
	for _, session := range sessions {
		if session.isUser() && session.Username == username {
			result = append(result, session)
		}
	}
	return result
}
