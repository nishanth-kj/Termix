//! Metrics come from the local OS or from command output the caller collected.
//! Nothing in this crate synthesizes a CPU percentage.

use serde::{Deserialize, Serialize};
use sysinfo::{CpuRefreshKind, Disks, MemoryRefreshKind, ProcessRefreshKind, RefreshKind, System};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sample {
    pub source: String,
    pub cpu_percent: Option<f64>,
    pub memory_total_bytes: Option<u64>,
    pub memory_used_bytes: Option<u64>,
    pub uptime_seconds: Option<u64>,
    pub disks: Vec<Disk>,
    pub processes: Vec<ProcessInfo>,
    /// Bytes per second over the sampling interval, loopback excluded.
    #[serde(default)]
    pub network: Option<NetworkRate>,
    /// 1, 5, and 15 minute load averages.
    #[serde(default)]
    pub load_average: Option<[f64; 3]>,
    #[serde(default)]
    pub system: Option<SystemInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NetworkRate {
    pub rx_bytes_per_sec: f64,
    pub tx_bytes_per_sec: f64,
    pub rx_total_bytes: u64,
    pub tx_total_bytes: u64,
}

/// What the machine says about itself. Any field the host did not report is `None`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SystemInfo {
    pub hostname: Option<String>,
    pub os: Option<String>,
    pub kernel: Option<String>,
    pub arch: Option<String>,
    pub cpu_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Disk {
    pub filesystem: String,
    pub mount: String,
    pub total_kib: u64,
    pub used_kib: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcStat {
    pub user: u64,
    pub nice: u64,
    pub system: u64,
    pub idle: u64,
    pub iowait: u64,
    pub irq: u64,
    pub softirq: u64,
    pub steal: u64,
}

impl ProcStat {
    pub fn total(self) -> u64 {
        self.user
            + self.nice
            + self.system
            + self.idle
            + self.iowait
            + self.irq
            + self.softirq
            + self.steal
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("could not parse {0}")]
    Invalid(&'static str),
}

pub fn parse_proc_stat(text: &str) -> Result<ProcStat, ParseError> {
    let line = text
        .lines()
        .find(|line| line.starts_with("cpu "))
        .ok_or(ParseError::Invalid("/proc/stat"))?;
    let nums: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .filter_map(|part| part.parse().ok())
        .collect();
    if nums.len() < 8 {
        return Err(ParseError::Invalid("/proc/stat"));
    }
    Ok(ProcStat {
        user: nums[0],
        nice: nums[1],
        system: nums[2],
        idle: nums[3],
        iowait: nums[4],
        irq: nums[5],
        softirq: nums[6],
        steal: nums[7],
    })
}

pub fn cpu_percent(prev: ProcStat, next: ProcStat) -> Option<f64> {
    let total = next.total().saturating_sub(prev.total());
    if total == 0 {
        return None;
    }
    let idle = next.idle.saturating_sub(prev.idle) + next.iowait.saturating_sub(prev.iowait);
    let busy = total.saturating_sub(idle);
    Some((busy as f64) * 100.0 / (total as f64))
}

pub fn parse_meminfo(text: &str) -> Result<(u64, u64), ParseError> {
    let mut total = None;
    let mut available = None;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total = Some(kib_field(rest)? * 1024);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            available = Some(kib_field(rest)? * 1024);
        }
    }
    let total = total.ok_or(ParseError::Invalid("MemTotal"))?;
    let available = available.ok_or(ParseError::Invalid("MemAvailable"))?;
    Ok((total, total.saturating_sub(available)))
}

fn kib_field(rest: &str) -> Result<u64, ParseError> {
    rest.split_whitespace()
        .next()
        .and_then(|n| n.parse().ok())
        .ok_or(ParseError::Invalid("meminfo field"))
}

pub fn parse_uptime(text: &str) -> Result<u64, ParseError> {
    let seconds = text
        .split_whitespace()
        .next()
        .ok_or(ParseError::Invalid("/proc/uptime"))?;
    let value: f64 = seconds
        .parse()
        .map_err(|_| ParseError::Invalid("/proc/uptime"))?;
    Ok(value as u64)
}

/// Parses `df -P` output. The first line is the header.
pub fn parse_df_p(text: &str) -> Result<Vec<Disk>, ParseError> {
    let mut disks = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if index == 0 || line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 6 {
            return Err(ParseError::Invalid("df"));
        }
        disks.push(Disk {
            filesystem: parts[0].to_string(),
            total_kib: parts[1].parse().map_err(|_| ParseError::Invalid("df"))?,
            used_kib: parts[2].parse().map_err(|_| ParseError::Invalid("df"))?,
            mount: parts[5].to_string(),
        });
    }
    Ok(disks)
}

