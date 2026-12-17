//! 贴边模式行为测试（先红后绿；真实进程管线用 cmd.exe 的 echo ready / pause 驱动）。

use super::*;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Instant;

/* ------------------------------ 纯函数 ------------------------------ */

#[test]
fn cli_flags_map_to_styles() {
    let a = |v: &[&str]| parse_cli(v.iter().map(|s| s.to_string()));
    assert_eq!(a(&["catwhale-poc.exe", "--edge-head"]), Some(EdgeKind::Head));
    assert_eq!(a(&["catwhale-poc.exe", "--edge-crawl"]), Some(EdgeKind::Bow));
    assert_eq!(a(&["catwhale-poc.exe"]), None);
    assert_eq!(a(&["catwhale-poc.exe", "--edge", "--compat-off"]), None);
    // 同时出现时先出现者生效（顺序来自 argv）
    assert_eq!(
        a(&["catwhale-poc.exe", "--edge-head", "--edge-crawl"]),
        Some(EdgeKind::Head)
    );
    assert_eq!(
        a(&["catwhale-poc.exe", "--edge-crawl", "--edge-head"]),
        Some(EdgeKind::Bow)
    );
    assert_eq!(EdgeKind::Head.style_arg(), "head");
    assert_eq!(EdgeKind::Bow.style_arg(), "bow");
    assert_eq!(kind_for_menu_id("edgeHead"), Some(EdgeKind::Head));
    assert_eq!(kind_for_menu_id("edgeCrawl"), Some(EdgeKind::Bow));
    assert_eq!(kind_for_menu_id("edgeStop"), None);
    assert_eq!(kind_for_menu_id("quit"), None);
}

#[test]
fn launch_target_is_sibling_edge_dir_and_args_follow_protocol() {
    let p = edge_exe_path_from(Path::new(r"H:\交付\猫鲸\catwhale-poc.exe"));
    assert_eq!(p, PathBuf::from(r"H:\交付\猫鲸\edge\CatWhaleEdge.exe"));
    assert_eq!(
        child_args(4321, EdgeKind::Head, r"H:\cfg 档案"),
        vec!["4321", "head", r"H:\cfg 档案"]
    );
    assert_eq!(child_args(1, EdgeKind::Bow, "x"), vec!["1", "bow", "x"]);
}

#[test]
fn ready_line_is_strict_single_line() {
    assert!(ready_line_ok("ready\n"));
    assert!(ready_line_ok("ready\r\n"));
    assert!(ready_line_ok("ready"));
    assert!(!ready_line_ok(" ready\n"));
    assert!(!ready_line_ok("ready \n"));
    assert!(!ready_line_ok("ready!\n"));
    assert!(!ready_line_ok("Ready\n"));
    assert!(!ready_line_ok(""));
    assert!(!ready_line_ok("\n"));
    assert!(!ready_line_ok("ready\nready\n"));
}

/* ------------------------------ 测试替身 ------------------------------ */

struct SpawnCtl {
    kind: EdgeKind,
    ready_tx: Mutex<Option<mpsc::Sender<Result<(), String>>>>,
    exit_tx: Mutex<Option<mpsc::Sender<()>>>,
    killed: Arc<AtomicBool>,
}

impl SpawnCtl {
    fn ready(&self) {
        if let Some(tx) = self.ready_tx.lock().unwrap().take() {
            let _ = tx.send(Ok(()));
        }
    }
    fn fail_ready(&self, why: &str) {
        if let Some(tx) = self.ready_tx.lock().unwrap().take() {
            let _ = tx.send(Err(why.to_string()));
        }
    }
    fn exit(&self) {
        if let Some(tx) = self.exit_tx.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }
    fn was_killed(&self) -> bool {
        self.killed.load(Ordering::SeqCst)
    }
}

struct FakeChild {
    ready_rx: Mutex<mpsc::Receiver<Result<(), String>>>,
    exit_rx: Mutex<mpsc::Receiver<()>>,
    exit_tx: mpsc::Sender<()>,
    killed: Arc<AtomicBool>,
}

impl EdgeChild for FakeChild {
    fn wait_ready(&self, timeout: Duration) -> Result<(), String> {
        self.ready_rx
            .lock()
            .unwrap()
            .recv_timeout(timeout)
            .unwrap_or_else(|_| Err("等待 ready 超时".into()))
    }
    fn wait_exit(&self) {
        let _ = self
            .exit_rx
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(10));
    }
    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
        let _ = self.exit_tx.send(());
    }
}

