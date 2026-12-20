//! Borrow Windows adapter lists and table rows only for the lifetime of their snapshots.
use super::*;

// Resolve identity at the time of each query. A recycled index must never
// substitute for a LUID held across adapter changes.
#[derive(Clone, Copy)]
pub(super) enum Interface {
    Index(u32),
    Luid(NET_LUID_LH),
}

pub(super) fn interface_error(action: &str, code: u32) -> ApiError {
    ApiError::io(action, std::io::Error::from_raw_os_error(code as i32))
}

pub(super) fn alias_luid(name: &str) -> std::result::Result<NET_LUID_LH, u32> {
    let mut luid = NET_LUID_LH::default();
    // SAFETY: The terminated alias outlives the call and luid is a writable output.
    match unsafe { ConvertInterfaceAliasToLuid(native::wide(name).as_ptr(), &mut luid) } {
        0 => Ok(luid),
        code => Err(code),
    }
}

impl Interface {
    pub fn link(self) -> std::result::Result<MIB_IF_ROW2, u32> {
        let mut row = MIB_IF_ROW2::default();
        match self {
            Self::Index(index) => row.InterfaceIndex = index,
            Self::Luid(luid) => row.InterfaceLuid = luid,
        }
        // SAFETY: The key is initialized and Windows fills the exclusive row synchronously.
        match unsafe { GetIfEntry2(&mut row) } {
            0 => Ok(row),
            code => Err(code),
        }
    }

    pub fn ip(self, family: u16) -> std::result::Result<MIB_IPINTERFACE_ROW, u32> {
        let mut row = MIB_IPINTERFACE_ROW {
            Family: family,
            ..Default::default()
        };
        match self {
            Self::Index(index) => row.InterfaceIndex = index,
            Self::Luid(luid) => row.InterfaceLuid = luid,
        }
        // SAFETY: The family and interface key select the row. Windows only borrows it for this lookup.
        match unsafe { GetIpInterfaceEntry(&mut row) } {
            0 => Ok(row),
            code => Err(code),
        }
    }
}

pub(super) fn luid_id(luid: NET_LUID_LH) -> u64 {
    // SAFETY: Value is the full 64-bit integer representation of either LUID union view.
    unsafe { luid.Value }
}

pub(super) struct Adapters(Vec<u64>);

impl Adapters {
    pub fn read(skip: u32) -> Result<Self> {
        let mut bytes = 16 * 1024u32;
        loop {
            if !(1..=4 * 1024 * 1024).contains(&bytes) {
                return Err(invalid("Adapter inventory exceeded its limit."));
            }
            let capacity = bytes;
            let mut buffer = vec![0u64; (capacity as usize).div_ceil(8)];
            // SAFETY: Rounding up to whole u64s provides the required alignment
            // and byte capacity. No resize can invalidate the linked rows.
            let code = unsafe {
                GetAdaptersAddresses(
                    AF_UNSPEC as u32,
                    GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | skip,
                    ptr::null(),
                    buffer.as_mut_ptr().cast(),
                    &mut bytes,
                )
            };
            match code {
                ERROR_BUFFER_OVERFLOW if bytes > capacity => continue,
                0 => return Ok(Self(buffer)),
                _ => {
                    return Err(ApiError::io(
                        "Read network adapters",
                        std::io::Error::from_raw_os_error(code as i32),
                    ))
                }
            }
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = AdapterView<'_>> {
        let mut next = self.0.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        std::iter::from_fn(move || {
            // SAFETY: Windows links rows within this immutable allocation on success.
            // The view borrows self, so no row can outlive the allocation.
            let row = unsafe { next.as_ref()? };
            next = row.Next;
            Some(AdapterView(row))
        })
    }
}

pub(super) struct AdapterView<'a>(&'a IP_ADAPTER_ADDRESSES_LH);

impl AdapterView<'_> {
    pub fn row(&self) -> &IP_ADAPTER_ADDRESSES_LH {
        self.0
    }

    pub fn index(&self) -> u32 {
        // SAFETY: GetAdaptersAddresses populates the Length/IfIndex union view.
        unsafe { self.0.Anonymous1.Anonymous.IfIndex }
    }

    pub fn suffix(&self) -> String {
        // SAFETY: The snapshot owns this optional terminated UTF-16 string.
        unsafe { native::read_wide(self.0.DnsSuffix, 4096) }
    }

    pub fn dns(&self) -> impl Iterator<Item = Option<IpAddr>> + '_ {
        let mut next = self.0.FirstDnsServerAddress;
        std::iter::from_fn(move || {
            // SAFETY: The borrowed snapshot owns each DNS entry and its socket address.
            unsafe {
                let entry = next.as_ref()?;
                next = entry.Next;
                Some(socket_ip(entry.Address))
            }
        })
    }

    pub fn preferred(&self) -> impl Iterator<Item = Prefix> + '_ {
        let mut next = self.0.FirstUnicastAddress;
        std::iter::from_fn(move || loop {
            // SAFETY: The borrowed snapshot owns all unicast rows and socket addresses.
            unsafe {
                let entry = next.as_ref()?;
                next = entry.Next;
                if entry.DadState == IpDadStatePreferred {
                    if let Some(ip) = socket_ip(entry.Address) {
                        return Some((ip, entry.OnLinkPrefixLength));
                    }
                }
            }
        })
    }
}

