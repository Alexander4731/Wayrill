package tun

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestPacketDeviceInheritedHandles(t *testing.T) {
	// Loop the two ends of an anonymous pipe back through the packet framer.
	var rx, tx windows.Handle
	if err := windows.CreatePipe(&rx, &tx, nil, 0); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TEST_PACKET_TX", strconv.FormatUint(uint64(tx), 10))
	t.Setenv("TEST_PACKET_RX", strconv.FormatUint(uint64(rx)+(1<<32), 10))
	if _, err := openPacketDevice("test", "TEST_PACKET"); err == nil {
		t.Fatal("oversized handle was accepted as an inherited pipe")
	}
	t.Setenv("TEST_PACKET_RX", strconv.FormatUint(uint64(rx), 10))
	device, err := openPacketDevice("test", "TEST_PACKET")
	if err != nil {
		t.Fatal(err)
	}
	defer device.Close()
	packet := []byte("packet pipe round trip")
	if err := device.WritePacket(packet, nil); err != nil {
		t.Fatal(err)
	}
	if got, err := device.ReadPacket(make([]byte, 64)); err != nil || !bytes.Equal(got, packet) {
		t.Fatalf("read %q, %v", got, err)
	}
	// A router can exit mid-frame. The adapter must continue to hold its
	// routes on this path even after the diagnostic adds pipe context.
	if _, err := device.tx.Write([]byte{0, 20, 1}); err != nil {
		t.Fatal(err)
	}
	if err := device.tx.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := device.ReadPacket(make([]byte, 64)); !errors.Is(err, io.ErrUnexpectedEOF) || !strings.Contains(err.Error(), "TEST_PACKET_RX") {
		t.Fatalf("lost packet pipe or retirement cause: %v", err)
	}
}

func TestAdapterReplyScope(t *testing.T) {
	for _, pair := range [][2]string{{"10.90.0.1", "198.51.100.7"}, {"fd90::2", "2001:db8::1"}} {
		local, remote := netip.MustParseAddr(pair[0]), netip.MustParseAddr(pair[1])
		frame := func(proto byte, reply bool) []byte {
			a, b := local, remote
			var src, dst uint16 = 50000, 443
			if reply {
				a, b, src, dst = b, a, dst, src
			}
			buf := make([]byte, 64)
			n := putIPHeader(buf, proto, a, b)
			binary.BigEndian.PutUint16(buf[n:], src)
			binary.BigEndian.PutUint16(buf[n+2:], dst)
			setIPLength(buf[:n], n+24)
			return buf[:n+24]
		}
		var r replyScope
		reply := frame(protoTCP, true)
		if r.accept(reply) {
			t.Fatal("accepted unsolicited TCP")
		}
		r.observe(frame(protoTCP, false))
		if !r.accept(reply) || r.accept(append(reply, 0)) {
			t.Fatal("incorrect TCP frame bounds")
		}
		reply[len(reply)-24]++
		if r.accept(reply) {
			t.Fatal("accepted wrong TCP peer")
		}
		r.observe(frame(protoUDP, false))
		reply = frame(protoUDP, true)
		reply[len(reply)-24]++
		if !r.accept(reply) {
			t.Fatal("rejected FullCone response")
		}
		reply[len(reply)-21]++
		if r.accept(reply) {
			t.Fatal("accepted wrong UDP endpoint")
		}
		reply[len(reply)-21]--
		r.order.Front().Value.(*replyEntry).last = time.Now().Add(-time.Hour)
		if r.accept(reply) {
			t.Fatal("accepted expired endpoint")
		}
	}
}

func TestAdapterOnlyAcceptsContiguousReplyFragments(t *testing.T) {
	local, peer := netip.MustParseAddr("10.90.0.1"), netip.MustParseAddr("203.0.113.4")
	var r replyScope
	b := make([]byte, 44)
	putIPHeader(b, protoUDP, local, peer)
	setIPLength(b[:20], len(b))
	binary.BigEndian.PutUint16(b[20:], 50000)
	r.observe(b)
	putIPHeader(b, protoUDP, peer, local)
	setIPLength(b[:20], len(b))
	binary.BigEndian.PutUint16(b[22:], 50000)
	b[7] = 3
	if r.accept(b) {
		t.Fatal("orphan fragment")
	}
	b[6], b[7] = 32, 0
	if !r.accept(b) {
		t.Fatal("authorized first fragment")
	}
	b[6], b[7] = 0, 2
	if r.accept(b) {
		t.Fatal("overlap")
	}
	b[7] = 3
	if !r.accept(b) || r.accept(b) {
		t.Fatal("final fragment must be accepted once")
	}
}
