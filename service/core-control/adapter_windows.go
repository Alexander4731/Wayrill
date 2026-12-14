package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/xtls/xray-core/infra/conf"
	"github.com/xtls/xray-core/proxy/tun"
)

// The adapter process never constructs an Xray instance. Decode only the
// service's adapter settings, with the same defaults as a native TUN inbound.
func runAdapter() error {
	var request struct {
		Index    int
		Settings conf.TunConfig
	}
	decoder := json.NewDecoder(os.Stdin)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		return err
	}
	if request.Index <= 0 || request.Settings.Name == "" {
		return fmt.Errorf("missing owned TUN adapter")
	}
	settings, err := request.Settings.Build()
	if err != nil {
		return err
	}
	return tun.WayrillRunAdapter(settings.(*tun.Config), request.Index)
}

func init() {
	if len(os.Args) != 2 || os.Args[1] != "wayrill-adapter" {
		return
	}
	if err := runAdapter(); err != nil {
		fmt.Fprintln(os.Stderr, "TUN adapter failed:", err)
		os.Exit(74)
	}
	os.Exit(0)
}