pub fn sample_linux_text(
    stat_prev: &str,
    stat_next: &str,
    meminfo: &str,
    uptime: &str,
    df: &str,
) -> Result<Sample, ParseError> {
    let cpu = cpu_percent(parse_proc_stat(stat_prev)?, parse_proc_stat(stat_next)?);
    let (memory_total_bytes, memory_used_bytes) = parse_meminfo(meminfo)?;
    Ok(Sample {
        source: "ssh:/proc".into(),
        cpu_percent: cpu,
        memory_total_bytes: Some(memory_total_bytes),
        memory_used_bytes: Some(memory_used_bytes),
        uptime_seconds: Some(parse_uptime(uptime)?),
        disks: parse_df_p(df)?,
        processes: Vec::new(),
        network: None,
        load_average: None,
        system: None,
    })
}

/// Totals from `/proc/net/dev`, loopback excluded: (received, sent) bytes.
pub fn parse_net_dev(text: &str) -> Option<(u64, u64)> {
    let mut found = false;
    let (mut rx, mut tx) = (0u64, 0u64);
    for line in text.lines() {
        let Some((name, counters)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim();
        if name.is_empty() || name.contains(' ') || name.contains('|') {
            continue;
        }
        let fields: Vec<u64> = counters
            .split_whitespace()
            .filter_map(|n| n.parse().ok())
            .collect();
        if fields.len() < 9 {
            continue;
        }
        found = true;
        if name == "lo" {
            continue;
        }
        rx = rx.saturating_add(fields[0]);
        tx = tx.saturating_add(fields[8]);
    }
    found.then_some((rx, tx))
}

/// Each network section is a `/proc/uptime` line, used as the clock, then `/proc/net/dev`.
pub fn network_rate(prev: &str, next: &str) -> Option<NetworkRate> {
    let clock = |text: &str| -> Option<f64> { text.split_whitespace().next()?.parse().ok() };
    let (t0, t1) = (clock(prev)?, clock(next)?);
    let ((rx0, tx0), (rx1, tx1)) = (parse_net_dev(prev)?, parse_net_dev(next)?);
    let elapsed = t1 - t0;
    if elapsed <= 0.0 {
        return None;
    }
    Some(NetworkRate {
        rx_bytes_per_sec: rx1.saturating_sub(rx0) as f64 / elapsed,
        tx_bytes_per_sec: tx1.saturating_sub(tx0) as f64 / elapsed,
        rx_total_bytes: rx1,
        tx_total_bytes: tx1,
    })
}

pub fn parse_loadavg(text: &str) -> Option<[f64; 3]> {
    let mut parts = text.split_whitespace().map(|n| n.parse::<f64>().ok());
    Some([parts.next()??, parts.next()??, parts.next()??])
}

/// `key=value` lines. Empty values are reported as unknown.
pub fn parse_system_info(text: &str) -> SystemInfo {
    let mut info = SystemInfo::default();
    for line in text.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim().trim_matches('"').to_string();
        if value.is_empty() {
            continue;
        }
        match key.trim() {
            "host" => info.hostname = Some(value),
            "os" => info.os = Some(value),
            "kernel" => info.kernel = Some(value),
            "arch" => info.arch = Some(value),
            "cpus" => info.cpu_count = value.parse().ok(),
            _ => {}
        }
    }
    info
}

const SECTION: &str = "@@termix-section@@";

/// Run this on a Linux host, then pass its stdout to [`parse_remote_sample`].
/// `/proc/stat` is read twice because CPU usage is the change between readings,
/// and the network counters are read around the same interval. It runs under
/// `sh` so a login shell such as fish cannot change its meaning.
pub const REMOTE_SAMPLE_COMMAND: &str = "sh -c 'n=$(cat /proc/uptime /proc/net/dev 2>/dev/null); \
    cat /proc/stat && echo @@termix-section@@ && sleep 1 && \
    cat /proc/stat && echo @@termix-section@@ && \
    cat /proc/meminfo && echo @@termix-section@@ && \
    cat /proc/uptime && echo @@termix-section@@ && LC_ALL=C df -P -k 2>/dev/null; \
    echo @@termix-section@@; printf \"%s\\n\" \"$n\"; \
    echo @@termix-section@@; cat /proc/uptime /proc/net/dev 2>/dev/null; \
    echo @@termix-section@@; cat /proc/loadavg 2>/dev/null; \
    echo @@termix-section@@; echo host=$(hostname 2>/dev/null || cat /etc/hostname 2>/dev/null); \
    echo kernel=$(uname -sr 2>/dev/null); echo arch=$(uname -m 2>/dev/null); \
    echo cpus=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null); \
    echo os=$(. /etc/os-release 2>/dev/null; echo $PRETTY_NAME)'";

