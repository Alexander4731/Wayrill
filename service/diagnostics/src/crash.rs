use super::{log, LOGGER};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub const CRASH_FOLDER: &str = "Crashes";
const KEEP: usize = 8;

pub(super) fn prepare(directory: &Path) -> io::Result<PathBuf> {
    let path = directory.join(CRASH_FOLDER);
    match fs::create_dir(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    if !fs::symlink_metadata(&path)?.is_dir() {
        return Err(io::Error::other("Invalid crash report directory"));
    }
    Ok(path)
}

/// Bypass the normal log queue on the failing thread or the child's stderr
/// reader. The details are fixed diagnostic fields, never a runtime snapshot.
pub fn save_crash(component: &str, details: Value, trace: &str) {
    let Some(logger) = LOGGER.get() else { return };
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let header = json!({
        "timeMs":time.as_millis() as u64, "version":env!("CARGO_PKG_VERSION"),
        "source":logger.stem, "pid":std::process::id(), "component":component,
        "details":details,
    });
    let name = format!(
        "{}-{}-{}.txt",
        logger.stem,
        time.as_nanos(),
        std::process::id()
    );
    match write_report(&logger.directory, &logger.stem, &name, &header, trace) {
        Ok(()) => log(
            "crash",
            "error",
            &format!("{component} crash report saved in {CRASH_FOLDER}/{name}"),
        ),
        Err(e) => log(
            "crash",
            "error",
            &format!("Cannot save {component} crash report: {e}"),
        ),
    }
}

fn write_report(
    directory: &Path,
    stem: &str,
    name: &str,
    header: &Value,
    trace: &str,
) -> io::Result<()> {
    let folder = prepare(directory)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(folder.join(name))?;
    writeln!(file, "{header:#}\n\n{trace}")?;
    drop(file);
    // The service and ICS keeper share a directory. Rotate only files created
    // by this writer, preserving unrelated files and the other writer's history.
    let prefix = format!("{stem}-");
    let mut reports = Vec::new();
    for entry in fs::read_dir(&folder)?.flatten() {
        let name = entry.file_name();
        let Some((stamp, pid)) = name
            .to_str()
            .and_then(|s| s.strip_prefix(&prefix))
            .and_then(|s| s.strip_suffix(".txt"))
            .and_then(|s| s.split_once('-'))
        else {
            continue;
        };
        if let (Ok(id), Ok(_)) = (stamp.parse::<u128>(), pid.parse::<u32>()) {
            reports.push((id, entry.path()));
        }
    }
    reports.sort_unstable();
    for (_, path) in reports.into_iter().rev().skip(KEEP) {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_rotation_preserves_other_sources_and_unrelated_files() {
        let folder = std::env::temp_dir().join(format!(
            "wayrill-report-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&folder).unwrap();
        let reports = prepare(&folder).unwrap();
        fs::write(reports.join("service-notes.txt"), "keep").unwrap();
        write_report(&folder, "sharing", "sharing-1-4.txt", &json!({}), "other").unwrap();
        for i in 1..=KEEP + 3 {
            write_report(
                &folder,
                "service",
                &format!("service-{i}-5.txt"),
                &json!({}),
                "report",
            )
            .unwrap();
        }
        assert_eq!(fs::read_dir(&reports).unwrap().count(), KEEP + 2);
        assert!(!reports.join("service-3-5.txt").exists());
        assert!(reports.join("service-4-5.txt").exists());
        assert!(reports.join("service-notes.txt").exists());
        assert!(reports.join("sharing-1-4.txt").exists());
        fs::remove_dir_all(folder).unwrap();
    }
}
