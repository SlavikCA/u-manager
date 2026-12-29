package main

import (
	"net"
	"os/exec"
	"testing"
	"time"
)

func localTime(t *testing.T, value string) time.Time {
	t.Helper()
	parsed, err := time.ParseInLocation("2006-01-02 15:04:05", value, time.Local)
	if err != nil {
		t.Fatalf("bad expected time %q: %v", value, err)
	}
	return parsed
}

// Real `loginctl show-session` output on Debian 13: user, greeter and per-user
// manager sessions all show up, and only the user-class sessions are people.
const sampleLogindSessions = `Id=1
Name=lightdm
Timestamp=Fri 2026-12-11 17:19:34 EST
Display=
Type=unspecified
Class=manager-early
State=active

Id=c7
Name=lightdm
Timestamp=Fri 2026-12-11 17:19:34 EST
Display=:2
Type=x11
Class=greeter
State=active

Id=37
Name=simon
Timestamp=Fri 2026-12-11 13:11:43 EST
Display=:0
Type=x11
Class=user
State=active

Id=45
Name=root
Timestamp=Fri 2026-12-11 13:45:01 EST
Display=
Type=unspecified
Class=user
State=online

Id=38
Name=simon
Timestamp=Fri 2026-12-11 13:15:00 EST
Display=
Type=tty
Class=user
State=online

Id=46
Name=root
Timestamp=Fri 2026-12-11 13:45:01 EST
Display=
Type=unspecified
Class=manager-early
State=active
`

func TestParseLoginSessions(t *testing.T) {
	sessions := parseLoginSessions(sampleLogindSessions)
	if len(sessions) != 6 {
		t.Fatalf("want 6 sessions, got %d: %+v", len(sessions), sessions)
	}

	simon := sessions[2]
	if simon.ID != "37" || simon.Username != "simon" || simon.Class != "user" || simon.Type != "x11" || simon.Display != ":0" {
		t.Fatalf("unexpected session parse: %+v", simon)
	}
	if !simon.LoginTime.Equal(localTime(t, "2026-12-11 13:11:43")) {
		t.Errorf("login time = %v, want 2026-12-11 13:11:43", simon.LoginTime)
	}
	if sessions[0].Class != "manager-early" || sessions[1].Class != "greeter" {
		t.Errorf("classes lost: %+v", sessions)
	}
}

func TestParseSessionIDs(t *testing.T) {
	got := parseSessionIDs(" 2 2006 slavik seat0 1889 user - yes 18h ago\nc7 109 lightdm seat0 455027 greeter - no -\n\n")
	if len(got) != 2 || got[0] != "2" || got[1] != "c7" {
		t.Fatalf("ids = %v, want [2 c7]", got)
	}
}

func TestLoggedInUsersFromSessions(t *testing.T) {
	got := loggedInUsersFromSessions(parseLoginSessions(sampleLogindSessions))

	if len(got) != 2 {
		t.Fatalf("want simon and root, got %d: %v", len(got), got)
	}
	// Earliest user session wins; the second simon session is excluded from the
	// minimum but still counts as logged in.
	if !got["simon"].Equal(localTime(t, "2026-12-11 13:11:43")) {
		t.Errorf("simon = %v, want 2026-12-11 13:11:43", got["simon"])
	}
	// SSH/tty sessions have no display but are still real logins.
	if _, ok := got["root"]; !ok {
		t.Error("root SSH session should count as logged in")
	}
	// The greeter and the per-user manager are not users.
	if _, ok := got["lightdm"]; ok {
		t.Error("lightdm greeter/manager sessions must not count as logged in")
	}
}

func TestLoggedInUsersFromSessionsKeepsUnknownTimestampLoggedIn(t *testing.T) {
	got := loggedInUsersFromSessions([]loginSession{
		{ID: "45", Username: "root", Class: "user", State: "online"},
	})
	if _, ok := got["root"]; !ok {
		t.Fatal("root should be logged in even without a timestamp")
	}
	if !got["root"].IsZero() {
		t.Errorf("timestamp = %v, want zero", got["root"])
	}
}

// TestGetLoggedInUsersLive exercises the real loginctl binary; skips where it
// is unavailable or logind cannot be reached.
func TestGetLoggedInUsersLive(t *testing.T) {
	if _, err := exec.LookPath("loginctl"); err != nil {
		t.Skip("loginctl not available")
	}
	for user, login := range getLoggedInUsers() {
		if login.IsZero() {
			continue
		}
		d := time.Since(login)
		if d < -time.Hour || d > 400*24*time.Hour {
			t.Errorf("user %s login time %v is implausible", user, login)
		}
	}
}

func TestUsableIPv4(t *testing.T) {
	cases := []struct {
		addr string
		want bool
	}{
		{"192.168.50.201", true},
		{"10.0.0.5", true},
		{"172.17.0.1", true}, // docker bridge: rejected by interface name, not here
		{"169.254.36.15", false},
		{"127.0.0.1", false},
		{"::1", false},
		{"fe80::befc:e7ff:fe3c:e4f6", false},
	}
	for _, c := range cases {
		if got := usableIPv4(net.ParseIP(c.addr)) != nil; got != c.want {
			t.Errorf("usableIPv4(%s) usable = %v, want %v", c.addr, got, c.want)
		}
	}
}

func TestIsVirtualInterface(t *testing.T) {
	cases := map[string]bool{
		"enp12s0":         false,
		"eno1":            false,
		"vlan50":          false,
		"docker0":         true,
		"br-5ec887c0af2f": true,
		"veth99ddb90":     true,
		"virbr0":          true,
		"wg0":             true,
	}
	for name, want := range cases {
		if got := isVirtualInterface(name); got != want {
			t.Errorf("isVirtualInterface(%s) = %v, want %v", name, got, want)
		}
	}
}