#[derive(Default)]
struct FakeCtl {
    spawners: Mutex<Vec<Arc<SpawnCtl>>>,
    events: Mutex<Vec<String>>,
    spawn_error: Mutex<Option<String>>,
    game_mode: AtomicBool,
    spawn_count: AtomicUsize,
}

struct FakeHost {
    ctl: Arc<FakeCtl>,
}

impl FakeHost {
    fn new() -> (Arc<Self>, Arc<FakeCtl>) {
        let ctl = Arc::new(FakeCtl::default());
        (Arc::new(Self { ctl: ctl.clone() }), ctl)
    }
}

impl EdgeHost for FakeHost {
    fn spawn(&self, kind: EdgeKind) -> Result<Arc<dyn EdgeChild>, String> {
        self.ctl
            .events
            .lock()
            .unwrap()
            .push(format!("spawn:{}", kind.style_arg()));
        if let Some(err) = self.ctl.spawn_error.lock().unwrap().clone() {
            return Err(err);
        }
        self.ctl.spawn_count.fetch_add(1, Ordering::SeqCst);
        let (rtx, rrx) = mpsc::channel();
        let (etx, erx) = mpsc::channel();
        let killed = Arc::new(AtomicBool::new(false));
        self.ctl.spawners.lock().unwrap().push(Arc::new(SpawnCtl {
            kind,
            ready_tx: Mutex::new(Some(rtx)),
            exit_tx: Mutex::new(Some(etx.clone())),
            killed: killed.clone(),
        }));
        Ok(Arc::new(FakeChild {
            ready_rx: Mutex::new(rrx),
            exit_rx: Mutex::new(erx),
            exit_tx: etx,
            killed,
        }))
    }
    fn hide_pet(&self) {
        self.ctl.events.lock().unwrap().push("hide".into());
    }
    fn show_pet(&self) {
        self.ctl.events.lock().unwrap().push("show".into());
    }
    fn game_mode(&self) -> bool {
        self.ctl.game_mode.load(Ordering::SeqCst)
    }
    fn status_changed(&self, kind: Option<EdgeKind>) {
        self.ctl.events.lock().unwrap().push(format!(
            "status:{}",
            kind.map(|k| k.style_arg()).unwrap_or("none")
        ));
    }
}

fn setup() -> (EdgeController<FakeHost>, Arc<FakeCtl>) {
    let (host, ctl) = FakeHost::new();
    (EdgeController::new(host), ctl)
}

fn events(ctl: &FakeCtl) -> Vec<String> {
    ctl.events.lock().unwrap().clone()
}

fn count(ctl: &FakeCtl, name: &str) -> usize {
    events(ctl).iter().filter(|e| *e == name).count()
}

fn hide_count(ctl: &FakeCtl) -> usize {
    count(ctl, "hide")
}

fn show_count(ctl: &FakeCtl) -> usize {
    count(ctl, "show")
}

fn spawn_count(ctl: &FakeCtl) -> usize {
    ctl.spawn_count.load(Ordering::SeqCst)
}

impl FakeCtl {
    fn spawner(&self, index: usize) -> Arc<SpawnCtl> {
        self.spawners.lock().unwrap()[index].clone()
    }
}

