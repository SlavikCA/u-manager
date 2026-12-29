package main

import (
	"testing"
	"time"
)

func TestGraphicalSessionsFromLoginExcludesGreetersAndManagers(t *testing.T) {
	t1 := time.Date(2026, 12, 11, 17, 19, 34, 0, time.Local)
	t2 := time.Date(2026, 12, 11, 11, 30, 0, 0, time.Local)
	t3 := time.Date(2026, 12, 11, 19, 6, 0, 0, time.Local)

	sessions := graphicalSessionsFromLogin([]loginSession{
		{ID: "c7", Username: "lightdm", Class: "greeter", Type: "x11", Display: ":2", State: "active", LoginTime: t3},
		{ID: "3", Username: "slavik", Class: "manager", State: "active"},
		{ID: "37", Username: "simon", Class: "user", Type: "x11", Display: ":0", State: "active", LoginTime: t2},
		{ID: "45", Username: "root", Class: "user", Type: "tty", State: "online", LoginTime: t3},
		{ID: "38", Username: "philip", Class: "user", Type: "wayland", Display: ":1", State: "active", LoginTime: t1},
		{ID: "39", Username: "simon", Class: "user", Type: "x11", Display: ":3", State: "closing", LoginTime: t3},
	})

	if len(sessions) != 2 {
		t.Fatalf("want 2 graphical user sessions, got %d: %+v", len(sessions), sessions)
	}
	// Most recent login first: philip, then simon.
	if sessions[0].username != "philip" || sessions[0].display != ":1" {
		t.Errorf("first session = %+v, want philip :1", sessions[0])
	}
	if sessions[1].username != "simon" || sessions[1].display != ":0" {
		t.Errorf("second session = %+v, want simon :0", sessions[1])
	}
}

func TestDesktopUserSkipsServiceAccountsAndGreeter(t *testing.T) {
	sessions := graphicalSessionsFromLogin([]loginSession{
		{ID: "c1", Username: "lightdm", Class: "greeter", Type: "x11", Display: ":2", State: "active"},
		{ID: "1", Username: "service", Class: "user", Type: "x11", Display: ":0", State: "active"},
		{ID: "2", Username: "jane", Class: "user", Type: "x11", Display: ":1", State: "active"},
	})
	if got := desktopUser(sessions); got != "jane" {
		t.Fatalf("desktopUser = %q, want jane", got)
	}
}
