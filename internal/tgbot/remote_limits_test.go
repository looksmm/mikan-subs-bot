package tgbot

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"subsbot/internal/domain"
)

func TestSDKKeepsSubscriberDeviceAndLinkLimits(t *testing.T) {
	replies := map[string]any{
		"UnbindState":  map[string]any{"results": []any{domain.UnbindState{}}},
		"ReissueState": map[string]any{"results": []any{domain.ReissueState{}}},
		"Unbind":       map[string]any{"error": map[string]string{"code": "unbind_cooldown"}},
		"Reissue":      map[string]any{"error": map[string]string{"code": "reissue_cooldown"}},
	}
	panel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/panel/v2/bot/")
		reply, ok := replies[name]
		if !ok || r.Header.Get("Authorization") != "Bearer subscriber-bot" {
			t.Errorf("unexpected bot request to %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(reply)
	}))
	defer panel.Close()
	sdk := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("subscriber operation reached the SDK: %s", r.URL.Path)
		w.WriteHeader(http.StatusForbidden)
	}))
	defer sdk.Close()
	remote := NewRemote(panel.URL+"/panel/v2", "subscriber-bot", panel.Client())
	remote.sdk = NewRemote(sdk.URL, "sdk", sdk.Client())
	ctx := context.Background()
	if _, err := remote.UnbindState(ctx, 7); err != nil {
		t.Fatal(err)
	}
	if _, err := remote.ReissueState(ctx, 7); err != nil {
		t.Fatal(err)
	}
	if err := remote.Unbind(ctx, 7, 9); !errors.Is(err, domain.ErrUnbindCooldown) {
		t.Fatalf("device limit: %v", err)
	}
	if err := remote.Reissue(ctx, 7); !errors.Is(err, domain.ErrReissueCooldown) {
		t.Fatalf("link limit: %v", err)
	}
}
