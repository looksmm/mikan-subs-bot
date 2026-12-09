package integration

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"subsbot/internal/events"
	"subsbot/internal/plus"
	"subsbot/internal/plus/plustest"
)

func TestWebhookPersistsBeforeAcceptanceAndDeduplicatesRetries(t *testing.T) {
	_, srv := plustest.NewKV("p")
	defer srv.Close()
	kv := plus.NewKV(srv.URL+"/panel/v2", "p", srv.Client())
	c := New(kv, "")
	secret := "whsec_" + strings.Repeat("x", 40)
	if err := c.Save(context.Background(), Credentials{Secret: secret}); err != nil {
		t.Fatal(err)
	}
	q := NewInbox(kv, c)
	const body = `{"id":123,"type":"device.bound","tg_id":777,"data":{"label":"TV"}}`
	post := func(text, signatureBody string, when time.Time) int {
		stamp := strconv.FormatInt(when.Unix(), 10)
		mac := hmac.New(sha256.New, []byte(secret))
		fmt.Fprint(mac, stamp+"."+signatureBody)
		req := httptest.NewRequest(http.MethodPost, "/webhooks/mikan", strings.NewReader(text))
		req.Header.Set("X-Mikan-Signature", fmt.Sprintf("v1=%x", mac.Sum(nil)))
		req.Header.Set("X-Mikan-Timestamp", stamp)
		req.Header.Set("X-Mikan-Event", "device.bound")
		req.Header.Set("X-Mikan-Event-Id", "123")
		rec := httptest.NewRecorder()
		q.ServeHTTP(rec, req)
		return rec.Code
	}
	now := time.Now()
	if post(body+" ", body, now) != 401 || post(body, body, now.Add(-6*time.Minute)) != 401 {
		t.Fatal("unsigned or stale webhook accepted")
	}
	if post(body, body, now) != 204 || post(body, body, now) != 204 {
		t.Fatal("signed event refused")
	}
	q = NewInbox(kv, New(kv, "")) // Restart after the HTTP reply.
	transient := errors.New("temporarily unavailable")
	if err := q.drain(context.Background(), func(context.Context, events.Event) error { return transient }); !errors.Is(err, transient) {
		t.Fatal(err)
	}
	count := 0
	send := func(_ context.Context, e events.Event) error {
		count++
		if e.TgID != 777 || e.Type != "device.bound" {
			t.Fatal(e)
		}
		return nil
	}
	later := func(context.Context, events.Event) error { return transient }
	if err := q.drain(context.Background(), send, later); !errors.Is(err, transient) {
		t.Fatalf("second delivery phase: %v", err)
	}
	q = NewInbox(kv, New(kv, ""))
	if err := q.drain(context.Background(), send, func(context.Context, events.Event) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if post(body, body, now) != 204 {
		t.Fatal("retry refused")
	}
	if err := q.drain(context.Background(), send); err != nil || count != 1 {
		t.Fatalf("deliveries %d, error %v", count, err)
	}
}
