package tgbot

import (
	"context"
	"errors"
	"html"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"subsbot/internal/db"
	"subsbot/internal/plus"
	"subsbot/internal/tgate"
)

// The admin's own menu (plus.Menu): a tree of screens drawn in place of mikan's main menu
// and welcome, and the admin's buttons wherever they are (the menu's screens, the automatic
// messages, the broadcasts).
//
// Callback data: k:<screen>[:<from>] opens a screen of the tree, from the screen it was
// opened from (for «Назад»); kn:<data> opens the screen of data as a new menu message — a
// button under a message of the admin's, which stays as it is.

const (
	treeCode  = "k"
	freshCode = "kn"
	// taggedCode is freshCode with the message it came from: kt:<tag>:<data>, the tag "r.<rule>",
	// "m.<key>" or "b.<job>", for the counts of presses.
	taggedCode = "kt"
)

// Extras are what the bot has besides the look: the admin's menu, the automatic messages,
// the list of the chats, the panel's subscribers and the broadcasts.
type Extras struct {
	Menu       *plus.Doc[plus.Menu]
	Auto       *plus.Doc[plus.Auto]
	Chats      *plus.Chats
	Users      *plus.Users
	Broadcasts *plus.Broadcasts
	Stats      *plus.Stats
}

// PlusExtras turns the extras on; call it after Plus.
func (b *Bot) PlusExtras(e Extras) {
	if b.x == nil {
		return
	}
	b.x.e = e
	if e.Chats != nil {
		b.d.Outbox.OnGone(e.Chats.Blocked)
	}
}

// menuTree is the admin's menu when it is on.
func (b *Bot) menuTree() *plus.Menu {
	if b.x == nil || b.x.e.Menu == nil {
		return nil
	}
	if m := b.x.e.Menu.Get(); m.Active() {
		return m
	}
	return nil
}

// subsOf is what a screen of the tree needs of the chat's subscriptions.
type subsOf struct {
	list []db.User
	u    db.User
	ok   bool
	// n is how many subscriptions the account has, when list is not read (a message of the
	// admin's: the panel's list of subscribers tells it).
	n      int
	link   string
	tariff string
}

func (s subsOf) status(now time.Time) string {
	if !s.ok {
		return "none"
	}
	if s.u.Status == "disabled" {
		return "disabled"
	}
	if s.u.Status == "expired" || s.u.ExpiresAt.Valid && s.u.ExpiresAt.Int64 <= now.Unix() {
		return "expired"
	}
	return "active"
}

func (s subsOf) count() int { return max(len(s.list), s.n) }

// treeFor draws the screen of the admin's menu a press asks for: k:<id>, or the main menu
// (m). shown is false when the tree has nothing for it: mikan's screen goes. A screen of the
// tree opens by its button even while the menu is off: a broadcast may point at it.
func (b *Bot) treeFor(ctx context.Context, cfg Config, w *words, chat int64, cmd, arg, notice string, s subsOf) (menuPage, bool) {
	if b.x == nil || b.x.e.Menu == nil {
		return menuPage{}, false
	}
	m := b.x.e.Menu.Get()
	if cmd == treeCode {
		id, from, _ := strings.Cut(arg, ":")
		if sc, ok := m.Screen(id); ok {
			return b.drawTree(ctx, cfg, w, chat, m, sc, from, notice, s)
		}
		cmd = "m" // gone since: the main menu
	}
	if cmd != "m" && cmd != "" || !m.Active() {
		return menuPage{}, false
	}
	root := m.Main
	if !s.ok {
		root = m.Welcome
	} else if m.Expired != "" && s.status(b.d.Now()) == "expired" {
		root = m.Expired
	}
	if sc, ok := m.Screen(root); ok {
		return b.drawTree(ctx, cfg, w, chat, m, sc, "", notice, s)
	}
	return menuPage{}, false
}

// drawTree draws one screen of the tree.
func (b *Bot) drawTree(ctx context.Context, cfg Config, w *words, chat int64, m *plus.Menu, sc plus.Screen, from, notice string, s subsOf) (menuPage, bool) {
	vars := b.chatVars(ctx, w, chat, s)
	text := sc.Text
	switch {
	case text == "" && sc.Media == nil && sc.ID == m.Main && s.ok:
		text = pick(cfg.Texts.Main, w.main)
	case text == "" && sc.Media == nil && sc.ID == m.Welcome:
		text = pick(cfg.Texts.Welcome, w.welcome)
	case text == "" && sc.Media == nil:
		text = "{brand}"
	}
	out := render(text, vars)
	if notice != "" {
		out = html.EscapeString(notice) + "\n\n" + out
	}
	s.link = vars["link"]
	if needsTariff(sc.Rows) {
		s.tariff = b.tariffName(ctx, s.u.TariffID.Int64, s.u.TariffID.Valid)
	}
	rows := b.actionRows(ctx, cfg, w, chat, sc.Rows, sc.ID, false, "", s)
	root := sc.ID == m.Main || sc.ID == m.Welcome || sc.ID == m.Expired
	if (sc.ID == m.Main || sc.ID == m.Expired) && s.ok && s.count() > 1 && !hasDoing(sc.Rows, "subs") {
		rows = append(rows, []tgate.Button{{Text: subsLabel(w, s.count()), CallbackData: "w"}})
	}
	if sc.Back && !root {
		back := "m"
		if _, ok := m.Screen(from); ok && from != sc.ID && from != m.Main && from != m.Welcome && from != m.Expired {
			back = treeCode + ":" + from
		}
		rows = append(rows, []tgate.Button{{Text: w.back, CallbackData: back}})
	}
	if len(rows) == 0 {
		return menuPage{text: out, media: sc.Media}, true
	}
	return menuPage{text: out, media: sc.Media, kb: &tgate.Keyboard{InlineKeyboard: rows}}, true
}

