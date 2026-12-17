//! 贴边爬行（纯探头 / 领结）宿主侧接线。
//!
//! 协议（由主会话提供的共享原生助手实现）：
//! - 可执行文件固定在 `current_exe()` 同目录的 `edge/CatWhaleEdge.exe`
//! - 参数顺序：`<宿主PID> head|bow <该端配置目录>`（`--edge-head` → head，`--edge-crawl` → bow）
//! - 子进程标准输出唯一一行 `ready` 后常驻；关闭（stdin 关闭 / 宿主退出）即退出
//!
//! 状态机不变量：`隐藏原角色和灵动岛 ⟺ 子进程已输出 ready 且仍归本次会话所有`。
//! 启动中（Starting）、就绪失败、游戏模式、退出都不会隐藏或恢复错位。

use serde_json::{json, Value};
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, Wry};

pub const READY_LINE: &str = "ready";
pub const READY_TIMEOUT: Duration = Duration::from_millis(8000);
pub const EDGE_EXE_NAME: &str = "CatWhaleEdge.exe";

pub const TRAY_HEAD: &str = "贴边爬行（纯探头）";
pub const TRAY_BOW: &str = "贴边爬行（领结）";
pub const TRAY_STOP: &str = "返回普通（结束贴边）";
pub const TRAY_HEAD_ACTIVE: &str = "贴边中：纯探头（点一下退出）";
pub const TRAY_BOW_ACTIVE: &str = "贴边中：领结（点一下退出）";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 贴边样式：纯探头（head）/ 领结（bow）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgeKind {
    Head,
    Bow,
}

impl EdgeKind {
    /// 传给子进程的样式参数。
    pub fn style_arg(self) -> &'static str {
        match self {
            EdgeKind::Head => "head",
            EdgeKind::Bow => "bow",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            EdgeKind::Head => "纯探头",
            EdgeKind::Bow => "领结",
        }
    }
}

/// 从命令行参数解析贴边启动样式；先后同时出现时以先出现者为准。
pub fn parse_cli<I: IntoIterator<Item = String>>(args: I) -> Option<EdgeKind> {
    for arg in args {
        match arg.as_str() {
            "--edge-head" => return Some(EdgeKind::Head),
            "--edge-crawl" => return Some(EdgeKind::Bow),
            _ => {}
        }
    }
    None
}

/// 子进程固定位置：`<current_exe 所在目录>/edge/CatWhaleEdge.exe`。
pub fn edge_exe_path_from(current_exe: &Path) -> PathBuf {
    let dir = current_exe.parent().unwrap_or_else(|| Path::new("."));
    dir.join("edge").join(EDGE_EXE_NAME)
}

/// 子进程参数：[宿主PID, head|bow, 该端配置目录]。
pub fn child_args(pid: u32, kind: EdgeKind, config_dir: &str) -> Vec<String> {
    vec![
        pid.to_string(),
        kind.style_arg().to_string(),
        config_dir.to_string(),
    ]
}

/// 标准输出首行是否合法 ready（只容许行尾 CR/LF，其它任何多余内容都不算）。
pub fn ready_line_ok(line: &str) -> bool {
    let body = line
        .strip_suffix("\r\n")
        .or_else(|| line.strip_suffix('\n'))
        .or_else(|| line.strip_suffix('\r'))
        .unwrap_or(line);
    body == READY_LINE
}

