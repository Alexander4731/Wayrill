//! Recreate private scopes before the single routing-table replacement.
use super::*;

pub(crate) struct PreparedRoutes {
    pub rules: Vec<Value>,
    pub aliases: RoutingAliases,
}

pub(crate) fn live_routes(
    raw: &Value,
    main: &Value,
    capture: Option<&crate::capture::Plan>,
) -> Option<PreparedRoutes> {
    // The private DNS dispatcher is allocated once per running core.
    let mut rules: Vec<_> = main["routing"]["rules"]
        .as_array()?
        .iter()
        .filter(|r| {
            r["inboundTag"][0]
                .as_str()
                .is_some_and(|s| s.starts_with("wdr-n-"))
                && r["outboundTag"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("wdo-"))
        })
        .cloned()
        .collect();
    let mut aliases = Vec::new();
    if let Some(options) = capture
        .and_then(|p| p.tun_sharing.as_ref())
        .filter(|s| s.ipv6)
    {
        let (shared, names) = super::shared_ipv6_rules(raw, options).ok()?;
        rules.extend(shared);
        aliases = names;
    }
    Some(PreparedRoutes { rules, aliases })
}