func hasDoing(rows [][]plus.Action, do string) bool {
	for _, r := range rows {
		for _, a := range r {
			if a.Do == do {
				return true
			}
		}
	}
	return false
}

func subsLabel(w *words, n int) string { return w.subscriptions + " (" + strconv.Itoa(n) + ")" }

// chatVars are the variables of the admin's texts for a chat: the subscription's when it
// has one, and the brand and the account's first name always.
func (b *Bot) chatVars(ctx context.Context, w *words, chat int64, s subsOf) map[string]string {
	var vars map[string]string
	if s.ok {
		vars = b.vars(ctx, w, s.u, b.d.Now())
	} else {
		vars = map[string]string{"brand": b.brand(ctx)}
	}
	vars["tg_id"] = strconv.FormatInt(chat, 10)
	vars["first_name"] = b.firstName(chat)
	return vars
}

// firstName is the account's first name as the bot last saw it.
func (b *Bot) firstName(chat int64) string {
	if b.x != nil && b.x.e.Chats != nil {
		if ch, ok := b.x.e.Chats.Get(chat); ok {
			return ch.Name
		}
	}
	return ""
}

// actionRows are the admin's buttons as Telegram's: a button that has nothing to do for this
// chat now (the trial taken, no subscription to show) is left out, and an empty row with it.
// fresh: the buttons sit under a message of the admin's and open their screen as a new menu;
// tag names that message for the counts of presses.
func (b *Bot) actionRows(ctx context.Context, cfg Config, w *words, chat int64, rows [][]plus.Action, cur string, fresh bool, tag string, s subsOf) [][]tgate.Button {
	var out [][]tgate.Button
	for _, r := range rows {
		var row []tgate.Button
		for _, a := range r {
			if btn, ok := b.actionButton(ctx, cfg, w, chat, a, cur, fresh, tag, s); ok {
				row = append(row, btn)
			}
		}
		if len(row) > 0 {
			out = append(out, row)
		}
	}
	return out
}

// actionButton is one of the admin's buttons for chat; ok is false when it has nothing to do
// there now. Under a message of the admin's (fresh) what only the panel can tell of an account
// that is not in the chat (the trial, the free plan, the packages) is not asked: the screen
// says it when the button is pressed.
func (b *Bot) actionButton(ctx context.Context, cfg Config, w *words, chat int64, a plus.Action, cur string, fresh bool, tag string, s subsOf) (tgate.Button, bool) {
	btn := tgate.Button{Text: a.Label, Icon: a.Icon, Style: a.Style}
	if a.Status != "" && a.Status != s.status(b.d.Now()) || len(a.Tariffs) > 0 && !slices.Contains(a.Tariffs, s.tariff) {
		return btn, false
	}
	code := ""
	switch a.Do {
	case "screen":
		if b.x == nil || b.x.e.Menu == nil {
			return btn, false
		}
		if _, ok := b.x.e.Menu.Get().Screen(a.To); !ok {
			return btn, false
		}
		code = treeCode + ":" + a.To
		if cur != "" && !fresh {
			code += ":" + cur
		}
	case "menu":
		code = "m"
	case "sub", "devices", "connect", "renew":
		if !s.ok {
			return btn, false
		}
		code = map[string]string{"sub": "s", "devices": "d", "connect": "c", "renew": "r"}[a.Do]
	case "traffic":
		if !s.ok || !fresh && len(b.packageOffers(ctx, s.u.ID)) == 0 {
			return btn, false
		}
		code = "x"
	case "subs":
		if !s.ok || s.count() < 2 {
			return btn, false
		}
		code = "w"
	case "buy":
		if !b.canBuyNew(ctx) {
			return btn, false
		}
		code = "b"
	case "trial":
		if fresh {
			if s.ok {
				return btn, false // a customer: the panel gives no trial
			}
		} else if shop := b.d.Backend.Shop(); !shop.TrialOpen(ctx, chat) {
			if _, _, paid := shop.TrialOffer(ctx, chat); !paid {
				return btn, false
			}
		}
		code = "tr"
	case "free":
		if !fresh {
			if _, ok := b.freeButton(ctx, cfg, w, chat); !ok {
				return btn, false
			}
		}
		code = "fp"
	case "about":
		if _, ok := b.about(); !ok {
			return btn, false
		}
		code = aboutCode
	case "support":
		sup := b.supportURL(ctx)
		if sup == "" {
			return btn, false
		}
		btn.URL = sup
		return btn, true
	case "app", "promo":
		u := b.miniAppURL(ctx, cfg)
		if u == "" {
			return btn, false
		}
		if a.Do == "promo" {
			u += "#promocodes"
		}
		btn.WebApp = &tgate.WebApp{URL: u}
		return btn, true
	case "copy":
		if !s.ok || !canCopy(s.link) {
			return btn, false
		}
		btn.CopyText = &tgate.CopyText{Text: s.link}
		return btn, true
	case "qr":
		if !s.ok || !canQR(s.link) {
			return btn, false
		}
		code = "qr"
	case "url":
		btn.URL = plus.ActionURL(a.URL, s.link, chat)
		if btn.URL == "" {
			return btn, false
		}
		return btn, true
	default:
		return btn, false
	}
	switch {
	case fresh && tag != "":
		code = taggedCode + ":" + tag + ":" + code
	case fresh:
		code = freshCode + ":" + code
	}
	btn.CallbackData = code
	return btn, len(code) <= 64
}