/// 主程序接线辅助：托盘入口 id → 样式。
pub fn kind_for_menu_id(id: &str) -> Option<EdgeKind> {
    match id {
        "edgeHead" => Some(EdgeKind::Head),
        "edgeCrawl" => Some(EdgeKind::Bow),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgePhase {
    Idle,
    Starting,
    Active,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EdgeStatus {
    pub phase: EdgePhase,
    pub kind: Option<EdgeKind>,
    pub message: Option<String>,
}

impl EdgeStatus {
    pub fn to_json(&self) -> Value {
        let phase = match self.phase {
            EdgePhase::Idle => "idle",
            EdgePhase::Starting => "starting",
            EdgePhase::Active => "active",
        };
        json!({
            "phase": phase,
            "kind": self.kind.map(|k| k.style_arg()),
            "message": self.message,
        })
    }
}

/// 子进程句柄（真实进程或测试替身）。所有方法可跨线程调用。
pub trait EdgeChild: Send + Sync {
    /// 阻塞等待首行 ready；超时 / 提前退出 / 输出不符都返回 Err。
    fn wait_ready(&self, timeout: Duration) -> Result<(), String>;
    /// 阻塞等待子进程退出。
    fn wait_exit(&self);
    /// 关闭输入并终止子进程；可重复调用。
    fn kill(&self);
}

/// 宿主环境（窗口隐藏/恢复、游戏模式、启动子进程）。测试用替身驱动状态机。
pub trait EdgeHost: Send + Sync + 'static {
    fn spawn(&self, kind: EdgeKind) -> Result<Arc<dyn EdgeChild>, String>;
    fn hide_pet(&self);
    fn show_pet(&self);
    fn game_mode(&self) -> bool;
    /// 托盘可用状态变化：Some(kind)=启动中或贴边中，None=空闲。
    fn status_changed(&self, _kind: Option<EdgeKind>) {}
    fn log(&self, _msg: &str) {}
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestOutcome {
    Started,
    Stopped,
    AlreadyStarting,
}

struct Current {
    gen: u64,
    kind: EdgeKind,
    ready: bool,
    child: Arc<dyn EdgeChild>,
}

#[derive(Default)]
struct Inner {
    next_gen: u64,
    current: Option<Current>,
    message: Option<String>,
}

pub struct EdgeController<H: EdgeHost> {
    host: Arc<H>,
    inner: Arc<Mutex<Inner>>,
}

impl<H: EdgeHost> EdgeController<H> {
    pub fn new(host: Arc<H>) -> Self {
        Self {
            host,
            inner: Arc::new(Mutex::new(Inner::default())),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 入口：`--edge-*` / 托盘点击同一入口时切换（已就绪同样式 → 退出回普通；
    /// 启动中重复请求忽略；不同样式先回普通再启动新样式）。
    pub fn request(&self, kind: EdgeKind) -> Result<RequestOutcome, String> {
        let mut guard = self.lock();
        if self.host.game_mode() {
            guard.message = Some("游戏模式中不启动贴边".into());
            return Err(format!("游戏模式中不启动贴边（{}）", kind.label()));
        }
        if let Some(cur) = guard.current.as_ref() {
            if cur.kind == kind {
                if !cur.ready {
                    // 启动中重复点击/重复 CLI：避免重复拉起
                    return Ok(RequestOutcome::AlreadyStarting);
                }
                // 已就绪时同一入口 = 退出贴边回普通
                let cur = guard.current.take().expect("checked above");
                cur.child.kill();
                guard.message = Some("已返回普通模式".into());
                // 保持锁内调用：保证 hide/show 的全局顺序
                self.host.show_pet();
                drop(guard);
                self.host.status_changed(None);
                self.host.log("toggle off: back to normal");
                return Ok(RequestOutcome::Stopped);
            }
            // 换样式：旧会话先清掉并回普通，新样式未 ready 前保持普通（失败也不会消失）
            let cur = guard.current.take().expect("checked above");
            let was_ready = cur.ready;
            cur.child.kill();
            if was_ready {
                self.host.show_pet();
            }
        }
        let spawned = self.host.spawn(kind);
        match spawned {
            Ok(child) => {
                guard.next_gen = guard.next_gen.wrapping_add(1);
                let gen = guard.next_gen;
                guard.current = Some(Current {
                    gen,
                    kind,
                    ready: false,
                    child,
                });
                guard.message = None;
                drop(guard);
                self.host.status_changed(Some(kind));
                self.host.log(&format!("starting {}", kind.style_arg()));
                let host = self.host.clone();
                let inner = self.inner.clone();
                let spawned_thread = std::thread::Builder::new()
                    .name("catwhale-edge".into())
                    .spawn(move || run_session(host, inner, gen, kind));
                if let Err(e) = spawned_thread {
                    let mut g = self.lock();
                    let mine = g.current.as_ref().map(|c| c.gen == gen).unwrap_or(false);
                    let child = if mine {
                        g.current.take().map(|c| c.child)
                    } else {
                        None
                    };
                    g.message = Some(format!("无法创建贴边监控线程：{e}"));
                    drop(g);
                    if let Some(child) = child {
                        child.kill();
                    }
                    self.host.status_changed(None);
                    return Err(format!("无法创建贴边监控线程：{e}"));
                }
                Ok(RequestOutcome::Started)
            }
            Err(err) => {
                guard.message = Some(err.clone());
                drop(guard);
                self.host.status_changed(None);
                self.host.log(&format!("spawn failed: {err}"));
                Err(err)
            }
        }
    }

    /// 停止当前贴边（含启动中）。`restore_ui` 为真且原本已隐藏时恢复普通角色与灵动岛。
    pub fn stop(&self, restore_ui: bool) -> bool {
        let mut guard = self.lock();
        let Some(cur) = guard.current.take() else {
            return false;
        };
        let was_ready = cur.ready;
        cur.child.kill();
        guard.message = Some("贴边已停止".into());
        if restore_ui && was_ready && !self.host.game_mode() {
            self.host.show_pet();
        }
        drop(guard);
        self.host.status_changed(None);
        true
    }

    /// 游戏模式：开启时清场且不恢复 UI；关闭不自动重启。
    pub fn on_game_mode(&self, on: bool) {
        if on && self.stop(false) {
            self.host.log("game mode on: edge cleared");
        }
    }

    /// 应用退出：清理子进程，不恢复 UI。
    pub fn shutdown(&self) {
        if self.stop(false) {
            self.host.log("shutdown: edge cleared");
        }
    }

    pub fn status(&self) -> EdgeStatus {
        let guard = self.lock();
        let (phase, kind) = match guard.current.as_ref() {
            None => (EdgePhase::Idle, None),
            Some(cur) if cur.ready => (EdgePhase::Active, Some(cur.kind)),
            Some(cur) => (EdgePhase::Starting, Some(cur.kind)),
        };
        EdgeStatus {
            phase,
            kind,
            message: guard.message.clone(),
        }
    }
}

/// 单次会话：等 ready → 隐藏 → 等退出 → 恢复。gen 不匹配说明已被取消/替换，不得动 UI。
fn run_session<H: EdgeHost>(host: Arc<H>, inner: Arc<Mutex<Inner>>, gen: u64, kind: EdgeKind) {
    let lock = || inner.lock().unwrap_or_else(|e| e.into_inner());
    let child = {
        let g = lock();
        match g.current.as_ref() {
            Some(cur) if cur.gen == gen => cur.child.clone(),
            _ => return,
        }
    };

    match child.wait_ready(READY_TIMEOUT) {
        Ok(()) => {
            let mut g = lock();
            let mine = g
                .current
                .as_ref()
                .map(|c| c.gen == gen && !c.ready)
                .unwrap_or(false);
            if !mine {
                drop(g);
                child.kill();
                return;
            }
            if host.game_mode() {
                // 游戏模式已置位、监视器尚未清场：不激活、不隐藏
                let cur = g.current.take().expect("checked above");
                g.message = Some("游戏模式中不激活贴边".into());
                drop(g);
                cur.child.kill();
                host.status_changed(None);
                host.log("ready ignored: game mode active");
                return;
            }
            g.current.as_mut().expect("checked above").ready = true;
            g.message = None;
            host.hide_pet();
            drop(g);
            host.status_changed(Some(kind));
            host.log(&format!("ready: {} active, pet hidden", kind.style_arg()));
        }
        Err(err) => {
            let mut g = lock();
            let mine = g
                .current
                .as_ref()
                .map(|c| c.gen == gen && !c.ready)
                .unwrap_or(false);
            if mine {
                g.current = None;
                g.message = Some(err.clone());
                drop(g);
                child.kill();
                host.status_changed(None);
                host.log(&format!("ready failed: {err}; stay normal"));
            } else {
                drop(g);
                child.kill();
            }
            return;
        }
    }

    child.wait_exit();
    let mut g = lock();
    let mine = g.current.as_ref().map(|c| c.gen == gen).unwrap_or(false);
    if mine {
        g.current = None;
        g.message = Some("贴边组件已退出，恢复普通".into());
        if !host.game_mode() {
            host.show_pet();
        }
        drop(g);
        host.status_changed(None);
        host.log("child exited: back to normal");
    }
}

/// 托盘菜单项句柄（用于启用/禁用「返回普通」与切换贴边中文案）。
pub struct EdgeTray {
    pub head: MenuItem<Wry>,
    pub bow: MenuItem<Wry>,
    pub stop: MenuItem<Wry>,
}

/// 真实宿主：隐藏/恢复主窗与灵动岛、读写托盘、启动真实子进程。
pub struct RealHost {
    pub app: AppHandle,
}

pub type RealController = EdgeController<RealHost>;

impl RealHost {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self { app })
    }
}

/// 解析真实助手路径与参数：`<exe 同目录>/edge/CatWhaleEdge.exe <pid> <head|bow> <config_dir>`。
pub(crate) fn launch_target(kind: EdgeKind) -> (PathBuf, Vec<String>) {
    let current = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("catwhale-poc.exe"));
    let exe = edge_exe_path_from(&current);
    let cfg = crate::chat::config_dir();
    // CatWhaleEdge.exe 要求配置目录参数是绝对路径（Path.IsPathRooted），
    // 生产默认已绝对；仅 CATWHALE_CONFIG_DIR 给相对路径时补齐。
    let cfg = std::path::absolute(&cfg).unwrap_or(cfg);
    let args = child_args(std::process::id(), kind, &cfg.to_string_lossy());
    (exe, args)
}

/// 解析真实助手路径、PID 与配置目录并启动。
pub(crate) fn spawn_real(kind: EdgeKind) -> Result<Arc<dyn EdgeChild>, String> {
    let (exe, args) = launch_target(kind);
    if !exe.is_file() {
        return Err(format!("缺少贴边组件：{}", exe.display()));
    }
    let mut cmd = std::process::Command::new(&exe);
    cmd.args(&args);
    spawn_process(&mut cmd).map_err(|e| format!("{e}（{}）", exe.display()))
}

/// 真实子进程：stdout 首行必须是 ready；kill 先关 stdin，再按句柄/PID 终止。
struct RealChild {
    pid: u32,
    child: Mutex<Option<std::process::Child>>,
    stdin: Mutex<Option<std::process::ChildStdin>>,
    ready: Mutex<Option<mpsc::Receiver<Result<(), String>>>>,
}

/// 从已配置好程序/参数的 `Command` 启动子进程并接管 stdin/stdout（隐藏控制台窗口）。
pub(crate) fn spawn_process(cmd: &mut std::process::Command) -> Result<Arc<dyn EdgeChild>, String> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("启动贴边组件失败：{e}"))?;
    let pid = child.id();
    let stdin = child.stdin.take();
    let Some(stdout) = child.stdout.take() else {
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        return Err("无法接管贴边组件标准输出".into());
    };
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let reader = std::thread::Builder::new()
        .name("catwhale-edge-stdout".into())
        .spawn(move || {
            let mut reader = std::io::BufReader::new(stdout);
            let mut line = String::new();
            let first = match reader.read_line(&mut line) {
                Ok(0) => Err("贴边组件未输出 ready 就退出了".to_string()),
                Ok(_) => {
                    if ready_line_ok(&line) {
                        Ok(())
                    } else {
                        Err(format!(
                            "贴边组件首行输出不是 ready：{:?}",
                            line.trim_end_matches(['\r', '\n'])
                        ))
                    }
                }
                Err(e) => Err(format!("读取贴边组件输出失败：{e}")),
            };
            let _ = tx.send(first);
            // 继续排空剩余输出，避免管道写满阻塞子进程
            let mut sink = String::new();
            loop {
                sink.clear();
                match reader.read_line(&mut sink) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
        });
    if let Err(e) = reader {
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("无法创建贴边输出读取线程：{e}"));
    }
    Ok(Arc::new(RealChild {
        pid,
        child: Mutex::new(Some(child)),
        stdin: Mutex::new(stdin),
        ready: Mutex::new(Some(rx)),
    }))
}

