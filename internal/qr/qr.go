// Package qr encodes byte-mode QR Model 2 symbols with level L error correction.
package qr

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
)

// Error correction codewords per block and block counts, ISO/IEC 18004, level L.
var ecc = [...]int{0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30}
var blocks = [...]int{0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25}

func codewords(v int) int {
	modules := (16*v+128)*v + 64
	if v >= 2 {
		align := v/7 + 2
		modules -= (25*align-10)*align - 55
	}
	if v >= 7 {
		modules -= 36
	}
	return modules / 8
}

// PNG returns a scan-ready image including the four-module quiet zone.
func PNG(text string) ([]byte, error) {
	for v := 1; v <= 40; v++ {
		countBits := 8
		if v >= 10 {
			countBits = 16
		}
		capacity := codewords(v) - ecc[v]*blocks[v]
		if len(text) > (capacity*8-4-countBits)/8 {
			continue
		}
		data := make([]byte, capacity)
		pos := 0
		put := func(value, n int) {
			for i := n - 1; i >= 0; i-- {
				data[pos/8] |= byte(value>>i&1) << (7 - pos%8)
				pos++
			}
		}
		put(4, 4)
		put(len(text), countBits)
		for i := range len(text) {
			put(int(text[i]), 8)
		}
		pos += min(4, capacity*8-pos)
		for i, pad := (pos+7)/8, byte(0xec); i < capacity; i++ {
			data[i] = pad
			pad ^= 0xfd
		}
		grid := matrix(v, interleave(data, v))
		size := len(grid)
		const scale = 6
		img := image.NewPaletted(image.Rect(0, 0, (size+8)*scale, (size+8)*scale), color.Palette{color.White, color.Black})
		for y, row := range grid {
			for x, dark := range row {
				if !dark {
					continue
				}
				for dy := range scale {
					start := ((y+4)*scale+dy)*img.Stride + (x+4)*scale
					for i := range scale {
						img.Pix[start+i] = 1
					}
				}
			}
		}
		var buf bytes.Buffer
		err := png.Encode(&buf, img)
		return buf.Bytes(), err
	}
	return nil, errors.New("URL exceeds QR byte capacity")
}

func mul(a, b byte) byte {
	var product byte
	for b != 0 {
		if b&1 != 0 {
			product ^= a
		}
		carry := a&0x80 != 0
		a <<= 1
		if carry {
			a ^= 0x1d
		}
		b >>= 1
	}
	return product
}

func interleave(data []byte, v int) []byte {
	n, degree := blocks[v], ecc[v]
	divisor := make([]byte, degree)
	divisor[degree-1] = 1
	root := byte(1)
	for range degree {
		for j := range divisor {
			divisor[j] = mul(divisor[j], root)
			if j+1 < degree {
				divisor[j] ^= divisor[j+1]
			}
		}
		root = mul(root, 2)
	}
	parts, checks := make([][]byte, n), make([][]byte, n)
	short := len(data) / n
	longCount := len(data) % n
	for i := range n {
		length := short
		if i >= n-longCount {
			length++
		}
		parts[i], data = data[:length], data[length:]
		check := make([]byte, degree)
		for _, c := range parts[i] {
			factor := c ^ check[0]
			copy(check, check[1:])
			check[degree-1] = 0
			for j, k := range divisor {
				check[j] ^= mul(factor, k)
			}
		}
		checks[i] = check
	}
	out := make([]byte, 0, codewords(v))
	for j := 0; j <= short; j++ {
		for _, p := range parts {
			if j < len(p) {
				out = append(out, p[j])
			}
		}
	}
	for j := range degree {
		for _, p := range checks {
			out = append(out, p[j])
		}
	}
	return out
}

func abs(n int) int { return max(n, -n) }

func matrix(v int, data []byte) [][]bool {
	size := 17 + 4*v
	dark, fixed := make([][]bool, size), make([][]bool, size)
	for y := range size {
		dark[y], fixed[y] = make([]bool, size), make([]bool, size)
	}
	set := func(x, y int, b bool) {
		if x >= 0 && y >= 0 && x < size && y < size {
			dark[y][x], fixed[y][x] = b, true
		}
	}
	for i := range size {
		set(6, i, i%2 == 0)
		set(i, 6, i%2 == 0)
	}
	for _, c := range [][2]int{{3, 3}, {size - 4, 3}, {3, size - 4}} {
		for y := -4; y <= 4; y++ {
			for x := -4; x <= 4; x++ {
				r := max(abs(x), abs(y))
				set(c[0]+x, c[1]+y, r != 2 && r != 4)
			}
		}
	}
	if v >= 2 {
		n := v/7 + 2
		step := (v*4 + n*2 + 1) / (2*n - 2) * 2
		if v == 32 {
			step = 26
		}
		centers := make([]int, n)
		centers[0] = 6
		for i := 1; i < n; i++ {
			centers[i] = size - 7 - (n-1-i)*step
		}
		for i, cx := range centers {
			for j, cy := range centers {
				if i == 0 && (j == 0 || j == n-1) || i == n-1 && j == 0 {
					continue
				}
				for y := -2; y <= 2; y++ {
					for x := -2; x <= 2; x++ {
						set(cx+x, cy+y, max(abs(x), abs(y)) != 1)
					}
				}
			}
		}
	}
	if v >= 7 {
		rem := v
		for range 12 {
			rem = rem<<1 ^ (rem>>11)*0x1f25
		}
		bits := v<<12 | rem
		for i := range 18 {
			a, b := size-11+i%3, i/3
			bit := bits>>i&1 != 0
			set(a, b, bit)
			set(b, a, bit)
		}
	}
	// The format word for level L, mask 0, including BCH protection and XOR mask.
	format := func(i int) bool { return 0x77c4>>i&1 != 0 }
	for i := range 6 {
		set(8, i, format(i))
	}
	set(8, 7, format(6))
	set(8, 8, format(7))
	set(7, 8, format(8))
	for i := 9; i < 15; i++ {
		set(14-i, 8, format(i))
	}
	for i := range 8 {
		set(size-1-i, 8, format(i))
	}
	for i := 8; i < 15; i++ {
		set(8, size-15+i, format(i))
	}
	set(8, size-8, true)
	pos := 0
	up := true
	for right := size - 1; right >= 1; right -= 2 {
		if right == 6 {
			right--
		}
		for i := range size {
			y := i
			if up {
				y = size - 1 - i
			}
			for x := right; x >= right-1; x-- {
				if fixed[y][x] {
					continue
				}
				bit := pos < len(data)*8 && data[pos/8]>>(7-pos%8)&1 != 0
				dark[y][x] = bit != ((x+y)%2 == 0)
				pos++
			}
		}
		up = !up
	}
	return dark
}
