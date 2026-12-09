package integration

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"subsbot/internal/events"
	"subsbot/internal/plus"
)

type queuedEvent struct {
	Event events.Event `json:"event"`
	Next  int          `json:"next"`
}

// Inbox acknowledges the HTTP request only after the signed event is durable.
type Inbox struct {
	kv   *plus.KV
	conn *Connection
	wake chan struct{}
}

func NewInbox(kv *plus.KV, conn *Connection) *Inbox {
	return &Inbox{kv: kv, conn: conn, wake: make(chan struct{}, 1)}
}

func signed(secret, stamp, header string, body []byte, now time.Time) bool {
	ts, err := strconv.ParseInt(stamp, 10, 64)
	if secret == "" || err != nil || ts < now.Unix()-300 || ts > now.Unix()+300 {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(stamp + "."))
	mac.Write(body)
	for _, part := range strings.FieldsFunc(header, func(r rune) bool { return r == ' ' || r == ',' }) {
		if val, ok := strings.CutPrefix(part, "v1="); ok {
			given, err := hex.DecodeString(val)
			if err == nil && hmac.Equal(mac.Sum(nil), given) {
				return true
			}
		}
	}
	return false
}

func (q *Inbox) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		w.Header().Set("Allow", "POST")
		w.WriteHeader(405)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		w.WriteHeader(413)
		return
	}
	c, err := q.conn.Get(r.Context())
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if !signed(c.Secret, r.Header.Get("X-Mikan-Timestamp"), r.Header.Get("X-Mikan-Signature"), body, time.Now()) {
		w.WriteHeader(401)
		return
	}
	var e events.Event
	if json.Unmarshal(body, &e) != nil || e.Type == "" || e.Type != r.Header.Get("X-Mikan-Event") || strconv.FormatInt(e.ID, 10) != r.Header.Get("X-Mikan-Event-Id") {
		w.WriteHeader(400)
		return
	}
	if e.Type == "webhook.test" || !slices.Contains(plus.HookTypes, e.Type) {
		w.WriteHeader(204)
		return
	}
	if e.ID <= 0 {
		w.WriteHeader(400)
		return
	}
	key := fmt.Sprintf("%020d", e.ID)
	_, _, err = q.kv.Get(r.Context(), "hook.done."+key)
	if errors.Is(err, plus.ErrNotFound) {
		data, _ := json.Marshal(queuedEvent{Event: e})
		_, err = q.kv.Put(r.Context(), "hook.queue."+key, data, -1, 0)
		if errors.Is(err, plus.ErrConflict) {
			err = nil
		}
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	select {
	case q.wake <- struct{}{}:
	default:
	}
	w.WriteHeader(204)
}

func (q *Inbox) Run(ctx context.Context, log *slog.Logger, deliver ...func(context.Context, events.Event) error) {
	for ctx.Err() == nil {
		err := q.drain(ctx, deliver...)
		if err != nil && ctx.Err() == nil {
			log.Warn("webhook delivery", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-q.wake:
		case <-time.After(5 * time.Second):
		}
	}
}
func (q *Inbox) drain(ctx context.Context, deliver ...func(context.Context, events.Event) error) error {
	const prefix = "hook.queue."
	keys, err := q.kv.Keys(ctx, prefix)
	if err != nil {
		return err
	}
	for _, key := range keys {
		done := "hook.done." + strings.TrimPrefix(key, prefix)
		_, _, err := q.kv.Get(ctx, done)
		if errors.Is(err, plus.ErrNotFound) {
			data, _, err := q.kv.Get(ctx, key)
			if err != nil {
				return err
			}
			var event queuedEvent
			if err = json.Unmarshal(data, &event); err != nil {
				return err
			}
			for event.Next < len(deliver) {
				if err = deliver[event.Next](ctx, event.Event); err != nil {
					return err
				}
				event.Next++
				if event.Next < len(deliver) {
					data, _ = json.Marshal(event)
					if _, err = q.kv.Put(ctx, key, data, 0, 0); err != nil {
						return err
					}
				}
			}
			if _, err = q.kv.Put(ctx, done, []byte("1"), 0, 8*24*time.Hour); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if err = q.kv.Delete(ctx, key); err != nil {
			return err
		}
	}
	return nil
}