impl EdgeChild for RealChild {
    fn wait_ready(&self, timeout: Duration) -> Result<(), String> {
        let rx = self
            .ready
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let Some(rx) = rx else {
            return Err("ready 已等待过".into());
        };
        match rx.recv_timeout(timeout) {
            Ok(res) => res,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                Err(format!("等待 ready 超时（{}ms）", timeout.as_millis()))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("贴边组件未输出 ready 就退出了".into())
            }
        }
    }

    fn wait_exit(&self) {
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(child) = guard.as_mut() {
            let _ = child.wait();
        }
        *guard = None;
    }

    fn kill(&self) {
        // 协议约定「关闭即退出」：先关 stdin
        if let Ok(mut sin) = self.stdin.lock() {
            *sin = None;
        }
        if let Ok(mut guard) = self.child.try_lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
            }
            return;
        }
        // 有线程正阻塞在 wait()（持有 child 锁）：按 PID 直接终止
        #[cfg(windows)]
        unsafe {
            use windows::Win32::Foundation::CloseHandle;
            use windows::Win32::System::Threading::{
                OpenProcess, TerminateProcess, PROCESS_TERMINATE,
            };
            if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, self.pid) {
                let _ = TerminateProcess(h, 1);
                let _ = CloseHandle(h);
            }
        }
    }
}