fn wait_for<F: FnMut() -> bool>(mut f: F, what: &str) {
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(5) {
        if f() {
            return;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("等待超时：{what}");
}

fn wait_phase<H: EdgeHost>(c: &EdgeController<H>, want: EdgePhase, what: &str) {
    let mut last = None;
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(5) {
        let st = c.status();
        if st.phase == want {
            return;
        }
        last = Some(st);
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("等待超时：{what}，当前 {:?}", last);
}

fn active_with(c: &EdgeController<FakeHost>, ctl: &Arc<FakeCtl>, kind: EdgeKind, index: usize) {
    assert_eq!(c.request(kind).unwrap(), RequestOutcome::Started);
    ctl.spawner(index).ready();
    wait_phase(c, EdgePhase::Active, "进入 Active");
}

/* ------------------------------ 状态机 ------------------------------ */

#[test]
fn hides_only_after_ready_and_restores_on_child_exit() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    assert_eq!(c.status().phase, EdgePhase::Starting);
    assert_eq!(c.status().kind, Some(EdgeKind::Head));
    assert_eq!(spawn_count(&ctl), 1);
    assert_eq!(hide_count(&ctl), 0, "ready 之前主窗必须保留");
    assert_eq!(show_count(&ctl), 0);

    let sp = ctl.spawner(0);
    assert_eq!(sp.kind, EdgeKind::Head);
    sp.ready();
    wait_phase(&c, EdgePhase::Active, "ready 后进入 Active");
    wait_for(|| hide_count(&ctl) == 1, "ready 后隐藏原角色");
    assert_eq!(show_count(&ctl), 0);
    assert_eq!(c.status().kind, Some(EdgeKind::Head));
    assert!(events(&ctl).contains(&"status:head".to_string()));

    sp.exit();
    wait_phase(&c, EdgePhase::Idle, "子进程退出回 Idle");
    wait_for(|| show_count(&ctl) == 1, "子进程主动退出恢复普通");
    assert_eq!(c.status().kind, None);
    let ev = events(&ctl);
    let hide_i = ev.iter().position(|e| e == "hide").unwrap();
    let show_i = ev.iter().position(|e| e == "show").unwrap();
    assert!(hide_i < show_i, "先隐藏后恢复：{ev:?}");
    assert!(!sp.was_killed(), "自然退出不应被标成 kill");
    assert!(events(&ctl).contains(&"status:none".to_string()));
}

#[test]
fn ready_failure_or_early_exit_keeps_pet_visible() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Bow).unwrap(), RequestOutcome::Started);
    let sp = ctl.spawner(0);
    sp.fail_ready("贴边组件未就绪就退出");
    wait_phase(&c, EdgePhase::Idle, "失败后回 Idle");
    wait_for(|| sp.was_killed(), "失败子进程被清理");
    assert_eq!(hide_count(&ctl), 0, "启动失败不得隐藏原角色");
    assert_eq!(show_count(&ctl), 0);
    assert!(c
        .status()
        .message
        .unwrap_or_default()
        .contains("未就绪"));
}

#[test]
fn spawn_failure_keeps_pet_visible_and_allows_retry() {
    let (c, ctl) = setup();
    *ctl.spawn_error.lock().unwrap() = Some("缺少贴边组件".into());
    let err = c.request(EdgeKind::Head).unwrap_err();
    assert!(err.contains("缺少贴边组件"), "{err}");
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(show_count(&ctl), 0);
    assert_eq!(spawn_count(&ctl), 0);
    assert!(c.status().message.as_deref().unwrap_or("").contains("缺少"));

    *ctl.spawn_error.lock().unwrap() = None;
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    assert_eq!(spawn_count(&ctl), 1, "失败后允许重试");
    c.stop(false);
}

#[test]
fn duplicate_request_while_starting_is_ignored_then_same_item_toggles_back() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    assert_eq!(
        c.request(EdgeKind::Head).unwrap(),
        RequestOutcome::AlreadyStarting
    );
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::AlreadyStarting);
    assert_eq!(spawn_count(&ctl), 1, "启动中不得重复拉起子进程");
    let sp = ctl.spawner(0);
    sp.ready();
    wait_phase(&c, EdgePhase::Active, "进入 Active");
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Stopped);
    assert_eq!(c.status().phase, EdgePhase::Idle);
    wait_for(|| sp.was_killed(), "退出贴边要清理子进程");
    assert_eq!(show_count(&ctl), 1, "托盘返回普通要恢复");
    assert_eq!(spawn_count(&ctl), 1);
}

#[test]
fn tray_stop_restores_normal_once() {
    let (c, ctl) = setup();
    active_with(&c, &ctl, EdgeKind::Bow, 0);
    wait_for(|| hide_count(&ctl) == 1, "隐藏");
    let sp = ctl.spawner(0);
    assert!(c.stop(true), "第一次 stop 应清掉贴边");
    assert_eq!(c.status().phase, EdgePhase::Idle);
    wait_for(|| sp.was_killed(), "子进程被清理");
    assert_eq!(show_count(&ctl), 1);
    assert!(!c.stop(true), "空闲时 stop 是空操作");
    assert_eq!(show_count(&ctl), 1, "不重复恢复");
    assert_eq!(hide_count(&ctl), 1);
}

