package tgbot

import (
	"context"

	"subsbot/internal/plus"
	"subsbot/internal/qr"
	"subsbot/internal/tgate"
)

type menuPage struct {
	text  string
	kb    *tgate.Keyboard
	media *plus.Media
	qr    string
}

func textPage(text string, kb *tgate.Keyboard) menuPage { return menuPage{text: text, kb: kb} }
func (p menuPage) send(ctx context.Context, c *tgate.Client, chat int64) (tgate.Message, error) {
	if p.qr != "" {
		data, err := qr.PNG(p.qr)
		if err != nil {
			return tgate.Message{}, err
		}
		return c.UploadPhoto(ctx, chat, data, p.kb)
	}
	if p.media != nil {
		return c.SendMedia(ctx, chat, p.media.Kind, p.media.Source, p.text, p.kb, false)
	}
	return c.Send(ctx, chat, p.text, p.kb, false)
}
