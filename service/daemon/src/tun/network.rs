//! Low-frequency uplink snapshots, independent of traffic volume. Reconnects
//! rebuild only runtime bindings; graph/profile and Windows sharing intent stay
//! unchanged. No NCSI probes, WLAN credentials or foreign adapter mutations.
use super::*;
use serde::Serialize;

const INTERVAL: Duration = Duration::from_secs(2);
const SETTLE: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Link {
    id: String,
    name: String,
    index: u32,
    mtu: u32,
    network_id: String,
    dns_suffix: String,
    metrics: [u32; 2],
    ip_mtu: [u32; 2],
    addresses: BTreeSet<String>,
    dns: BTreeSet<String>,
    defaults: BTreeSet<String>,
}

pub(super) fn ip(address: &SOCKADDR_INET) -> Option<IpAddr> {
    // SAFETY: Both union variants start with the address family. Read only the address selected by
    // that field.
    unsafe {
        match address.si_family {
            AF_INET => Some(IpAddr::V4(Ipv4Addr::from(
                address.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes(),
            ))),
            AF_INET6 => Some(IpAddr::V6(Ipv6Addr::from(address.Ipv6.sin6_addr.u.Byte))),
            _ => None,
        }
    }
}
fn guid_text(guid: GUID) -> String {
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{}",
        guid.data1,
        guid.data2,
        guid.data3,
        guid.data4[0],
        guid.data4[1],
        guid.data4[2..]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}
fn id(luid: NET_LUID_LH) -> Result<String> {
    let mut guid = GUID::default();
    // SAFETY: The LUID input and GUID output are live, disjoint values.
    let code = unsafe { ConvertInterfaceLuidToGuid(&luid, &mut guid) };
    if code != 0 {
        return Err(unavailable_uplink("The selected uplink disappeared."));
    }
    Ok(guid_text(guid))
}
fn luid(name: &str) -> Result<NET_LUID_LH> {
    alias_luid(name).map_err(|_| unavailable_uplink(format!("Waiting for uplink '{name}'.")))
}

pub(super) fn require_ready(name: &str) -> Result<()> {
    link(luid(name)?).map(|_| ())
}

pub(super) fn snapshot(name: &str) -> Result<Value> {
    serde_json::to_value(link(luid(name)?)?).map_err(|e| ApiError::io("Snapshot TUN uplink", e))
}

fn link(value: NET_LUID_LH) -> Result<Link> {
    let name = usable_uplink(value)?;
    let adapters = Adapters::read(0)?;
    let view = adapters
        .iter()
        .find(|a| luid_id(a.row().Luid) == luid_id(value))
        .ok_or_else(|| unavailable_uplink("Waiting for uplink addresses."))?;
    let adapter = view.row();
    let mut addresses = BTreeSet::new();
    for (ip, prefix) in view.preferred() {
        let link_local = match ip {
            IpAddr::V4(v4) => v4.is_link_local(),
            IpAddr::V6(v6) => v6.is_unicast_link_local(),
        };
        if !ip.is_unspecified() && !ip.is_loopback() && !link_local {
            addresses.insert(format!("{ip}/{prefix}"));
        }
    }
    let dns = view.dns().flatten().map(|ip| ip.to_string()).collect();
    let dns_suffix = view.suffix();
    let mut metrics = [0; 2];
    let mut ip_mtu = [0; 2];
    for (i, family) in [AF_INET, AF_INET6].into_iter().enumerate() {
        let row = match Interface::Luid(value).ip(family) {
            Ok(row) => row,
            Err(ERROR_NOT_FOUND) => continue,
            Err(code) => return Err(interface_error("Read uplink IP settings", code)),
        };
        metrics[i] = row.Metric;
        ip_mtu[i] = row.NlMtu;
    }
    let mut index = 0;
    // SAFETY: The selected LUID is initialized and the index is a writable scalar.
    if unsafe { ConvertInterfaceLuidToIndex(&value, &mut index) } != 0 {
        return Err(unavailable_uplink("The uplink index changed."));
    }
    let mut result = Link {
        metrics,
        ip_mtu,
        network_id: guid_text(adapter.NetworkGuid),
        dns_suffix,
        id: id(value)?,
        name,
        index,
        mtu: adapter.Mtu,
        addresses,
        dns,
        defaults: BTreeSet::new(),
    };
    if result.addresses.is_empty() {
        return Err(unavailable_uplink(format!(
            "Waiting for an IP address on '{}'.",
            result.name
        )));
    }
    let table = native::MibTable::routes(AF_UNSPEC).map_err(|code| {
        ApiError::io(
            "Read uplink routes",
            std::io::Error::from_raw_os_error(code as i32),
        )
    })?;
    for row in table.rows() {
        if luid_id(row.InterfaceLuid) == luid_id(value) && row.DestinationPrefix.PrefixLength == 0 {
            if let Some(next) = ip(&row.NextHop) {
                result.defaults.insert(format!("{next}/{}", row.Metric));
            }
        }
    }
    Ok(result)
}

