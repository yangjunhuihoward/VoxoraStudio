use crate::persistence::{Connection, Session};
use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, SetLastError, ERROR_ALREADY_EXISTS, HANDLE},
    System::{
        JobObjects::*,
        Threading::{CreateMutexW, CREATE_NO_WINDOW},
    },
};

const SECOND: Duration = Duration::from_secs(1);
const STARTUP: Duration = Duration::from_secs(20);

pub struct DesktopInstance(HANDLE);

impl DesktopInstance {
    pub fn acquire() -> std::io::Result<Option<Self>> {
        Self::acquire_named("Local\\VoxoraStudio.Release.Desktop")
    }

    fn acquire_named(name: &str) -> std::io::Result<Option<Self>> {
        let name: Vec<_> = name
            .encode_utf16()
            .chain([0])
            .collect();
        unsafe {
            // CreateMutexW only sets ERROR_ALREADY_EXISTS when the named mutex
            // already exists. On success it otherwise leaves the calling
            // thread's previous last-error value untouched. Clear that value
            // first so unrelated startup errors cannot make Voxora silently
            // exit as if another instance were running.
            SetLastError(0);
            let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let instance = Self(handle);
            Ok((GetLastError() != ERROR_ALREADY_EXISTS).then_some(instance))
        }
    }
}

#[cfg(test)]
mod desktop_instance_tests {
    use super::DesktopInstance;
    use windows_sys::Win32::Foundation::{SetLastError, ERROR_ALREADY_EXISTS};

    #[test]
    fn new_mutex_ignores_stale_already_exists_last_error() {
        let name = format!("Local\\VoxoraStudio.Release.Desktop.test.{}", std::process::id());
        unsafe { SetLastError(ERROR_ALREADY_EXISTS); }
        let first = DesktopInstance::acquire_named(&name).expect("create test mutex");
        assert!(first.is_some(), "a newly created mutex must allow this instance");
        let second = DesktopInstance::acquire_named(&name).expect("open existing test mutex");
        assert!(second.is_none(), "an existing mutex must reject a duplicate instance");
    }
}

impl Drop for DesktopInstance {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    state: &'static str,
    detail: Option<&'static str>,
    data: Option<Value>,
}

pub struct Backend {
    snapshot: Arc<Mutex<Snapshot>>,
    connection: Arc<Session>,
    protected_draft: AtomicBool,
    owner: Mutex<Option<(mpsc::Sender<()>, JoinHandle<()>)>>,
}

impl Backend {
    pub fn start(resource_dir: PathBuf) -> Self {
        let snapshot = Arc::new(Mutex::new(Snapshot::status("starting", None)));
        let (stop, signal) = mpsc::channel();
        let worker = Arc::clone(&snapshot);
        let connection = Arc::new(Mutex::new(None));
        let worker_connection = Arc::clone(&connection);
        let thread =
            thread::spawn(move || supervise(&resource_dir, &worker, &worker_connection, &signal));
        Self {
            snapshot,
            connection,
            protected_draft: AtomicBool::new(false),
            owner: Mutex::new(Some((stop, thread))),
        }
    }

    pub fn connection(&self) -> Result<Connection, String> {
        self.connection
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "backend_unavailable".into())
    }

    pub fn set_draft_protection(&self, protect: bool) {
        self.protected_draft.store(protect, Ordering::SeqCst);
    }

    pub fn draft_protected(&self) -> bool {
        self.protected_draft.load(Ordering::SeqCst)
    }

    pub fn stop(&self) {
        if let Some((stop, thread)) = self.owner.lock().unwrap().take() {
            let _ = stop.send(());
            drop(stop);
            let _ = thread.join();
        }
    }
}