/// Accepts the current nine-section output and the older five-section form.
/// The extra sections are optional: a value the host did not report stays `None`.
pub fn parse_remote_sample(output: &str) -> Option<Result<Sample, ParseError>> {
    let sections: Vec<&str> = output.split(SECTION).map(str::trim_start).collect();
    match sections.as_slice() {
        [stat_prev, stat_next, meminfo, uptime, df] => {
            Some(sample_linux_text(stat_prev, stat_next, meminfo, uptime, df))
        }
        [stat_prev, stat_next, meminfo, uptime, df, net_prev, net_next, loadavg, info] => Some(
            sample_linux_text(stat_prev, stat_next, meminfo, uptime, df).map(|mut sample| {
                sample.network = network_rate(net_prev, net_next);
                sample.load_average = parse_loadavg(loadavg);
                let system = parse_system_info(info);
                sample.system = (system != SystemInfo::default()).then_some(system);
                sample
            }),
        ),
        _ => None,
    }
}

/// Reads this machine through sysinfo. CPU usage needs two refreshes; the first
/// call can return `cpu_percent: None` because the kernel has no delta yet.
pub fn sample_local() -> Result<Sample, String> {
    let kind = RefreshKind::nothing()
        .with_cpu(CpuRefreshKind::everything())
        .with_memory(MemoryRefreshKind::everything())
        .with_processes(ProcessRefreshKind::everything());
    let mut system = System::new_with_specifics(kind).map_err(|error| error.to_string())?;
    system.refresh_cpu_usage();
    std::thread::sleep(std::time::Duration::from_millis(200));
    system.refresh_cpu_usage();
    system.refresh_memory();
    system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut processes: Vec<ProcessInfo> = system
        .processes()
        .iter()
        .map(|(pid, process)| ProcessInfo {
            pid: pid.as_u32(),
            name: process.name().to_string_lossy().to_string(),
            memory_bytes: process.memory(),
        })
        .collect();
    processes.sort_by_key(|process| std::cmp::Reverse(process.memory_bytes));
    processes.truncate(12);
    let disks = Disks::new_with_refreshed_list()
        .map_err(|error| error.to_string())?
        .iter()
        .map(|disk| Disk {
            filesystem: disk.name().to_string_lossy().to_string(),
            mount: disk.mount_point().to_string_lossy().to_string(),
            total_kib: disk.total_space() / 1024,
            used_kib: disk.total_space().saturating_sub(disk.available_space()) / 1024,
        })
        .collect();
    // These extras are optional: a host that cannot report one shows it as unknown.
    let network = sysinfo::Networks::new_with_refreshed_list()
        .ok()
        .and_then(|networks| {
            let (rx, tx) = networks
                .iter()
                .filter(|(name, _)| !is_loopback_interface(&name.to_string_lossy()))
                .fold((0u64, 0u64), |(rx, tx), (_, data)| {
                    (
                        rx.saturating_add(data.total_received()),
                        tx.saturating_add(data.total_transmitted()),
                    )
                });
            (rx > 0 || tx > 0).then_some(NetworkRate {
                // One reading has no interval, so there is no rate yet.
                rx_bytes_per_sec: 0.0,
                tx_bytes_per_sec: 0.0,
                rx_total_bytes: rx,
                tx_total_bytes: tx,
            })
        });
    // Windows has no load average and reports zeros.
    let load_average = System::load_average()
        .ok()
        .filter(|load| load.one > 0.0 || load.five > 0.0 || load.fifteen > 0.0)
        .map(|load| [load.one, load.five, load.fifteen]);
    let system_info = SystemInfo {
        hostname: System::host_name().ok(),
        os: System::long_os_version().or_else(|_| System::name()).ok(),
        kernel: System::kernel_version().ok(),
        arch: Some(System::cpu_arch()),
        cpu_count: u32::try_from(system.cpus().len()).ok().filter(|n| *n > 0),
    };
    Ok(Sample {
        network,
        load_average,
        system: Some(system_info),
        source: "local:sysinfo".into(),
        cpu_percent: Some(f64::from(system.global_cpu_usage())),
        memory_total_bytes: Some(system.total_memory()),
        memory_used_bytes: Some(system.used_memory()),
        uptime_seconds: System::uptime().ok(),
        disks,
        processes,
    })
}