#[derive(Clone)]
struct Binding {
    tag: String,
    fixed: Option<String>,
}

#[derive(Default)]
pub(crate) struct Monitor {
    notifications: Option<Notifications>,
    bindings: Vec<Binding>,
    applied: Vec<Link>,
    interrupted: bool,
    checked: Option<Instant>,
    phase: Phase,
}
#[derive(Default)]
enum Phase {
    #[default]
    Ready,
    Waiting(ApiError),
    Settling {
        links: Vec<Link>,
        since: Instant,
    },
    Reconnecting(Vec<Link>),
}

pub(crate) struct PreparedUplinks(Vec<(Binding, Link)>);

impl PreparedUplinks {
    pub(crate) fn new(config: &Value, plan: Option<&Plan>) -> Result<Self> {
        let Some(primary) = plan else {
            return Ok(Self(Vec::new()));
        };
        let mut uplinks = Vec::new();
        for source in std::iter::once(&primary.primary).chain(primary.secondary.as_ref()) {
            let tag = source.tag.as_str();
            let input = config["inbounds"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|input| input["tag"] == tag)
                .ok_or_else(|| invalid("TUN input missing."))?;
            // Record the exact interface selected by the plan, before spawning.
            // Resolving the default route again after startup could acknowledge an
            // uplink the running core never used.
            let uplink = link(luid(&source.uplink)?)?;
            let fixed = source.shared_source
                || input["settings"]["autoOutboundsInterface"]
                    .as_str()
                    .is_some_and(|name| !name.is_empty() && name != "auto");
            uplinks.push((
                Binding {
                    tag: tag.to_owned(),
                    fixed: fixed.then(|| uplink.id.clone()),
                },
                uplink,
            ));
        }
        Ok(Self(uplinks))
    }
}
#[derive(PartialEq, Eq, Debug)]
pub(crate) enum Change {
    None,
    Status,
    Reconnect,
}
impl Monitor {
    pub(crate) fn cancel(&mut self) {
        *self = Self::default();
    }
    pub(crate) fn active(&self) -> bool {
        !self.bindings.is_empty()
    }
    pub(crate) fn settled(&self) -> bool {
        matches!(self.phase, Phase::Ready) && !self.interrupted
    }
    pub(crate) fn system_resumed(&mut self) {
        if self.active() {
            // The link can return with identical addresses and routes. Its old
            // connections still crossed a power transition.
            self.interrupted = true;
            self.checked = None;
            if matches!(self.phase, Phase::Settling { .. }) {
                self.phase = Phase::Ready;
            }
        }
    }
    pub(crate) fn activated(&mut self, prepared: PreparedUplinks) {
        let (bindings, links): (Vec<_>, Vec<_>) = prepared.0.into_iter().unzip();
        if bindings.is_empty() {
            self.cancel();
            return;
        }
        self.bindings = bindings;
        self.committed(links);
    }
    fn sample(&self, config: &Value) -> Result<Vec<Link>> {
        self.bindings
            .iter()
            .map(|binding| {
                let value = if let Some(id) = &binding.fixed {
                    guid_luid(id)?
                } else {
                    let settings = config["inbounds"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|i| i["tag"] == binding.tag)
                        .ok_or_else(|| invalid("TUN input changed without activation."))?;
                    luid(&uplink(&settings["settings"])?)?
                };
                link(value)
            })
            .collect()
    }
    pub(crate) fn configuration(&self, config: &Value) -> Result<Value> {
        let mut result = config.clone();
        if !self.active() {
            return Ok(result);
        }
        let sampled;
        let links = match &self.phase {
            Phase::Reconnecting(links) => links,
            _ => {
                sampled = self.sample(config)?;
                &sampled
            }
        };
        for (binding, link) in self.bindings.iter().zip(links) {
            if let Some(input) = result["inbounds"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|i| i["tag"] == binding.tag)
            {
                input["settings"]["autoOutboundsInterface"] = json!(link.name);
            }
        }
        Ok(result)
    }
    pub(crate) fn poll(&mut self, config: &Value) -> Result<Change> {
        if !self.active() {
            return Ok(Change::None);
        }
        let now = Instant::now();
        if self
            .checked
            .is_some_and(|last| now.duration_since(last) < INTERVAL)
        {
            return Ok(Change::None);
        }
        self.checked = Some(now);
        if self.notifications.as_ref().is_some_and(|n| {
            n.context
                .lost
                .swap(false, std::sync::atomic::Ordering::AcqRel)
        }) {
            self.interrupted = true;
        }
        let sample = self.sample(config);
        self.observe(sample, now)
    }
    fn observe(&mut self, sample: Result<Vec<Link>>, now: Instant) -> Result<Change> {
        let links = match sample {
            Ok(links) => links,
            Err(error) if network_unavailable(&error) => return Ok(self.waiting(error)),
            Err(error) => return Err(error),
        };
        if links == self.applied && !self.interrupted {
            let changed = !matches!(self.phase, Phase::Ready);
            self.phase = Phase::Ready;
            return Ok(if changed {
                Change::Status
            } else {
                Change::None
            });
        }
        match &self.phase {
            Phase::Settling {
                links: candidate,
                since,
            } if *candidate == links => {
                if now.duration_since(*since) < SETTLE {
                    return Ok(Change::None);
                }
            }
            _ => {
                self.phase = Phase::Settling { links, since: now };
                return Ok(Change::Status);
            }
        }
        self.phase = Phase::Reconnecting(links);
        Ok(Change::Reconnect)
    }
    pub(crate) fn waiting(&mut self, error: ApiError) -> Change {
        let changed =
            !matches!(&self.phase, Phase::Waiting(previous) if previous.message == error.message);
        self.phase = Phase::Waiting(error);
        self.interrupted = true;
        if changed {
            Change::Status
        } else {
            Change::None
        }
    }
    fn committed(&mut self, links: Vec<Link>) {
        if self.notifications.is_none() {
            self.notifications = Notifications::new().ok();
        }
        if let Some(notifications) = &self.notifications {
            for (slot, link) in notifications.context.luids.iter().zip(&links) {
                slot.store(
                    guid_luid(&link.id).map(luid_id).unwrap_or(0),
                    std::sync::atomic::Ordering::Release,
                );
            }
            notifications
                .context
                .lost
                .store(false, std::sync::atomic::Ordering::Release);
        }
        self.applied = links;
        self.interrupted = false;
        self.phase = Phase::Ready;
        self.checked = None;
    }
    pub(crate) fn snapshot(&self) -> Value {
        let (state, error) = match &self.phase {
            Phase::Ready if self.active() => ("ready", None),
            Phase::Ready => ("inactive", None),
            Phase::Waiting(error) => ("waiting", Some(error)),
            Phase::Settling { .. } => ("settling", None),
            Phase::Reconnecting(_) => ("reconnecting", None),
        };
        json!({"state":state,"lastError":error,"uplinks":self.applied.iter().map(|l|json!({"id":l.id,"name":l.name,"interfaceIndex":l.index})).collect::<Vec<_>>()})
    }
}
pub(crate) fn network_unavailable(error: &ApiError) -> bool {
    matches!(
        error.code.as_str(),
        "TUN_UPLINK_UNAVAILABLE"
            | "TUN_BOOTSTRAP_UNAVAILABLE"
            | "ICS_ADAPTER_MISSING"
            | "TUN_FORWARDING_ADAPTER"
    )
}

