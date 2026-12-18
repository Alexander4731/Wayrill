// Test-only bridge to the pinned Xray router and its public TestRoute handler.
// Build inside the assembled Xray module; no listeners or outbound connections.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/xtls/xray-core/app/router"
	"github.com/xtls/xray-core/app/router/command"
	"github.com/xtls/xray-core/common/log"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/features/dns"
	"github.com/xtls/xray-core/infra/conf"
	"google.golang.org/protobuf/encoding/protojson"
)

type scenario struct {
	Routing conf.RouterConfig
	Flows   []json.RawMessage
	Answers answers
}

type answers map[string][]net.IP

func (answers) Type() any    { return dns.ClientType() }
func (answers) Start() error { return nil }
func (answers) Close() error { return nil }
func (a answers) LookupIP(domain string, _ dns.IPOption) ([]net.IP, uint32, error) {
	if len(a[domain]) == 0 {
		return nil, 0, dns.ErrEmptyResponse
	}
	return a[domain], 60, nil
}

func routes(input scenario) ([]string, error) {
	config, err := input.Routing.Build()
	if err != nil {
		return nil, err
	}
	// DNS is available only through explicitly supplied offline fixtures.
	if (config.DomainStrategy != router.Config_AsIs && input.Answers == nil) || config.Script != "" || len(config.BalancingRule) != 0 {
		return nil, fmt.Errorf("fixture requires routing providers")
	}
	for _, rule := range config.Rule {
		if rule.Webhook != nil {
			return nil, fmt.Errorf("fixture contains a webhook")
		}
	}
	r := new(router.Router)
	if err := r.Init(context.Background(), config, input.Answers, nil, nil); err != nil {
		return nil, err
	}
	defer r.Close()
	api := command.NewRoutingServer(r, nil)
	result := make([]string, 0, len(input.Flows))
	for index, raw := range input.Flows {
		flow := new(command.RoutingContext)
		if err := protojson.Unmarshal(raw, flow); err != nil {
			return nil, fmt.Errorf("flow %d: %w", index, err)
		}
		route, err := api.TestRoute(context.Background(), &command.TestRouteRequest{RoutingContext: flow})
		if err != nil {
			return nil, fmt.Errorf("flow %d: %w", index, err)
		}
		result = append(result, route.OutboundTag)
	}
	return result, nil
}

func run() error {
	var inputs []scenario
	if err := json.NewDecoder(os.Stdin).Decode(&inputs); err != nil {
		return err
	}
	results := make([][]string, 0, len(inputs))
	for index, input := range inputs {
		result, err := routes(input)
		if err != nil {
			return fmt.Errorf("scenario %d: %w", index, err)
		}
		results = append(results, result)
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}

// Xray reports negative DNS answers on stdout by default. Keep the result
// channel strictly JSON and retain the diagnostic messages in the test log.
type diagnosticLog struct{}

func (diagnosticLog) Handle(msg log.Message) { fmt.Fprintln(os.Stderr, msg) }

func main() {
	log.RegisterHandler(diagnosticLog{})
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