/// # Safety
/// A non-null address with a positive length must point to a live Winsock
/// buffer containing at least that many readable bytes.
pub(super) unsafe fn socket_ip(address: SOCKET_ADDRESS) -> Option<IpAddr> {
    let len = usize::try_from(address.iSockaddrLength).ok()?;
    let ptr = address.lpSockaddr;
    if ptr.is_null() || len < size_of::<u16>() {
        return None;
    }
    // SAFETY: Both layouts begin with a u16 family. Check the length before
    // loading each matching payload, without assuming alignment of the buffer.
    unsafe {
        match ptr.cast::<u16>().read_unaligned() {
            AF_INET if len >= size_of::<SOCKADDR_IN>() => {
                let row = ptr.cast::<SOCKADDR_IN>().read_unaligned();
                Some(Ipv4Addr::from(row.sin_addr.S_un.S_addr.to_ne_bytes()).into())
            }
            AF_INET6 if len >= size_of::<SOCKADDR_IN6>() => {
                let row = ptr.cast::<SOCKADDR_IN6>().read_unaligned();
                Some(Ipv6Addr::from(row.sin6_addr.u.Byte).into())
            }
            _ => None,
        }
    }
}

#[test]
fn socket_addresses_require_the_full_selected_family() {
    for (ip, len) in [
        (IpAddr::V4(Ipv4Addr::LOCALHOST), size_of::<SOCKADDR_IN>()),
        (IpAddr::V6(Ipv6Addr::LOCALHOST), size_of::<SOCKADDR_IN6>()),
    ] {
        let mut storage = socket_address(ip);
        let ptr = (&raw mut storage).cast();
        let len = i32::try_from(len).unwrap();
        let decode = |reported| {
            let address = SOCKET_ADDRESS {
                lpSockaddr: ptr,
                iSockaddrLength: reported,
            };
            // SAFETY: The selected member of storage remains initialized and
            // live for every call. No length exceeds that member's size.
            unsafe { socket_ip(address) }
        };
        for reported in [-1, 0, 1, len - 1] {
            assert_eq!(decode(reported), None);
        }
        assert_eq!(decode(len), Some(ip));
    }
}

impl native::MibTable<MIB_IPFORWARD_TABLE2> {
    pub(super) fn routes(family: u16) -> std::result::Result<Self, u32> {
        let mut table = ptr::null_mut();
        // SAFETY: Windows writes a newly allocated table on success. Transfer
        // ownership immediately and never adopt a failed query's output.
        unsafe {
            let code = GetIpForwardTable2(family, &mut table);
            if code != 0 {
                return Err(code);
            }
            Self::from_raw(table).ok_or(ERROR_NOT_FOUND)
        }
    }

    pub(super) fn rows(&self) -> &[MIB_IPFORWARD_ROW2] {
        let table = self.as_ptr();
        // SAFETY: The live allocation has NumEntries rows. Use a raw field
        // address so the nominal one-element array does not restrict the tail.
        unsafe {
            std::slice::from_raw_parts(
                ptr::addr_of!((*table).Table).cast(),
                (*table).NumEntries as usize,
            )
        }
    }
}

impl native::MibTable<MIB_UNICASTIPADDRESS_TABLE> {
    pub(super) fn addresses(family: u16) -> std::result::Result<Self, u32> {
        let mut table = ptr::null_mut();
        // SAFETY: Success transfers a unique IP Helper allocation into the guard.
        unsafe {
            let code = GetUnicastIpAddressTable(family, &mut table);
            if code != 0 {
                return Err(code);
            }
            Self::from_raw(table).ok_or(ERROR_NOT_FOUND)
        }
    }

    pub(super) fn rows(&self) -> &[MIB_UNICASTIPADDRESS_ROW] {
        let table = self.as_ptr();
        // SAFETY: Borrow the initialized variable-length tail only for the
        // guard lifetime, without treating the first row as the entire table.
        unsafe {
            std::slice::from_raw_parts(
                ptr::addr_of!((*table).Table).cast(),
                (*table).NumEntries as usize,
            )
        }
    }
}