// Only matching uplink notifications signal an interruption. The callback does
// no lifecycle/ICS mutation and takes no locks. Cancel drains callbacks before
// freeing their context; it never runs on the callback thread.
struct NotificationContext {
    luids: [std::sync::atomic::AtomicU64; 2],
    lost: std::sync::atomic::AtomicBool,
}
struct Notifications {
    handle: HANDLE,
    context: Arc<NotificationContext>,
}
// SAFETY: The registration can be cancelled on a non-callback thread. The shared context has stable
// storage and only atomic fields.
unsafe impl Send for Notifications {}
impl Notifications {
    fn new() -> Result<Self> {
        let context = Arc::new(NotificationContext {
            luids: std::array::from_fn(|_| std::sync::atomic::AtomicU64::new(0)),
            lost: std::sync::atomic::AtomicBool::new(false),
        });
        let mut handle = ptr::null_mut();
        // SAFETY: The callback borrows a stable Arc allocation. Drop drains callbacks before
        // release or retains a reference if Windows cannot cancel.
        let code = unsafe {
            NotifyIpInterfaceChange(
                AF_UNSPEC,
                Some(interface_changed),
                Arc::as_ptr(&context).cast(),
                0,
                &mut handle,
            )
        };
        if code != 0 {
            return Err(ApiError::io(
                "Watch TUN uplink",
                std::io::Error::from_raw_os_error(code as i32),
            ));
        }
        Ok(Self { handle, context })
    }
}
impl Drop for Notifications {
    fn drop(&mut self) {
        for luid in &self.context.luids {
            luid.store(0, std::sync::atomic::Ordering::Release);
        }
        // SAFETY: This handle belongs to this registration and teardown never runs inside its
        // callback.
        if unsafe { CancelMibChangeNotify2(self.handle) } != 0 {
            // Callbacks may still arrive. Keep the now-inert context alive.
            std::mem::forget(Arc::clone(&self.context));
            crate::diagnostics::error!(
                "TUN uplink watch could not be canceled; its inert context was retained."
            );
        }
    }
}
unsafe extern "system" fn interface_changed(
    context: *const c_void,
    row: *const MIB_IPINTERFACE_ROW,
    _kind: MIB_NOTIFICATION_TYPE,
) {
    if context.is_null() || row.is_null() {
        return;
    }
    // SAFETY: The registration keeps the context alive through cancellation.
    // Windows supplies the interface LUID for the duration of this callback.
    let (context, luid) = unsafe {
        (
            &*context.cast::<NotificationContext>(),
            (*row).InterfaceLuid,
        )
    };
    let key = luid_id(luid);
    if key == 0
        || !context
            .luids
            .iter()
            .any(|v| v.load(std::sync::atomic::Ordering::Acquire) == key)
    {
        return;
    }
    if !Interface::Luid(luid)
        .link()
        .is_ok_and(|link| link.OperStatus == 1)
    {
        context
            .lost
            .store(true, std::sync::atomic::Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(name: &str) -> Vec<Link> {
        vec![Link {
            id: "identity".into(),
            name: name.into(),
            index: 5,
            mtu: 1500,
            network_id: "network".into(),
            dns_suffix: String::new(),
            metrics: [25, 25],
            ip_mtu: [1500, 1500],
            addresses: BTreeSet::from(["192.0.2.2/24".into()]),
            dns: BTreeSet::new(),
            defaults: BTreeSet::from(["192.0.2.1/10".into()]),
        }]
    }
    fn monitor() -> Monitor {
        Monitor {
            bindings: vec![Binding {
                tag: "tun".into(),
                fixed: None,
            }],
            applied: sample("Wi-Fi"),
            ..Default::default()
        }
    }
    #[test]
    fn a_default_route_change_during_startup_is_not_acknowledged_as_applied() {
        let mut m = monitor();
        let now = Instant::now();
        let ethernet = sample("Ethernet");
        assert_eq!(
            m.observe(Ok(ethernet.clone()), now).unwrap(),
            Change::Status
        );
        assert_eq!(
            m.observe(Ok(ethernet.clone()), now + SETTLE).unwrap(),
            Change::Reconnect
        );
        let config =
            json!({"inbounds":[{"tag":"tun","settings":{"autoOutboundsInterface":"auto"}}]});
        assert_eq!(
            m.configuration(&config).unwrap()["inbounds"][0]["settings"]["autoOutboundsInterface"],
            "Ethernet"
        );

        let prepared = PreparedUplinks(vec![(m.bindings[0].clone(), ethernet[0].clone())]);
        m.activated(prepared);
        assert_eq!(m.snapshot()["uplinks"][0]["name"], "Ethernet");
        let newer = sample("USB Ethernet");
        assert_eq!(
            m.observe(Ok(newer.clone()), now + SETTLE).unwrap(),
            Change::Status
        );
        assert_eq!(
            m.observe(Ok(newer), now + SETTLE * 2).unwrap(),
            Change::Reconnect
        );
    }
    #[test]
    fn offline_then_same_network_still_reconnects_after_settling() {
        let mut m = monitor();
        let now = Instant::now();
        assert_eq!(
            m.observe(Err(unavailable_uplink("Offline")), now).unwrap(),
            Change::Status
        );
        assert_eq!(m.snapshot()["state"], "waiting");
        assert_eq!(
            m.observe(Ok(sample("Wi-Fi")), now + INTERVAL).unwrap(),
            Change::Status
        );
        assert_eq!(
            m.observe(Ok(sample("Wi-Fi")), now + INTERVAL + SETTLE)
                .unwrap(),
            Change::Reconnect
        );
        m.committed(sample("Wi-Fi"));
        assert_eq!(
            m.observe(Ok(sample("Wi-Fi")), now + INTERVAL + SETTLE * 2)
                .unwrap(),
            Change::None
        );
    }
    #[test]
    fn wake_requires_fresh_settling_even_when_windows_returns_the_same_uplink() {
        let mut m = monitor();
        let old_link = sample("Wi-Fi");
        let before = Instant::now();
        assert_eq!(
            m.observe(Ok(old_link.clone()), before).unwrap(),
            Change::None
        );

        m.system_resumed();
        m.observe(Ok(old_link.clone()), before).unwrap();
        // A second wake invalidates the previous readiness observation.
        m.system_resumed();
        let wake = before + SETTLE;
        assert_eq!(
            m.observe(Ok(old_link.clone()), wake).unwrap(),
            Change::Status
        );
        assert_eq!(
            m.observe(Ok(old_link.clone()), wake + SETTLE).unwrap(),
            Change::Reconnect
        );
        m.committed(old_link.clone());
        assert_eq!(
            m.observe(Ok(old_link), wake + SETTLE).unwrap(),
            Change::None
        );
    }
    #[test]
    fn dhcp_gateway_dns_mtu_and_interface_changes_trigger_one_debounced_restart() {
        for property in [
            "address", "gateway", "dns", "mtu", "ip_mtu", "index", "name", "id",
        ] {
            let mut m = monitor();
            let mut next = sample("Wi-Fi");
            let l = &mut next[0];
            match property {
                "address" => {
                    l.addresses.insert("198.51.100.4/24".into());
                }
                "gateway" => {
                    l.defaults.insert("198.51.100.1/20".into());
                }
                "dns" => {
                    l.dns.insert("198.51.100.53".into());
                }
                "mtu" => l.mtu = 1400,
                "ip_mtu" => l.ip_mtu[0] = 1400,
                "index" => l.index = 7,
                "name" => l.name = "New name".into(),
                _ => l.id = "new adapter".into(),
            }
            let now = Instant::now();
            assert_eq!(
                m.observe(Ok(next.clone()), now).unwrap(),
                Change::Status,
                "{property}"
            );
            assert_eq!(
                m.observe(Ok(next.clone()), now + SETTLE).unwrap(),
                Change::Reconnect,
                "{property}"
            );
            m.committed(next.clone());
            assert_eq!(m.observe(Ok(next), now + SETTLE * 2).unwrap(), Change::None);
        }
    }
    #[test]
    fn flapping_restarts_settle_timer_and_manual_stop_cancels_recovery() {
        let mut m = monitor();
        let now = Instant::now();
        m.observe(Ok(sample("B")), now).unwrap();
        assert_eq!(
            m.observe(Ok(sample("C")), now + SETTLE).unwrap(),
            Change::Status
        );
        assert_eq!(
            m.observe(Ok(sample("C")), now + SETTLE + Duration::from_millis(1))
                .unwrap(),
            Change::None
        );
        m.cancel();
        assert!(!m.active());
        assert_eq!(m.snapshot()["state"], "inactive");
    }
    #[test]
    fn ownership_errors_are_reported_without_a_second_retry_scheduler() {
        let mut m = monitor();
        assert_eq!(
            m.observe(
                Err(ApiError::new("ICS_CONFLICT", "external change")),
                Instant::now()
            )
            .unwrap_err()
            .code,
            "ICS_CONFLICT"
        );
    }
}
