//! Core failures must survive even when the routine logs have rotated away.
use super::{job_memory, process_counters};
use crate::native::Handle;
use serde_json::{json, Value};
use std::collections::VecDeque;
use windows_sys::Win32::System::ProcessStatus::{K32GetPerformanceInfo, PERFORMANCE_INFORMATION};

pub(crate) fn performance() -> Option<PERFORMANCE_INFORMATION> {
    let mut counters = PERFORMANCE_INFORMATION::default();
    // SAFETY: the API writes into a local structure with the specified size.
    (unsafe {
        K32GetPerformanceInfo(
            &mut counters,
            std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32,
        )
    } != 0)
        .then_some(counters)
}

pub(super) fn system_memory() -> Option<Value> {
    let p = performance()?;
    Some(json!({
        "physicalBytes":p.PhysicalTotal * p.PageSize,
        "availableBytes":p.PhysicalAvailable * p.PageSize,
        "commitBytes":p.CommitTotal * p.PageSize,
        "commitLimitBytes":p.CommitLimit * p.PageSize
    }))
}

// Go can print hundreds of thousands of lines. Keep the cause, failing
// goroutine and final runtime stack. Do not enqueue the dump as UI events.
const HEAD: usize = 256 * 1024;
const TAIL: usize = 64 * 1024;

#[derive(Default)]
pub(crate) struct FatalTrace {
    head: String,
    tail: VecDeque<u8>,
    omitted: usize,
    system: Option<Value>,
}

impl FatalTrace {
    /// Only called on Xray stderr, never on stdout or a helper's private reply.
    pub fn consume(&mut self, line: &str) -> bool {
        if self.head.is_empty() {
            if !line.starts_with("fatal error: ")
                && !line.starts_with("panic: ")
                && !line.starts_with("runtime: VirtualAlloc ")
                && !line.starts_with("runtime: out of memory")
                && !line.starts_with("unexpected fault address ")
            {
                return false;
            }
            self.system = system_memory();
        }
        let mut line = wayrill_diagnostics::sanitize(line.trim_end());
        line.push('\n');
        if self.tail.is_empty() && self.head.len() + line.len() <= HEAD {
            self.head.push_str(&line);
        } else {
            self.tail.extend(line.bytes());
            let excess = self.tail.len().saturating_sub(TAIL);
            self.tail.drain(..excess);
            self.omitted += excess;
        }
        true
    }

    fn into_text(mut self) -> String {
        if self.omitted > 0 {
            self.head
                .push_str(&format!("\n[{} bytes omitted]\n\n", self.omitted));
        }
        self.head
            .push_str(&String::from_utf8_lossy(self.tail.make_contiguous()));
        self.head
    }

    pub fn finish(
        mut self,
        component: &str,
        pid: u32,
        job: &Handle,
        exit: Option<u32>,
        started: bool,
        soft_limit: Option<usize>,
    ) {
        // A normal Stop terminates the job with code 0. Ordinary configuration
        // rejection before readiness is reported by the caller, not a crash.
        if self.head.is_empty() && !exit.is_some_and(|code| code != 0 && (started || code != 23)) {
            return;
        }
        let details = json!({
            "pid":pid, "exitCode":exit, "started":started, "goMemoryLimitBytes":soft_limit,
            "job":job_memory(job), "system":self.system.take().or_else(system_memory),
            "supervisor":process_counters("supervisor", std::process::id()),
        });
        wayrill_diagnostics::save_crash(component, details, &self.into_text());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_go_dump_keeps_the_cause_and_final_stack_outside_regular_logs() {
        let mut trace = FatalTrace::default();
        assert!(!trace.consume("[Info] proxy: panic: remote data"));
        assert!(!trace.consume("runtime: warning: test"));
        assert!(trace.consume("runtime: VirtualAlloc of 16384 bytes failed with errno=1455"));
        assert!(trace.consume("fatal error: out of memory"));
        let frame = "runtime/asm_amd64.s:531 ".repeat(120);
        for _ in 0..300 {
            assert!(trace.consume(&frame));
        }
        assert!(trace.consume("runtime stack: runtime.sysUsedOS token=private-value"));
        let text = trace.into_text();
        assert!(text.starts_with("runtime: VirtualAlloc"));
        assert!(text.contains("fatal error: out of memory"));
        assert!(text.contains("bytes omitted"));
        assert!(text.contains("runtime.sysUsedOS"));
        assert!(!text.contains("private-value"));
        assert!(text.len() <= HEAD + TAIL + 100);
    }
}
