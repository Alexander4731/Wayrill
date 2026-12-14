package tun

import (
	"context"
	"testing"
	"time"

	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/transport"
)

type pendingDial struct {
	testDispatcher
	started chan context.Context
}

func (d *pendingDial) DispatchLink(ctx context.Context, _ net.Destination, _ *transport.Link) error {
	d.started <- ctx
	<-ctx.Done()
	return nil
}

func TestWayrillTCPResetCancelsPendingDispatch(t *testing.T) {
	t.Setenv("WAYRILL_TUN_METADATA", "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	d := &pendingDial{started: make(chan context.Context, 1)}
	h := &Handler{ctx: ctx, config: &Config{}, dispatcher: d}
	p, l := newPeer(t, "10.0.0.1:1234", "192.0.2.1:80")
	s := newTestStack(t, l, h.HandleConnection)
	p.connect(nil)
	select {
	case dispatch := <-d.started:
		p.send(p.seq, tcpFin|tcpAck, nil, nil)
		if ack := p.receive(); ack.ack != p.seq+1 || dispatch.Err() != nil {
			t.Fatal("a half-close must still allow the response")
		}
		p.send(p.seq+1, tcpRst, nil, nil)
		select {
		case <-dispatch.Done():
		case <-time.After(2 * time.Second):
			t.Fatal("peer reset left the outbound dial running")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("dispatch never started")
	}
	forgotten(t, s)
}