#[test]
fn stop_while_starting_cancels_and_late_ready_is_ignored() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    let sp = ctl.spawner(0);
    assert!(c.stop(true), "启动中也能取消");
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert!(sp.was_killed());
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(show_count(&ctl), 0, "从未隐藏就不需要恢复");
    // 迟到 ready 不得再把主窗藏起来
    sp.ready();
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(show_count(&ctl), 0);
}

#[test]
fn requesting_other_style_switches_and_failure_leaves_normal() {
    let (c, ctl) = setup();
    active_with(&c, &ctl, EdgeKind::Head, 0);
    wait_for(|| hide_count(&ctl) == 1, "隐藏");
    let first = ctl.spawner(0);

    assert_eq!(c.request(EdgeKind::Bow).unwrap(), RequestOutcome::Started);
    assert!(first.was_killed(), "换样式要清理旧子进程");
    assert_eq!(show_count(&ctl), 1, "切换中先恢复普通");
    assert_eq!(c.status().phase, EdgePhase::Starting);
    assert_eq!(c.status().kind, Some(EdgeKind::Bow));
    assert_eq!(spawn_count(&ctl), 2);
    assert_eq!(hide_count(&ctl), 1, "新样式 ready 之前不隐藏");

    // 新样式就绪失败 → 停在普通模式
    ctl.spawner(1).fail_ready("领结素材缺失");
    wait_phase(&c, EdgePhase::Idle, "切换失败回 Idle");
    assert_eq!(hide_count(&ctl), 1);
    assert_eq!(show_count(&ctl), 1);

    // 再点领结 → 重新拉起并成功隐藏
    assert_eq!(c.request(EdgeKind::Bow).unwrap(), RequestOutcome::Started);
    assert_eq!(spawn_count(&ctl), 3);
    ctl.spawner(2).ready();
    wait_phase(&c, EdgePhase::Active, "领结进入 Active");
    wait_for(|| hide_count(&ctl) == 2, "领结隐藏");
    assert_eq!(c.status().kind, Some(EdgeKind::Bow));
    c.shutdown();
}

#[test]
fn game_mode_blocks_launch_without_hiding() {
    let (c, ctl) = setup();
    ctl.game_mode.store(true, Ordering::SeqCst);
    let err = c.request(EdgeKind::Head).unwrap_err();
    assert!(err.contains("游戏模式"), "{err}");
    assert_eq!(spawn_count(&ctl), 0, "游戏模式中不可拉起子进程");
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(c.status().phase, EdgePhase::Idle);
    c.on_game_mode(true);
    assert!(!c.stop(true));
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(show_count(&ctl), 0);
}

#[test]
fn game_mode_on_cancels_starting_without_hiding() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    let sp = ctl.spawner(0);
    ctl.game_mode.store(true, Ordering::SeqCst);
    c.on_game_mode(true);
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert!(sp.was_killed());
    assert_eq!(hide_count(&ctl), 0);
    assert_eq!(show_count(&ctl), 0, "游戏模式开启不得恢复普通窗");
    // 子进程迟到输出 ready：绝不能再隐藏
    sp.ready();
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert_eq!(hide_count(&ctl), 0);
}

#[test]
fn game_mode_on_kills_active_without_showing_pet() {
    let (c, ctl) = setup();
    active_with(&c, &ctl, EdgeKind::Head, 0);
    wait_for(|| hide_count(&ctl) == 1, "隐藏");
    let sp = ctl.spawner(0);
    ctl.game_mode.store(true, Ordering::SeqCst);
    c.on_game_mode(true);
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert!(sp.was_killed());
    assert_eq!(hide_count(&ctl), 1);
    assert_eq!(show_count(&ctl), 0, "游戏模式中不得把主窗弹出来");
    // 子进程退出信号迟到，也不能补一次 show
    sp.exit();
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(show_count(&ctl), 0);
    assert_eq!(c.status().phase, EdgePhase::Idle);
    // 游戏模式关闭后不会自动重启贴边
    c.on_game_mode(false);
    assert_eq!(spawn_count(&ctl), 1);
    assert_eq!(c.status().phase, EdgePhase::Idle);
}