impl Drop for Backend {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Snapshot {
    fn status(state: &'static str, detail: Option<&'static str>) -> Self {
        Self {
            state,
            detail,
            data: None,
        }
    }
}

#[tauri::command]
pub fn backend_snapshot(backend: tauri::State<'_, Backend>) -> Snapshot {
    backend.snapshot.lock().unwrap().clone()
}

struct Job(HANDLE);

impl Job {
    fn attach(child: &Child) -> std::io::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = Self(handle);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(job)
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

struct Core {
    process: Child,
    owner: Option<ChildStdin>,
    _job: Job,
    token: String,
}

impl Core {
    fn spawn(resource_dir: &std::path::Path) -> Result<Self, &'static str> {
        let mut entropy = [0_u8; 32];
        getrandom::fill(&mut entropy).map_err(|_| "session_failed")?;
        let token = entropy
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let mut command = if cfg!(all(dev, debug_assertions)) {
            let python = std::env::var_os("VOXORA_CORE_PYTHON").ok_or("python_missing")?;
            let mut command = Command::new(python);
            command.arg("-I").arg("-B").arg("-c")
                .arg("import runpy,sys; from pathlib import Path; p=Path(sys.argv[1]); sys.path.insert(0,str(p.parent)); runpy.run_path(str(p),run_name='__main__')")
                .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../backend/main.py"));
            command
        } else {
            Command::new(resource_dir.join("backend-core").join("voxora-core.exe"))
        };
        let mut process = command
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "launch_failed")?;
        let job = match Job::attach(&process) {
            Ok(job) => job,
            Err(_) => {
                let _ = process.kill();
                let _ = process.wait();
                return Err("ownership_failed");
            }
        };
        let owner = process.stdin.take();
        let mut core = Self {
            process,
            owner,
            _job: job,
            token,
        };
        writeln!(
            core.owner.as_mut().ok_or("session_failed")?,
            "{}",
            json!({ "token": &core.token })
        )
        .map_err(|_| "session_failed")?;
        Ok(core)
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        drop(self.owner.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if matches!(self.process.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(30));
        }
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn request(client: &Client, core: &Core, port: u16, route: &str) -> Option<Value> {
    let response = client
        .get(format!("http://127.0.0.1:{port}/api/v1/{route}"))
        .bearer_auth(&core.token)
        .send()
        .ok()?
        .error_for_status()
        .ok()?;
    const LIMIT: u64 = 8 * 1024 * 1024;
    let mut body = Vec::new();
    response.take(LIMIT + 1).read_to_end(&mut body).ok()?;
    if body.len() as u64 > LIMIT {
        return None;
    }
    serde_json::from_slice::<Value>(&body)
        .ok()?
        .get("data")
        .cloned()
}

fn read_snapshot(
    client: &Client,
    core: &Core,
    port: u16,
    stop: &mpsc::Receiver<()>,
) -> Option<Value> {
    let mut data = serde_json::Map::new();
    for (key, route) in [
        ("system", "system/info"),
        ("hardware", "system/hardware"),
        ("storage", "system/storage"),
        ("categories", "engines/categories"),
        ("engines", "engines"),
        ("models", "models"),
    ] {
        if stopped(stop, Duration::ZERO) {
            return None;
        }
        data.insert(key.to_string(), request(client, core, port, route)?);
    }
    Some(Value::Object(data))
}

fn stopped(stop: &mpsc::Receiver<()>, duration: Duration) -> bool {
    !matches!(
        stop.recv_timeout(duration),
        Err(mpsc::RecvTimeoutError::Timeout)
    )
}

fn session(
    client: &Client,
    resource: &std::path::Path,
    state: &Mutex<Snapshot>,
    connection: &Session,
    stop: &mpsc::Receiver<()>,
) -> Result<bool, &'static str> {
    let mut core = Core::spawn(resource)?;
    let output = core.process.stdout.take().ok_or("session_failed")?;
    let (send, recv) = mpsc::channel();
    let reader = thread::spawn(move || {
        let mut line = String::new();
        let port = BufReader::new(output)
            .take(128)
            .read_line(&mut line)
            .ok()
            .and_then(|_| serde_json::from_str::<Value>(&line).ok())
            .and_then(|value| u16::try_from(value.get("port")?.as_u64()?).ok())
            .filter(|port| *port != 0);
        let _ = send.send(port);
    });
    let deadline = Instant::now() + STARTUP;
    let port = loop {
        match recv.recv_timeout(Duration::from_millis(100)) {
            Ok(port) => {
                let _ = reader.join();
                break port.ok_or("bootstrap_failed")?;
            }
            Err(_) if stopped(stop, Duration::ZERO) => {
                drop(core);
                let _ = reader.join();
                return Ok(false);
            }
            Err(_) if Instant::now() >= deadline => {
                drop(core);
                let _ = reader.join();
                return Err("readiness_timeout");
            }
            Err(_) => {}
        }
    };
    let mut connected = false;
    let mut failures = 0;
    loop {
        if stopped(stop, Duration::ZERO) {
            return Ok(false);
        }
        if !matches!(core.process.try_wait(), Ok(None)) {
            return if connected {
                Ok(true)
            } else {
                Err("startup_failed")
            };
        }
        let ready = request(client, &core, port, "health")
            .is_some_and(|value| value == json!({ "api_version": 1, "status": "ready" }));
        if let Some(data) = ready
            .then(|| read_snapshot(client, &core, port, stop))
            .flatten()
        {
            *connection.lock().unwrap() = Some(Connection {
                port,
                token: core.token.clone(),
            });
            *state.lock().unwrap() = Snapshot {
                state: "connected",
                detail: None,
                data: Some(data),
            };
            connected = true;
            failures = 0;
        } else if connected {
            *connection.lock().unwrap() = None;
            *state.lock().unwrap() = Snapshot::status("disconnected", Some("connection_lost"));
            failures += 1;
            if failures >= 3 {
                return Ok(true);
            }
        } else if Instant::now() >= deadline {
            return Err("readiness_timeout");
        }
        if stopped(
            stop,
            if connected {
                Duration::from_secs(3)
            } else {
                Duration::from_millis(200)
            },
        ) {
            return Ok(false);
        }
    }
}

fn supervise(
    resource: &std::path::Path,
    state: &Mutex<Snapshot>,
    connection: &Session,
    stop: &mpsc::Receiver<()>,
) {
    let Ok(client) = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(SECOND)
        .build()
    else {
        *state.lock().unwrap() = Snapshot::status("error", Some("session_failed"));
        return;
    };
    for attempt in 0..=3 {
        let result = session(&client, resource, state, connection, stop);
        *connection.lock().unwrap() = None;
        match result {
            Ok(false) => return,
            Ok(true) => {
                let status = if attempt < 3 { "disconnected" } else { "error" };
                *state.lock().unwrap() = Snapshot::status(status, Some("connection_lost"));
            }
            Err(reason) => {
                *state.lock().unwrap() = Snapshot::status("error", Some(reason));
                return;
            }
        }
        if attempt < 3 {
            if stopped(stop, Duration::from_secs(2)) {
                return;
            }
            *state.lock().unwrap() = Snapshot::status("starting", None);
        }
    }
}
