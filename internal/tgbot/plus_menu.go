package tgbot

import (
	"context"
	"strings"

	"subsbot/internal/plus"
	"subsbot/internal/tgate"
)

// MenuButtons are the admin's own buttons of the main menu (links and pages, Telegram → Menu
// and texts in the panel), for the settings page to dress as well.
func (b *Bot) MenuButtons(ctx context.Context) []plus.Button {
	var out []plus.Button
	for _, mb := range b.config(ctx).Buttons {
		switch mb.Action {
		case "url":
			out = append(out, plus.Button{Key: "btn:" + mb.ID, Name: mb.Label, Hint: "ваша кнопка-ссылка", Off: !mb.On})
		case "page":
			out = append(out, plus.Button{Key: "page:" + mb.ID, Name: mb.Label, Hint: "ваша кнопка-страница", Off: !mb.On})
		}
	}
	return out
}

// PanelLayout describes the source menu before this bot's local edits.
type PanelLayout struct {
	Offline    bool                      `json:"offline,omitempty"`
	Buttons    []MenuButton              `json:"-"`
	Home       string                    `json:"home"`
	Renew      string                    `json:"renew"`
	Support    string                    `json:"support"`
	Native     map[string][]PanelControl `json:"native"`
	App        bool                      `json:"app"`
	PromoLabel string                    `json:"promo_label"`
	Promo      bool                      `json:"promo"`
}

type PanelControl struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

func DescribePanelMenu(cfg Config, support string) PanelLayout {
	w := wordsFor(cfg.Lang)
	back := PanelControl{"back", w.back}
	copyLabel, qrLabel := copyQRLabels(cfg.Lang)
	return PanelLayout{Buttons: cfg.Buttons, Home: pick(cfg.Texts.Main, w.main), Renew: pick(cfg.Texts.Renew, w.renew), Support: support, App: cfg.MiniApp, PromoLabel: w.promo, Promo: cfg.MiniApp && cfg.PromoButton,
		Native: map[string][]PanelControl{
			"connect": {{"copy", copyLabel}, {"qr", qrLabel}, {"app", w.openPage}, back},
			"devices": {{"device", "❌ {устройство}"}, back},
			"sub":     {{"traffic", w.buyTraffic}, {"reissue", linkWordsFor(w).button}, {"remove", w.removeSub}, back},
			"renew":   {{"tariff", "{тариф} · {цена}"}, {"support", labelOf(cfg, "support", w.support)}, back},
			"page":    {back},
		}}
}

func (b *Bot) PanelMenu(ctx context.Context) PanelLayout {
	var cfg Config
	if r, ok := b.d.Backend.(*Remote); ok {
		var err error
		cfg, err = r.ReadConfig(ctx)
		if err != nil {
			return PanelLayout{}
		}
	} else {
		cfg = b.d.Backend.Config(ctx)
	}
	cfg.MiniApp = b.miniAppURL(ctx, cfg) != ""
	return DescribePanelMenu(cfg, b.supportURL(ctx))
}

func copyQRLabels(lang string) (string, string) {
	if lang == "en" {
		return "Copy link", "QR code"
	}
	return "Скопировать ссылку", "QR-код"
}

func (b *Bot) menuSupport(ctx context.Context, cfg Config) string {
	for _, btn := range cfg.Buttons {
		if btn.Action == "support" && tgate.SafeURL(btn.URL) {
			return btn.URL
		}
	}
	return b.supportURL(ctx)
}

// Keep Telegram's runtime callbacks and URLs, including subscription-specific limits.
// Custom controls may change the look or hide an available action.
func panelControl(btn tgate.Button) string {
	switch {
	case btn.CopyText != nil:
		return "copy"
	case btn.WebApp != nil:
		return "app"
	case btn.URL != "":
		return "support"
	}
	cmd, _, _ := strings.Cut(btn.CallbackData, ":")
	switch cmd {
	case "m":
		return "back"
	case "qr":
		return "qr"
	case "x":
		return "traffic"
	case "rl":
		return "reissue"
	case "rm":
		return "remove"
	case "dc":
		return "device"
	case "t":
		return "tariff"
	}
	return ""
}

func (b *Bot) panelPage(ctx context.Context, cfg Config, chat int64, action, id string, s subsOf, page menuPage) menuPage {
	if b.x == nil || b.x.e.Menu == nil {
		return page
	}
	for _, mb := range cfg.Buttons {
		if mb.Action != action || (action == "page" && mb.ID != id) {
			continue
		}
		edit := b.x.e.Menu.Get().Panel[mb.ID]
		if len(edit.Native) == 0 && len(edit.Rows) == 0 {
			return page
		}
		var rows, back [][]tgate.Button
		if page.kb != nil {
			for _, row := range page.kb.InlineKeyboard {
				var visible []tgate.Button
				for _, btn := range row {
					key := panelControl(btn)
					patch := edit.Native[key]
					if patch.Hidden {
						continue
					}
					if patch.Label != "" {
						btn.Text = strings.ReplaceAll(patch.Label, "{label}", btn.Text)
					}
					if patch.Icon != "" {
						btn.Icon = patch.Icon
					}
					if patch.Style != "" {
						btn.Style = patch.Style
					}
					if key == "back" {
						back = append(back, []tgate.Button{btn})
						continue
					}
					visible = append(visible, btn)
				}
				if len(visible) > 0 {
					rows = append(rows, visible)
				}
			}
		}
		if len(edit.Rows) > 0 {
			if s.ok {
				s.link = b.subURL(ctx, s.u)
				if needsTariff(edit.Rows) {
					s.tariff = b.tariffName(ctx, s.u.TariffID.Int64, s.u.TariffID.Valid)
				}
			}
			rows = append(rows, b.actionRows(ctx, cfg, wordsFor(cfg.Lang), chat, edit.Rows, "", false, "", s)...)
		}
		rows = append(rows, back...)
		page.kb = nil
		if len(rows) > 0 {
			page.kb = &tgate.Keyboard{InlineKeyboard: rows}
		}
		return page
	}
	return page
}
