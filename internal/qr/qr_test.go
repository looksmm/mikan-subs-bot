package qr

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"image/png"
	"strings"
	"testing"
)

// Hashes of the module matrices from python-qrcode 8.2, byte mode, L, mask 0.
// Includes multi-block symbols, version bits, the 16-bit count and the maximum URL size.
func TestByteMode(t *testing.T) {
	cases := map[int]string{
		1:    "0a3d566e043d33cc7d092718b74e85fd866f2a30f4dc697b23e7cdc3e920a723",
		135:  "7f0161808c25642ba4a96c8820655a791cc1698891199356941326221cfafc8b",
		271:  "60c999f9db270a65dc23173ad92acf5a6d2c5880c1625cae14ca907ccf5b7c46",
		1900: "7f902a30feb0e1202339a75f2e4e6a8fa3187c943f125b77c6c7be03e5b1ba45",
		2953: "99ec1c08a154e6b77c6b8fb4f30e1db92ac8e61650a4a5760e75ea45c1645f79",
	}
	for size, want := range cases {
		data, err := PNG(strings.Repeat("x", size))
		if err != nil {
			t.Fatal(err)
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		var bits []byte
		for y := 0; y < img.Bounds().Dy(); y += 6 {
			for x := 0; x < img.Bounds().Dx(); x += 6 {
				r, _, _, _ := img.At(x, y).RGBA()
				var bit byte
				if r == 0 {
					bit = 1
				}
				bits = append(bits, bit)
			}
		}
		if got := fmt.Sprintf("%x", sha256.Sum256(bits)); got != want {
			t.Errorf("%d-byte QR: %s", size, got)
		}
	}
	if _, err := PNG(strings.Repeat("x", 2954)); err == nil {
		t.Fatal("oversized QR accepted")
	}
}
