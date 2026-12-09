// Package integration holds the server-side SDK and webhook credentials.
// They have their own KV entry outside settings exports and status responses.
package integration

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"subsbot/internal/plus"
)

type Credentials struct {
	Base   string `json:"base"`
	Key    string `json:"key"`
	Secret string `json:"secret"`
}

type Connection struct {
	kv        *plus.KV
	mu        sync.Mutex
	value     Credentials
	loaded    bool
	transport *http.Transport
}

func New(kv *plus.KV, socket string) *Connection {
	return &Connection{kv: kv, transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}}
}

func (c *Connection) read(ctx context.Context) (Credentials, error) {
	if !c.loaded {
		data, _, err := c.kv.Get(ctx, "integration")
		if err == nil {
			err = json.Unmarshal(data, &c.value)
		}
		if err != nil && !errors.Is(err, plus.ErrNotFound) {
			return Credentials{}, err
		}
		c.loaded = true
	}
	return c.value, nil
}
func (c *Connection) Get(ctx context.Context) (Credentials, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.read(ctx)
}

var secretPattern = regexp.MustCompile(`^whsec_[A-Za-z0-9]{40}$`)

func (c *Connection) Save(ctx context.Context, edit Credentials) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	value, err := c.read(ctx)
	if err != nil {
		return err
	}
	if edit.Base != "" || edit.Key != "" {
		edit.Base = strings.TrimRight(strings.TrimSpace(edit.Base), "/")
		u, err := url.Parse(edit.Base)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasSuffix(u.Path, "/api/v1") || !strings.HasPrefix(edit.Key, "mk_") || strings.ContainsAny(edit.Key, " \r\n\t") {
			return errors.New("введите HTTPS-адрес API до /api/v1 и ключ mk_…")
		}
		checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		req, _ := http.NewRequestWithContext(checkCtx, "POST", "http://sdk/bot/Config", strings.NewReader("[]"))
		req.Header.Set("X-Panel-URL", edit.Base)
		req.Header.Set("X-Panel-Key", edit.Key)
		resp, err := c.transport.RoundTrip(req)
		if err != nil {
			return errors.New("процесс SDK недоступен")
		}
		resp.Body.Close()
		if resp.StatusCode != 200 {
			return errors.New("панель не приняла адрес или ключ SDK")
		}
		value.Base, value.Key = edit.Base, edit.Key
	}
	if edit.Secret != "" {
		if !secretPattern.MatchString(edit.Secret) {
			return errors.New("проверьте секрет вебхука whsec_…")
		}
		value.Secret = edit.Secret
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if _, err = c.kv.Put(ctx, "integration", data, 0, 0); err == nil {
		c.value = value
	}
	return err
}
func (c *Connection) Client() *http.Client {
	return &http.Client{Transport: c, Timeout: 2 * time.Minute}
}
func (c *Connection) RoundTrip(req *http.Request) (*http.Response, error) {
	v, err := c.Get(req.Context())
	if err != nil {
		return nil, err
	}
	if v.Key == "" {
		return nil, errors.New("укажите ключ SDK во вкладке «Настройки»")
	}
	r := req.Clone(req.Context())
	r.Header.Del("Authorization")
	r.Header.Set("X-Panel-URL", v.Base)
	r.Header.Set("X-Panel-Key", v.Key)
	return c.transport.RoundTrip(r)
}
