//! Active forwarding on the confirmed ICS uplink. Windows manages IPv4 with
//! the sharing roles. IPv6 needs a separate, journalled lease.
use super::guid_luid;
use serde::{Deserialize, Serialize};
use wayrill_protocol::{ApiError, Result};
use windows_sys::Win32::{
    Foundation::ERROR_NOT_FOUND,
    NetworkManagement::IpHelper::{GetIpInterfaceEntry, SetIpInterfaceEntry, MIB_IPINTERFACE_ROW},
    Networking::WinSock::{AF_INET, AF_INET6},
};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct HostCapture {
    pub resume_ipv4: bool,
    pub ipv6: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Captured,
    Disabling,
    Active,
    Restoring,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Lease {
    pub original: bool,
    pub phase: Phase,
}
impl Lease {
    pub(super) fn capture(id: &str) -> Result<Option<Self>> {
        Ok(read(id)?.map(|original| Self {
            original,
            phase: Phase::Captured,
        }))
    }
    pub(super) fn check_restore(&self, observed: bool) -> Result<()> {
        // An already restored value is harmless. Accept both sides of a durable
        // pending operation, but never adopt a new value during active capture.
        if self.phase == Phase::Active && observed && !self.original {
            return Err(ApiError::new(
                "TUN_FORWARDING_CONFLICT",
                "IPv6 forwarding on the ICS uplink changed while TUN was running. Its newer setting was preserved; inspect sharing recovery before retrying.",
            ));
        }
        Ok(())
    }
}

fn row(id: &str, family: u16) -> Result<Option<MIB_IPINTERFACE_ROW>> {
    let mut row = MIB_IPINTERFACE_ROW {
        Family: family,
        InterfaceLuid: guid_luid(id)?,
        ..Default::default()
    };
    let code = unsafe { GetIpInterfaceEntry(&mut row) };
    if code == ERROR_NOT_FOUND {
        return Ok(None); // Never configure a missing IP family implicitly.
    }
    if code != 0 {
        return Err(ApiError::io(
            "Read ICS uplink forwarding",
            std::io::Error::from_raw_os_error(code as i32),
        ));
    }
    Ok(Some(row))
}
pub(super) fn read(id: &str) -> Result<Option<bool>> {
    Ok(row(id, AF_INET6)?.map(|r| r.ForwardingEnabled != 0))
}
pub(super) fn required(id: &str) -> Result<bool> {
    read(id)?.ok_or_else(|| {
        ApiError::new(
            "TUN_FORWARDING_ADAPTER",
            "The recorded ICS uplink IPv6 interface is unavailable. Restore it or keep the current sharing settings; Wayrill did not enable IPv6 or alter another adapter.",
        )
    })
}
pub(super) fn set(id: &str, forwarding: bool) -> Result<()> {
    set_active(id, AF_INET6, forwarding)
}

pub(super) fn ipv4_enabled(id: &str) -> Result<bool> {
    Ok(row(id, AF_INET)?.is_some_and(|r| r.ForwardingEnabled != 0))
}

// Never turn on native IPv4 forwarding here. Only handing the public role
// back to Windows on explicit Stop may do that.
pub(super) fn suspend_ipv4(id: &str) -> Result<()> {
    set_active(id, AF_INET, false)
}

fn set_active(id: &str, family: u16, forwarding: bool) -> Result<()> {
    let mut current = row(id, family)?.ok_or_else(|| {
        ApiError::new(
            "TUN_FORWARDING_ADAPTER",
            "The recorded ICS uplink interface is unavailable.",
        )
    })?;
    if (current.ForwardingEnabled != 0) != forwarding {
        // Read-modify-write the current row; preserve MTU, metrics, discovery,
        // weak-host flags and all other configurable fields. No persistent store.
        current.ForwardingEnabled = u8::from(forwarding);
        if family == AF_INET {
            // Required by SetIpInterfaceEntry even if Get returned a prefix.
            current.SitePrefixLength = 0;
        }
        let code = unsafe { SetIpInterfaceEntry(&mut current) };
        if code != 0 {
            return Err(ApiError::io(
                "Set ICS uplink forwarding",
                std::io::Error::from_raw_os_error(code as i32),
            ));
        }
    }
    if row(id, family)?.is_none_or(|r| (r.ForwardingEnabled != 0) != forwarding) {
        return Err(ApiError::new(
            "TUN_FORWARDING_VERIFY",
            "Windows did not retain the requested ICS uplink forwarding setting. Its recovery record was retained.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_accepts_only_owned_or_already_restored_active_values() {
        for original in [false, true] {
            let lease = Lease {
                original,
                phase: Phase::Active,
            };
            assert!(lease.check_restore(false).is_ok());
            assert_eq!(lease.check_restore(true).is_ok(), original);
        }
    }

    #[test]
    fn crash_at_either_side_of_a_durable_mutation_retains_the_original_value() {
        for original in [false, true] {
            for phase in [Phase::Captured, Phase::Disabling, Phase::Restoring] {
                let lease = Lease { original, phase };
                let restored: Lease =
                    serde_json::from_slice(&serde_json::to_vec(&lease).unwrap()).unwrap();
                for observed in [false, true] {
                    assert!(restored.check_restore(observed).is_ok());
                    assert_eq!(restored.original, original);
                }
            }
        }
    }

    #[test]
    fn journal_rejects_unknown_phases_and_injected_adapter_or_family_fields() {
        for bad in [
            r#"{"original":true,"phase":"unknown"}"#,
            r#"{"original":true,"phase":"active","adapter":"other"}"#,
            r#"{"original":true,"phase":"active","family":2}"#,
            r#"{"original":"true","phase":"active"}"#,
        ] {
            assert!(serde_json::from_str::<Lease>(bad).is_err());
        }
    }
}