// onFresh opens the screen of data as a new menu message: a button under a message of the
// admin's was pressed, and that message stays as it is.
func (b *Bot) onFresh(ctx context.Context, q *tgate.CallbackQuery, data string) {
	chat := q.Message.Chat.ID
	b.answer(ctx, q.ID)
	screen, notice := b.act(ctx, chat, data)
	b.d.Outbox.Reply(chat, "menu:"+strconv.FormatInt(chat, 10), 1, func(ctx context.Context, c *tgate.Client) error {
		return b.replaceMenu(ctx, c, chat, b.screen(ctx, b.config(ctx), chat, screen, notice))
	})
}

// seen puts the account of an update in the bot's list of chats.
func (b *Bot) seen(up tgate.Update) {
	if b.x == nil || b.x.e.Chats == nil {
		return
	}
	switch {
	case up.Message != nil && up.Message.From != nil:
		text := strings.TrimSpace(up.Message.Text)
		start := text == "/start" || strings.HasPrefix(text, "/start ")
		b.x.e.Chats.Seen(up.Message.From.ID, up.Message.From.FirstName, start)
	case up.CallbackQuery != nil:
		b.x.e.Chats.Seen(up.CallbackQuery.From.ID, up.CallbackQuery.From.FirstName, false)
	}
}

// AnswerAll stops the spinners of every press in a batch of updates at once, before any of
// the batch is handled: a slow update ahead of a press must not keep its button spinning
// until Telegram gives up on it.
func (b *Bot) AnswerAll(ctx context.Context, ups []tgate.Update) {
	for _, up := range ups {
		if q := up.CallbackQuery; q != nil && q.Message != nil {
			b.answer(ctx, q.ID)
		}
	}
}

// answerSet keeps the presses answered lately, so a press is answered once.
type answerSet struct {
	sync.Mutex
	ids map[string]time.Time
}

// firstAnswer says whether id is not answered yet, and takes it. mikan's bot (no plus)
// answers every time, as it did.
func (b *Bot) firstAnswer(id string) bool {
	if b.x == nil {
		return true
	}
	a := &b.x.answered
	a.Lock()
	defer a.Unlock()
	if a.ids == nil {
		a.ids = map[string]time.Time{}
	}
	now := time.Now()
	if _, ok := a.ids[id]; ok {
		return false
	}
	a.ids[id] = now
	if len(a.ids) > 2000 {
		for k, at := range a.ids {
			if now.Sub(at) > 5*time.Minute {
				delete(a.ids, k)
			}
		}
	}
	return true
}

// answerNow answers a press; the way to Telegram failing, once more a moment later.
func (b *Bot) answerNow(ctx context.Context, id string) {
	err := b.d.Client.Answer(ctx, id, "")
	var ae *tgate.APIError
	if err != nil && !errors.As(err, &ae) && ctx.Err() == nil {
		time.Sleep(500 * time.Millisecond)
		err = b.d.Client.Answer(ctx, id, "")
	}
	if err != nil && ctx.Err() == nil {
		if b.x != nil {
			b.x.auto.warn(b.d.Log, "telegram: a press was not answered", "err", err)
		} else {
			b.d.Log.Warn("telegram: a press was not answered", "err", err)
		}
	}
}

// onTagged is a press under a message of the admin's that names it: counted, then as onFresh.
func (b *Bot) onTagged(ctx context.Context, q *tgate.CallbackQuery, rest string) {
	tag, data, _ := strings.Cut(rest, ":")
	if b.x != nil && b.x.e.Stats != nil {
		b.x.e.Stats.Pressed(tag)
	}
	b.onFresh(ctx, q, data)
}

func canCopy(link string) bool { return tgate.SafeURL(link) && utf8.RuneCountInString(link) <= 256 }
func canQR(link string) bool   { return tgate.SafeURL(link) && len(link) <= 2953 }
func needsTariff(rows [][]plus.Action) bool {
	for _, row := range rows {
		for _, a := range row {
			if len(a.Tariffs) > 0 {
				return true
			}
		}
	}
	return false
}