#[test]
fn game_mode_set_before_ready_never_hides() {
    let (c, ctl) = setup();
    assert_eq!(c.request(EdgeKind::Bow).unwrap(), RequestOutcome::Started);
    // 监视器尚未调 on_game_mode，但游戏模式标志已为真
    ctl.game_mode.store(true, Ordering::SeqCst);
    ctl.spawner(0).ready();
    wait_phase(&c, EdgePhase::Idle, "游戏模式中 ready 也不能激活");
    wait_for(|| ctl.spawner(0).was_killed(), "子进程被清理");
    assert_eq!(hide_count(&ctl), 0, "游戏模式中不得隐藏/显示切换");
    assert_eq!(show_count(&ctl), 0);
}

#[test]
fn shutdown_kills_active_child_without_restoring_ui() {
    let (c, ctl) = setup();
    active_with(&c, &ctl, EdgeKind::Head, 0);
    wait_for(|| hide_count(&ctl) == 1, "隐藏");
    let sp = ctl.spawner(0);
    c.shutdown();
    assert_eq!(c.status().phase, EdgePhase::Idle);
    assert!(sp.was_killed());
    assert_eq!(show_count(&ctl), 0, "退出程序不需要恢复 UI");
}

#[test]
fn after_child_exit_a_new_request_can_start_again() {
    let (c, ctl) = setup();
    active_with(&c, &ctl, EdgeKind::Head, 0);
    wait_for(|| hide_count(&ctl) == 1, "隐藏");
    ctl.spawner(0).exit();
    wait_phase(&c, EdgePhase::Idle, "退出回 Idle");
    wait_for(|| show_count(&ctl) == 1, "恢复普通");
    assert_eq!(c.request(EdgeKind::Head).unwrap(), RequestOutcome::Started);
    assert_eq!(spawn_count(&ctl), 2);
    ctl.spawner(1).ready();
    wait_phase(&c, EdgePhase::Active, "第二次进入 Active");
    wait_for(|| hide_count(&ctl) == 2, "第二次隐藏");
    c.shutdown();
    assert_eq!(show_count(&ctl), 1, "shutdown 不恢复");
}

#[test]
fn status_json_exposes_phase_and_kind() {
    let (c, _ctl) = setup();
    let idle = c.status().to_json();
    assert_eq!(idle["phase"], "idle");
    assert!(idle["kind"].is_null());
    assert_eq!(c.status(), EdgeStatus { phase: EdgePhase::Idle, kind: None, message: None });
}

/* ------------------------------ 真实子进程管线 ------------------------------ */

#[cfg(windows)]
fn cmd_child(script: &str) -> Result<Arc<dyn EdgeChild>, String> {
    let mut cmd = std::process::Command::new("cmd.exe");
    cmd.arg("/C").arg(script);
    spawn_process(&mut cmd)
}

#[cfg(windows)]
#[test]
fn real_process_ready_then_kill_unblocks_wait_exit() {
    let child = cmd_child("echo ready&pause").expect("spawn cmd.exe");
    child
        .wait_ready(Duration::from_secs(5))
        .expect("首行 ready 必须识别");
    let waiter = child.clone();
    let join = std::thread::spawn(move || waiter.wait_exit());
    std::thread::sleep(Duration::from_millis(120));
    let t0 = Instant::now();
    child.kill();
    join.join().expect("wait_exit 线程");
    assert!(
        t0.elapsed() < Duration::from_secs(4),
        "kill 后 wait_exit 必须马上返回，实际 {:?}",
        t0.elapsed()
    );
    child.kill(); // 可重复调用
}

#[cfg(windows)]
#[test]
fn real_process_wrong_first_line_fails() {
    let child = cmd_child("echo nope&pause").expect("spawn cmd.exe");
    let err = child
        .wait_ready(Duration::from_secs(5))
        .expect_err("首行不是 ready 必须失败");
    assert!(err.contains("ready"), "{err}");
    child.kill();
    child.wait_exit();
}

#[cfg(windows)]
#[test]
fn real_process_timeout_is_error() {
    let child = cmd_child("ping -n 6 127.0.0.1 >nul").expect("spawn cmd.exe");
    let err = child
        .wait_ready(Duration::from_millis(300))
        .expect_err("无输出必须超时失败");
    assert!(err.contains("超时"), "{err}");
    child.kill();
    child.wait_exit();
}
