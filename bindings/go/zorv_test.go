package zorv

import "testing"

func TestConvergence(t *testing.T) {
	p1 := NewDoc(1)
	defer p1.Close()
	p2 := NewDoc(2)
	defer p2.Close()

	base := p1.Insert(0, "hello")
	p2.ApplyDelta(base)

	d1 := p1.Insert(5, " world")
	d2 := p2.Insert(0, ">> ")

	p1.ApplyDelta(d2)
	p2.ApplyDelta(d1)

	if p1.Text() != p2.Text() {
		t.Fatalf("diverged: %q != %q", p1.Text(), p2.Text())
	}
	if p1.Text() != ">> hello world" {
		t.Fatalf("unexpected text: %q", p1.Text())
	}

	u1 := p1.Undo()
	p2.ApplyDelta(u1)
	if p1.Text() != ">> hello" || p2.Text() != ">> hello" {
		t.Fatalf("undo diverged: %q vs %q", p1.Text(), p2.Text())
	}

	m1, m2 := NewMap(1), NewMap(2)
	defer m1.Close()
	defer m2.Close()
	m1.Set("k", "v1")
	m2.Set("k", "v2")
	m1.ApplyDelta(m2.EncodeDelta())
	m2.ApplyDelta(m1.EncodeDelta())
	if v, ok := m1.Get("k"); !ok || v != "v2" {
		t.Fatalf("map diverged: %q %v", v, ok)
	}

	l1, l2 := NewList(1), NewList(2)
	defer l1.Close()
	defer l2.Close()
	l1.Insert(0, "a")
	l1.Insert(1, "b")
	l2.ApplyDelta(l1.EncodeDelta())
	if v, ok := l2.Get(1); !ok || v != "b" || l2.Size() != 2 {
		t.Fatalf("list diverged: %q %v size=%d", v, ok, l2.Size())
	}

	ms1, ms2 := NewMarkSet(1), NewMarkSet(2)
	defer ms1.Close()
	defer ms2.Close()
	ms1.AddMark(1, 0, 1, 4, "bold", "true")
	if !ms2.Decode(ms1.Encode()) {
		t.Fatalf("marks decode failed")
	}
}