impl EdgeHost for RealHost {
    fn spawn(&self, kind: EdgeKind) -> Result<Arc<dyn EdgeChild>, String> {
        spawn_real(kind)
    }

    fn hide_pet(&self) {
        // Suspend only the hidden renderer. Do not change the user's game setting.
        let _ = self.app.emit_to("main", "pet:gamemode", json!({ "on": true, "reason": "edge" }));
        if let Some(w) = self.app.get_webview_window("main") {
            let _ = w.hide();
        }
        crate::island::hide_for_edge(&self.app);
    }

    fn show_pet(&self) {
        if self.game_mode() {
            return;
        }
        let _ = self.app.emit_to("main", "pet:gamemode", json!({ "on": false, "reason": "edge-off" }));
        if let Some(w) = self.app.get_webview_window("main") {
            let _ = w.show();
            if let Some(pet) = self.app.try_state::<crate::Pet>() {
                pet.hit_state
                    .store(-1, std::sync::atomic::Ordering::SeqCst);
            }
        }
        // 灵动岛跟随线程按主窗可见性重新摆位：可见则重贴，不可见（游戏模式）保持收起
        crate::island::pet_moved(&self.app);
        // show() 是投递给主线程的异步消息；补一拍确保岛在主窗真正显示后重贴
        let app = self.app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(180));
            crate::island::pet_moved(&app);
        });
    }

    fn game_mode(&self) -> bool {
        crate::gamemode::gamemode_active()
    }

    fn status_changed(&self, kind: Option<EdgeKind>) {
        let Some(tray) = self.app.try_state::<EdgeTray>() else {
            return;
        };
        let _ = tray.stop.set_enabled(kind.is_some());
        let (head_text, bow_text) = match kind {
            Some(EdgeKind::Head) => (TRAY_HEAD_ACTIVE, TRAY_BOW),
            Some(EdgeKind::Bow) => (TRAY_HEAD, TRAY_BOW_ACTIVE),
            None => (TRAY_HEAD, TRAY_BOW),
        };
        let _ = tray.head.set_text(head_text);
        let _ = tray.bow.set_text(bow_text);
    }

    fn log(&self, msg: &str) {
        crate::wlog(
            &crate::chat::config_dir().join("startup.log"),
            &format!("[edge] {msg}"),
        );
    }
}

#[cfg(test)]
#[path = "edge_tests.rs"]
mod tests;