fn is_loopback_interface(name: &str) -> bool {
    let lowered = name.to_ascii_lowercase();
    lowered == "lo" || lowered.starts_with("loopback")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_fixtures() {
        let prev = "cpu  100 0 50 850 0 0 0 0 0 0\n";
        let next = "cpu  150 0 80 900 0 0 0 0 0 0\n";
        let mem = "MemTotal:       1000000 kB\nMemAvailable:    250000 kB\n";
        let up = "3661.5 1000.0\n";
        let df = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 400 600 40% /\n";
        let sample = sample_linux_text(prev, next, mem, up, df).unwrap();
        let cpu = sample.cpu_percent.unwrap();
        assert!(cpu > 40.0 && cpu < 80.0, "{cpu}");
        assert_eq!(sample.memory_total_bytes, Some(1_000_000 * 1024));
        assert_eq!(sample.memory_used_bytes, Some(750_000 * 1024));
        assert_eq!(sample.uptime_seconds, Some(3661));
        assert_eq!(sample.disks[0].mount, "/");
    }

    #[test]
    fn parses_remote_output_and_rejects_other_systems() {
        let output = "cpu  100 0 50 850 0 0 0 0 0 0\n@@termix-section@@\n\
            cpu  150 0 80 900 0 0 0 0 0 0\n@@termix-section@@\n\
            MemTotal: 1000000 kB\nMemAvailable: 250000 kB\n@@termix-section@@\n\
            3661.5 1000.0\n@@termix-section@@\n\
            Filesystem 1024-blocks Used Available Capacity Mounted on\n\
            /dev/sda1 1000 400 600 40% /\n";
        let sample = parse_remote_sample(output).unwrap().unwrap();
        assert_eq!(sample.uptime_seconds, Some(3661));
        assert_eq!(sample.disks.len(), 1);
        assert!(parse_remote_sample("cat: /proc/stat: No such file").is_none());
    }

    #[test]
    fn remote_command_uses_the_section_marker() {
        assert_eq!(REMOTE_SAMPLE_COMMAND.matches(SECTION).count(), 8);
    }

    const NET_PREV: &str = "100.0 50.0\n\
Inter-|   Receive                                                |  Transmit\n \
face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    \
lo: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0\n  \
eth0: 1000 10 0 0 0 0 0 0 2000 10 0 0 0 0 0 0\n";
    const NET_NEXT: &str = "102.0 51.0\n\
Inter-|   Receive                                                |  Transmit\n \
face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    \
lo: 9000 10 0 0 0 0 0 0 9000 10 0 0 0 0 0 0\n  \
eth0: 3000 10 0 0 0 0 0 0 6000 10 0 0 0 0 0 0\n";

    #[test]
    fn network_rate_skips_loopback_and_uses_the_uptime_clock() {
        let rate = network_rate(NET_PREV, NET_NEXT).unwrap();
        assert_eq!(rate.rx_bytes_per_sec, 1000.0);
        assert_eq!(rate.tx_bytes_per_sec, 2000.0);
        assert_eq!(rate.rx_total_bytes, 3000);
        assert!(network_rate("x", NET_NEXT).is_none());
        assert!(network_rate(NET_NEXT, NET_PREV).is_none());
    }

    #[test]
    fn parses_the_full_remote_output() {
        let output = format!(
            "cpu  100 0 50 850 0 0 0 0 0 0\n@@termix-section@@\n\
            cpu  150 0 80 900 0 0 0 0 0 0\n@@termix-section@@\n\
            MemTotal: 1000000 kB\nMemAvailable: 250000 kB\n@@termix-section@@\n\
            3661.5 1000.0\n@@termix-section@@\n\
            Filesystem 1024-blocks Used Available Capacity Mounted on\n\
            /dev/sda1 1000 400 600 40% /\n@@termix-section@@\n{NET_PREV}@@termix-section@@\n{NET_NEXT}\
            @@termix-section@@\n0.52 0.40 0.31 1/123 4567\n@@termix-section@@\n\
            host=web-1\nkernel=Linux 6.1.0\narch=x86_64\ncpus=4\nos=Debian GNU/Linux 12 (bookworm)\n"
        );
        let sample = parse_remote_sample(&output).unwrap().unwrap();
        assert_eq!(sample.load_average, Some([0.52, 0.40, 0.31]));
        assert_eq!(sample.network.unwrap().tx_bytes_per_sec, 2000.0);
        let system = sample.system.unwrap();
        assert_eq!(system.hostname.as_deref(), Some("web-1"));
        assert_eq!(system.cpu_count, Some(4));
        assert_eq!(system.os.as_deref(), Some("Debian GNU/Linux 12 (bookworm)"));
    }

    #[test]
    fn missing_extras_stay_unknown() {
        let info = parse_system_info("host=\nkernel=Linux 6.1\ncpus=abc\n");
        assert_eq!(info.hostname, None);
        assert_eq!(info.kernel.as_deref(), Some("Linux 6.1"));
        assert_eq!(info.cpu_count, None);
        assert_eq!(parse_loadavg("garbage"), None);
    }

    #[test]
    fn local_sample_comes_from_the_os() {
        let sample = sample_local().unwrap();
        assert_eq!(sample.source, "local:sysinfo");
        assert!(sample.memory_total_bytes.unwrap_or(0) > 0);
        assert!(sample.processes.len() <= 12);
        assert!(sample
            .processes
            .windows(2)
            .all(|pair| pair[0].memory_bytes >= pair[1].memory_bytes));
    }
}
