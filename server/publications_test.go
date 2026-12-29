package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func fixture(output, format string) publishRequest {
	graph := map[string]any{"title": "Example", "nodes": []any{
		map[string]any{"id": "in", "position": map[string]int{"x": 0, "y": 0}, "data": map[string]string{"kind": "input", "name": "Input", "option": "订阅链接"}},
		map[string]any{"id": output, "position": map[string]int{"x": 320, "y": 0}, "data": map[string]string{"kind": "output", "name": "Output", "option": format}}},
		"edges": []any{map[string]string{"source": "in", "target": output}}}
	snapshot, _ := json.Marshal(map[string]any{"graph": graph, "output": output, "inputs": []any{map[string]any{
		"id": "in", "mode": "订阅链接", "raw": "https://example.test/feed", "text": "trojan://test@a.test:443#A", "workflow": false, "edits": []any{[]any{0, map[string]any{"name": "Pinned", "server": "a.test", "port": 443, "fields": []string{"name"}}}}}}})
	return publishRequest{Owner: strings.Repeat("a", 36), Action: "publish", Workspace: "test", Output: output, Minutes: 1, Snapshot: snapshot}
}
func TestPublishIndependent(t *testing.T) {
	dir := t.TempDir()
	s, err := openPublications(dir)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	in := fixture("a", "Clash / Mihomo")
	if err = s.change(ctx, in); err != nil {
		t.Fatal(err)
	}
	for k := range s.items {
		in.Token = k
	}
	if !strings.Contains(s.items[in.Token].File, "Pinned") {
		t.Fatal("missing edit")
	}
	if err = s.change(ctx, fixture("b", "Sing-box")); err != nil {
		t.Fatal(err)
	}
	s, err = openPublications(dir)
	if err != nil || len(s.items) != 2 {
		t.Fatal(err)
	}
	var other *publication
	for _, p := range s.items {
		if p.Output == "b" {
			other = p
		}
	}
	if other == nil || !json.Valid([]byte(other.File)) {
		t.Fatal("bad json")
	}
	other.Next = time.Time{}
	s.read = func(context.Context, string) (string, error) { return "trojan://changed@a.test:443#Remote", nil }
	s.runDue(time.Now().Add(2 * time.Minute))
	fresh := s.items[in.Token]
	if !strings.Contains(fresh.File, "changed") || !strings.Contains(fresh.File, "Pinned") || strings.Contains(other.File, "changed") {
		t.Fatalf("refresh isolation %s", fresh.Error)
	}
	s.read = func(context.Context, string) (string, error) { return "", errors.New("offline") }
	if s.refresh(ctx, fresh) == nil || s.items[in.Token].File != fresh.File || s.items[in.Token].Error == "" {
		t.Fatal("lost previous file")
	}
	if err = s.change(ctx, in); err != nil || len(s.items) != 2 || s.items[in.Token] == nil || strings.Contains(s.items[in.Token].File, "changed") {
		t.Fatal("republish", err)
	}
	old := s.items[in.Token]
	in.Snapshot = json.RawMessage(`{}`)
	if s.change(ctx, in) == nil || s.items[in.Token] != old {
		t.Fatal("invalid update overwrote published version")
	}
	in.Action = "revoke"
	in.Owner = "not-owner"
	if s.change(ctx, in) == nil {
		t.Fatal("wrong owner")
	}
	in.Owner = old.Owner
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan error)
	s.read = func(context.Context, string) (string, error) {
		close(started)
		<-release
		return "trojan://late@a.test:443#Late", nil
	}
	go func() { done <- s.refresh(ctx, old) }()
	<-started
	if err = s.change(ctx, in); err != nil {
		t.Fatal(err)
	}
	close(release)
	if <-done == nil || s.items[in.Token] != nil {
		t.Fatal("old task resurrected revoked link")
	}
	s, err = openPublications(dir)
	if err != nil || len(s.items) != 1 {
		t.Fatal("revoke not persisted")
	}
	mux := http.NewServeMux()
	s.routes(mux, nil)
	for token, status := range map[string]int{other.Token: 200, in.Token: 404} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/sub/"+token, nil))
		if w.Code != status {
			t.Fatal(w.Code)
		}
	}
}
