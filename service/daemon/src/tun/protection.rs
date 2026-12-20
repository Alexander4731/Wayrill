//! Scope the per-app guard to the paths Windows sends into host TUN.
use super::*;
use std::collections::BTreeMap;

pub(crate) struct Capture {
    luid: u64,
    routes: BTreeSet<Prefix>,
    changes: Option<notifications::Changes>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Guard {
    pub luid: u64,
    pub ranges: Vec<(IpAddr, IpAddr)>,
}

impl Manager {
    pub(crate) fn protection_capture(&self) -> Result<Option<Capture>> {
        let Some(settings) = self.running.as_ref().and_then(|r| r.host_settings.as_ref()) else {
            return Ok(None);
        };
        let routes = prefixes(settings, "autoSystemRoutingTable")?;
        if routes.is_empty() {
            return Ok(None);
        }
        let adapter = self
            .adapter
            .as_ref()
            .ok_or_else(|| invalid("Host TUN is missing."))?;
        Ok(Some(Capture {
            luid: adapter.luid,
            routes,
            changes: None,
        }))
    }
}

impl Capture {
    pub fn changed(&mut self) -> bool {
        self.changes
            .as_mut()
            .is_none_or(notifications::Changes::take)
    }

    pub fn guard(&mut self) -> Result<Guard> {
        // Register before reading the snapshot. Poll if Windows cannot
        // deliver notifications and recheck periodically for metric changes.
        if self.changes.is_none() {
            self.changes = notifications::Changes::routes().ok();
        }
        let mut present = BTreeSet::new();
        let mut other = BTreeSet::new();
        visit_routes(|row, prefix| {
            // SAFETY: Value is the integer representation of the row's LUID.
            if unsafe { row.InterfaceLuid.Value } == self.luid {
                present.insert(prefix);
            } else if row.ValidLifetime != 0 {
                other.insert(prefix);
            }
        })?;
        if !self.routes.is_subset(&present) {
            return Err(invalid(
                "Host TUN routes changed while checking app protection.",
            ));
        }
        let ranges = captured_ranges(&self.routes, &other, |address, bits| {
            // Let Windows resolve ties and disconnected links. Never exclude a
            // less specific fallback just because the adapter is going away.
            best_route(address).is_ok_and(|row| {
                let prefix = row.DestinationPrefix.PrefixLength;
                // A new /32 must not exempt an entire /1 if Windows changed
                // routes between the snapshot and this lookup.
                prefix >= bits
                    && unsafe { row.InterfaceLuid.Value } != self.luid
                    && network::ip(&row.DestinationPrefix.Prefix)
                        .is_some_and(|ip| other.contains(&(ip, prefix)))
            })
        });
        Ok(Guard {
            luid: self.luid,
            ranges,
        })
    }
}

// Split at route boundaries, then merge adjacent protected spans. For example,
// two /1 captures around a LAN need just two ranges per app. A narrower capture
// inside a VPN or LAN exception takes precedence again.
fn captured_ranges(
    owned: &BTreeSet<Prefix>,
    other: &BTreeSet<Prefix>,
    outside: impl Fn(IpAddr, u8) -> bool,
) -> Vec<(IpAddr, IpAddr)> {
    let mut ranges = Vec::new();
    for v4 in [true, false] {
        if !owned.iter().any(|(ip, _)| ip.is_ipv4() == v4) {
            continue;
        }
        let max = if v4 { u128::from(u32::MAX) } else { u128::MAX };
        let ip = |n: u128| {
            if v4 {
                IpAddr::V4((n as u32).into())
            } else {
                IpAddr::V6(n.into())
            }
        };
        let mut boundaries = BTreeMap::<_, Vec<u8>>::new();
        for &(address, bits) in owned.union(other).filter(|(ip, _)| ip.is_ipv4() == v4) {
            let first = match address {
                IpAddr::V4(a) => u128::from(u32::from(a)),
                IpAddr::V6(a) => u128::from(a),
            };
            let last = first | max.checked_shr(bits.into()).unwrap_or(0);
            for at in [Some(first), (last < max).then(|| last + 1)]
                .into_iter()
                .flatten()
            {
                let changes = boundaries.entry(at).or_default();
                if owned.contains(&(address, bits)) {
                    changes.push(bits);
                }
            }
        }
        let mut active = BTreeSet::new();
        let mut start = None;
        for (first, changes) in boundaries {
            // Equal-length prefixes never overlap. Each endpoint toggles one
            // length, including two toggles where adjacent subnets touch.
            for bits in changes {
                if !active.insert(bits) {
                    active.remove(&bits);
                }
            }
            let address = ip(first);
            if active.last().is_some_and(|&bits| !outside(address, bits)) {
                start.get_or_insert(address);
            } else if let Some(low) = start.take() {
                ranges.push((low, ip(first - 1)));
            }
        }
        if let Some(low) = start {
            ranges.push((low, ip(max)));
        }
    }
    ranges
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cidrs(list: &[&str]) -> BTreeSet<Prefix> {
        list.iter().map(|s| prefix(s).unwrap()).collect()
    }
    fn span(first: &str, last: &str) -> (IpAddr, IpAddr) {
        (first.parse().unwrap(), last.parse().unwrap())
    }

    #[test]
    fn preserves_route_holes_and_recaptures_more_specific_subnets() {
        let owned = cidrs(&[
            "0.0.0.0/1",
            "128.0.0.0/1",
            "10.0.0.0/9",
            "10.8.1.7/32",
            "::/0",
        ]);
        let other = cidrs(&["10.0.0.0/8", "10.8.0.0/16", "fe80::/10", "192.0.2.0/24"]);
        let spans = captured_ranges(&owned, &other, |ip, bits| {
            // The 192.0.2 route is offline. Its presence alone is no exemption.
            match ip {
                IpAddr::V4(v) => {
                    v.octets()[0] == 10 && bits < 32 && (bits < 9 || v.octets()[1] == 8)
                }
                IpAddr::V6(v) => v.is_unicast_link_local(),
            }
        });
        assert_eq!(
            spans,
            [
                span("0.0.0.0", "10.7.255.255"),
                span("10.8.1.7", "10.8.1.7"),
                span("10.9.0.0", "10.127.255.255"),
                span("11.0.0.0", "255.255.255.255"),
                span("::", "fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
                span("fec0::", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"),
            ]
        );
    }

    #[test]
    fn narrow_capture_never_expands_into_a_gap_or_the_other_ip_family() {
        let owned = cidrs(&["2001:db8::1/128", "2001:db8::2/128", "2001:db8::4/128"]);
        let spans = captured_ranges(&owned, &cidrs(&["0.0.0.0/0", "::/0"]), |_, _| false);
        assert_eq!(
            spans,
            [
                span("2001:db8::1", "2001:db8::2"),
                span("2001:db8::4", "2001:db8::4")
            ]
        );
    }
}
