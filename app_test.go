package main

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/egoist/mygo"
)

func TestWritePrefsAtomic(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")

	p1 := defaultPrefs()
	p1.Minutes = 25
	if err := writePrefsTo(path, p1); err != nil {
		t.Fatalf("first write: %v", err)
	}

	p2 := defaultPrefs()
	p2.Minutes = 40
	p2.Mode = modeCycle
	if err := writePrefsTo(path, p2); err != nil {
		t.Fatalf("overwrite: %v", err)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	got, err := parsePrefs(data)
	if err != nil {
		t.Fatalf("parse back: %v", err)
	}
	if got.Minutes != 40 || got.Mode != modeCycle {
		t.Errorf("got %+v, want Minutes=40 Mode=cycle", got)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "config.json" {
		t.Errorf("unexpected leftover files: %v", entries)
	}
}

func TestNewerVersion(t *testing.T) {
	cases := []struct {
		latest, current string
		want            bool
	}{
		{"0.2.4", "0.2.3", true},
		{"0.2.3", "0.2.3", false},
		{"0.2.2", "0.2.3", false},
		{"1.0.0", "0.9.9", true},
		{"v0.3.0", "0.2.3", true},
		{"0.3.0", "0.3.0-beta.1", true},
		{"0.3.0-beta.1", "0.3.0", false},
		{"0.3.0-beta.2", "0.3.0-beta.1", true},
		{"0.3.0-beta.1", "0.3.0-beta.1", false},
		{"0.3.0-beta.1", "0.2.9", true},
	}
	for _, c := range cases {
		if got := newerVersion(c.latest, c.current); got != c.want {
			t.Errorf("newerVersion(%q, %q) = %v, want %v", c.latest, c.current, got, c.want)
		}
	}
}

func TestWindowOnDisplays(t *testing.T) {
	displays := []mygo.Display{
		{ID: 1, Primary: true, WorkArea: mygo.Rectangle{X: 0, Y: 0, Width: 1920, Height: 1040}},
	}
	cases := []struct {
		name string
		win  mygo.Rectangle
		want bool
	}{
		{"centered on primary", mygo.Rectangle{X: 600, Y: 400, Width: 560, Height: 150}, true},
		{"partially visible edge", mygo.Rectangle{X: 1850, Y: 100, Width: 560, Height: 150}, true},
		{"off-screen unplugged right monitor", mygo.Rectangle{X: 2100, Y: 300, Width: 560, Height: 150}, false},
		{"off-screen left monitor", mygo.Rectangle{X: -800, Y: 200, Width: 560, Height: 150}, false},
		{"barely touching 10px", mygo.Rectangle{X: 1910, Y: 100, Width: 560, Height: 150}, false},
	}
	for _, c := range cases {
		if got := windowOnDisplays(c.win, displays); got != c.want {
			t.Errorf("%s: windowOnDisplays = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestCombinedFS(t *testing.T) {
	sounds := t.TempDir()
	audioName := "ringtone-123.mp3"
	if err := os.WriteFile(filepath.Join(sounds, audioName), []byte("MP3DATA"), 0o644); err != nil {
		t.Fatalf("write sound: %v", err)
	}
	cfs := &combinedFS{
		web:         fstest.MapFS{"index.html": {Data: []byte("<html>ok</html>")}},
		soundsDirFn: func() string { return sounds },
	}

	// 1. Embedded web file passes through
	f, err := cfs.Open("index.html")
	if err != nil {
		t.Fatalf("open index.html: %v", err)
	}
	data, _ := io.ReadAll(f)
	f.Close()
	if string(data) != "<html>ok</html>" {
		t.Errorf("index.html content = %q", string(data))
	}

	// 2. Valid custom-sound file resolves to sounds directory
	sf, err := cfs.Open("custom-sound/" + audioName)
	if err != nil {
		t.Fatalf("open custom-sound: %v", err)
	}
	sdata, _ := io.ReadAll(sf)
	sf.Close()
	if string(sdata) != "MP3DATA" {
		t.Errorf("sound content = %q", string(sdata))
	}

	// 3. Traversal and non-audio files are rejected
	for _, bad := range []string{
		"custom-sound/../config.json",
		"custom-sound/sub/ringtone.mp3",
		"custom-sound/evil.exe",
		"custom-sound/",
	} {
		if _, err := cfs.Open(bad); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("Open(%q) err = %v, want fs.ErrNotExist", bad, err)
		}
	}
}
